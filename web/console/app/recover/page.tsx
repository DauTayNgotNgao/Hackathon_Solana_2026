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

  // Watcher gắn link /recover/?guard=<địa chỉ> vào tin báo.
  useEffect(() => {
    setInput(new URLSearchParams(window.location.search).get("guard") ?? "");
  }, []);

  async function read(address: Address): Promise<Loaded> {
    const guard = await loadGuard(rpc, address);
    if (!guard) throw new Error("Địa chỉ này không phải một Authority Guard trên devnet.");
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

  const open = () =>
    run("Đang đọc Guard…", async () => {
      setLoaded(null);
      setRecovered(null);
      if (!isAddress(input.trim())) throw new Error("Địa chỉ Guard không hợp lệ.");
      await read(input.trim() as Address);
    });

  /** Gửi, chờ xác nhận, rồi đọc lại chain. */
  async function sendAndRead(signer: TransactionSendingSigner, instruction: Instruction, address: Address): Promise<Loaded> {
    setStatus("Mời ký trong ví…");
    const signature = await sendWithWallet(rpc, signer, [instruction]);
    setStatus("Đang chờ xác nhận…");
    const result = await waitForConfirmation(rpc, signature);
    if (result !== "confirmed") throw new Error(result === "failed" ? "Giao dịch thất bại." : "Hết thời gian chờ xác nhận.");
    setStatus("Đang đọc lại chain…");
    return read(address);
  }

  const lockdown = (signer: TransactionSendingSigner, g: Loaded) =>
    run("Đang bật lockdown…", async () => {
      const after = await sendAndRead(signer, buildLockdown(g.address, signer), g.address);
      if (after.guard.mode !== MODE_LOCKDOWN) throw new Error("Giao dịch đã xác nhận nhưng Guard chưa ở lockdown.");
    });

  const propose = (signer: TransactionSendingSigner, g: Loaded) =>
    run("Đang tạo đề xuất Unlock…", async () => {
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
    run("Đang duyệt…", async () => {
      if (!isConfirmed(confirmApprove[p.address] ?? "", p.newOperator)) return;
      await sendAndRead(signer, buildApprove(g.address, p.address, signer), g.address);
    });

  const execute = (signer: TransactionSendingSigner, g: Loaded, p: UnlockProposal) =>
    run("Đang thực thi…", async () => {
      const after = await sendAndRead(signer, await buildUnlockExecute(g.address, p.address), g.address);
      if (!isRecovered(after.guard, p.newOperator)) throw new Error("Giao dịch đã xác nhận nhưng Guard chưa về Normal với operator mới.");
      setRecovered(p.newOperator);
    });

  const guard = loaded?.guard;
  const locked = guard?.mode === MODE_LOCKDOWN;
  const walletIsGuardian = Boolean(guard && wallet && isGuardian(guard, wallet));
  const candidate = guard && newOperator.trim() ? validateNewOperator(guard, newOperator) : null;

  return (
    <>
      <h1>Phục hồi khi khoá operator bị lộ</h1>
      <p className="lede">
        Guardian bật lockdown để chặn mọi đề xuất của operator, rồi mở khoá với một operator mới. Quyền của dự án nằm trong Guard
        suốt quá trình này.
      </p>
      <div className="notice">
        Trang này ký bằng ví, dùng cho guardian là ví Ed25519. Guardian Falcon ký ở máy của họ; Console không nhận khoá riêng.
      </div>

      <section className="card">
        <label htmlFor="guard">Guard</label>
        <input id="guard" value={input} onChange={(e) => setInput(e.target.value)} />
        <div className="actions">
          <button type="button" onClick={open} disabled={busy || !input}>
            {loaded ? "Đọc lại" : "Mở Guard"}
          </button>
        </div>
      </section>

      {loaded && guard && (
        <section className="card">
          <h2>{locked ? "Guard đang lockdown" : "Guard đang hoạt động bình thường"}</h2>
          <p className="meta">
            <a href={explorerUrl(loaded.address)} target="_blank" rel="noreferrer">
              Xem trên explorer
            </a>
          </p>
          <p>
            Operator hiện tại: <code>{guard.operator}</code>
          </p>
          <p>
            {guard.guardianCount} guardian, cần {guard.guardianThreshold} phiếu. Thời gian chờ của guardian:{" "}
            {guard.guardianDelay.toString()} giây.
            {guard.guardianCount >= 2 && ` Vá khẩn cấp cần ${guard.fastTrackThreshold || guard.guardianCount} phiếu.`}
          </p>
          {!wallet && <p className="meta">Kết nối ví của guardian để tiếp tục.</p>}
          {wallet && !walletIsGuardian && <p className="meta">Ví đang kết nối không phải guardian của Guard này.</p>}
        </section>
      )}

      {recovered && (
        <div className="notice ok">
          Đã phục hồi: Guard về trạng thái bình thường, operator mới là <code>{recovered}</code>. Khoá cũ không đề xuất được nữa.
        </div>
      )}

      {loaded && guard && account && (
        <WithSigner account={account}>
          {(signer) => (
            <>
              {!locked && !recovered && walletIsGuardian && (
                <section className="card">
                  <h2>Bật lockdown</h2>
                  <p className="meta">
                    Một guardian là đủ. Mọi đề xuất đang chờ mất hiệu lực, và operator không làm được gì cho tới khi các guardian mở
                    khoá.
                  </p>
                  <button type="button" disabled={busy} onClick={() => lockdown(signer, loaded)}>
                    Bật lockdown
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
                      <h2>Đề xuất Unlock #{p.index.toString()}</h2>
                      <p>
                        Operator mới: <code>{p.newOperator}</code>
                      </p>
                      <p className="meta">
                        Do <code>{p.proposer}</code> đề xuất. {p.approvals}/{guard.guardianThreshold} phiếu. Thực thi được từ{" "}
                        {new Date(Number(p.eta) * 1_000).toLocaleString("vi-VN")}.
                      </p>
                      {walletIsGuardian && !approved && (
                        <>
                          <p className="hint">Hỏi lại các guardian khác qua một kênh riêng xem địa chỉ này có đúng không trước khi duyệt.</p>
                          <label htmlFor={`approve-${p.address}`}>Gõ lại 4 ký tự cuối của operator mới</label>
                          <input
                            id={`approve-${p.address}`}
                            value={typed}
                            onChange={(e) => setConfirmApprove({ ...confirmApprove, [p.address]: e.target.value })}
                            autoComplete="off"
                            maxLength={8}
                          />
                        </>
                      )}
                      <div className="actions">
                        {walletIsGuardian && !approved && (
                          <button
                            type="button"
                            disabled={busy || !isConfirmed(typed, p.newOperator)}
                            onClick={() => approve(signer, loaded, p)}
                          >
                            Duyệt
                          </button>
                        )}
                        {enough && (
                          <button type="button" disabled={busy || p.state !== "ready"} onClick={() => execute(signer, loaded, p)}>
                            Thực thi Unlock
                          </button>
                        )}
                        {enough && p.state !== "ready" && <span className="meta">Chưa hết thời gian chờ. Bấm Đọc lại khi tới giờ.</span>}
                      </div>
                    </section>
                  );
                })}

              {locked && walletIsGuardian && (
                <section className="card">
                  <h2>Đề xuất Unlock với operator mới</h2>
                  <p className="meta">Dùng một khoá vừa tạo, chưa từng nằm trên máy đã bị lộ. Đề xuất này tính luôn là một phiếu của cậu.</p>
                  <label htmlFor="operator">Operator mới</label>
                  <input id="operator" value={newOperator} onChange={(e) => setNewOperator(e.target.value)} autoComplete="off" />
                  {candidate && !candidate.ok && <p className="hint">{candidate.reason}</p>}
                  <label htmlFor="confirm">Gõ lại 4 ký tự cuối của operator mới</label>
                  <input id="confirm" value={confirmPropose} onChange={(e) => setConfirmPropose(e.target.value)} autoComplete="off" maxLength={8} />
                  <div className="actions">
                    <button
                      type="button"
                      disabled={busy || !candidate?.ok || !isConfirmed(confirmPropose, candidate.operator)}
                      onClick={() => propose(signer, loaded)}
                    >
                      Tạo đề xuất Unlock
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
    </>
  );
}
