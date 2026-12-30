// End-to-end on a LOCAL solana-test-validator running the real Authority Guard program (devnet build,
// 60 s minimum operator delay). Skipped unless WATCHER_E2E_RPC is set; see README "Chạy với Guard thật".
// With WATCHER_WRITE_FIXTURES=1 it also rewrites test/fixtures/guard-accounts.json from chain bytes.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateKeyPairSigner, type Address } from "@solana/kit";
import { afterAll, describe, expect, it } from "vitest";
import { watcherDirectory } from "../src/config.js";
import { decodeGuard, decodeProposal, proposalAddress } from "../src/guard-account.js";
import { liveBatch, liveSource, pendingAtStart, rpcTransport } from "../src/live.js";
import { address } from "@solana/kit";
const LOADER_ID = address("BPFLoaderUpgradeab1e11111111111111111111111");
import { authorityAddress } from "../src/guard-account.js";
import { configuredWatches } from "../src/discovery.js";
import { AccountMonitor } from "../src/monitor.js";
import { MeteredRpc } from "../src/rpc.js";
import { dispatch } from "../src/store.js";
import { runCycle, type WatchJob } from "../src/loop.js";
import { systemClock } from "../src/rpc.js";
import { WatcherStore } from "../src/store.js";
import { CLOCK, GUARD_PROGRAM, GuardChain, RENT, type Action } from "./guard-chain.js";

const url = process.env.WATCHER_E2E_RPC;
const chain = url ? new GuardChain(url) : undefined;
const settings = { credit_budget_monthly: 1_000_000, prices: { getMultipleAccounts: 1 }, retries: 2,
  timeout_ms: 5000, backoff_ms: 100 };
const json = (value: unknown) => JSON.parse(JSON.stringify(value, (_, v) => typeof v === "bigint" ? String(v) : v));

const cleanup: (() => void)[] = [];
afterAll(() => { for (const close of cleanup.splice(0)) close(); });

describe.skipIf(!url)("Authority Guard on a local validator", () => {
  it("AC17 decodes every account state written by the real program", async () => {
    const c = chain!;
    const [creator, operator, a, b] = await Promise.all([c.funded(), c.funded(), c.funded(), c.funded()]);
    const someone = (await generateKeyPairSigner()).address;
    const guard = await c.initGuard(creator, 7n, { operator: operator.address, guardians: [a.address, b.address],
      threshold: 2, operatorDelay: 60n, guardianDelay: 0n, fastTrack: 2 });
    const buffer = await c.frozenBuffer(guard, operator);
    const program = (await generateKeyPairSigner()).address;
    const mint = (await generateKeyPairSigner()).address;

    // Index → (action, expected params, what happens next). Params use watcher names (see guard-account.ts).
    const cases: { name: string; action: Action; params: Record<string, unknown>; remaining?: Address[] }[] = [
      { name: "noop-pending", action: { kind: "Noop" }, params: {} },
      { name: "upgrade-pending", action: { kind: "UpgradeProgram", program, buffer, spill: operator.address },
        params: { program, buffer, spill: operator.address }, remaining: [buffer] },
      { name: "token-freeze-none", action: { kind: "SetTokenAuthority", mint, authority_type: 1, new_authority: null },
        params: { mint, authority_type: "FreezeAccount", new_authority: null } },
      { name: "program-authority", action: { kind: "SetProgramAuthority", program, new_authority: someone },
        params: { program, new_authority: someone } },
      { name: "update-config", action: { kind: "UpdateConfig", guardians: [b.address, a.address], threshold: 1,
        operator_delay: 120n, fast_track_threshold: 2 }, params: { guardians: [b.address, a.address], threshold: 1n,
        operator_delay: 120n, fast_track_threshold: 2n } },
      { name: "noop-fast-track", action: { kind: "Noop" }, params: {} },
      { name: "noop-cancelled", action: { kind: "Noop" }, params: {} },
      { name: "noop-one-vote", action: { kind: "Noop" }, params: {} },
    ];
    for (const [i, item] of cases.entries()) {
      await c.propose(guard, BigInt(i), operator, item.action, item.remaining);
    }
    await c.vote("approve", guard, 5n, a);
    await c.vote("approve", guard, 5n, b);
    await c.execute(guard, 5n, operator);
    await c.vote("cancel", guard, 6n, a);
    await c.vote("approve", guard, 7n, b);
    const normal = await c.raw(guard);
    await c.lockdown(guard, a);
    await c.propose(guard, 8n, b, { kind: "Unlock", new_operator: someone });
    cases.push({ name: "unlock-by-guardian", action: { kind: "Unlock", new_operator: someone },
      params: { new_operator: someone } });
    const locked = await c.raw(guard);

    const expectGuard = (mode: number, epoch: number) => ({ address: guard, creator: creator.address,
      guard_id: 7n, operator: operator.address, guardians: [a.address, b.address], guardian_count: 2,
      guardian_threshold: 2, operator_delay: 60n, guardian_delay: 0n, mode, mode_epoch: epoch, proposal_count: 0n,
      fast_track_threshold: 2 });
    const state: Record<string, { approvals: number; status: number; fast_track: boolean }> = {
      "noop-fast-track": { approvals: 3, status: 1, fast_track: true },
      "noop-cancelled": { approvals: 0, status: 2, fast_track: false },
      "noop-one-vote": { approvals: 2, status: 0, fast_track: false },
      "unlock-by-guardian": { approvals: 2, status: 0, fast_track: false },
    };
    const fixtures = {
      source: "solana-test-validator + authority_guard.so (devnet build), test/guard-live.e2e.test.ts",
      program: GUARD_PROGRAM,
      guards: [
        { name: "normal", address: guard, ...normal, expect: { ...expectGuard(0, 0), proposal_count: 8n } },
        { name: "lockdown", address: guard, ...locked, expect: { ...expectGuard(1, 1), proposal_count: 9n } },
      ],
      proposals: await Promise.all(cases.map(async (item, i) => {
        const index = BigInt(i);
        const byGuardian = item.action.kind === "Unlock";
        return {
          name: item.name,
          ...(await c.raw(await proposalAddress(GUARD_PROGRAM, guard, index))),
          expect: {
            guard, index, proposer: byGuardian ? b.address : operator.address, by_guardian: byGuardian,
            mode_epoch: byGuardian ? 1 : 0, action: { name: item.action.kind, params: item.params },
            delay: byGuardian ? 0n : 60n,
            ...(state[item.name] ?? { approvals: 0, status: 0, fast_track: false }),
          },
        };
      })),
    };
    for (const g of fixtures.guards) {
      const decoded = decodeGuard(g.address, { owner: g.owner, data: Buffer.from(g.data, "base64") }, GUARD_PROGRAM);
      expect(decoded).toMatchObject(g.expect);
    }
    for (const p of fixtures.proposals) {
      const decoded = decodeProposal({ owner: p.owner, data: Buffer.from(p.data, "base64") }, GUARD_PROGRAM);
      const { delay, ...rest } = p.expect;
      expect(decoded).toMatchObject(rest);
      expect(decoded.eta - decoded.created_at).toBe(delay);
    }
    if (process.env.WATCHER_WRITE_FIXTURES === "1") {
      writeFileSync(new URL("./fixtures/guard-accounts.json", import.meta.url), JSON.stringify(json(fixtures), null, 2) + "\n");
    }
  }, 120_000);

  it("AC1 AC5 live loop alerts on a new proposal and on lockdown (local validator)", async () => {
    const c = chain!;
    const [creator, operator, a, b] = await Promise.all([c.funded(), c.funded(), c.funded(), c.funded()]);
    const guard = await c.initGuard(creator, 1n, { operator: operator.address, guardians: [a.address, b.address],
      threshold: 2, operatorDelay: 60n, guardianDelay: 0n });
    // Proposal already pending before the bot starts: followed from the first cycle, no E1 for it (AC18).
    await c.propose(guard, 0n, operator, { kind: "Noop" });

    mkdirSync(watcherDirectory(), { recursive: true });
    const dir = mkdtempSync(join(watcherDirectory(), "live-"));
    const store = new WatcherStore(dir);
    cleanup.push(() => { store.close(); rmSync(dir, { recursive: true }); });
    const batch = liveBatch({ program: GUARD_PROGRAM, settings, ledger: store, externalUsage: () => 0,
      transport: rpcTransport(url!) });
    const routes = new Map([a, b].map((g, i) => [g.address, {
      primary: { channel: "telegram" as const, destination: `t${i}` },
      additional: [{ channel: "discord" as const, destination: `d${i}` }],
    }]));
    const initial = await pendingAtStart(batch, guard);
    expect(initial.map((p) => p.index)).toEqual([0n]);
    const job: WatchJob = { guard, routes, batch, config: { name: "E2E local" }, matches: () => false,
      readGuard: async () => (await batch.guards.getMultipleAccounts([guard]))[0]!,
      source: liveSource(batch, guard, initial) };
    const messages: { at: number; to: string; event: string }[] = [];
    const send = async (to: string, text: string) => {
      messages.push({ at: Date.now(), to, event: text.match(/\bE\d+\b/)![0] });
    };
    const cycle = () => runCycle({ jobs: [job], clock: systemClock, store, senders: { telegram: send, discord: send } });
    async function until(event: string, interval = 2000) {
      for (let i = 0; i < 30; i++) {
        const result = await cycle();
        expect(result.failures).toEqual([]);
        const hit = messages.filter((m) => m.event === event);
        if (hit.length) return hit;
        await systemClock.sleep(interval);
      }
      throw new Error(`No ${event}`);
    }

    // Baseline: no E1 for the proposal that already existed. Its ETA is < 1 h away (60 s devnet delay),
    // so the E10 reminder is due at once, which is the expected behaviour.
    await cycle();
    expect(messages.map((m) => m.event)).not.toContain("E1");
    expect(new Set(messages.map((m) => m.event))).toEqual(new Set(["E10"]));

    await c.propose(guard, 1n, operator, { kind: "Noop" });
    const proposed = Date.now();
    const e1 = await until("E1");
    expect(e1.map((m) => m.to).sort()).toEqual(["t0", "t1"]);
    console.log(JSON.stringify({ e1_latency_ms: e1[0].at - proposed, poll_interval_ms: 2000 }));

    await c.vote("cancel", guard, 0n, a);
    expect((await until("E4")).length).toBe(2);

    await c.lockdown(guard, a);
    const locked = Date.now();
    const e7 = await until("E7");
    expect(e7.map((m) => m.to).sort()).toEqual(["d0", "d1", "t0", "t1"]);
    console.log(JSON.stringify({ e7_latency_ms: e7[0].at - locked, credits: store.usage(new Date().toISOString().slice(0, 7)).local }));

    // G2: Unlock phải kèm operator mới.
    await c.propose(guard, 2n, b, { kind: "Unlock", new_operator: (await generateKeyPairSigner()).address });
    expect((await until("E2")).length).toBe(2);
  }, 180_000);

  it("AC6 AC22 checks protected programs over real RPC: PDA-held stays quiet, a foreign key raises E11", async () => {
    mkdirSync(watcherDirectory(), { recursive: true });
    const dir = mkdtempSync(join(watcherDirectory(), "test-e2e-protected-"));
    const store = new WatcherStore(dir);
    cleanup.push(() => { store.close(); rmSync(dir, { recursive: true }); });
    const guard = address("SysvarRent111111111111111111111111111111111");
    const pda = await authorityAddress(GUARD_PROGRAM, guard);
    expect(pda).toBe("4euYu9EUKzZ7JdZ6okeG75S5DesveLiCBkYJWAtmeZ1r"); // khớp start-validator.sh
    const rpc = new MeteredRpc(settings, store, () => 0, rpcTransport(url!), systemClock);
    const monitor = new AccountMonitor(rpc, store, systemClock, { channel: "discord", destination: "ops" });
    const watches = await configuredWatches(guard, pda, [
      { program: "52Mx1QZL7qy8gDxRLbkwvJYv9LhKu8XGWJYqBw9iq47i" },
      { program: "Go9mLhRw1mjq3fyp7mvT1amTBaH1bNbZWfVeF3CcX9a1" },
    ], [{ channel: "telegram", destination: "guardian" }]);
    expect(await monitor.pollAll(watches)).toEqual(["baseline", "baseline"]);
    expect(await monitor.pollAll(watches)).toEqual(["unchanged", "unchanged"]);
    const sent: string[] = [];
    await dispatch(store, { telegram: async (_to, m) => { sent.push(m); }, discord: async () => {} }, systemClock.now);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/E11/);
    expect(sent[0]).toContain("Go9mLhRw1mjq3fyp7mvT1amTBaH1bNbZWfVeF3CcX9a1");
  });

  // Program nhỏ để deploy trong test (mặc định verifier Vector đã build trong target/vendor; khoảng 40 giao dịch ghi).
  const smallSo = process.env.WATCHER_E2E_SMALL_SO ??
    new URL("../../target/vendor/vector/target/deploy/vector_program.so", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1");
  it.skipIf(!existsSync(smallSo))("AC16 AC22 upgrade and handover through Guard proposals raise no E11/E12", async () => {
    const c = chain!;
    const [creator, operator, a, b, d] = await Promise.all([c.funded(), c.funded(100n), c.funded(), c.funded(), c.funded()]);
    // Ba guardian, hai phiếu đủ để nâng cấp ngay (fast_track_threshold = 2).
    const guard = await c.initGuard(creator, 7n, { operator: operator.address, guardians: [a.address, b.address, d.address],
      threshold: 2, operatorDelay: 60n, guardianDelay: 0n, fastTrack: 2 });
    const pda = await authorityAddress(GUARD_PROGRAM, guard);
    const elf = readFileSync(smallSo);
    const { program, programData } = await c.deploy(operator, elf);
    await c.adoptProgram(guard, program, operator);

    mkdirSync(watcherDirectory(), { recursive: true });
    const dir = mkdtempSync(join(watcherDirectory(), "test-e2e-upgrade-"));
    const store = new WatcherStore(dir);
    cleanup.push(() => { store.close(); rmSync(dir, { recursive: true }); });
    const batch = liveBatch({ program: GUARD_PROGRAM, settings, ledger: store, externalUsage: () => 0,
      transport: rpcTransport(url!) });
    const routes = new Map([a, b].map((g, i) => [g.address, {
      primary: { channel: "telegram" as const, destination: `t${i}` }, additional: [],
    }]));
    const job: WatchJob = { guard, routes, batch, config: { name: "E2E upgrade" }, matches: () => false,
      readGuard: async () => (await batch.guards.getMultipleAccounts([guard]))[0]!,
      source: liveSource(batch, guard, await pendingAtStart(batch, guard)) };
    const events: string[] = [];
    const texts: string[] = [];
    const send = async (_to: string, text: string) => { texts.push(text); events.push(text.match(/\bE\d+\b/)![0]); };
    const cycle = async () => {
      expect((await runCycle({ jobs: [job], clock: systemClock, store, senders: { telegram: send, discord: send } }))
        .failures).toEqual([]);
    };
    const rpc = new MeteredRpc(settings, store, () => 0, rpcTransport(url!), systemClock);
    const monitor = new AccountMonitor(rpc, store, systemClock, { channel: "discord", destination: "ops" });
    const watches = await configuredWatches(guard, pda, [{ program }], [{ channel: "telegram", destination: "t0" }]);
    const check = async () => {
      const [result] = await monitor.pollAll(watches);
      await dispatch(store, { telegram: send, discord: send }, systemClock.now);
      return result;
    };

    await cycle();
    expect(await check()).toBe("baseline");
    const slot = (await c.raw(programData)).data;

    // Nâng cấp qua Guard: buffer do Authority PDA giữ, hai guardian đồng ý nên thực thi ngay (đường nhanh), guardian thứ ba vắng.
    const buffer = await c.buffer(operator, elf, pda);
    await c.propose(guard, 0n, operator, { kind: "UpgradeProgram", program, buffer, spill: operator.address }, [buffer]);
    await c.vote("approve", guard, 0n, a);
    await cycle();
    expect(texts.some((text) => text.includes("[Khẩn cấp] E3") && text.includes("chỉ còn thiếu 1 phiếu"))).toBe(true);
    await c.vote("approve", guard, 0n, b);
    await c.execute(guard, 0n, creator, [program, programData, buffer, operator.address], [RENT, CLOCK, LOADER_ID]);
    expect((await c.raw(programData)).data).not.toBe(slot);
    await cycle();
    expect(events).toContain("E6");
    expect(await check()).toBe("matched");

    // Trả quyền nâng cấp cho operator qua đề xuất: hợp lệ, không E11, thôi theo dõi program.
    await c.propose(guard, 1n, operator, { kind: "SetProgramAuthority", program, new_authority: operator.address },
      [operator.address]);
    await c.vote("approve", guard, 1n, a);
    await c.vote("approve", guard, 1n, b);
    // Chuyển quyền vẫn cần mọi guardian.
    await expect(c.execute(guard, 1n, creator, [programData], [program, operator.address, LOADER_ID])).rejects.toThrow();
    await c.vote("approve", guard, 1n, d);
    await c.execute(guard, 1n, creator, [programData], [program, operator.address, LOADER_ID]);
    await cycle();
    expect(await check()).toBe("released");
    expect(events.filter((e) => e === "E11" || e === "E12")).toEqual([]);
  }, 300_000);
});
