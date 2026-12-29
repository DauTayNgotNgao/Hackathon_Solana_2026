// Kịch bản trên Surfpool fork MAINNET (specs/guard-watcher W4.5): bản production của Authority Guard (time lock tối
// thiểu 24 giờ) giữ upgrade authority của một program mainnet thật, kẻ tấn công có khoá operator, guardian lockdown,
// tua đồng hồ qua 24 giờ thay vì chờ. Chỉ chạy khi có WATCHER_FORK_RPC (surfpool start -n mainnet) và
// WATCHER_FORK_GUARD_SO (authority_guard.so build không có feature devnet). Không gửi gì lên mạng thật.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { address, generateKeyPairSigner, type Address } from "@solana/kit";
import { afterAll, describe, expect, it } from "vitest";
import { watcherDirectory } from "../src/config.js";
import { decodeProgramData, loaderV3 } from "../src/decode.js";
import { authorityAddress, decodeGuard, decodeProposal, proposalAddress } from "../src/guard-account.js";
import { configuredWatches } from "../src/discovery.js";
import { liveBatch, liveSource, pendingAtStart, rpcTransport } from "../src/live.js";
import { runCycle, type WatchJob } from "../src/loop.js";
import { AccountMonitor } from "../src/monitor.js";
import { MeteredRpc, systemClock } from "../src/rpc.js";
import { dispatch, WatcherStore } from "../src/store.js";
import { programDataAddress } from "../src/dependencies.js";
import { GUARD_PROGRAM, GuardChain } from "./guard-chain.js";

const url = process.env.WATCHER_FORK_RPC;
const so = process.env.WATCHER_FORK_GUARD_SO;
const JUPITER = address("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
const DAY = 86_400n;
const settings = { credit_budget_monthly: 1_000_000, prices: { getMultipleAccounts: 1 }, retries: 2,
  timeout_ms: 10_000, backoff_ms: 100 };
const cleanup: (() => void)[] = [];
afterAll(() => { for (const close of cleanup.splice(0)) close(); });

async function cheat(method: string, params: unknown[]) {
  const res = await fetch(url!, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
  if (res.error) throw new Error(`${method}: ${res.error.message}`);
  return res.result;
}

describe.skipIf(!url || !so)("Authority Guard production build on a Surfpool mainnet fork", () => {
  it("W4.5 lockdown stops a compromised operator on a real mainnet program; rescue after 24 h time lock", async () => {
    const c = new GuardChain(url!);
    // Nạp bản production của Guard vào đúng địa chỉ program trên fork.
    const hex = readFileSync(so!).toString("hex");
    for (let at = 0; at < hex.length; at += 200_000) {
      await cheat("surfnet_writeProgram", [GUARD_PROGRAM, hex.slice(at, at + 200_000), at / 2]);
    }
    const programData = await programDataAddress(JUPITER);
    const before = decodeProgramData({ owner: loaderV3, data: Buffer.from((await c.raw(programData)).data, "base64") });

    const [creator, operator, a, b, rescuer] = await Promise.all([c.funded(), c.funded(), c.funded(), c.funded(),
      c.funded()]);
    const attacker = await generateKeyPairSigner();
    // Giả lập: đội Jupiter (trên fork) chuyển upgrade authority vào Guard. Cheatcode thay chữ ký của multisig thật.
    await cheat("surfnet_setProgramAuthority", [JUPITER, operator.address]);
    const guard = await c.initGuard(creator, 1n, { operator: operator.address, guardians: [a.address, b.address],
      threshold: 2, operatorDelay: DAY, guardianDelay: 0n });
    // Bản production từ chối time lock dưới 24 giờ.
    await expect(c.initGuard(creator, 2n, { operator: operator.address, guardians: [a.address, b.address],
      threshold: 2, operatorDelay: 60n, guardianDelay: 0n })).rejects.toThrow();
    await c.adoptProgram(guard, JUPITER, operator);
    const pda = await authorityAddress(GUARD_PROGRAM, guard);
    const authority = async () => decodeProgramData({ owner: loaderV3,
      data: Buffer.from((await c.raw(programData)).data, "base64") }).authority;
    expect(await authority()).toBe(pda);

    // Watcher theo dõi Guard và program Jupiter.
    mkdirSync(watcherDirectory(), { recursive: true });
    const dir = mkdtempSync(join(watcherDirectory(), "test-fork-"));
    const store = new WatcherStore(dir);
    cleanup.push(() => { store.close(); rmSync(dir, { recursive: true }); });
    const batch = liveBatch({ program: GUARD_PROGRAM, settings, ledger: store, externalUsage: () => 0,
      transport: rpcTransport(url!) });
    const routes = new Map([a, b].map((g, i) => [g.address, {
      primary: { channel: "telegram" as const, destination: `t${i}` }, additional: [],
    }]));
    const job: WatchJob = { guard, routes, batch, config: { name: "Jupiter (fork)" }, matches: () => false,
      readGuard: async () => (await batch.guards.getMultipleAccounts([guard]))[0]!,
      source: liveSource(batch, guard, await pendingAtStart(batch, guard)) };
    const events: string[] = [];
    const send = async (_to: string, text: string) => { events.push(text.match(/\bE\d+\b/)![0]); };
    const monitor = new AccountMonitor(new MeteredRpc(settings, store, () => 0, rpcTransport(url!), systemClock),
      store, systemClock, { channel: "discord", destination: "ops" });
    const watches = await configuredWatches(guard, pda, [{ program: JUPITER }], [{ channel: "telegram", destination: "t0" }]);
    const cycle = async () => {
      expect((await runCycle({ jobs: [job], clock: systemClock, store, senders: { telegram: send, discord: send } }))
        .failures).toEqual([]);
      await monitor.pollAll(watches);
      await dispatch(store, { telegram: send, discord: send }, systemClock.now);
    };
    await cycle();

    // Kẻ tấn công có khoá operator: đề xuất chuyển upgrade authority của Jupiter cho mình.
    await c.propose(guard, 0n, operator, { kind: "SetProgramAuthority", program: JUPITER, new_authority: attacker.address });
    await cycle();
    expect(events).toContain("E1");
    const remaining = [programData], readonly = [JUPITER, attacker.address, loaderV3];
    await expect(c.execute(guard, 0n, creator, remaining, readonly)).rejects.toThrow(); // TooEarly

    // Guardian lockdown, rồi tua đồng hồ qua 24 giờ: đề xuất cũ vẫn không thực thi được.
    await c.lockdown(guard, a);
    await cycle();
    expect(events).toContain("E7");
    const raw = await c.raw(await proposalAddress(GUARD_PROGRAM, guard, 0n));
    const eta = decodeProposal({ owner: GUARD_PROGRAM, data: Buffer.from(raw.data, "base64") }, GUARD_PROGRAM).eta;
    await cheat("surfnet_timeTravel", [{ absoluteTimestamp: Number(eta + 60n) * 1000 }]);
    await expect(c.execute(guard, 0n, creator, remaining, readonly)).rejects.toThrow(); // StaleProposal
    expect(await authority()).toBe(pda);

    // Cứu hộ: hai guardian mở khoá với operator mới (G2), operator mới trả quyền về authority cũ sau 24 giờ.
    await c.propose(guard, 1n, a, { kind: "Unlock", new_operator: rescuer.address });
    await c.vote("approve", guard, 1n, b);
    await c.execute(guard, 1n, creator);
    const state = decodeGuard(guard, { owner: GUARD_PROGRAM, data: Buffer.from((await c.raw(guard)).data, "base64") },
      GUARD_PROGRAM);
    expect(state).toMatchObject({ mode: 0, operator: rescuer.address });
    await c.propose(guard, 2n, rescuer, { kind: "SetProgramAuthority", program: JUPITER,
      new_authority: before.authority as Address });
    const raw2 = await c.raw(await proposalAddress(GUARD_PROGRAM, guard, 2n));
    const eta2 = decodeProposal({ owner: GUARD_PROGRAM, data: Buffer.from(raw2.data, "base64") }, GUARD_PROGRAM).eta;
    expect(eta2 - eta).toBeGreaterThanOrEqual(DAY); // time lock 24 giờ tính từ sau lần tua trước
    await cheat("surfnet_timeTravel", [{ absoluteTimestamp: Number(eta2 + 60n) * 1000 }]);
    await c.execute(guard, 2n, creator, [programData], [JUPITER, before.authority as Address, loaderV3]);
    expect(await authority()).toBe(before.authority);
    await cycle();
    expect(events.filter((e) => e === "E11" || e === "E12")).toEqual([]);
    console.log(JSON.stringify({ guard, jupiter_authority_before: before.authority, events: [...new Set(events)] }));
  }, 600_000);
});
