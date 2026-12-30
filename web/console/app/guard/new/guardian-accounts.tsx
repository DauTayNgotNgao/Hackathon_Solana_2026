"use client";

/**
 * Tạo tài khoản Vector cho guardian Falcon-512 từ file công khai `<tên>.pub.json` (plan mục 4d, C11).
 * Chỉ đọc phần công khai; file nào có trường giống khoá riêng bị từ chối. Không lưu gì.
 */
import type { Address, TransactionSendingSigner } from "@solana/kit";
import type { UiWalletAccount } from "@wallet-standard/react";
import { useState } from "react";
import type { CountedRpc } from "@/lib/rpc";
import { sendWithWallet, waitForConfirmation } from "@/lib/send";
import { buildVectorInitialize, parseGuardianPub, readVectorAccounts, type GuardianPub, type VectorAccountStatus } from "@/lib/vector-account";
import { WithSigner, useWalletSupportsV1 } from "../../wallet";

type Row = GuardianPub & { status: VectorAccountStatus | "unknown" };

const STATUS_LABEL: Record<Row["status"], string> = {
  unknown: "not checked",
  missing: "not on this network",
  ready: "ready",
  foreign: "address is used by another account",
};

export function GuardianAccounts({
  rpc,
  account,
  onUse,
}: {
  rpc: CountedRpc;
  account: UiWalletAccount | null;
  onUse: (addresses: Address[]) => void;
}) {
  const canSendV1 = useWalletSupportsV1();
  const [rows, setRows] = useState<Row[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(files: FileList | null) {
    if (!files) return;
    const next: Row[] = [];
    const problems: string[] = [];
    for (const file of Array.from(files)) {
      try {
        const pub = parseGuardianPub(await file.text());
        if (!rows.some((r) => r.vectorAddress === pub.vectorAddress) && !next.some((r) => r.vectorAddress === pub.vectorAddress)) {
          next.push({ ...pub, status: "unknown" });
        }
      } catch (e) {
        problems.push(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setErrors(problems);
    setRows([...rows, ...next]);
  }

  async function check() {
    setBusy(true);
    setErrors([]);
    try {
      const statuses = await readVectorAccounts(rpc, rows.map((r) => r.vectorAddress));
      setRows(rows.map((r, i) => ({ ...r, status: statuses[i] })));
    } catch (e) {
      setErrors([e instanceof Error ? e.message : String(e)]);
    } finally {
      setBusy(false);
    }
  }

  async function create(signer: TransactionSendingSigner, row: Row) {
    setBusy(true);
    setErrors([]);
    try {
      setStatus(`Sign in your wallet (creating the Vector account for ${row.name}, v1 transaction)…`);
      const signature = await sendWithWallet(rpc, signer, buildVectorInitialize(row.identity, signer.address), 1);
      setStatus("Waiting for confirmation…");
      const result = await waitForConfirmation(rpc, signature);
      if (result !== "confirmed") throw new Error(result === "failed" ? "The transaction failed." : "Timed out waiting for confirmation.");
      const [fresh] = await readVectorAccounts(rpc, [row.vectorAddress]);
      setRows((all) => all.map((r) => (r.vectorAddress === row.vectorAddress ? { ...r, status: fresh } : r)));
      setStatus(null);
    } catch (e) {
      setStatus(null);
      setErrors([e instanceof Error ? e.message : String(e)]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>Guardian Vector accounts</h2>
      <p className="meta">
        Choose the <code>&lt;name&gt;.pub.json</code> files from <code>falcon-keygen</code> (public part only). The Console derives each Vector address from the public key and creates the account if it does not exist yet. Your wallet pays; guardians don’t need to sign.
      </p>
      <label htmlFor="pubfiles">Guardian public files</label>
      <input id="pubfiles" type="file" accept=".json,application/json" multiple onChange={(e) => void load(e.target.files)} />

      {rows.length > 0 && (
        <ul>
          {rows.map((r) => (
            <li key={r.vectorAddress}>
              <strong>{r.name}</strong>: <code>{r.vectorAddress}</code> ({STATUS_LABEL[r.status]})
              {r.status === "missing" && account && (
                <WithSigner account={account}>
                  {(signer) =>
                    canSendV1 ? (
                      <button type="button" className="link" disabled={busy} onClick={() => void create(signer, r)}>
                        Create account
                      </button>
                    ) : (
                      <span className="meta"> This wallet can’t sign v1 transactions, so it can’t create the account.</span>
                    )
                  }
                </WithSigner>
              )}
            </li>
          ))}
        </ul>
      )}

      {errors.length > 0 && (
        <div className="notice notice-error">
          {errors.map((e) => (
            <div key={e}>{e}</div>
          ))}
        </div>
      )}

      <div className="actions">
        <button type="button" disabled={busy || rows.length === 0} onClick={() => void check()}>
          Check on the network (1 credit)
        </button>
        <button type="button" disabled={rows.length === 0} onClick={() => onUse(rows.map((r) => r.vectorAddress))}>
          Use as guardian list
        </button>
        {status && <span className="meta">{status}</span>}
      </div>
    </section>
  );
}
