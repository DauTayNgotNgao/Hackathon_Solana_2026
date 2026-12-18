import { RpcQuota } from "./rpc.js";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { watcherDirectory } from "./config.js";

export interface Intent {
  subject: `proposal:${bigint}` | `epoch:${number}` | `transition:${string}`;
  event: string;
  reminder: string;
  channel: "telegram" | "discord";
  destination: string;
  message: string;
  expiresAt?: bigint;
}

export interface Checkpoint {
  blocked?: { key: string; detail: string }[];
  // Only supplied for an authenticated Guard observation.
  routes?: Set<string>;
  epoch?: number;
  expected?: string;
  superseded?: { index: bigint; urgent: boolean }[];
}

export type Delivery = Intent & { id: number; guard: string; claim: string };
export interface Outbox {
  claim(now: number, after: number, lockdown?: boolean): Delivery | undefined;
  finish(item: Delivery, sentAt: number | null): void;
}
export type Sender = (destination: string, message: string) => Promise<void>;

export async function dispatch(store: Outbox, senders: Record<Intent["channel"], Sender>, now = Date.now, lockdown?: boolean) {
  let after = 0;
  let failed = 0;
  for (;;) {
    const item = store.claim(now(), after, lockdown);
    if (!item) return failed;
    after = item.id;
    try {
      await senders[item.channel](item.destination, item.message);
    } catch {
      store.finish(item, null);
      failed++;
      continue;
    }
    store.finish(item, now());
  }
}

export class WatcherStore {
  private readonly db: Database.Database;

  constructor(directory = watcherDirectory()) {
    mkdirSync(directory, { recursive: true });
    this.db = new Database(resolve(directory, "watcher.sqlite"));
    try {
      this.db.transaction(() => this.initialize()).immediate();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private initialize() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS snapshot (
        guard TEXT, subject TEXT, data TEXT NOT NULL, PRIMARY KEY(guard, subject)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ack (
        guard TEXT, proposal TEXT, actor TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(guard, proposal)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS credit (
        month TEXT PRIMARY KEY, local INTEGER NOT NULL, others INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY, guard TEXT NOT NULL, subject TEXT NOT NULL CHECK(length(subject)>0),
        event TEXT NOT NULL, reminder TEXT NOT NULL, channel TEXT NOT NULL, destination TEXT NOT NULL,
        message TEXT NOT NULL, claim TEXT, lease_until INTEGER, sent_at INTEGER,
        UNIQUE(guard, subject, event, reminder, channel, destination)
      ) STRICT;
    `);
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('outbox') WHERE name='expires_at'").get()) {
      this.db.exec("ALTER TABLE outbox ADD COLUMN expires_at INTEGER");
    }
    // Compile before committing any DDL, including the legacy expiry upgrade.
    this.db.prepare("SELECT guard, subject, data FROM snapshot");
    this.db.prepare("SELECT guard, proposal, actor, at FROM ack");
    this.db.prepare("SELECT month, local, others FROM credit");
    this.db.prepare(`INSERT INTO outbox (id, guard, subject, event, reminder, channel, destination,
      message, claim, lease_until, sent_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(guard,subject,event,reminder,channel,destination) DO NOTHING`);
  }

  close() { this.db.close(); }

  usage(month: string) {
    const row = this.db.prepare("SELECT local, others FROM credit WHERE month=?").get(month);
    return (row as { local: number; others: number } | undefined) ?? { local: 0, others: 0 };
  }

  reserve(month: string, others: number, cost: number, budget: number) {
    if (![others, cost, budget].every(Number.isSafeInteger) || others < 0 || cost < 1 || budget < 1 || budget > 1_000_000) {
      throw new Error("Invalid credit values");
    }
    const allowed = this.db.transaction(() => {
      this.db.prepare(`INSERT INTO credit VALUES (?,0,?)
        ON CONFLICT(month) DO UPDATE SET others=max(others, excluded.others)`).run(month, others);
      return this.db.prepare(`UPDATE credit SET local=local+?
        WHERE month=? AND local+others+? <= ?`).run(cost, month, cost, Math.floor(budget * 4 / 5)).changes;
    }).immediate();
    if (!allowed) throw new RpcQuota("Credit limit reached");
  }

  firstSent(guard: string, index: bigint) {
    return this.db.prepare(`SELECT min(sent_at) FROM outbox
      WHERE guard=? AND subject=? AND event IN ('E1','E2') AND reminder='initial'`)
      .pluck().get(guard, `proposal:${index}`) as number | null;
  }

  private cancelReminders(guard: string, index: string) {
    this.db.prepare(`DELETE FROM outbox WHERE guard=? AND subject=? AND sent_at IS NULL
      AND (event='E10' OR (event IN ('E1','E2') AND reminder!='initial'))`)
      .run(guard, `proposal:${index}`);
  }

  suspendGuardDeliveries() {
    // A removed job cannot authorize delivery just because an older process queued it.
    this.db.prepare(`INSERT OR IGNORE INTO snapshot (guard,subject,data)
      SELECT guard,'polling','1' FROM snapshot WHERE subject='guard-fixture'`).run();
  }

  save(guard: string, subject: string, data: string, intents: readonly Intent[], stopped: bigint[] = [],
    checkpoint: Checkpoint = {}) {
    this.db.transaction(() => {
      if (checkpoint.expected !== undefined && this.snapshot(guard, subject) !== checkpoint.expected) {
        throw new Error("Guard changed during proposal read");
      }
      const archive = this.db.prepare("INSERT OR IGNORE INTO snapshot VALUES (?,?,?)");
      for (const entry of checkpoint.blocked ?? []) archive.run(guard, entry.key, entry.detail);
      if (checkpoint.routes) {
        // Quarantine revoked destinations and obsolete mode transitions, including failed retries.
        const pending = this.db.prepare(`SELECT * FROM outbox WHERE guard=? AND sent_at IS NULL
          AND (event GLOB 'E[1-9]' OR event='E10')`).all(guard) as Delivery[];
        for (const row of pending) {
          const current = checkpoint.routes.has(JSON.stringify([row.channel, row.destination]));
          const outdated = ["E7", "E8"].includes(row.event) && row.subject !== "epoch:" + checkpoint.epoch;
          if (!current || outdated) {
            archive.run(guard, "held:" + row.id + ":" + row.subject + ":" + row.event + ":" + row.reminder,
              JSON.stringify(row));
            this.db.prepare("DELETE FROM outbox WHERE id=?").run(row.id);
          }
        }
        this.db.prepare("DELETE FROM snapshot WHERE guard=? AND subject='polling'").run(guard);
      }
      this.db.prepare(`INSERT INTO snapshot VALUES (?,?,?)
        ON CONFLICT(guard,subject) DO UPDATE SET data=excluded.data`).run(guard, subject, data);
      if (!guard.trim() || !subject.trim()) throw new Error("Empty snapshot key");
      for (const index of stopped) this.cancelReminders(guard, String(index));
      // Only replace explicitly rejected reminders. Unattempted and in-flight rows retain AC18 semantics.
      for (const { index, urgent } of checkpoint.superseded ?? []) {
        this.db.prepare(`DELETE FROM outbox WHERE guard=? AND subject=? AND sent_at IS NULL
          AND claim IS NULL AND lease_until=0
          AND ((? AND event='E10') OR (event IN ('E1','E2') AND reminder!='initial'))`)
          .run(guard, "proposal:" + index, Number(urgent));
      }
      const insert = this.db.prepare(`INSERT INTO outbox (guard,subject,event,reminder,channel,destination,message,expires_at)
        VALUES (@guard,@subject,@event,@reminder,@channel,@destination,@message,@expiresAt)
        ON CONFLICT(guard,subject,event,reminder,channel,destination) DO NOTHING`);
      for (const intent of intents) {
        if (![intent.subject, intent.event, intent.reminder, intent.destination].every(key => key.trim()) ||
            !["telegram", "discord"].includes(intent.channel)) throw new Error("Invalid routing key");
        if (intent.event === "E7" && !/^epoch:\d+$/.test(intent.subject)) throw new Error("Missing lockdown epoch");
        const repeat = intent.event === "E10" || (["E1", "E2"].includes(intent.event) && intent.reminder !== "initial");
        if (repeat && this.acknowledged(guard, intent.subject.slice("proposal:".length))) continue;
        insert.run({ ...intent, guard, expiresAt: intent.expiresAt ?? null });
      }
    }).immediate();
  }

  snapshot(guard: string, subject: string) {
    return this.db.prepare("SELECT data FROM snapshot WHERE guard=? AND subject=?").pluck().get(guard, subject);
  }

  acknowledge(guard: string, proposal: string, actor: string, at: number, expected?: string) {
    return this.db.transaction(() => {
      if (expected !== undefined && (this.snapshot(guard, "guard-fixture") !== expected ||
          this.snapshot(guard, "polling") !== undefined)) return null;
      const inserted = this.db.prepare("INSERT INTO ack VALUES (?,?,?,?) ON CONFLICT DO NOTHING")
        .run(guard, proposal, actor, at).changes;
      this.cancelReminders(guard, proposal);
      return inserted === 1;
    }).immediate();
  }

  acknowledged(guard: string, proposal: string) {
    return Boolean(this.db.prepare("SELECT 1 FROM ack WHERE guard=? AND proposal=?").get(guard, proposal));
  }

  claim(now: number, after: number, lockdown?: boolean) {
    return this.db.prepare(`UPDATE outbox SET claim=?, lease_until=? WHERE id=(
      SELECT id FROM outbox WHERE id>? AND (? IS NULL OR (event='E7')=?) AND sent_at IS NULL AND (lease_until IS NULL OR lease_until<=?)
        AND (event NOT GLOB 'E[1-9]' AND event!='E10' OR NOT EXISTS
          (SELECT 1 FROM snapshot s WHERE s.guard=outbox.guard AND s.subject='polling'))
        AND (expires_at IS NULL OR expires_at > ?)
      ORDER BY id LIMIT 1
    ) RETURNING id, guard, subject, event, reminder, channel, destination, message, claim`)
      .get(randomUUID(), now + 60_000, after, lockdown === undefined ? null : Number(lockdown),
        lockdown === undefined ? null : Number(lockdown), now, Math.floor(now / 1000)) as Delivery | undefined;
  }

  finish(item: Delivery, sentAt: number | null) {
    this.db.prepare("UPDATE outbox SET sent_at=?, claim=NULL, lease_until=? WHERE id=? AND claim=?")
      .run(sentAt, sentAt === null ? 0 : null, item.id, item.claim);
  }
}
