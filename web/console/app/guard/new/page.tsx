"use client";

import type { Address, TransactionSendingSigner } from "@solana/kit";
import { useEffect, useMemo, useState } from "react";
import { DAY, MAX_GUARDIANS, MIN_OPERATOR_DELAY, buildInitGuard, fastTrackChoices, guardWarnings, nextGuardId, validateGuardForm } from "@/lib/guard";
import { explorerUrl } from "@/lib/protect";
import { ACTION_RPC_URL, CreditMeter, DEFAULT_BUDGET, createCountedRpc } from "@/lib/rpc";
import { sendWithWallet, waitForConfirmation } from "@/lib/send";
import { GuardFigure } from "../../guard-figure";
import { WithSigner, useWalletAccount } from "../../wallet";
import { GuardianAccounts } from "./guardian-accounts";

type Created = { guard: Address; authority: Address; signature: string };

function CreateButton({
  signer,
  onSubmit,
  disabled,
}: {
  signer: TransactionSendingSigner;
  onSubmit: (signer: TransactionSendingSigner) => void;
  disabled: boolean;
}) {
  return (
    <button type="button" disabled={disabled} onClick={() => onSubmit(signer)}>
      Create Guard
    </button>
  );
}

export default function NewGuardPage() {
  const account = useWalletAccount();
  const meter = useMemo(() => new CreditMeter({ name: "action", budget: DEFAULT_BUDGET }), []);
  const rpc = useMemo(() => createCountedRpc(ACTION_RPC_URL, meter), [meter]);

  const [operator, setOperator] = useState("");
  const [guardians, setGuardians] = useState("");
  const [threshold, setThreshold] = useState(1);
  const [operatorDays, setOperatorDays] = useState(Math.max(1, MIN_OPERATOR_DELAY / DAY));
  const [guardianHours, setGuardianHours] = useState(24);
  const [fastTrack, setFastTrack] = useState(0);
  const [acceptWeak, setAcceptWeak] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (account && !operator) setOperator(account.address);
  }, [account, operator]);

  const guardianList = guardians.split(/\s+/).filter(Boolean);
  const choices = fastTrackChoices(guardianList.length, threshold);
  // Đổi số guardian hay threshold làm lựa chọn cũ hết hợp lệ thì quay về mức chặt nhất.
  const fastTrackThreshold = choices.includes(fastTrack) ? fastTrack : 0;
  const form = {
    operator,
    guardians: guardianList,
    threshold,
    operatorDelay: Math.round(operatorDays * DAY),
    guardianDelay: Math.round(guardianHours * 3_600),
    fastTrackThreshold,
  };
  const checked = validateGuardForm(form);
  const warnings = checked.ok ? guardWarnings(checked.params) : [];
  const blockedByWarnings = warnings.length > 0 && !acceptWeak;

  async function submit(signer: TransactionSendingSigner) {
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    if (blockedByWarnings) {
      setErrors(["This setup is weak: tick the confirmation box before creating the Guard."]);
      return;
    }
    setErrors([]);
    setBusy(true);
    try {
      setStatus("Looking for a free guard_id…");
      const guardId = await nextGuardId(rpc, signer.address);
      const { guard, authority, instruction } = await buildInitGuard(signer, guardId, checked.params);
      setStatus("Sign in your wallet…");
      const signature = await sendWithWallet(rpc, signer, [instruction]);
      setStatus("Waiting for confirmation…");
      const result = await waitForConfirmation(rpc, signature);
      if (result !== "confirmed") throw new Error(result === "failed" ? "The transaction failed." : "Timed out waiting for confirmation.");
      setCreated({ guard, authority, signature });
      setStatus(null);
    } catch (e) {
      setStatus(null);
      setErrors([e instanceof Error ? e.message : String(e)]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Create an Authority Guard</h1>
      <p className="lede">
        The Guard holds your authority for you. The operator’s proposals wait out a time lock; meanwhile guardians (post-quantum Falcon-512 keys through Vector) can cancel them or lock the Guard.
      </p>

      <div className="with-figure">
      <GuardFigure
        guardians={Math.min(form.guardians.length, MAX_GUARDIANS)}
        filled={created ? form.guardians.length : threshold}
        draft={!created}
        holder={operator.trim() ? "active" : "none"}
        delay={operatorDays / 7}
        busy={busy}
      >
        {form.guardians.length === 0 ? (
          <p>Add guardians and watch your Guard take shape.</p>
        ) : (
          <p>
            <strong>{form.guardians.length === 1 ? "1 guardian" : `${form.guardians.length} guardians`}</strong> around a {operatorDays}-day time lock. The solid ones show {created ? "who can stop an attack" : "how many must agree to unlock"}.
          </p>
        )}
      </GuardFigure>
      <div>
      <GuardianAccounts rpc={rpc} account={account} onUse={(addresses) => setGuardians(addresses.join("\n"))} />

      <section className="card">
        <label htmlFor="operator">Operator</label>
        <input id="operator" value={operator} onChange={(e) => setOperator(e.target.value)} placeholder="Wallet or Squads vault address" />
        <p className="hint">Proposes day-to-day changes. Defaults to the connected wallet.</p>

        <label htmlFor="guardians">Guardians (one address per line, up to {MAX_GUARDIANS})</label>
        <textarea id="guardians" value={guardians} onChange={(e) => setGuardians(e.target.value)} placeholder="Vector account address of a Falcon-512 key" />
        <p className="hint">
          Each guardian is a Vector account address derived from a Falcon-512 public key. The Console never accepts private keys.
        </p>

        <div className="row">
          <div>
            <label htmlFor="threshold">Threshold</label>
            <input id="threshold" type="number" min={1} max={MAX_GUARDIANS} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} />
            <p className="hint">Guardian votes needed while the Guard is in lockdown.</p>
          </div>
          <div>
            <label htmlFor="opdelay">Operator time lock (days)</label>
            <input id="opdelay" type="number" step="0.5" value={operatorDays} onChange={(e) => setOperatorDays(Number(e.target.value))} />
            <p className="hint">How long guardians have to spot a bad proposal.</p>
          </div>
          <div>
            <label htmlFor="gdelay">Guardian time lock (hours)</label>
            <input id="gdelay" type="number" step="1" value={guardianHours} onChange={(e) => setGuardianHours(Number(e.target.value))} />
            <p className="hint">The wait before a guardian proposal can run.</p>
          </div>
          <div>
            <label htmlFor="fasttrack">Emergency upgrade votes</label>
            <select id="fasttrack" value={fastTrackThreshold} onChange={(e) => setFastTrack(Number(e.target.value))}>
              <option value={0}>Every guardian</option>
              {choices.map((k) => (
                <option key={k} value={k}>
                  {k} of {guardianList.length} guardians
                </option>
              ))}
            </select>
            <p className="hint">
              With enough votes, a program upgrade runs right away and skips the time lock. A lower number needs at
              least 3 guardians. Moving an authority or changing the setup always needs every guardian.
            </p>
          </div>
        </div>

        {errors.length > 0 && (
          <div className="notice notice-error" style={{ marginTop: 16 }}>
            {errors.map((e) => (
              <div key={e}>{e}</div>
            ))}
          </div>
        )}

        {warnings.length > 0 && (
          <div className="notice notice-warn" style={{ marginTop: 16 }}>
            <strong>This setup is weak.</strong>
            <ul>
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
            <label>
              <input type="checkbox" checked={acceptWeak} onChange={(e) => setAcceptWeak(e.target.checked)} /> I understand and still want to create the Guard with this setup
            </label>
          </div>
        )}

        <div className="actions">
          {account ? (
            <WithSigner account={account}>
              {(signer) => <CreateButton signer={signer} onSubmit={submit} disabled={busy || !checked.ok || blockedByWarnings} />}
            </WithSigner>
          ) : (
            <span className="meta">Connect a wallet to create a Guard.</span>
          )}
          {status && <span className="meta">{status}</span>}
        </div>
      </section>

      {created && (
        <section className="card">
          <h2>Guard created</h2>
          <dl>
            <dt>Guard</dt>
            <dd>
              <a href={explorerUrl(created.guard)} target="_blank" rel="noreferrer">
                <code>{created.guard}</code>
              </a>
            </dd>
            <dt>Authority PDA</dt>
            <dd>
              <code>{created.authority}</code>
            </dd>
          </dl>
          <div className="actions">
            <a href={`/protect/?guard=${created.guard}`}>Move an authority into this Guard</a>
          </div>
        </section>
      )}
      </div>
      </div>
    </>
  );
}
