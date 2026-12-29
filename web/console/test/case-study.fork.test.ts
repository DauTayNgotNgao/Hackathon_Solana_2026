// Case study trên Surfpool fork MAINNET: bản production của Authority Guard giữ upgrade authority của một program thật.
// Chỉ chạy trên fork ở máy local, không gửi gì lên mainnet. Mỗi case dùng một fork mới vì kịch bản có tua đồng hồ.
//   surfpool start -n mainnet -p 8899 --no-tui --no-studio --no-deploy --ci -y
//   FORK_RPC=http://127.0.0.1:8899 GUARD_SO=<authority_guard.so production> CASE_PROGRAM=<program> \
//     [CASE_MULTISIG=<multisig Squads v4>] [CASE_REPORT=<file json>] \
//     [CASE_UPGRADE_SO=<file .so>] npx vitest run test/case-study.fork.test.ts
//
// Phần giả lập (chỉ có trên fork): khoá thật được thay bằng khoá test. Với ví đơn, cheatcode đặt authority sang một ví
// test ngay trước khi adopt. Với Squads, chỉ danh sách member được thay; vault, ngưỡng và time lock giữ nguyên như thật.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressDecoder,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type AccountMeta,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import * as squads from "@sqds/multisig-kit";
import {
  AUTHORITY_GUARD_PROGRAM_ADDRESS,
  LOADER_V3,
  MODE_LOCKDOWN,
  MODE_NORMAL,
  executeRemainingAccounts,
  findProgramDataAddress,
  findProposalPda,
  getExecuteInstruction,
  getProposalDecoder,
  getProposeInstruction,
  withRemainingAccounts,
  type ActionArgs,
} from "@quantum-exposure/authority-guard-client";
import { simulate } from "@/lib/drill";
import { buildAdoptProgram, buildInitGuard } from "@/lib/guard";
import { loadGuard } from "@/lib/protect";
import { buildApprove, buildLockdown, buildUnlockExecute, buildUnlockProposal } from "@/lib/recover";
import { buildSquadsProposal, checkSquads, loadMultisig } from "@/lib/squads";
import type { CountedRpc } from "@/lib/rpc";

const { FORK_RPC, GUARD_SO, CASE_PROGRAM, CASE_MULTISIG, CASE_REPORT, CASE_UPGRADE_SO } = process.env;
const DAY = 86_400;
const BUFFER_HEADER = 37;
const PROGRAMDATA_HEADER = 45;
const MULTISIG_THRESHOLD_OFFSET = 72;
const MULTISIG_RENT_COLLECTOR_OFFSET = 94;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe.runIf(FORK_RPC && GUARD_SO && CASE_PROGRAM)("case study trên fork mainnet", () => {
  it("adopt, nâng cấp hợp lệ, vá khẩn cấp, khoá lộ, lockdown, phục hồi, trả lại authority", async () => {
    if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(FORK_RPC!)) throw new Error("FORK_RPC phải là fork ở máy local.");
    const rpc = createSolanaRpc(FORK_RPC!);
    const counted = rpc as unknown as CountedRpc;
    const program = address(CASE_PROGRAM!);
    const steps: Array<{ step: string; cu: number; bytes: number }> = [];

    async function cheat(method: string, params: unknown[]) {
      const res = (await fetch(FORK_RPC!, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }).then((r) => r.json())) as { error?: { message: string } };
      if (res.error) throw new Error(`${method}: ${res.error.message}`);
    }
    async function raw(a: Address) {
      const { value } = await rpc.getAccountInfo(a, { encoding: "base64", commitment: "confirmed" }).send();
      if (!value) throw new Error(`Không có account ${a}`);
      return { owner: value.owner, lamports: Number(value.lamports), data: Buffer.from(value.data[0], "base64") };
    }
    async function airdrop(to: Address) {
      await rpc.requestAirdrop(to, lamports(20_000_000_000n)).send();
      for (let i = 0; i < 60; i++) {
        if ((await rpc.getBalance(to, { commitment: "confirmed" }).send()).value >= 20_000_000_000n) return;
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error("Airdrop trên fork không tới.");
    }
    const funded = async () => {
      const signer = await generateKeyPairSigner();
      await airdrop(signer.address);
      return signer;
    };
    async function send(step: string, payer: KeyPairSigner, instructions: Instruction[]) {
      const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      const message = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(payer, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
        (m) => appendTransactionMessageInstructions(instructions, m),
      );
      const tx = await signTransactionMessageWithSigners(message);
      const wire = getBase64EncodedWireTransaction(tx as Parameters<typeof getBase64EncodedWireTransaction>[0]);
      const signature = getSignatureFromTransaction(tx);
      try {
        await rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send();
      } catch (e) {
        const { value } = await rpc.simulateTransaction(wire, { encoding: "base64" }).send();
        throw new Error(`${step}: ${(value.logs ?? []).slice(-8).join(" | ")}`, { cause: e });
      }
      for (let i = 0; i < 120; i++) {
        const status = (await rpc.getSignatureStatuses([signature]).send()).value[0];
        if (status?.err) throw new Error(`${step}: thất bại`);
        if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
          const got = await rpc
            .getTransaction(signature, { commitment: "confirmed", encoding: "base64", maxSupportedTransactionVersion: 0 })
            .send();
          steps.push({ step, cu: Number(got?.meta?.computeUnitsConsumed ?? 0), bytes: Buffer.from(wire, "base64").length });
          return;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error(`${step}: chưa thấy xác nhận`);
    }

    // 1. Trạng thái thật của program, đọc từ mainnet qua fork.
    const programData = await findProgramDataAddress(program);
    const read = async () => {
      const { data } = await raw(programData);
      return {
        slot: data.readBigUInt64LE(4),
        authority: data[12] === 1 ? getAddressDecoder().decode(data.subarray(13, 45)) : null,
        elf: data.subarray(PROGRAMDATA_HEADER),
      };
    };
    const before = await read();
    const original = before.authority!;
    const hex = readFileSync(GUARD_SO!).toString("hex");
    for (let at = 0; at < hex.length; at += 200_000) {
      await cheat("surfnet_writeProgram", [AUTHORITY_GUARD_PROGRAM_ADDRESS, hex.slice(at, at + 200_000), at / 2]);
    }

    const [payer, g1, g2, fresh] = await Promise.all([funded(), funded(), funded(), funded()]);
    const attacker = await generateKeyPairSigner();
    // Lệnh SetAuthority của loader, chỉ cần chữ ký của authority hiện tại.
    const takeover = (): Instruction => ({
      programAddress: LOADER_V3,
      accounts: [
        { address: programData, role: AccountRole.WRITABLE },
        { address: original, role: AccountRole.READONLY_SIGNER },
        { address: attacker.address, role: AccountRole.READONLY },
      ],
      data: new Uint8Array([4, 0, 0, 0]),
    });
    // Trước khi có Guard: authority ký một lệnh là đổi được chủ ngay. Chỉ mô phỏng.
    const withoutGuard = await simulate(counted, payer.address, [takeover()]);
    expect(withoutGuard.ok).toBe(true);

    // 2. Dựng người điều hành: ví đơn test, hoặc chính vault Squads của dự án.
    let members: KeyPairSigner[] = [];
    let operator: Address;
    let viaSquads: ((step: string, inner: Instruction[]) => Promise<void>) | null = null;
    let wallet: KeyPairSigner | null = null;
    let squadsInfo: unknown = null;
    if (CASE_MULTISIG) {
      const ms = address(CASE_MULTISIG);
      const account = await raw(ms);
      const info = (await loadMultisig(counted, ms))!;
      const { data } = account;
      const timeLock = data.readUInt32LE(MULTISIG_THRESHOLD_OFFSET + 2);
      members = await Promise.all(info.members.map(() => generateKeyPairSigner()));
      const enc = getAddressEncoder();
      members.sort((a, b) => Buffer.compare(Buffer.from(enc.encode(a.address)), Buffer.from(enc.encode(b.address))));
      const list = MULTISIG_RENT_COLLECTOR_OFFSET + (data[MULTISIG_RENT_COLLECTOR_OFFSET] ? 33 : 1) + 1;
      expect(data.readUInt32LE(list)).toBe(members.length);
      members.forEach((m, i) => data.set([...enc.encode(m.address), 7], list + 4 + i * 33));
      await cheat("surfnet_setAccount", [ms, { data: data.toString("hex"), owner: account.owner, lamports: account.lamports }]);
      const check = await checkSquads(counted, ms, original, members[0]!.address);
      if (!check.ok) throw new Error(check.reason);
      expect(check.multisig.threshold).toBe(info.threshold);
      squadsInfo = { multisig: ms, threshold: info.threshold, members: members.length, timeLock, vaultIndex: check.vaultIndex };
      await Promise.all([airdrop(original), airdrop(members[0]!.address)]);
      operator = original;
      viaSquads = async (step, inner) => {
        const current = (await loadMultisig(counted, ms))!;
        const { transactionIndex, instructions } = await buildSquadsProposal({
          multisig: current, vault: original, vaultIndex: check.vaultIndex, member: members[0]! as never, canVote: true, inner,
        });
        await send(`${step}: tạo đề xuất Squads`, members[0]!, instructions);
        for (const member of members.slice(1, info.threshold)) {
          await send(`${step}: member duyệt`, payer, [
            await squads.instructions.proposalApprove({ multisigPda: ms, transactionIndex, member }),
          ]);
        }
        const { instruction } = await squads.instructions.vaultTransactionExecute({
          rpc: counted as never, multisigPda: ms, transactionIndex, member: members[0]!,
        });
        await send(`${step}: thực thi Squads`, payer, [instruction]);
      };
    } else {
      wallet = await funded();
      operator = wallet.address;
    }

    // 3. Tạo Guard 3 guardian, threshold 2, vá khẩn cấp cần 2 phiếu, time lock 24 giờ; đưa upgrade authority vào.
    // Guardian 3 vắng mặt suốt kịch bản: không ký gì cả.
    const absent = await generateKeyPairSigner();
    const { guard, authority, instruction: init } = await buildInitGuard(payer, 0n, {
      operator, guardians: [g1.address, g2.address, absent.address], threshold: 2,
      operatorDelay: BigInt(DAY), guardianDelay: 0n, fastTrackThreshold: 2,
    });
    await send("Tạo Guard", payer, [init]);
    if (wallet) {
      await cheat("surfnet_setProgramAuthority", [program, wallet.address]);
      await send("Chuyển upgrade authority vào Guard", payer, [await buildAdoptProgram(guard, program, wallet)]);
    } else {
      await viaSquads!("Chuyển upgrade authority vào Guard", [await buildAdoptProgram(guard, program, createNoopSigner(original))]);
    }
    expect((await read()).authority).toBe(authority);
    // Cùng lệnh chiếm quyền như ở bước 1 giờ không còn tác dụng.
    expect((await simulate(counted, payer.address, [takeover()])).ok).toBe(false);

    const propose = async (step: string, index: bigint, action: ActionArgs, signer: KeyPairSigner | null) => {
      const proposal = await findProposalPda(guard, index);
      const by = signer ?? createNoopSigner(original);
      const ix = getProposeInstruction({ guard, proposal, proposer: by, payer: by, action });
      const remaining: AccountMeta[] =
        action.__kind === "UpgradeProgram" ? [{ address: action.buffer as Address, role: AccountRole.READONLY }] : [];
      const full = withRemainingAccounts(ix, remaining) as Instruction;
      if (signer) await send(step, signer, [full]);
      else await viaSquads!(step, [full]);
    };
    const execute = async (index: bigint, action: ActionArgs) =>
      withRemainingAccounts(
        getExecuteInstruction({ guard, proposal: await findProposalPda(guard, index), authority }),
        await executeRemainingAccounts(action),
      ) as Instruction;
    const clock = async () =>
      Number((await raw(address("SysvarC1ock11111111111111111111111111111111"))).data.readBigInt64LE(32));
    const wait24h = async () => cheat("surfnet_timeTravel", [{ absoluteTimestamp: ((await clock()) + DAY + 120) * 1000 }]);

    // 4. Nâng cấp hợp lệ, phải chờ đủ 24 giờ. Buffer mặc định chứa đúng bytecode thật. Program build từ lâu dùng phiên bản
    // SBPF mà loader không nhận deploy lại nữa, nên CASE_UPGRADE_SO cho phép dùng một file .so khác làm bản mới.
    const next = CASE_UPGRADE_SO ? readFileSync(CASE_UPGRADE_SO) : before.elf;
    const header = Buffer.alloc(BUFFER_HEADER);
    header.writeUInt32LE(1, 0);
    header[4] = 1;
    header.set(getAddressEncoder().encode(authority), 5);
    const size = BUFFER_HEADER + next.length;
    const newUpgrade = async (): Promise<ActionArgs> => {
      const buffer = (await generateKeyPairSigner()).address;
      await cheat("surfnet_setAccount", [buffer, {
        data: Buffer.concat([header, next]).toString("hex"), owner: LOADER_V3,
        lamports: Number(await rpc.getMinimumBalanceForRentExemption(BigInt(size)).send()),
      }]);
      expect((await raw(buffer)).data.length).toBe(size);
      return { __kind: "UpgradeProgram", program, buffer, spill: payer.address };
    };
    const upgrade = await newUpgrade();
    await propose("Operator đề xuất nâng cấp", 0n, upgrade, wallet);
    expect(await simulate(counted, payer.address, [await execute(0n, upgrade)])).toMatchObject({ ok: false, code: 6007 });
    await wait24h();
    await send("Thực thi nâng cấp sau 24 giờ", payer, [await execute(0n, upgrade)]);
    const upgraded = await read();
    expect(upgraded.slot).toBeGreaterThan(before.slot);
    expect(sha(upgraded.elf.subarray(0, next.length))).toBe(sha(next));
    expect(upgraded.authority).toBe(authority);

    // 4b. Vá khẩn cấp bằng đường nhanh: 2/3 guardian là đủ để không chờ 24 giờ, 1/3 thì vẫn phải chờ.
    const hotfix = await newUpgrade();
    const urgent = await findProposalPda(guard, 1n);
    await propose("Operator đề xuất vá khẩn cấp", 1n, hotfix, wallet);
    await send("Guardian 1 duyệt vá khẩn cấp", g1, [buildApprove(guard, urgent, g1)]);
    expect(await simulate(counted, payer.address, [await execute(1n, hotfix)])).toMatchObject({ ok: false, code: 6007 });
    await send("Guardian 2 duyệt vá khẩn cấp", g2, [buildApprove(guard, urgent, g2)]);
    await send("Thực thi vá khẩn cấp (đường nhanh)", payer, [await execute(1n, hotfix)]);
    const patched = getProposalDecoder().decode((await raw(urgent)).data);
    expect(patched.fastTrack).toBe(true);
    expect(patched.executedAt).toBeLessThan(patched.eta);
    expect(patched.eta - patched.executedAt).toBeGreaterThan(BigInt(DAY - 600)); // gần như chưa chờ gì
    expect((await read()).slot).toBeGreaterThan(upgraded.slot);
    expect((await read()).authority).toBe(authority);

    // 5. Khoá operator bị lộ (với Squads: đủ ngưỡng member bị lộ), guardian lockdown.
    const steal: ActionArgs = { __kind: "SetProgramAuthority", program, newAuthority: attacker.address };
    await propose("Kẻ tấn công đề xuất chiếm quyền", 2n, steal, wallet);
    expect(await simulate(counted, payer.address, [await execute(2n, steal)])).toMatchObject({ ok: false, code: 6007 });
    await wait24h();
    // Không ai phản ứng trong 24 giờ thì kẻ tấn công thắng: time lock chỉ cho thời gian, lockdown mới là thứ chặn.
    expect((await simulate(counted, payer.address, [await execute(2n, steal)])).ok).toBe(true);
    await send("Guardian 1 lockdown", g1, [buildLockdown(guard, g1)]);
    expect((await loadGuard(counted, guard))!.mode).toBe(MODE_LOCKDOWN);
    expect(await simulate(counted, payer.address, [await execute(2n, steal)])).toMatchObject({ ok: false, code: 6006 });

    // 6. Hai guardian mở khoá với operator mới; đề xuất của kẻ tấn công vẫn vô hiệu.
    const unlock = await findProposalPda(guard, 3n);
    await send("Guardian 1 đề xuất Unlock", g1, [await buildUnlockProposal(guard, 3n, g1, g1, fresh.address)]);
    await send("Guardian 2 duyệt", g2, [buildApprove(guard, unlock, g2)]);
    await send("Thực thi Unlock", payer, [await buildUnlockExecute(guard, unlock)]);
    const recovered = (await loadGuard(counted, guard))!;
    expect(recovered).toMatchObject({ mode: MODE_NORMAL, operator: fresh.address });
    expect(await simulate(counted, payer.address, [await execute(2n, steal)])).toMatchObject({ ok: false, code: 6006 });
    expect((await read()).authority).toBe(authority);

    // 7. Rút khỏi Guard được: operator mới trả quyền về authority ban đầu sau 24 giờ.
    const giveBack: ActionArgs = { __kind: "SetProgramAuthority", program, newAuthority: original };
    await propose("Operator mới đề xuất trả quyền", 4n, giveBack, fresh);
    await wait24h();
    await send("Thực thi trả quyền", payer, [await execute(4n, giveBack)]);
    expect((await read()).authority).toBe(original);

    const report = {
      program, original, elfBytes: before.elf.length, deploySlot: String(before.slot), squads: squadsInfo,
      upgradeBytecode: CASE_UPGRADE_SO ? "file .so thay thế" : "bytecode thật của program",
      rent: { guard: (await raw(guard)).lamports, proposal: (await raw(unlock)).lamports }, steps,
    };
    if (CASE_REPORT) writeFileSync(CASE_REPORT, JSON.stringify(report, null, 2));
  }, 280_000);
});
