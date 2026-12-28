// `npm run watch`: polls the configured Guards on a real RPC and sends alerts.
// Read-only: no key, no signing (AC11). RPC URL and channel tokens come from environment variables (AC10).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { address } from "@solana/kit";
import { configuredSenders, guardRouting, loadConfig, watcherDirectory } from "./config.js";
import { loadExpectations } from "./expectations.js";
import { defaultDependencies } from "./dependencies.js";
import { liveBatch, liveSource, pendingAtStart, rpcTransport } from "./live.js";
import { runLoop, type WatchJob } from "./loop.js";
import { AccountMonitor } from "./monitor.js";
import { MeteredRpc, systemClock } from "./rpc.js";
import { WatcherStore } from "./store.js";

/**
 * Credit used this month by the rest of the team, outside this bot's own ledger:
 * `LOCAL_DIR/watcher/<external_usage_file>` = { "2026-12": 12345 }. Missing month or file blocks every call.
 */
export function externalUsage(file: string | undefined) {
  return (month: string) => {
    if (!file || !/^[\w.-]+\.json$/.test(file)) return undefined;
    const path = resolve(watcherDirectory(), file);
    if (!existsSync(path)) return undefined;
    const value = JSON.parse(readFileSync(path, "utf8"))[month];
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  };
}

async function main() {
  const config = loadConfig() as ReturnType<typeof loadConfig> & {
    guard_program?: string; poll_seconds?: number; external_usage_file?: string;
    watch_dependencies?: boolean; dependency_poll_seconds?: number;
  };
  const url = process.env[config.rpc_url_env];
  if (!url) throw new Error(`Missing ${config.rpc_url_env}`);
  if (!config.guard_program) throw new Error("Missing guard_program");
  const poll = config.poll_seconds ?? 120;
  if (!Number.isSafeInteger(poll) || poll < 10 || poll > 3600) throw new Error("Invalid poll_seconds");

  const dependencyPoll = config.dependency_poll_seconds ?? 600;
  if (!Number.isSafeInteger(dependencyPoll) || dependencyPoll < 60 || dependencyPoll > 86_400) {
    throw new Error("Invalid dependency_poll_seconds");
  }

  const store = new WatcherStore();
  const usage = externalUsage(config.external_usage_file);
  const batch = liveBatch({ program: address(config.guard_program), settings: config, ledger: store,
    externalUsage: usage, transport: rpcTransport(url) });
  const matches = loadExpectations(config);
  const jobs: WatchJob[] = [];
  for (const settings of config.guards ?? []) {
    const { guard, config: alert, routes } = guardRouting(settings);
    // First run for this Guard: follow proposals that were already pending (no E1 for them).
    const initial = store.snapshot(guard, "guard-fixture") === undefined ? await pendingAtStart(batch, guard) : undefined;
    jobs.push({ guard, routes, batch, config: alert, matches, source: liveSource(batch, guard, initial),
      readGuard: async () => (await batch.guards.getMultipleAccounts([guard]))[0]!,
      health: { resource: "guards", operator: settings.guardians[0].primary },
      proposalHealth: { resource: "proposals", operator: settings.guardians[0].primary } });
  }
  if (!jobs.length) throw new Error("No guards configured");

  // E14: Vector và verifier Falcon bị nâng cấp hoặc đổi authority. Báo cho guardian chính của mọi Guard.
  const guardianContacts = (config.guards ?? []).flatMap((g) => g.guardians.map((x) => x.primary));
  const dependencies = config.watch_dependencies === false ? [] : await defaultDependencies(guardianContacts);
  const monitor = new AccountMonitor(new MeteredRpc(config, store, usage, rpcTransport(url), systemClock),
    store, systemClock, guardianContacts[0]);
  let nextDependencyPoll = 0;
  async function beforeCycle() {
    if (!dependencies.length || systemClock.now() < nextDependencyPoll) return;
    nextDependencyPoll = systemClock.now() + dependencyPoll * 1000;
    await monitor.pollDependencies(dependencies);
  }

  const senders = configuredSenders(config, (name) => process.env[name]);
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  console.log(`Watching ${jobs.length} Guard(s) every ${poll}s` +
    (dependencies.length ? `, ${dependencies.length} dependencies every ${dependencyPoll}s` : ""));
  await runLoop({ jobs, clock: systemClock, store, senders, beforeCycle }, poll * 1000, controller.signal);
  store.close();
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/").split("/").pop()!)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
