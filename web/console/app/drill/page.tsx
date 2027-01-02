"use client";

import { generateKeyPairSigner, type Address, type Instruction, type KeyPairSigner, type TransactionSendingSigner } from "@solana/kit";
import { AUTHORITY_GUARD_PROGRAM_ADDRESS, findProposalPda } from "@quantum-exposure/authority-guard-client";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import Link from "next/link";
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
import { Vault } from "./vault";

type World = { guard: Address; authority: Address; mint: Address; guardianPayer: KeyPairSigner };
type LogEntry = { at: number; who: "Operator" | "Attacker" | "Guardian" | "Anyone"; text: string; signature?: string };

const READINESS_LABELS: Array<[keyof DrillReadiness, string]> = [
  ["guardProgram", "Authority Guard program (devnet build)"],
  ["vectorProgram", "Vector program"],
  ["falconVerifier", "Falcon-512 verifier"],
  ["demoGuardian", "Vector account for the demo key"],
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
    setStatus("Sign in your wallet…");
    const signature = await sendWithWallet(rpc, signer, instructions, version);
    await confirm(signature);
    return signature;
  }

  async function confirm(signature: Awaited<ReturnType<typeof sendWithWallet>>) {
    setStatus("Waiting for confirmation…");
    const result = await waitForConfirmation(rpc, signature);
    if (result !== "confirmed") throw new Error(result === "failed" ? "The transaction failed." : "Timed out waiting for confirmation.");
    return signature;
  }

  // Tạo tài khoản Vector của khoá demo: lệnh Initialize khoảng 1.297 byte, chỉ vừa giao dịch v1. Ví chỉ trả phí.
  const createDemoAccount = (signer: TransactionSendingSigner) =>
    run("Creating the demo Vector account…", async () => {
      await sendAndConfirm(signer, buildDemoVectorInitialize(signer.address), 1);
      await refreshReadiness();
    });

  const setup = (signer: TransactionSendingSigner) =>
    run("Setting up…", async () => {
      const guardId = await nextGuardId(rpc, signer.address);
      // Khoá tạm chỉ nằm trong bộ nhớ trang và không xuất ra được; tải lại trang là mất.
      const guardianPayer = await generateKeyPairSigner();
      const built = await buildDrillSetup(signer, guardId, guardianPayer.address);
      const signature = await sendAndConfirm(signer, built.instructions);
      setLog([]);
      note("Operator", "Create a mint and a Guard, move the mint authority into the Guard", signature);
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
    run("The attacker is submitting a proposal…", async () => {
      const { instruction } = await buildAttackProposal(w.guard, 0n, signer, w.mint);
      const signature = await sendAndConfirm(signer, [instruction]);
      note("Attacker", "Use the leaked operator key to propose taking the mint authority", signature);
      setNow(Date.now());
      setEta(Date.now() + Number(DRILL_OPERATOR_DELAY) * 1_000 + 2_000);
    });

  const lockdown = (w: World) =>
    run("The guardian is signing with Falcon…", async () => {
      const { nonce, validUntil } = await readDemoNonce(rpc);
      const instructions = await buildGuardianLockdown(w.guard, nonce, w.guardianPayer.address, validUntil);
      const signature = await confirm(await sendWithTemporaryPayer(rpc, w.guardianPayer, instructions));
      note("Guardian", "Sign with Falcon-512 and trigger lockdown", signature);
      setLocked(true);
    });

  const tryExecute = (w: World, payer: Address) =>
    run("Simulating the attacker’s execute…", async () => {
      const result = await simulate(rpc, payer, [await buildAttackExecute(w.guard, 0n, w.mint)]);
      setAttack(result);
      note("Attacker", result.ok ? "Try to execute the proposal: it went through (simulation)" : "Try to execute the proposal: rejected by the program (simulation)");
    });

  const readBack = (w: World) =>
    run("Reading the chain again…", async () => {
      setVerification(
        await verifyProtected(
          rpc,
          { kind: "mint", address: w.mint, tokenProgram: TOKEN_PROGRAM_ADDRESS, authorityType: TokenAuthority.MintTokens },
          w.authority,
        ),
      );
    });

  const proposeUnlock = (w: World) =>
    run("The guardian is signing with Falcon…", async () => {
      const guard = await loadGuard(rpc, w.guard);
      if (!guard) throw new Error("Could not read the Guard.");
      const { nonce, validUntil } = await readDemoNonce(rpc);
      const index = guard.proposalCount;
      const payer = w.guardianPayer;
      const instructions = await buildGuardianUnlock(w.guard, index, DRILL_NEW_OPERATOR, nonce, payer.address, validUntil);
      const signature = await confirm(await sendWithTemporaryPayer(rpc, payer, instructions));
      note("Guardian", "Sign with Falcon-512 and propose an unlock with a new operator", signature);
      setUnlockIndex(index);
    });

  const executeUnlock = (signer: TransactionSendingSigner, w: World, index: bigint) =>
    run("Unlocking…", async () => {
      const signature = await sendAndConfirm(signer, [await buildUnlockExecute(w.guard, await findProposalPda(w.guard, index))]);
      note("Anyone", "Execute the unlock, the new operator takes over", signature);
      const guard = await loadGuard(rpc, w.guard);
      if (!guard || !isRecovered(guard, DRILL_NEW_OPERATOR)) throw new Error("The Guard is not back to normal with the new operator.");
      setRecovered(true);
    });

  // Khoá operator cũ thử lại cả hai đường: đề xuất mới, và thực thi đề xuất cũ. Chỉ mô phỏng.
  const tryOldKey = (signer: TransactionSendingSigner, w: World, index: bigint) =>
    run("Simulating the old operator key…", async () => {
      const { instruction } = await buildAttackProposal(w.guard, index + 1n, signer, w.mint);
      const propose = await simulate(rpc, signer.address, [instruction]);
      const execute = await simulate(rpc, signer.address, [await buildAttackExecute(w.guard, 0n, w.mint)]);
      setOldKey({ propose, execute });
      note("Attacker", propose.ok || execute.ok ? "Try again with the old key: it still works (simulation)" : "Try again with the old key: rejected both times (simulation)");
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
      title: "One key, full control",
      body: "Create a test mint and move its mint authority into a Guard. From then on, changes wait out a time lock and guardians can stop them.",
    },
    {
      tone: "calm",
      title: "The Guard holds the authority",
      body: `Now assume the operator’s Ed25519 key is broken. The attacker uses it to propose moving the mint authority to wallet ${short(ATTACKER)}.`,
    },
    {
      tone: "danger",
      title: "Under attack",
      body: "When the clock runs out, the attacker gets the authority. A guardian has to stop it first, with a Falcon-512 signature designed to resist quantum computers.",
    },
    { tone: "locked", title: "Lockdown", body: "The Guard is in lockdown. Wait out the time lock to see whether the attacker can still take the authority." },
    { tone: "locked", title: "The attack failed", body: "Read the chain again to make sure the authority has not moved." },
    {
      tone: "locked",
      title: "The authority is still in the Guard",
      body: `Now replace the leaked key. The guardian proposes an unlock with a new operator (${short(DRILL_NEW_OPERATOR)}, a sample address).`,
    },
    { tone: "locked", title: "Ready to unlock", body: "The proposal has enough guardian votes. Anyone can execute it." },
    { tone: "safe", title: "A new operator is in place", body: "The Guard is back to normal with its new operator." },
    { tone: "safe", title: "The leaked key is useless", body: "The authority never left the Guard, and the project has a new key to keep working with." },
  ];
  const scene = failed
    ? { tone: "danger" as const, title: "The attack got through", body: "This is not the expected result. Stop the drill and investigate." }
    : scenes[step];

  function action(signer: TransactionSendingSigner) {
    if (!world || step === 8) return { label: world ? "Start over" : "Set up", wallet: true, off: !ready, go: () => setup(signer) };
    switch (step) {
      case 1: return { label: "Send the attacker’s proposal", wallet: true, off: false, go: () => propose(signer, world) };
      case 2: return { label: "Trigger lockdown", wallet: false, off: false, go: () => lockdown(world) };
      case 3: return { label: "Try to execute", wallet: false, off: (remaining ?? 1) > 0, go: () => tryExecute(world, signer.address) };
      case 4: return { label: "Check the mint authority", wallet: false, off: false, go: () => readBack(world) };
      case 5: return { label: "Propose unlock", wallet: false, off: false, go: () => proposeUnlock(world) };
      case 6: return { label: "Execute unlock", wallet: true, off: false, go: () => unlockIndex !== null && executeUnlock(signer, world, unlockIndex) };
      default: return { label: "Try the old key", wallet: false, off: false, go: () => unlockIndex !== null && tryOldKey(signer, world, unlockIndex) };
    }
  }

  return (
    <div className="drill">
      <h1>Drill: the operator key leaks</h1>

      <Vault
        step={step}
        timeLeft={remaining === null ? 1 : Math.min(1, remaining / Number(DRILL_OPERATOR_DELAY))}
        busy={busy}
        breached={failed}
      >
        <section className={`stage stage-${scene.tone}`}>
        <i key={step} className="wipe" aria-hidden="true" />
        <div className="stage-main" aria-live="polite">
          <ol className="progress" aria-label={`Step ${Math.min(step + 1, 8)} of 8`}>
            {Array.from({ length: 8 }, (_, i) => (
              <li key={i} className={i < step ? "done" : i === step ? "now" : undefined} />
            ))}
          </ol>
          <h2>{scene.title}</h2>
          <p className="stage-body">{scene.body}</p>

          {attack && !attack.ok && step === 4 && (
            <p className="verdict">
              Rejected{attack.code !== null && `: ${GUARD_ERRORS[attack.code] ?? `error code ${attack.code}`}`}.
            </p>
          )}
          {safe && step === 5 && <p className="verdict">The Guard held: the mint authority is still {short(verification.authorityPda)}.</p>}
          {oldKeyCodes && (
            <p className="verdict">
              {oldKeyCodes[0] === 6000 && oldKeyCodes[1] === 6006
                ? `Recovery complete. The old key can’t make a new proposal (${GUARD_ERRORS[6000]}) or execute the old one (it expired with the lockdown).`
                : `The old key was rejected, but not for the expected reason (codes ${oldKeyCodes[0] ?? "?"} and ${oldKeyCodes[1] ?? "?"}).`}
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
                    <span>{status ?? (step === 3 && next.off ? "Wait for the time lock" : next.wallet ? "You sign in your wallet" : "No wallet signature needed")}</span>
                  </div>
                );
              }}
            </WithSigner>
          ) : (
            <>
              <p className="stage-hint">Connect a devnet wallet at the top of the page to start.</p>
              <p className="stage-alt">
                No wallet, or on a phone? <Link href="/#recording">Watch the 93-second recording</Link>
              </p>
            </>
          )}
          {error && <p className="stage-error" role="alert">{error}</p>}
        </div>
      </section>

        {clock !== null && (step === 2 || step === 3) && (
          <div className="clock">
            <span className="clock-time" aria-hidden="true">{clock}</span>
            <span>{remaining! > 0 ? `${remaining} s left on the time lock.` : "The time lock is over."}</span>
          </div>
        )}
      </Vault>

      <dl className="facts">
        <div>
          <dt>Operator key</dt>
          <dd className={step >= 7 ? "good" : step >= 2 ? "bad" : undefined}>{step >= 7 ? "Replaced" : step >= 2 ? "Leaked" : step === 1 ? "Your wallet" : "None yet"}</dd>
        </div>
        <div>
          <dt>Guard</dt>
          <dd className={step >= 3 && step < 7 ? "lock" : undefined}>{step === 0 ? "Not created" : step >= 3 && step < 7 ? "Locked" : "Normal"}</dd>
        </div>
        <div>
          <dt>Mint authority</dt>
          <dd className={verification?.status === "not_protected" ? "bad" : world ? "good" : undefined}>
            {verification?.status === "not_protected" ? (verification.holder ?? "No one") : world ? "In the Guard" : "None yet"}
          </dd>
        </div>
      </dl>

      {world && (
        <section className="log">
          <h2>Devnet log</h2>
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
                <time>{new Date(entry.at).toLocaleTimeString("en-GB")}</time>
                <strong className={entry.who === "Attacker" ? "bad" : undefined}>{entry.who}</strong>
                <span>{entry.text}</span>
                {entry.signature && (
                  <a href={explorerTxUrl(entry.signature)} target="_blank" rel="noreferrer">
                    View transaction
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <footer className="readiness">
        {readiness === null ? (
          <p>Checking devnet…</p>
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
            The drill can’t run yet. It needs the Guard program, Vector 2.0 and the Falcon verifier on devnet, plus the demo key’s Vector account (
            {short(DEMO_GUARDIAN)}), created once with a v1 transaction.
          </p>
        )}
        {readiness && readiness.vectorProgram && readiness.falconVerifier && !readiness.demoGuardian && account && (
          <WithSigner account={account}>
            {(signer) =>
              canSendV1 ? (
                <button type="button" disabled={busy} onClick={() => createDemoAccount(signer)}>
                  Create the demo Vector account (v1 transaction, your wallet pays)
                </button>
              ) : (
                <p>This wallet can’t sign v1 transactions yet. Use one that can, or ask someone else to create the account once (anyone can pay).</p>
              )
            }
          </WithSigner>
        )}
        {(!ready || readiness === null) && (
          <button type="button" className="link" disabled={busy} onClick={refreshReadiness}>
            Check again
          </button>
        )}
        <p>
          The guardian here uses a PUBLIC demo Falcon key that anyone can sign with, for devnet drills only. The page signs and sends the guardian’s transactions from a temporary wallet, funded with 0.005 devnet SOL in the first step. The time lock is {DRILL_OPERATOR_DELAY.toString()} seconds; the production build requires at least 24 hours.
        </p>
      </footer>
    </div>
  );
}
