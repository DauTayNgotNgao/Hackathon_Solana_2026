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
  unknown: "chưa kiểm tra",
  missing: "chưa có trên mạng",
  ready: "đã có",
  foreign: "địa chỉ đã bị tài khoản khác dùng",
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
      setStatus(`Mời ký trong ví (tạo tài khoản Vector của ${row.name}, giao dịch v1)…`);
      const signature = await sendWithWallet(rpc, signer, buildVectorInitialize(row.identity, signer.address), 1);
      setStatus("Đang chờ xác nhận…");
      const result = await waitForConfirmation(rpc, signature);
      if (result !== "confirmed") throw new Error(result === "failed" ? "Giao dịch thất bại." : "Hết thời gian chờ xác nhận.");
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
      <h2>Tài khoản Vector của guardian</h2>
      <p className="meta">
        Chọn file <code>&lt;tên&gt;.pub.json</code> do <code>falcon-keygen</code> in ra (chỉ phần công khai). Console tính lại
        địa chỉ Vector từ khoá công khai và tạo tài khoản nếu mạng chưa có. Ví của cậu trả phí; guardian không cần ký.
      </p>
      <label htmlFor="pubfiles">File công khai của guardian</label>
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
                        Tạo tài khoản
                      </button>
                    ) : (
                      <span className="meta"> Ví này chưa ký được giao dịch v1, chưa tạo được.</span>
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
          Kiểm tra trên mạng (1 credit)
        </button>
        <button type="button" disabled={rows.length === 0} onClick={() => onUse(rows.map((r) => r.vectorAddress))}>
          Dùng làm danh sách guardian
        </button>
        {status && <span className="meta">{status}</span>}
      </div>
    </section>
  );
}
