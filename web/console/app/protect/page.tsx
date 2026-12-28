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
import { WithSigner, useWalletAccount, useWalletAddress } from "../wallet";

type Squads = Extract<SquadsCheck, { ok: true }>;
type Checked = { eligibility: Eligibility; guard: Address; authorityPda: Address; squads: Squads | null; gaps: string[] };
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
      if (!isAddress(target.trim())) throw new Error("Địa chỉ program hoặc mint không hợp lệ.");
      if (!isAddress(guard.trim())) throw new Error("Địa chỉ Guard không hợp lệ.");
      const guardAddress = guard.trim() as Address;
      if (!(await loadGuard(rpc, guardAddress))) throw new Error("Địa chỉ này không phải một Authority Guard trên devnet.");
      const live = await readLiveAuthority(rpc, target.trim());
      const authorityPda = await authorityPdaOf(guardAddress);
      const gaps = mintGaps(live, authorityType, authorityPda);
      if (!useSquads) {
        setChecked({ eligibility: checkEligibility(live, wallet, authorityType), guard: guardAddress, authorityPda, squads: null, gaps });
        return;
      }
      // C8: quyền nằm trong vault Squads; ví đang kết nối là member tạo đề xuất.
      if (!isAddress(multisigAddress.trim())) throw new Error("Địa chỉ multisig Squads không hợp lệ.");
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
        memo: "Chuyển quyền vào Authority Guard",
      });
      setStatus("Mời ký trong ví…");
      const signature = await sendWithWallet(rpc, signer, instructions);
      setStatus("Đang chờ xác nhận…");
      const result = await waitForConfirmation(rpc, signature);
      if (result !== "confirmed") throw new Error(result === "failed" ? "Giao dịch thất bại." : "Hết thời gian chờ xác nhận.");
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
      setStatus("Mời ký trong ví…");
      const signature = await sendWithWallet(rpc, signer, [instruction]);
      setStatus("Đang chờ xác nhận…");
      const result = await waitForConfirmation(rpc, signature);
      if (result !== "confirmed") throw new Error(result === "failed" ? "Giao dịch thất bại." : "Hết thời gian chờ xác nhận.");
      setStatus("Đang đọc lại chain…");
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
  const confirmed = eligible ? isConfirmed(confirmInput, eligible.target.address) : false;

  return (
    <>
      <h1>Chuyển quyền vào Guard</h1>
      <p className="lede">Đưa upgrade authority của program, hoặc quyền của mint, vào Authority PDA của một Guard. Chỉ trên devnet.</p>

      <section className="card">
        <label htmlFor="target">Program hoặc mint</label>
        <input id="target" value={target} onChange={(e) => setTarget(e.target.value)} />
        <label htmlFor="guard">Guard</label>
        <input id="guard" value={guard} onChange={(e) => setGuard(e.target.value)} placeholder="Địa chỉ Guard (tạo ở trang Tạo Guard)" />
        <label htmlFor="kind">Nếu là mint, chuyển quyền nào</label>
        <select id="kind" value={authorityType} onChange={(e) => setAuthorityType(Number(e.target.value) as TokenAuthority)}>
          {TOKEN_AUTHORITIES.map((kind) => (
            <option key={kind} value={kind}>
              {authorityLabel(kind)}
              {kind >= TokenAuthority.PermanentDelegate ? " (Token-2022)" : ""}
            </option>
          ))}
        </select>
        <label className="inline">
          <input type="checkbox" checked={useSquads} onChange={(e) => setUseSquads(e.target.checked)} /> Quyền đang ở vault Squads
        </label>
        {useSquads && (
          <>
            <label htmlFor="ms">Multisig Squads</label>
            <input id="ms" value={multisigAddress} onChange={(e) => setMultisigAddress(e.target.value)} placeholder="Địa chỉ multisig (không phải vault)" />
            <p className="hint">Console tạo đề xuất trong Squads; các member khác duyệt và thực thi trong app Squads.</p>
          </>
        )}
        <div className="actions">
          <button type="button" onClick={check} disabled={busy || !target || !guard}>
            Kiểm tra
          </button>
          {!wallet && <span className="meta">Kết nối ví đang giữ quyền trước khi kiểm tra.</span>}
        </div>
      </section>

      {error && <div className="notice notice-error">{error}</div>}

      {checked && !checked.eligibility.ok && <div className="notice notice-warn">{checked.eligibility.reason}</div>}

      {checked && checked.gaps.length > 0 && (
        <div className="notice notice-warn">
          <strong>Mint này còn quyền nằm ngoài Guard.</strong> Ai giữ các quyền dưới đây vẫn dùng được ngay, không qua time lock:
          <ul>
            {checked.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </div>
      )}

      {checked && eligible && !verification && !proposed && (
        <section className="card">
          <h2>Trước và sau</h2>
          <table className="diff">
            <thead>
              <tr>
                <th></th>
                <th>Trước</th>
                <th>Sau</th>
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
            Gõ lại 4 ký tự cuối của địa chỉ <code>{eligible.target.address}</code>
          </label>
          <input id="confirm" value={confirmInput} onChange={(e) => setConfirmInput(e.target.value)} autoComplete="off" maxLength={8} />
          <p className="hint">Phân biệt chữ hoa, chữ thường. Sai thì Console không tạo giao dịch.</p>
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
                      Tạo đề xuất Squads
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || !confirmed}
                      onClick={() => transfer(signer, eligible.target, checked.guard, checked.authorityPda)}
                    >
                      Chuyển quyền
                    </button>
                  )
                }
              </WithSigner>
            )}
            {!confirmed && confirmInput && <span className="meta">Chưa khớp với “{code.replace(/./g, "•")}”.</span>}
            {status && <span className="meta">{status}</span>}
          </div>
        </section>
      )}

      {proposed && eligible && checked && verification?.status !== "protected" && (
        <section className="card">
          <h2>Đã tạo đề xuất Squads #{proposed.transactionIndex.toString()}</h2>
          <p className="meta">
            Quyền chỉ chuyển khi đủ {checked.squads?.multisig.threshold} member duyệt và có người thực thi trong Squads.
          </p>
          <div className="actions">
            <a href={squadsAppUrl(proposed.multisig)} target="_blank" rel="noreferrer">
              Mở trong Squads
            </a>
            <button type="button" disabled={busy} onClick={() => recheck(eligible.target, checked.authorityPda)}>
              Kiểm tra lại
            </button>
          </div>
        </section>
      )}

      {verification?.status === "protected" && (
        <div className="notice ok">
          Đã bảo vệ: chain đọc ra authority là <code>{verification.authorityPda}</code> (Authority PDA của Guard).{" "}
          <a href={explorerUrl(checked?.eligibility.ok ? checked.eligibility.target.address : "")} target="_blank" rel="noreferrer">
            Xem trên explorer
          </a>
        </div>
      )}
      {verification?.status === "not_protected" && proposed && (
        <div className="notice notice-warn">
          Chưa chuyển: chain vẫn đọc ra authority là {verification.holder ?? "không ai"}. Đề xuất Squads có thể còn chờ duyệt hoặc thực thi.
        </div>
      )}
      {verification?.status === "not_protected" && !proposed && (
        <div className="notice notice-error">
          Giao dịch đã xác nhận nhưng chain vẫn đọc ra authority là {verification.holder ?? "không ai"}. Kiểm tra lại trên explorer.
        </div>
      )}
    </>
  );
}
