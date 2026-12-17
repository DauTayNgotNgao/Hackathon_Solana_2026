import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

interface Order {
  id: string;
  binding: string;
  recovery: string | null;
  expires: number;
  state: "offered" | "settling" | "paid" | "reconcile";
  proof: string | null;
  receipt: string | null;
}

// One offline service owns the DB. A restart cannot infer an unfinished settlement's outcome.
export class Orders {
  private readonly db: DatabaseSync;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS orders (
          id TEXT PRIMARY KEY, binding TEXT NOT NULL, recovery TEXT UNIQUE, expires INTEGER NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('offered','settling','paid','reconcile')),
          proof TEXT UNIQUE, receipt TEXT
        ) STRICT;
        UPDATE orders SET state='reconcile' WHERE state='settling';
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  offer(binding: string, recovery: string | null, expires: number) {
    const id = randomUUID();
    this.db.prepare(`INSERT INTO orders (id,binding,recovery,expires,state)
      VALUES (?,?,?,?,'offered') ON CONFLICT(recovery) DO NOTHING`).run(id, binding, recovery, expires);
    return this.db.prepare("SELECT * FROM orders WHERE id=? OR recovery=?").get(id, recovery) as unknown as Order;
  }

  find(id: string) {
    return this.db.prepare("SELECT * FROM orders WHERE id=?").get(id) as unknown as Order | undefined;
  }

  claim(id: string, proof: string, now: number) {
    // Compare-and-set and UNIQUE(proof) are enforced by one durable statement.
    return this.db.prepare(`UPDATE OR IGNORE orders SET state='settling', proof=?
      WHERE id=? AND state='offered' AND expires>?`).run(proof, id, now).changes === 1;
  }

  finish(id: string, receipt: string | null) {
    const result = this.db.prepare(`UPDATE orders SET state=?, receipt=?
      WHERE id=? AND state='settling'`).run(receipt ? "paid" : "reconcile", receipt, id);
    if (result.changes !== 1) throw new Error("Settlement requires reconciliation");
  }

  close() {
    this.db.close();
  }
}
