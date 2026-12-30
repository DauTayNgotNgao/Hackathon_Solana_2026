"use client";

import { generateKeyPairSigner, type Address, type Instruction, type KeyPairSigner, type TransactionSendingSigner } from "@solana/kit";
import { AUTHORITY_GUARD_PROGRAM_ADDRESS, findProposalPda } from "@quantum-exposure/authority-guard-client";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ATTACKER,
  DEMO_GUARDIAN,
  DRILL_NEW_OPERATOR,
  DRILL_OPERATOR_DELAY,
  GUARD_ERRORS,
  buildAttackExecute,
  buildAttackProposal,
  buildDrillSetup,
  buildGuardianLockdown,
  buildGuardianUnlock,
  buildDemoVectorInitialize,
  checkReadiness,
  readDemoNonce,
  simulate,
  type DrillReadiness,
  type Simulation,
} from "@/lib/drill";
import { TokenAuthority, nextGuardId } from "@/lib/guard";
import { explorerUrl, loadGuard, verifyProtected, type Verification } from "@/lib/protect";
import { buildUnlockExecute, isRecovered } from "@/lib/recover";
import { ACTION_RPC_URL, CreditMeter, DEFAULT_BUDGET, createCountedRpc } from "@/lib/rpc";
import { sendWithTemporaryPayer, sendWithWallet, waitForConfirmation, type TxVersion } from "@/lib/send";
import { WithSigner, useWalletAccount, useWalletSupportsV1 } from "../wallet";

type World = { guard: Address; authority: Address; mint: Address; guardianPayer: KeyPairSigner };

const READINESS_LABELS: Array<[keyof DrillReadiness, string]> = [
  ["guardProgram", "Program Authority Guard (bản build devnet)"],
  ["vectorProgram", "Program Vector"],
  ["falconVerifier", "Verifier Falcon-512"],
  ["demoGuardian", "Tài khoản Vector của khoá demo"],
];

function short(address: string) {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

export default function DrillPage() {
  const account = useWalletAccount();
  const canSendV1 = useWalletSupportsV1();
  const meter = useMemo(() => new CreditMeter({ name: "action", budget: DEFAULT_BUDGET }), []);
  const rpc = useMemo(() => createCountedRpc(ACTION_RPC_URL, meter), [meter]);

  const [readiness, setReadiness] = useState<DrillReadiness | null>(null);
  const [world, setWorld] = useState<World | null>(null);
  const [eta, setEta] = useState<number | null>(null);
  const [locked, setLocked] = useState(false);
  const [attack, setAttack] = useState<Simulation | null>(null);
  const [verification, setVerification] = useState<Verification | null>(null);
  const [unlockIndex, setUnlockIndex] = useState<bigint | null>(null);
  const [recovered, setRecovered] = useState(false);
  const [oldKey, setOldKey] = useState<{ propose: Simulation; execute: Simulation } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshReadiness = useCallback(async () => {
    try {
      setReadiness(await checkReadiness(rpc, AUTHORITY_GUARD_PROGRAM_ADDRESS));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [rpc]);

  useEffect(() => {
    void refreshReadiness();
  }, [refreshReadiness]);

  useEffect(() => {
    if (eta === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [eta]);

  const ready = readiness !== null && Object.values(readiness).every(Boolean);
  const remaining = eta === null ? null : Math.max(0, Math.ceil((eta - now) / 1_000));

  async function run(label: string, action: () => Promise<void>) {
    setError(null);
    setBusy(true);
    setStatus(label);
    try {
      await action();
      setStatus(null);
    } catch (e) {
      setStatus(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function sendAndConfirm(signer: TransactionSendingSigner, instructions: Instruction[], version: TxVersion = 0) {
    setStatus("Mời ký trong ví…");
    const signature = await sendWithWallet(rpc, signer, instructions, version);
    await confirm(signature);
  }

  async function confirm(signature: Awaited<ReturnType<typeof sendWithWallet>>) {
    setStatus("Đang chờ xác nhận…");
    const result = await waitForConfirmation(rpc, signature);
    if (result !== "confirmed") throw new Error(result === "failed" ? "Giao dịch thất bại." : "Hết thời gian chờ xác nhận.");
  }

  // Tạo tài khoản Vector của khoá demo: lệnh Initialize khoảng 1.297 byte, chỉ vừa giao dịch v1. Ví chỉ trả phí.
  const createDemoAccount = (signer: TransactionSendingSigner) =>
    run("Đang tạo tài khoản Vector demo…", async () => {
      await sendAndConfirm(signer, buildDemoVectorInitialize(signer.address), 1);
      await refreshReadiness();
    });

  const setup = (signer: TransactionSendingSigner) =>
    run("Đang chuẩn bị…", async () => {
      const guardId = await nextGuardId(rpc, signer.address);
      // Khoá tạm chỉ nằm trong bộ nhớ trang và không xuất ra được; tải lại trang là mất.
      const guardianPayer = await generateKeyPairSigner();
      const built = await buildDrillSetup(signer, guardId, guardianPayer.address);
      await sendAndConfirm(signer, built.instructions);
      setWorld({ guard: built.guard, authority: built.authority, mint: built.mint, guardianPayer });
      setEta(null);
      setLocked(false);
      setAttack(null);
      setVerification(null);
      setUnlockIndex(null);
      setRecovered(false);
      setOldKey(null);
    });

  const propose = (signer: TransactionSendingSigner, w: World) =>
    run("Kẻ tấn công đang đề xuất…", async () => {
      const { instruction } = await buildAttackProposal(w.guard, 0n, signer, w.mint);
      await sendAndConfirm(signer, [instruction]);
      setEta(Date.now() + Number(DRILL_OPERATOR_DELAY) * 1_000 + 2_000);
    });

  const lockdown = (w: World) =>
    run("Guardian đang ký Falcon…", async () => {
      const { nonce, validUntil } = await readDemoNonce(rpc);
      const instructions = await buildGuardianLockdown(w.guard, nonce, w.guardianPayer.address, validUntil);
      await confirm(await sendWithTemporaryPayer(rpc, w.guardianPayer, instructions));
      setLocked(true);
    });

  const tryExecute = (w: World, payer: Address) =>
    run("Đang mô phỏng lệnh thực thi của kẻ tấn công…", async () => {
      setAttack(await simulate(rpc, payer, [await buildAttackExecute(w.guard, 0n, w.mint)]));
    });

  const readBack = (w: World) =>
    run("Đang đọc lại chain…", async () => {
      setVerification(
        await verifyProtected(
          rpc,
          { kind: "mint", address: w.mint, tokenProgram: TOKEN_PROGRAM_ADDRESS, authorityType: TokenAuthority.MintTokens },
          w.authority,
        ),
      );
    });

  const proposeUnlock = (w: World) =>
    run("Guardian đang ký Falcon…", async () => {
      const guard = await loadGuard(rpc, w.guard);
      if (!guard) throw new Error("Không đọc được Guard.");
      const { nonce, validUntil } = await readDemoNonce(rpc);
      const index = guard.proposalCount;
      const payer = w.guardianPayer;
      const instructions = await buildGuardianUnlock(w.guard, index, DRILL_NEW_OPERATOR, nonce, payer.address, validUntil);
      await confirm(await sendWithTemporaryPayer(rpc, payer, instructions));
      setUnlockIndex(index);
    });

  const executeUnlock = (signer: TransactionSendingSigner, w: World, index: bigint) =>
    run("Đang mở khoá…", async () => {
      await sendAndConfirm(signer, [await buildUnlockExecute(w.guard, await findProposalPda(w.guard, index))]);
      const guard = await loadGuard(rpc, w.guard);
      if (!guard || !isRecovered(guard, DRILL_NEW_OPERATOR)) throw new Error("Guard chưa về Normal với operator mới.");
      setRecovered(true);
    });

  // Khoá operator cũ thử lại cả hai đường: đề xuất mới, và thực thi đề xuất cũ. Chỉ mô phỏng.
  const tryOldKey = (signer: TransactionSendingSigner, w: World, index: bigint) =>
    run("Đang mô phỏng khoá operator cũ…", async () => {
      const { instruction } = await buildAttackProposal(w.guard, index + 1n, signer, w.mint);
      setOldKey({
        propose: await simulate(rpc, signer.address, [instruction]),
        execute: await simulate(rpc, signer.address, [await buildAttackExecute(w.guard, 0n, w.mint)]),
      });
    });

  return (
    <>
      <h1>Diễn tập lockdown và phục hồi</h1>
      <p className="lede">
        Dựng lại một vụ tấn công giả trên devnet: khoá operator bị lộ, kẻ tấn công đề xuất chiếm quyền, guardian dùng khoá
        Falcon-512 bật lockdown, lệnh của kẻ tấn công bị từ chối, rồi Guard mở khoá với một operator mới.
      </p>
      <div className="notice notice-warn">
        Trang này dùng một khoá Falcon <strong>DEMO CÔNG KHAI</strong>: ai cũng ký được bằng khoá này. Nó chỉ dùng để diễn tập
        trên devnet và không bao giờ được làm guardian của Guard thật. Ví của cậu chỉ đóng vai operator và trả phí.
      </div>

      <section className="card">
        <h2>Devnet đã sẵn sàng chưa</h2>
        {readiness === null ? (
          <p className="meta">Đang kiểm tra…</p>
        ) : (
          <ul>
            {READINESS_LABELS.map(([key, label]) => (
              <li key={key}>
                {readiness[key] ? "✓" : "✗"} {label}
              </li>
            ))}
          </ul>
        )}
        {readiness && !ready && (
          <p className="meta">
            Chưa đủ để diễn tập. Cần program Guard, Vector 2.0 và verifier Falcon trên devnet, và tài khoản Vector của khoá
            demo ({short(DEMO_GUARDIAN)}), tạo một lần bằng giao dịch v1.
          </p>
        )}
        {readiness && readiness.vectorProgram && readiness.falconVerifier && !readiness.demoGuardian && account && (
          <WithSigner account={account}>
            {(signer) =>
              canSendV1 ? (
                <div className="actions">
                  <button type="button" disabled={busy} onClick={() => createDemoAccount(signer)}>
                    Tạo tài khoản Vector demo (giao dịch v1, ví trả phí)
                  </button>
                </div>
              ) : (
                <p className="meta">
                  Ví này chưa ký được giao dịch v1, nên chưa tạo được tài khoản Vector demo. Dùng ví hỗ trợ v1, hoặc nhờ người
                  khác tạo một lần (ai trả phí cũng được).
                </p>
              )
            }
          </WithSigner>
        )}
        <div className="actions">
          <button type="button" disabled={busy} onClick={refreshReadiness}>
            Kiểm tra lại
          </button>
        </div>
      </section>

      {!account && <div className="notice notice-warn">Kết nối ví devnet để bắt đầu.</div>}

      {account && (
        <WithSigner account={account}>
          {(signer) => (
            <>
              <section className="card">
                <h2>1. Chuẩn bị</h2>
                <p className="meta">
                  Tạo một mint mới (ví của cậu là mint authority), tạo Guard với guardian là khoá Falcon demo và time lock{" "}
                  {DRILL_OPERATOR_DELAY.toString()} giây, chuyển mint authority vào Guard, và nạp
                  0,005 SOL devnet cho một ví tạm để guardian trả phí.
                </p>
                <button type="button" disabled={busy || !ready} onClick={() => setup(signer)}>
                  Chuẩn bị
                </button>
                {world && (
                  <p className="meta">
                    Guard{" "}
                    <a href={explorerUrl(world.guard)} target="_blank" rel="noreferrer">
                      {short(world.guard)}
                    </a>{" "}
                    · Mint{" "}
                    <a href={explorerUrl(world.mint)} target="_blank" rel="noreferrer">
                      {short(world.mint)}
                    </a>
                  </p>
                )}
              </section>

              <section className="card">
                <h2>2. Kẻ tấn công đề xuất</h2>
                <p className="meta">
                  Coi như khoá Ed25519 của operator đã bị phá. Kẻ tấn công dùng nó đề xuất chuyển mint authority về ví{" "}
                  {short(ATTACKER)}.
                </p>
                <button type="button" disabled={busy || !world || eta !== null} onClick={() => world && propose(signer, world)}>
                  Gửi đề xuất của kẻ tấn công
                </button>
                {remaining !== null && (
                  <p className="meta">{remaining > 0 ? `Time lock còn ${remaining} giây.` : "Đã hết time lock."}</p>
                )}
              </section>

              <section className="card">
                <h2>3. Guardian Falcon bật lockdown</h2>
                <p className="meta">
                  Trang ký Falcon-512 bằng khoá demo ngay trong trình duyệt, rồi gửi qua Vector (Verify → Advance →
                  Passthrough) bằng ví tạm. Bước này không cần ký trong ví của cậu.
                </p>
                <button type="button" disabled={busy || eta === null || locked} onClick={() => world && lockdown(world)}>
                  Bật lockdown
                </button>
                {locked && <p className="meta">Guard đang ở chế độ lockdown.</p>}
              </section>

              <section className="card">
                <h2>4. Kẻ tấn công thử thực thi</h2>
                <p className="meta">Chỉ mô phỏng, không cần ký. Phải đợi hết time lock.</p>
                <button
                  type="button"
                  disabled={busy || !locked || (remaining ?? 1) > 0}
                  onClick={() => world && tryExecute(world, signer.address)}
                >
                  Thử thực thi
                </button>
                {attack && !attack.ok && (
                  <div className="notice ok">
                    Bị từ chối
                    {attack.code !== null && `: ${GUARD_ERRORS[attack.code] ?? `mã lỗi ${attack.code}`}`}.
                  </div>
                )}
                {attack?.ok && <div className="notice notice-error">Mô phỏng thành công: lockdown KHÔNG chặn được. Hãy báo đội.</div>}
              </section>

              <section className="card">
                <h2>5. Đọc lại chain</h2>
                <button type="button" disabled={busy || !attack} onClick={() => world && readBack(world)}>
                  Đọc lại mint authority
                </button>
                {verification?.status === "protected" && (
                  <div className="notice ok">Mint authority vẫn nằm trong Guard ({short(verification.authorityPda)}). Diễn tập thành công.</div>
                )}
                {verification?.status === "not_protected" && (
                  <div className="notice notice-error">
                    Mint authority giờ là {verification.holder ?? "không ai"}: quyền đã rời Guard.
                  </div>
                )}
              </section>

              <section className="card">
                <h2>6. Phục hồi với operator mới</h2>
                <p className="meta">
                  Guardian Falcon đề xuất Unlock kèm operator mới; program từ chối nếu vẫn dùng khoá cũ. Ở đây operator mới là một
                  địa chỉ mẫu ({short(DRILL_NEW_OPERATOR)}), không ai giữ khoá. Với Guard thật, đó là một khoá vừa tạo.
                  Chỉ bước Thực thi cần ký trong ví của cậu.
                </p>
                <div className="actions">
                  <button
                    type="button"
                    disabled={busy || verification?.status !== "protected" || unlockIndex !== null}
                    onClick={() => world && proposeUnlock(world)}
                  >
                    Đề xuất Unlock
                  </button>
                  <button
                    type="button"
                    disabled={busy || unlockIndex === null || recovered}
                    onClick={() => world && unlockIndex !== null && executeUnlock(signer, world, unlockIndex)}
                  >
                    Thực thi Unlock
                  </button>
                </div>
                {recovered && <p className="meta">Guard đã về trạng thái bình thường với operator mới.</p>}
              </section>

              <section className="card">
                <h2>7. Khoá cũ thử lại</h2>
                <p className="meta">Khoá operator đã lộ thử đề xuất lần nữa, và thử thực thi đề xuất cũ. Chỉ mô phỏng.</p>
                <button
                  type="button"
                  disabled={busy || !recovered}
                  onClick={() => world && unlockIndex !== null && tryOldKey(signer, world, unlockIndex)}
                >
                  Thử bằng khoá cũ
                </button>
                {oldKey &&
                  (oldKey.propose.ok || oldKey.execute.ok ? (
                    <div className="notice notice-error">Khoá cũ vẫn dùng được. Hãy báo đội.</div>
                  ) : oldKey.propose.code === 6000 && oldKey.execute.code === 6006 ? (
                    <div className="notice ok">
                      Phục hồi thành công. Đề xuất mới: {GUARD_ERRORS[6000]}. Đề xuất cũ: {GUARD_ERRORS[6006]}.
                    </div>
                  ) : (
                    <div className="notice notice-warn">
                      Khoá cũ bị từ chối, nhưng vì lý do khác dự kiến (mã {oldKey.propose.code ?? "?"} và {oldKey.execute.code ?? "?"}).
                    </div>
                  ))}
              </section>
            </>
          )}
        </WithSigner>
      )}

      {status && <p className="meta">{status}</p>}
      {error && <div className="notice notice-error">{error}</div>}
    </>
  );
}
