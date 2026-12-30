"use client";

import { generateKeyPairSigner, type Address, type Instruction, type KeyPairSigner, type TransactionSendingSigner } from "@solana/kit";
import { AUTHORITY_GUARD_PROGRAM_ADDRESS, findProposalPda } from "@quantum-exposure/authority-guard-client";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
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
import { explorerTxUrl, explorerUrl, loadGuard, verifyProtected, type Verification } from "@/lib/protect";
import { buildUnlockExecute, isRecovered } from "@/lib/recover";
import { ACTION_RPC_URL, CreditMeter, DEFAULT_BUDGET, createCountedRpc } from "@/lib/rpc";
import { sendWithTemporaryPayer, sendWithWallet, waitForConfirmation, type TxVersion } from "@/lib/send";
import { WithSigner, useWalletAccount, useWalletSupportsV1 } from "../wallet";

type World = { guard: Address; authority: Address; mint: Address; guardianPayer: KeyPairSigner };
type LogEntry = { at: number; who: "Operator" | "Kẻ tấn công" | "Guardian" | "Bất kỳ ai"; text: string; signature?: string };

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
  const [log, setLog] = useState<LogEntry[]>([]);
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

  const note = (who: LogEntry["who"], text: string, signature?: string) =>
    setLog((entries) => [{ at: Date.now(), who, text, signature }, ...entries]);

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
    return signature;
  }

  async function confirm(signature: Awaited<ReturnType<typeof sendWithWallet>>) {
    setStatus("Đang chờ xác nhận…");
    const result = await waitForConfirmation(rpc, signature);
    if (result !== "confirmed") throw new Error(result === "failed" ? "Giao dịch thất bại." : "Hết thời gian chờ xác nhận.");
    return signature;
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
      const signature = await sendAndConfirm(signer, built.instructions);
      setLog([]);
      note("Operator", "Tạo mint, tạo Guard, chuyển mint authority vào Guard", signature);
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
      const signature = await sendAndConfirm(signer, [instruction]);
      note("Kẻ tấn công", "Dùng khoá operator đã lộ, đề xuất lấy mint authority", signature);
      setNow(Date.now());
      setEta(Date.now() + Number(DRILL_OPERATOR_DELAY) * 1_000 + 2_000);
    });

  const lockdown = (w: World) =>
    run("Guardian đang ký Falcon…", async () => {
      const { nonce, validUntil } = await readDemoNonce(rpc);
      const instructions = await buildGuardianLockdown(w.guard, nonce, w.guardianPayer.address, validUntil);
      const signature = await confirm(await sendWithTemporaryPayer(rpc, w.guardianPayer, instructions));
      note("Guardian", "Ký Falcon-512, bật lockdown", signature);
      setLocked(true);
    });

  const tryExecute = (w: World, payer: Address) =>
    run("Đang mô phỏng lệnh thực thi của kẻ tấn công…", async () => {
      const result = await simulate(rpc, payer, [await buildAttackExecute(w.guard, 0n, w.mint)]);
      setAttack(result);
      note("Kẻ tấn công", result.ok ? "Thử thực thi đề xuất: qua được (mô phỏng)" : "Thử thực thi đề xuất: program từ chối (mô phỏng)");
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
      const signature = await confirm(await sendWithTemporaryPayer(rpc, payer, instructions));
      note("Guardian", "Ký Falcon-512, đề xuất Unlock với operator mới", signature);
      setUnlockIndex(index);
    });

  const executeUnlock = (signer: TransactionSendingSigner, w: World, index: bigint) =>
    run("Đang mở khoá…", async () => {
      const signature = await sendAndConfirm(signer, [await buildUnlockExecute(w.guard, await findProposalPda(w.guard, index))]);
      note("Bất kỳ ai", "Thực thi Unlock, operator mới nhận việc", signature);
      const guard = await loadGuard(rpc, w.guard);
      if (!guard || !isRecovered(guard, DRILL_NEW_OPERATOR)) throw new Error("Guard chưa về Normal với operator mới.");
      setRecovered(true);
    });

  // Khoá operator cũ thử lại cả hai đường: đề xuất mới, và thực thi đề xuất cũ. Chỉ mô phỏng.
  const tryOldKey = (signer: TransactionSendingSigner, w: World, index: bigint) =>
    run("Đang mô phỏng khoá operator cũ…", async () => {
      const { instruction } = await buildAttackProposal(w.guard, index + 1n, signer, w.mint);
      const propose = await simulate(rpc, signer.address, [instruction]);
      const execute = await simulate(rpc, signer.address, [await buildAttackExecute(w.guard, 0n, w.mint)]);
      setOldKey({ propose, execute });
      note("Kẻ tấn công", propose.ok || execute.ok ? "Thử lại bằng khoá cũ: vẫn qua được (mô phỏng)" : "Thử lại bằng khoá cũ: cả hai lần bị từ chối (mô phỏng)");
    });

  const safe = verification?.status === "protected";
  const step = !world ? 0 : eta === null ? 1 : !locked ? 2 : !attack ? 3 : !safe ? 4 : unlockIndex === null ? 5 : !recovered ? 6 : !oldKey ? 7 : 8;
  // Mã lỗi của hai lần thử bằng khoá cũ; null nếu chưa thử hoặc có lần qua được.
  const oldKeyCodes = oldKey && !oldKey.propose.ok && !oldKey.execute.ok ? [oldKey.propose.code, oldKey.execute.code] : null;
  const failed = attack?.ok || verification?.status === "not_protected" || (oldKey !== null && !oldKeyCodes);
  const clock = remaining === null ? null : `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;

  const scenes: Array<{ tone: "calm" | "danger" | "locked" | "safe"; title: string; body: ReactNode }> = [
    {
      tone: "calm",
      title: "Một khoá, toàn bộ quyền",
      body: "Tạo một mint thử rồi đưa mint authority của nó vào Guard. Từ đó mọi thay đổi phải chờ time lock, và guardian có thể chặn.",
    },
    {
      tone: "calm",
      title: "Guard đang giữ quyền",
      body: `Giờ coi như khoá Ed25519 của operator đã bị phá. Kẻ tấn công dùng nó đề xuất chuyển mint authority về ví ${short(ATTACKER)}.`,
    },
    {
      tone: "danger",
      title: "Đang bị tấn công",
      body: "Hết giờ này, kẻ tấn công lấy được quyền. Guardian phải chặn trước đó, bằng chữ ký Falcon-512, loại được thiết kế để chống máy tính lượng tử.",
    },
    { tone: "locked", title: "Lockdown", body: "Guard đang ở chế độ lockdown. Đợi hết time lock để xem kẻ tấn công có lấy được quyền không." },
    { tone: "locked", title: "Kẻ tấn công thất bại", body: "Đọc lại chain để chắc quyền chưa đổi chủ." },
    {
      tone: "locked",
      title: "Quyền vẫn nằm trong Guard",
      body: `Giờ thay khoá đã lộ. Guardian đề xuất mở khoá kèm operator mới (${short(DRILL_NEW_OPERATOR)}, địa chỉ mẫu).`,
    },
    { tone: "locked", title: "Sẵn sàng mở khoá", body: "Đề xuất đã đủ phiếu guardian. Ai cũng gửi được lệnh thực thi." },
    { tone: "safe", title: "Đã có operator mới", body: "Guard đã về trạng thái bình thường với operator mới." },
    { tone: "safe", title: "Khoá bị lộ giờ vô dụng", body: "Quyền chưa rời Guard lúc nào, và dự án có khoá mới để làm việc tiếp." },
  ];
  const scene = failed
    ? { tone: "danger" as const, title: "Không chặn được", body: "Kết quả khác dự kiến. Dừng diễn tập và kiểm tra lại." }
    : scenes[step];

  function action(signer: TransactionSendingSigner) {
    if (!world || step === 8) return { label: world ? "Chạy lại từ đầu" : "Chuẩn bị", wallet: true, off: !ready, go: () => setup(signer) };
    switch (step) {
      case 1: return { label: "Gửi đề xuất của kẻ tấn công", wallet: true, off: false, go: () => propose(signer, world) };
      case 2: return { label: "Bật lockdown", wallet: false, off: false, go: () => lockdown(world) };
      case 3: return { label: "Thử thực thi", wallet: false, off: (remaining ?? 1) > 0, go: () => tryExecute(world, signer.address) };
      case 4: return { label: "Đọc lại mint authority", wallet: false, off: false, go: () => readBack(world) };
      case 5: return { label: "Đề xuất Unlock", wallet: false, off: false, go: () => proposeUnlock(world) };
      case 6: return { label: "Thực thi Unlock", wallet: true, off: false, go: () => unlockIndex !== null && executeUnlock(signer, world, unlockIndex) };
      default: return { label: "Thử bằng khoá cũ", wallet: false, off: false, go: () => unlockIndex !== null && tryOldKey(signer, world, unlockIndex) };
    }
  }

  return (
    <div className="drill">
      <h1>Diễn tập: khoá operator bị lộ</h1>

      <section className={`stage stage-${scene.tone}`}>
        <div className="stage-main" aria-live="polite">
          <ol className="progress" aria-label={`Bước ${Math.min(step + 1, 8)} trên 8`}>
            {Array.from({ length: 8 }, (_, i) => (
              <li key={i} className={i < step ? "done" : i === step ? "now" : undefined} />
            ))}
          </ol>
          <h2>{scene.title}</h2>
          <p className="stage-body">{scene.body}</p>

          {attack && !attack.ok && step === 4 && (
            <p className="verdict">
              Bị từ chối{attack.code !== null && `: ${GUARD_ERRORS[attack.code] ?? `mã lỗi ${attack.code}`}`}.
            </p>
          )}
          {safe && step === 5 && <p className="verdict">Diễn tập thành công: mint authority vẫn là {short(verification.authorityPda)}.</p>}
          {oldKeyCodes && (
            <p className="verdict">
              {oldKeyCodes[0] === 6000 && oldKeyCodes[1] === 6006
                ? `Phục hồi thành công. Đề xuất mới: ${GUARD_ERRORS[6000]}. Đề xuất cũ: ${GUARD_ERRORS[6006]}.`
                : `Khoá cũ bị từ chối, nhưng vì lý do khác dự kiến (mã ${oldKeyCodes[0] ?? "?"} và ${oldKeyCodes[1] ?? "?"}).`}
            </p>
          )}

          {account ? (
            <WithSigner account={account}>
              {(signer) => {
                const next = action(signer);
                return (
                  <div className="stage-action">
                    <button type="button" className="big" disabled={busy || next.off} onClick={next.go}>
                      {next.label}
                    </button>
                    <span>{status ?? (step === 3 && next.off ? "Đợi hết time lock" : next.wallet ? "Ký trong ví của bạn" : "Không cần ký trong ví")}</span>
                  </div>
                );
              }}
            </WithSigner>
          ) : (
            <p className="stage-hint">Kết nối ví devnet ở đầu trang để bắt đầu.</p>
          )}
          {error && <p className="stage-error" role="alert">{error}</p>}
        </div>

        {clock !== null && (step === 2 || step === 3) && (
          <div className="clock">
            <span className="clock-time" aria-hidden="true">{clock}</span>
            <span>{remaining! > 0 ? `Time lock còn ${remaining} giây.` : "Đã hết time lock."}</span>
          </div>
        )}
      </section>

      <dl className="facts">
        <div>
          <dt>Khoá operator</dt>
          <dd className={step >= 7 ? "good" : step >= 2 ? "bad" : undefined}>{step >= 7 ? "Đã thay khoá mới" : step >= 2 ? "Đã lộ" : step === 1 ? "Ví của bạn" : "Chưa có"}</dd>
        </div>
        <div>
          <dt>Guard</dt>
          <dd className={step >= 3 && step < 7 ? "lock" : undefined}>{step === 0 ? "Chưa tạo" : step >= 3 && step < 7 ? "Đang khoá" : "Bình thường"}</dd>
        </div>
        <div>
          <dt>Mint authority</dt>
          <dd className={verification?.status === "not_protected" ? "bad" : world ? "good" : undefined}>
            {verification?.status === "not_protected" ? (verification.holder ?? "Không ai") : world ? "Trong Guard" : "Chưa có"}
          </dd>
        </div>
      </dl>

      {world && (
        <section className="log">
          <h2>Nhật ký trên devnet</h2>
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
          <ul>
            {log.map((entry) => (
              <li key={`${entry.at}-${entry.text}`}>
                <time>{new Date(entry.at).toLocaleTimeString("vi-VN")}</time>
                <strong className={entry.who === "Kẻ tấn công" ? "bad" : undefined}>{entry.who}</strong>
                <span>{entry.text}</span>
                {entry.signature && (
                  <a href={explorerTxUrl(entry.signature)} target="_blank" rel="noreferrer">
                    Xem giao dịch
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <footer className="readiness">
        {readiness === null ? (
          <p>Đang kiểm tra devnet…</p>
        ) : (
          <ul>
            {READINESS_LABELS.map(([key, label]) => (
              <li key={key} className={readiness[key] ? undefined : "bad"}>
                {readiness[key] ? "✓" : "✗"} {label}
              </li>
            ))}
          </ul>
        )}
        {readiness && !ready && (
          <p>
            Chưa đủ để diễn tập. Cần program Guard, Vector 2.0 và verifier Falcon trên devnet, và tài khoản Vector của khoá demo (
            {short(DEMO_GUARDIAN)}), tạo một lần bằng giao dịch v1.
          </p>
        )}
        {readiness && readiness.vectorProgram && readiness.falconVerifier && !readiness.demoGuardian && account && (
          <WithSigner account={account}>
            {(signer) =>
              canSendV1 ? (
                <button type="button" disabled={busy} onClick={() => createDemoAccount(signer)}>
                  Tạo tài khoản Vector demo (giao dịch v1, ví trả phí)
                </button>
              ) : (
                <p>Ví này chưa ký được giao dịch v1. Dùng ví hỗ trợ v1, hoặc nhờ người khác tạo một lần (ai trả phí cũng được).</p>
              )
            }
          </WithSigner>
        )}
        {(!ready || readiness === null) && (
          <button type="button" className="link" disabled={busy} onClick={refreshReadiness}>
            Kiểm tra lại
          </button>
        )}
        <p>
          Guardian ở đây dùng khoá Falcon DEMO CÔNG KHAI, ai cũng ký được, chỉ để diễn tập trên devnet. Trang tự ký và gửi giao dịch
          của guardian bằng một ví tạm, nạp 0,005 SOL devnet ở bước đầu. Time lock là {DRILL_OPERATOR_DELAY.toString()} giây; bản thật tối thiểu 24 giờ.
        </p>
      </footer>
    </div>
  );
}
