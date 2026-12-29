"use client";

import type { Address, TransactionSendingSigner } from "@solana/kit";
import { useEffect, useMemo, useState } from "react";
import { DAY, MAX_GUARDIANS, MIN_OPERATOR_DELAY, buildInitGuard, fastTrackChoices, guardWarnings, nextGuardId, validateGuardForm } from "@/lib/guard";
import { explorerUrl } from "@/lib/protect";
import { ACTION_RPC_URL, CreditMeter, DEFAULT_BUDGET, createCountedRpc } from "@/lib/rpc";
import { sendWithWallet, waitForConfirmation } from "@/lib/send";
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
      Tạo Guard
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
      setErrors(["Cấu hình yếu: đánh dấu ô xác nhận trước khi tạo Guard."]);
      return;
    }
    setErrors([]);
    setBusy(true);
    try {
      setStatus("Đang tìm guard_id còn trống…");
      const guardId = await nextGuardId(rpc, signer.address);
      const { guard, authority, instruction } = await buildInitGuard(signer, guardId, checked.params);
      setStatus("Mời ký trong ví…");
      const signature = await sendWithWallet(rpc, signer, [instruction]);
      setStatus("Đang chờ xác nhận…");
      const result = await waitForConfirmation(rpc, signature);
      if (result !== "confirmed") throw new Error(result === "failed" ? "Giao dịch thất bại." : "Hết thời gian chờ xác nhận.");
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
      <h1>Tạo Authority Guard</h1>
      <p className="lede">
        Guard giữ quyền thay bạn. Lệnh của operator phải chờ hết time lock; trong lúc đó guardian (khoá hậu lượng tử
        Falcon-512 qua Vector) có thể huỷ lệnh hoặc khoá Guard.
      </p>

      <GuardianAccounts rpc={rpc} account={account} onUse={(addresses) => setGuardians(addresses.join("\n"))} />

      <section className="card">
        <label htmlFor="operator">Operator</label>
        <input id="operator" value={operator} onChange={(e) => setOperator(e.target.value)} placeholder="Địa chỉ ví hoặc vault Squads" />
        <p className="hint">Người đề xuất thay đổi hằng ngày. Mặc định là ví đang kết nối.</p>

        <label htmlFor="guardians">Guardian (mỗi dòng một địa chỉ, tối đa {MAX_GUARDIANS})</label>
        <textarea id="guardians" value={guardians} onChange={(e) => setGuardians(e.target.value)} placeholder="Địa chỉ tài khoản Vector của khoá Falcon-512" />
        <p className="hint">
          Mỗi guardian là địa chỉ tài khoản Vector, tạo từ khoá công khai Falcon-512. Console không bao giờ nhận khoá riêng.
        </p>

        <div className="row">
          <div>
            <label htmlFor="threshold">Threshold</label>
            <input id="threshold" type="number" min={1} max={MAX_GUARDIANS} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} />
            <p className="hint">Số guardian cần đồng ý khi Guard đang lockdown.</p>
          </div>
          <div>
            <label htmlFor="opdelay">Time lock của operator (ngày)</label>
            <input id="opdelay" type="number" step="0.5" value={operatorDays} onChange={(e) => setOperatorDays(Number(e.target.value))} />
            <p className="hint">Thời gian guardian có để phát hiện lệnh lạ.</p>
          </div>
          <div>
            <label htmlFor="gdelay">Time lock của guardian (giờ)</label>
            <input id="gdelay" type="number" step="1" value={guardianHours} onChange={(e) => setGuardianHours(Number(e.target.value))} />
            <p className="hint">Chờ trước khi lệnh của guardian chạy.</p>
          </div>
          <div>
            <label htmlFor="fasttrack">Vá khẩn cấp cần</label>
            <select id="fasttrack" value={fastTrackThreshold} onChange={(e) => setFastTrack(Number(e.target.value))}>
              <option value={0}>Mọi guardian</option>
              {choices.map((k) => (
                <option key={k} value={k}>
                  {k}/{guardianList.length} guardian
                </option>
              ))}
            </select>
            <p className="hint">
              Đủ phiếu thì nâng cấp program chạy ngay, không chờ time lock. Chọn mức thấp hơn cần từ 3 guardian. Chuyển
              quyền và đổi cấu hình luôn cần mọi guardian.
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
            <strong>Cấu hình này yếu.</strong>
            <ul>
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
            <label>
              <input type="checkbox" checked={acceptWeak} onChange={(e) => setAcceptWeak(e.target.checked)} /> Tôi hiểu và vẫn muốn tạo Guard với cấu hình này
            </label>
          </div>
        )}

        <div className="actions">
          {account ? (
            <WithSigner account={account}>
              {(signer) => <CreateButton signer={signer} onSubmit={submit} disabled={busy || !checked.ok || blockedByWarnings} />}
            </WithSigner>
          ) : (
            <span className="meta">Kết nối ví để tạo Guard.</span>
          )}
          {status && <span className="meta">{status}</span>}
        </div>
      </section>

      {created && (
        <section className="card">
          <h2>Đã tạo Guard</h2>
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
            <a href={`/protect/?guard=${created.guard}`}>Chuyển quyền vào Guard này →</a>
          </div>
        </section>
      )}
    </>
  );
}
