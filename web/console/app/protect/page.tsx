"use client";

import { createNoopSigner, isAddress, type Address, type Instruction, type TransactionSendingSigner } from "@solana/kit";
import { useEffect, useMemo, useState } from "react";
import { readLiveAuthority } from "@/lib/authorities";
import { TokenAuthority, authorityPdaOf, buildAdoptMint, buildAdoptProgram } from "@/lib/guard";
import {
  beforeAfter,
  checkEligibility,
  mintGaps,
  TOKEN_AUTHORITIES,
  authorityLabel,
  confirmationCode,
  currentHolder,
  explorerUrl,
  isConfirmed,
  loadGuard,
  verifyProtected,
  type Eligibility,
  type ProtectTarget,
  type Verification,
} from "@/lib/protect";
import { ACTION_RPC_URL, CreditMeter, DEFAULT_BUDGET, createCountedRpc } from "@/lib/rpc";
import { sendWithWallet, waitForConfirmation } from "@/lib/send";
import { buildSquadsProposal, checkSquads, squadsAppUrl, type SquadsCheck } from "@/lib/squads";
import { ConfirmMarks, GuardFigure } from "../guard-figure";
import { WithSigner, useWalletAccount, useWalletAddress } from "../wallet";

type Squads = Extract<SquadsCheck, { ok: true }>;
type Checked = { eligibility: Eligibility; guard: Address; authorityPda: Address; squads: Squads | null; gaps: string[] };
const SIGNING = "Sign in your wallet…";
type Proposed = { multisig: Address; transactionIndex: bigint };

export default function ProtectPage() {
  const account = useWalletAccount();
  const wallet = useWalletAddress();
  const meter = useMemo(() => new CreditMeter({ name: "action", budget: DEFAULT_BUDGET }), []);
  const rpc = useMemo(() => createCountedRpc(ACTION_RPC_URL, meter), [meter]);

  const [target, setTarget] = useState("");
  const [guard, setGuard] = useState("");
  const [authorityType, setAuthorityType] = useState<TokenAuthority>(TokenAuthority.MintTokens);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [confirmInput, setConfirmInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [verification, setVerification] = useState<Verification | null>(null);
  const [busy, setBusy] = useState(false);
  const [useSquads, setUseSquads] = useState(false);
  const [multisigAddress, setMultisigAddress] = useState("");
  const [proposed, setProposed] = useState<Proposed | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setTarget(params.get("target") ?? "");
    setGuard(params.get("guard") ?? "");
  }, []);

  // Đổi đầu vào hoặc ví thì phải kiểm lại từ đầu.
  useEffect(() => {
    setChecked(null);
    setConfirmInput("");
    setVerification(null);
    setProposed(null);
  }, [target, guard, authorityType, wallet, useSquads, multisigAddress]);

  async function check() {
    setError(null);
    setBusy(true);
    try {
      if (!isAddress(target.trim())) throw new Error("That is not a valid program or mint address.");
      if (!isAddress(guard.trim())) throw new Error("That is not a valid Guard address.");
      const guardAddress = guard.trim() as Address;
      if (!(await loadGuard(rpc, guardAddress))) throw new Error("This address is not an Authority Guard on devnet.");
      const live = await readLiveAuthority(rpc, target.trim());
      const authorityPda = await authorityPdaOf(guardAddress);
      const gaps = mintGaps(live, authorityType, authorityPda);
      if (!useSquads) {
        setChecked({ eligibility: checkEligibility(live, wallet, authorityType), guard: guardAddress, authorityPda, squads: null, gaps });
        return;
      }
      // C8: quyền nằm trong vault Squads; ví đang kết nối là member tạo đề xuất.
      if (!isAddress(multisigAddress.trim())) throw new Error("That is not a valid Squads multisig address.");
      const squads = await checkSquads(rpc, multisigAddress.trim() as Address, currentHolder(live, authorityType), wallet);
      setChecked({
        eligibility: squads.ok ? checkEligibility(live, squads.vault, authorityType) : { ok: false, reason: squads.reason },
        guard: guardAddress,
        authorityPda,
        squads: squads.ok ? squads : null,
        gaps,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function adoptInstruction(protect: ProtectTarget, guardAddress: Address, holder: TransactionSendingSigner | ReturnType<typeof createNoopSigner>): Promise<Instruction> {
    return protect.kind === "program"
      ? buildAdoptProgram(guardAddress, protect.address, holder)
      : buildAdoptMint(guardAddress, protect.address, protect.tokenProgram, holder, protect.authorityType);
  }

  async function propose(signer: TransactionSendingSigner, protect: ProtectTarget, guardAddress: Address, squads: Squads) {
    if (!isConfirmed(confirmInput, protect.address)) return;
    setError(null);
    setBusy(true);
    try {
      const inner = await adoptInstruction(protect, guardAddress, createNoopSigner(squads.vault));
      const { transactionIndex, instructions } = await buildSquadsProposal({
        multisig: squads.multisig,
        vault: squads.vault,
        vaultIndex: squads.vaultIndex,
        member: signer,
        canVote: squads.canVote,
        inner: [inner],
        memo: "Move authority into Authority Guard",
      });
      setStatus(SIGNING);
      const signature = await sendWithWallet(rpc, signer, instructions);
      setStatus("Waiting for confirmation…");
      const result = await waitForConfirmation(rpc, signature);
      if (result !== "confirmed") throw new Error(result === "failed" ? "The transaction failed." : "Timed out waiting for confirmation.");
      setProposed({ multisig: squads.multisig.address, transactionIndex });
      setStatus(null);
    } catch (e) {
      setStatus(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function recheck(protect: ProtectTarget, authorityPda: Address) {
    setBusy(true);
    try {
      setVerification(await verifyProtected(rpc, protect, authorityPda));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function transfer(signer: TransactionSendingSigner, protect: ProtectTarget, guardAddress: Address, authorityPda: Address) {
    // AC4: sai 4 ký tự thì không tạo giao dịch.
    if (!isConfirmed(confirmInput, protect.address)) return;
    setError(null);
    setBusy(true);
    try {
      const instruction = await adoptInstruction(protect, guardAddress, signer);
      setStatus(SIGNING);
      const signature = await sendWithWallet(rpc, signer, [instruction]);
      setStatus("Waiting for confirmation…");
      const result = await waitForConfirmation(rpc, signature);
      if (result !== "confirmed") throw new Error(result === "failed" ? "The transaction failed." : "Timed out waiting for confirmation.");
      setStatus("Reading the chain again…");
      setVerification(await verifyProtected(rpc, protect, authorityPda));
      setStatus(null);
    } catch (e) {
      setStatus(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const eligible = checked?.eligibility.ok ? checked.eligibility : null;
  const code = eligible ? confirmationCode(eligible.target.address) : "";
  const isProtected = verification?.status === "protected";
  const confirmed = eligible ? isConfirmed(confirmInput, eligible.target.address) : false;

  return (
    <>
      <h1>Move an authority into a Guard</h1>
      <p className="lede">Hand a program’s upgrade authority, or one of a mint’s authorities, to a Guard’s Authority PDA. Devnet only.</p>

      <div className="with-figure">
      <GuardFigure
        draft={!checked}
        authority={isProtected ? "inside" : status && status !== SIGNING ? "moving" : eligible ? "outside" : "none"}
        holder={eligible && !isProtected ? "active" : "none"}
        busy={busy}
      >
        <p>
          {isProtected
            ? "The authority is inside the Guard. The old key no longer controls it."
            : eligible
              ? "The authority is still with its current key. Moving it puts the Guard in between."
              : "Check a program or mint to see where its authority sits today."}
        </p>
      </GuardFigure>
      <div>
      <section className="card">
        <label htmlFor="target">Program or mint</label>
        <input id="target" value={target} onChange={(e) => setTarget(e.target.value)} />
        <label htmlFor="guard">Guard</label>
        <input id="guard" value={guard} onChange={(e) => setGuard(e.target.value)} placeholder="Guard address (made on the Create Guard page)" />
        <label htmlFor="kind">For a mint, which authority to move</label>
        <select id="kind" value={authorityType} onChange={(e) => setAuthorityType(Number(e.target.value) as TokenAuthority)}>
          {TOKEN_AUTHORITIES.map((kind) => (
            <option key={kind} value={kind}>
              {authorityLabel(kind)}
              {kind >= TokenAuthority.PermanentDelegate ? " (Token-2022)" : ""}
            </option>
          ))}
        </select>
        <label className="inline">
          <input type="checkbox" checked={useSquads} onChange={(e) => setUseSquads(e.target.checked)} /> A Squads vault holds the authority
        </label>
        {useSquads && (
          <>
            <label htmlFor="ms">Squads multisig</label>
            <input id="ms" value={multisigAddress} onChange={(e) => setMultisigAddress(e.target.value)} placeholder="Multisig address (not the vault)" />
            <p className="hint">The Console creates a Squads proposal; other members approve and execute it in the Squads app.</p>
          </>
        )}
        <div className="actions">
          <button type="button" onClick={check} disabled={busy || !target || !guard}>
            Check
          </button>
          {!wallet && <span className="meta">First connect the wallet that holds the authority.</span>}
        </div>
      </section>

      {error && <div className="notice notice-error">{error}</div>}

      {checked && !checked.eligibility.ok && <div className="notice notice-warn">{checked.eligibility.reason}</div>}

      {checked && checked.gaps.length > 0 && (
        <div className="notice notice-warn">
          <strong>Some of this mint’s authorities are still outside the Guard.</strong> Whoever holds them can use them right away, with no time lock:
          <ul>
            {checked.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </div>
      )}

      {checked && eligible && !verification && !proposed && (
        <section className="card">
          <h2>Before and after</h2>
          <table className="diff">
            <thead>
              <tr>
                <th></th>
                <th>Before</th>
                <th>After</th>
              </tr>
            </thead>
            <tbody>
              {beforeAfter(eligible.target, eligible.current, checked.guard, checked.authorityPda).map((row) => (
                <tr key={row.field}>
                  <th>{row.field}</th>
                  <td>{row.before}</td>
                  <td>{row.after}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <label htmlFor="confirm">
            Type the last 4 characters of <code>{eligible.target.address}</code>
          </label>
          <input id="confirm" value={confirmInput} onChange={(e) => setConfirmInput(e.target.value)} autoComplete="off" maxLength={8} />
          <ConfirmMarks typed={confirmInput} matched={confirmed} />
          <p className="hint">Case-sensitive. The Console won’t build the transaction until they match.</p>
          <div className="actions">
            {account && (
              <WithSigner account={account}>
                {(signer) =>
                  checked.squads ? (
                    <button
                      type="button"
                      disabled={busy || !confirmed}
                      onClick={() => propose(signer, eligible.target, checked.guard, checked.squads!)}
                    >
                      Create Squads proposal
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || !confirmed}
                      onClick={() => transfer(signer, eligible.target, checked.guard, checked.authorityPda)}
                    >
                      Move authority
                    </button>
                  )
                }
              </WithSigner>
            )}
            {!confirmed && confirmInput && <span className="meta">The characters don’t match yet.</span>}
            {status && <span className="meta">{status}</span>}
          </div>
        </section>
      )}

      {proposed && eligible && checked && verification?.status !== "protected" && (
        <section className="card">
          <h2>Squads proposal #{proposed.transactionIndex.toString()} created</h2>
          <p className="meta">
            The authority moves only after {checked.squads?.multisig.threshold} members approve and someone executes the proposal in Squads.
          </p>
          <div className="actions">
            <a href={squadsAppUrl(proposed.multisig)} target="_blank" rel="noreferrer">
              Open in Squads
            </a>
            <button type="button" disabled={busy} onClick={() => recheck(eligible.target, checked.authorityPda)}>
              Check again
            </button>
          </div>
        </section>
      )}

      {verification?.status === "protected" && (
        <div className="notice ok">
          Protected: on chain, the authority is now <code>{verification.authorityPda}</code> (the Guard’s Authority PDA).{" "}
          <a href={explorerUrl(checked?.eligibility.ok ? checked.eligibility.target.address : "")} target="_blank" rel="noreferrer">
            View on explorer
          </a>
        </div>
      )}
      {verification?.status === "not_protected" && proposed && (
        <div className="notice notice-warn">
          Not moved yet: on chain, the authority is still {verification.holder ?? "no one"}. The Squads proposal may be waiting for approval or execution.
        </div>
      )}
      {verification?.status === "not_protected" && !proposed && (
        <div className="notice notice-error">
          The transaction was confirmed, but on chain the authority is still {verification.holder ?? "no one"}. Check it on the explorer.
        </div>
      )}
      </div>
      </div>
    </>
  );
}
