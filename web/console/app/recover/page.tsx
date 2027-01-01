"use client";

import { MODE_LOCKDOWN, isGuardian, type Guard } from "@quantum-exposure/authority-guard-client";
import { isAddress, type Address, type Instruction, type TransactionSendingSigner } from "@solana/kit";
import { useEffect, useMemo, useState } from "react";
import { explorerUrl, isConfirmed, loadGuard } from "@/lib/protect";
import {
  buildApprove,
  buildLockdown,
  buildUnlockExecute,
  buildUnlockProposal,
  hasApproved,
  isRecovered,
  loadUnlockProposals,
  validateNewOperator,
  type UnlockProposal,
} from "@/lib/recover";
import { ACTION_RPC_URL, CreditMeter, DEFAULT_BUDGET, createCountedRpc } from "@/lib/rpc";
import { sendWithWallet, waitForConfirmation } from "@/lib/send";
import { ConfirmMarks, GuardFigure } from "../guard-figure";
import { WithSigner, useWalletAccount, useWalletAddress } from "../wallet";

type Loaded = { address: Address; guard: Guard; proposals: UnlockProposal[] };

const nowSeconds = () => BigInt(Math.floor(Date.now() / 1_000));

export default function RecoverPage() {
  const account = useWalletAccount();
  const wallet = useWalletAddress();
  const meter = useMemo(() => new CreditMeter({ name: "action", budget: DEFAULT_BUDGET }), []);
  const rpc = useMemo(() => createCountedRpc(ACTION_RPC_URL, meter), [meter]);

  const [input, setInput] = useState("");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [newOperator, setNewOperator] = useState("");
  const [confirmPropose, setConfirmPropose] = useState("");
  const [confirmApprove, setConfirmApprove] = useState<Record<string, string>>({});
  const [recovered, setRecovered] = useState<Address | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Watcher gắn link /recover/?guard=<địa chỉ> vào tin báo: mở sẵn Guard đó, guardian chỉ còn kết nối ví.
  useEffect(() => {
    const linked = new URLSearchParams(window.location.search).get("guard");
    if (!linked) return;
    setInput(linked);
    void open(linked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function read(address: Address): Promise<Loaded> {
    const guard = await loadGuard(rpc, address);
    if (!guard) throw new Error("This address is not an Authority Guard on devnet.");
    const next = { address, guard, proposals: await loadUnlockProposals(rpc, address, guard, nowSeconds()) };
    setLoaded(next);
    return next;
  }

  async function run(label: string, action: () => Promise<void>) {
    setError(null);
    setBusy(true);
    setStatus(label);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStatus(null);
      setBusy(false);
    }
  }

  const open = (value: string) =>
    run("Reading the Guard…", async () => {
      setLoaded(null);
      setRecovered(null);
      if (!isAddress(value.trim())) throw new Error("That is not a valid Guard address.");
      await read(value.trim() as Address);
    });

  /** Gửi, chờ xác nhận, rồi đọc lại chain. */
  async function sendAndRead(signer: TransactionSendingSigner, instruction: Instruction, address: Address): Promise<Loaded> {
    setStatus("Sign in your wallet…");
    const signature = await sendWithWallet(rpc, signer, [instruction]);
    setStatus("Waiting for confirmation…");
    const result = await waitForConfirmation(rpc, signature);
    if (result !== "confirmed") throw new Error(result === "failed" ? "The transaction failed." : "Timed out waiting for confirmation.");
    setStatus("Reading the chain again…");
    return read(address);
  }

  const lockdown = (signer: TransactionSendingSigner, g: Loaded) =>
    run("Triggering lockdown…", async () => {
      const after = await sendAndRead(signer, buildLockdown(g.address, signer), g.address);
      if (after.guard.mode !== MODE_LOCKDOWN) throw new Error("The transaction was confirmed, but the Guard is not in lockdown.");
    });

  const propose = (signer: TransactionSendingSigner, g: Loaded) =>
    run("Creating the unlock proposal…", async () => {
      const checked = validateNewOperator(g.guard, newOperator);
      if (!checked.ok) throw new Error(checked.reason);
      if (!isConfirmed(confirmPropose, checked.operator)) return;
      // Đọc lại để lấy đúng số thứ tự đề xuất tiếp theo.
      const fresh = await read(g.address);
      const ix = await buildUnlockProposal(g.address, fresh.guard.proposalCount, signer, signer, checked.operator);
      await sendAndRead(signer, ix, g.address);
      setConfirmPropose("");
    });

  const approve = (signer: TransactionSendingSigner, g: Loaded, p: UnlockProposal) =>
    run("Approving…", async () => {
      if (!isConfirmed(confirmApprove[p.address] ?? "", p.newOperator)) return;
      await sendAndRead(signer, buildApprove(g.address, p.address, signer), g.address);
    });

  const execute = (signer: TransactionSendingSigner, g: Loaded, p: UnlockProposal) =>
    run("Executing…", async () => {
      const after = await sendAndRead(signer, await buildUnlockExecute(g.address, p.address), g.address);
      if (!isRecovered(after.guard, p.newOperator)) throw new Error("The transaction was confirmed, but the Guard is not back to normal with the new operator.");
      setRecovered(p.newOperator);
    });

  const guard = loaded?.guard;
  const locked = guard?.mode === MODE_LOCKDOWN;
  const votes = Math.max(0, ...(loaded?.proposals ?? []).map((p) => p.approvals));
  const walletIsGuardian = Boolean(guard && wallet && isGuardian(guard, wallet));
  const candidate = guard && newOperator.trim() ? validateNewOperator(guard, newOperator) : null;

  return (
    <>
      <h1>Recover from a leaked operator key</h1>
      <p className="lede">
        Guardians trigger a lockdown to stop every operator proposal, then unlock with a new operator. The project’s authority stays in the Guard the whole time.
      </p>
      <div className="notice">
        This page signs with a wallet, so it is for guardians that are Ed25519 wallets. Falcon guardians sign on their own machine; the Console never accepts private keys.
      </div>

      <div className="with-figure">
      <GuardFigure
        guardians={guard?.guardianCount ?? 0}
        filled={locked ? votes : 0}
        draft={!guard}
        locked={locked}
        authority={guard ? "inside" : "none"}
        holder={guard ? (locked ? "blocked" : "active") : "none"}
        busy={busy}
      >
        <p>
          {!guard
            ? "Open a Guard to see its state."
            : locked
              ? "Closed. The operator key can’t reach the authority. Guardians light up as they vote."
              : recovered
                ? "Open again, with a new operator key."
                : "Open. The operator key can propose changes."}
        </p>
      </GuardFigure>
      <div>
      <section className="card">
        <label htmlFor="guard">Guard</label>
        <input id="guard" value={input} onChange={(e) => setInput(e.target.value)} />
        <div className="actions">
          <button type="button" onClick={() => open(input)} disabled={busy || !input}>
            {loaded ? "Refresh" : "Open Guard"}
          </button>
        </div>
      </section>

      {loaded && guard && (
        <section className="card">
          <h2>{locked ? "The Guard is in lockdown" : "The Guard is running normally"}</h2>
          <p className="meta">
            <a href={explorerUrl(loaded.address)} target="_blank" rel="noreferrer">
              View on explorer
            </a>
          </p>
          <p>
            Current operator: <code>{guard.operator}</code>
          </p>
          <p>
            {guard.guardianCount} guardians, {guard.guardianThreshold} votes needed. Guardian delay:{" "}
            {guard.guardianDelay.toString()} seconds.
            {guard.guardianCount >= 2 && ` Emergency upgrades need ${guard.fastTrackThreshold || guard.guardianCount} votes.`}
          </p>
          {!wallet && <p className="meta">Connect a guardian wallet to continue.</p>}
          {wallet && !walletIsGuardian && <p className="meta">The connected wallet is not a guardian of this Guard.</p>}
        </section>
      )}

      {recovered && (
        <div className="notice ok">
          Recovered: the Guard is back to normal and the new operator is <code>{recovered}</code>. The old key can no longer propose anything.
        </div>
      )}

      {loaded && guard && account && (
        <WithSigner account={account}>
          {(signer) => (
            <>
              {!locked && !recovered && walletIsGuardian && (
                <section className="card">
                  <h2>Trigger lockdown</h2>
                  <p className="meta">
                    One guardian is enough. Every pending proposal becomes invalid, and the operator can’t do anything until the guardians unlock the Guard.
                  </p>
                  <button type="button" disabled={busy} onClick={() => lockdown(signer, loaded)}>
                    Trigger lockdown
                  </button>
                </section>
              )}

              {locked &&
                loaded.proposals.map((p) => {
                  const typed = confirmApprove[p.address] ?? "";
                  const approved = wallet ? hasApproved(guard, p.data, wallet) : false;
                  const enough = p.approvals >= guard.guardianThreshold;
                  return (
                    <section className="card" key={p.address}>
                      <h2>Unlock proposal #{p.index.toString()}</h2>
                      <p>
                        New operator: <code>{p.newOperator}</code>
                      </p>
                      <p className="meta">
                        Proposed by <code>{p.proposer}</code>. {p.approvals}/{guard.guardianThreshold} votes. Can be executed from{" "}
                        {new Date(Number(p.eta) * 1_000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}.
                      </p>
                      {walletIsGuardian && !approved && (
                        <>
                          <p className="hint">Before approving, confirm this address with the other guardians over a separate channel.</p>
                          <label htmlFor={`approve-${p.address}`}>Type the last 4 characters of the new operator</label>
                          <input
                            id={`approve-${p.address}`}
                            value={typed}
                            onChange={(e) => setConfirmApprove({ ...confirmApprove, [p.address]: e.target.value })}
                            autoComplete="off"
                            maxLength={8}
                          />
                          <ConfirmMarks typed={typed} matched={isConfirmed(typed, p.newOperator)} />
                        </>
                      )}
                      <div className="actions">
                        {walletIsGuardian && !approved && (
                          <button
                            type="button"
                            disabled={busy || !isConfirmed(typed, p.newOperator)}
                            onClick={() => approve(signer, loaded, p)}
                          >
                            Approve
                          </button>
                        )}
                        {enough && (
                          <button type="button" disabled={busy || p.state !== "ready"} onClick={() => execute(signer, loaded, p)}>
                            Execute unlock
                          </button>
                        )}
                        {enough && p.state !== "ready" && <span className="meta">The delay is not over. Press Refresh when it is.</span>}
                      </div>
                    </section>
                  );
                })}

              {locked && walletIsGuardian && (
                <section className="card">
                  <h2>Propose an unlock with a new operator</h2>
                  <p className="meta">Use a freshly created key that has never been on the compromised machine. The proposal also counts as your vote.</p>
                  <label htmlFor="operator">New operator</label>
                  <input id="operator" value={newOperator} onChange={(e) => setNewOperator(e.target.value)} autoComplete="off" />
                  {candidate && !candidate.ok && <p className="hint">{candidate.reason}</p>}
                  <label htmlFor="confirm">Type the last 4 characters of the new operator</label>
                  <input id="confirm" value={confirmPropose} onChange={(e) => setConfirmPropose(e.target.value)} autoComplete="off" maxLength={8} />
                  <ConfirmMarks typed={confirmPropose} matched={Boolean(candidate?.ok && isConfirmed(confirmPropose, candidate.operator))} />
                  <div className="actions">
                    <button
                      type="button"
                      disabled={busy || !candidate?.ok || !isConfirmed(confirmPropose, candidate.operator)}
                      onClick={() => propose(signer, loaded)}
                    >
                      Create unlock proposal
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
        </WithSigner>
      )}

      {status && <p className="meta">{status}</p>}
      {error && <div className="notice notice-error">{error}</div>}
      </div>
      </div>
    </>
  );
}
