"use client";

import type { Address, Instruction, TransactionSendingSigner } from "@solana/kit";
import { AUTHORITY_GUARD_PROGRAM_ADDRESS } from "@quantum-exposure/authority-guard-client";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ATTACKER,
  DEMO_GUARDIAN,
  DRILL_OPERATOR_DELAY,
  GUARD_ERRORS,
  buildAttackExecute,
  buildAttackProposal,
  buildDrillSetup,
  buildGuardianLockdown,
  buildDemoVectorInitialize,
  checkReadiness,
  readDemoNonce,
  simulate,
  type DrillReadiness,
  type Simulation,
} from "@/lib/drill";
import { TokenAuthority, nextGuardId } from "@/lib/guard";
import { explorerUrl, verifyProtected, type Verification } from "@/lib/protect";
import { ACTION_RPC_URL, CreditMeter, DEFAULT_BUDGET, createCountedRpc } from "@/lib/rpc";
import { sendWithWallet, waitForConfirmation, type TxVersion } from "@/lib/send";
import { WithSigner, useWalletAccount, useWalletSupportsV1 } from "../wallet";

type World = { guard: Address; authority: Address; mint: Address };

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
      const built = await buildDrillSetup(signer, guardId);
      await sendAndConfirm(signer, built.instructions);
      setWorld({ guard: built.guard, authority: built.authority, mint: built.mint });
      setEta(null);
      setLocked(false);
      setAttack(null);
      setVerification(null);
    });

  const propose = (signer: TransactionSendingSigner, w: World) =>
    run("Kẻ tấn công đang đề xuất…", async () => {
      const { instruction } = await buildAttackProposal(w.guard, 0n, signer, w.mint);
      await sendAndConfirm(signer, [instruction]);
      setEta(Date.now() + Number(DRILL_OPERATOR_DELAY) * 1_000 + 2_000);
    });

  const lockdown = (signer: TransactionSendingSigner, w: World) =>
    run("Guardian đang ký Falcon…", async () => {
      const { nonce, validUntil } = await readDemoNonce(rpc);
      const instructions = await buildGuardianLockdown(w.guard, nonce, signer.address, validUntil);
      await sendAndConfirm(signer, instructions);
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

  return (
    <>
      <h1>Diễn tập lockdown</h1>
      <p className="lede">
        Dựng lại một vụ tấn công giả trên devnet: khoá operator bị lộ, kẻ tấn công đề xuất chiếm quyền, guardian dùng khoá
        Falcon-512 bật lockdown, và lệnh của kẻ tấn công bị từ chối.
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
                  {DRILL_OPERATOR_DELAY.toString()} giây, rồi chuyển mint authority vào Guard.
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
                  Passthrough). Ví của cậu chỉ trả phí.
                </p>
                <button type="button" disabled={busy || eta === null || locked} onClick={() => world && lockdown(signer, world)}>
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
            </>
          )}
        </WithSigner>
      )}

      {status && <p className="meta">{status}</p>}
      {error && <div className="notice notice-error">{error}</div>}
    </>
  );
}
