"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { LiveAuthority } from "@/lib/authorities";
import { lookup, type LiveReason, type LookupResult } from "@/lib/lookup";
import { CreditMeter, DEFAULT_BUDGET, LOOKUP_RPC_URL, createCountedRpc, type Usage } from "@/lib/rpc";
import { capturedAt, loadSnapshot, type ProgramRisk, type SnapshotResult } from "@/lib/scanner";

const TIER_CLASS: Record<string, string> = { "Đỏ": "tier-red", "Vàng": "tier-amber", "Thấp": "tier-green" };

const REASON_TEXT: Record<LiveReason, string> = {
  not_in_scanner: "Program không có trong dữ liệu Scanner: đọc trực tiếp từ chain.",
  stale_snapshot: "Dữ liệu Scanner cũ hơn 24 giờ: đọc lại authority từ chain.",
  no_snapshot: "Chưa có dữ liệu Scanner: đọc trực tiếp từ chain.",
};

function Tier({ tier }: { tier: string | null }) {
  const label = tier ?? "Chưa xác định";
  return <span className={`tier ${TIER_CLASS[label] ?? "tier-grey"}`}>{label}</span>;
}

function usd(value: number | null) {
  return value === null ? "—" : value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function ScannerCard({ record }: { record: ProgramRisk }) {
  return (
    <section className="card">
      <h2>Theo Scanner</h2>
      <dl>
        <dt>Dự án</dt>
        <dd>{record.evidence.project ?? "Chưa gán nhãn"}</dd>
        <dt>Hạng rủi ro</dt>
        <dd>
          {record.assessment_status === "revoked" ? <span className="tier tier-green">Đã khoá vĩnh viễn</span> : <Tier tier={record.tier} />}
        </dd>
        <dt>Rủi ro (V · k_pq · k_active)</dt>
        <dd>{usd(record.risk)}</dd>
        <dt>Giá trị V</dt>
        <dd>{usd(record.v)}</dd>
        <dt>Khoá giữ quyền nâng cấp</dt>
        <dd>{record.key ? <code>{record.key}</code> : "Không ai (đã khoá)"}</dd>
        <dt>Cấu trúc khoá</dt>
        <dd>{record.structure ?? "—"}</dd>
        {record.assessment_status === "insufficient_data" && (
          <>
            <dt>Thiếu dữ liệu</dt>
            <dd>{record.missing_reasons.join(", ")}</dd>
          </>
        )}
      </dl>
    </section>
  );
}

function LiveCard({ live, reason }: { live: LiveAuthority; reason: LiveReason | null }) {
  return (
    <section className="card">
      <h2>Trên chain (đọc trực tiếp)</h2>
      {reason && <p className="meta">{REASON_TEXT[reason]}</p>}
      <dl>
        {live.kind === "not_found" && (
          <>
            <dt>Kết quả</dt>
            <dd>Không có account ở địa chỉ này.</dd>
          </>
        )}
        {live.kind === "program_upgradeable" && (
          <>
            <dt>Loại</dt>
            <dd>Program nâng cấp được (loader v3)</dd>
            <dt>Upgrade authority</dt>
            <dd>{live.upgradeAuthority ? <code>{live.upgradeAuthority}</code> : "Không ai (đã khoá vĩnh viễn)"}</dd>
            <dt>Nâng cấp lần cuối ở slot</dt>
            <dd>{live.lastDeploySlot.toString()}</dd>
          </>
        )}
        {live.kind === "program_upgradeable_missing_data" && (
          <>
            <dt>Loại</dt>
            <dd>Program loader v3 nhưng không đọc được ProgramData</dd>
          </>
        )}
        {live.kind === "program_immutable" && (
          <>
            <dt>Loại</dt>
            <dd>Program không nâng cấp được (loader cũ)</dd>
          </>
        )}
        {live.kind === "mint" && (
          <>
            <dt>Loại</dt>
            <dd>Mint {live.tokenProgram.startsWith("Tokenz") ? "Token-2022" : "SPL Token"}</dd>
            <dt>Mint authority</dt>
            <dd>{live.mintAuthority ? <code>{live.mintAuthority}</code> : "Không ai"}</dd>
            <dt>Freeze authority</dt>
            <dd>{live.freezeAuthority ? <code>{live.freezeAuthority}</code> : "Không ai"}</dd>
            {live.permanentDelegate && (
              <>
                <dt>Permanent delegate</dt>
                <dd>
                  <code>{live.permanentDelegate}</code>
                </dd>
              </>
            )}
          </>
        )}
        {live.kind === "other" && (
          <>
            <dt>Loại</dt>
            <dd>
              Account thường, chủ sở hữu <code>{live.owner}</code>
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}

export default function LookupPage() {
  const meter = useMemo(() => new CreditMeter({ name: "lookup", budget: DEFAULT_BUDGET }), []);
  const rpc = useMemo(() => createCountedRpc(LOOKUP_RPC_URL, meter), [meter]);
  const [snapshot, setSnapshot] = useState<SnapshotResult | null>(null);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<LookupResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [usage, setUsage] = useState<Usage | null>(null);

  useEffect(() => {
    loadSnapshot().then(setSnapshot);
    setUsage(meter.usage());
  }, [meter]);

  async function run(value: string) {
    if (!snapshot) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await lookup(value, snapshot, rpc));
    } catch (e) {
      setResult(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUsage(meter.usage());
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void run(query);
  }

  const at = snapshot?.status === "ready" ? capturedAt(snapshot.data) : null;

  return (
    <>
      <h1 className="hero">Ai đang giữ quyền nâng cấp program của bạn?</h1>
      <p className="lede">Nhập địa chỉ program, mint, hoặc tên dự án để xem khoá nào kiểm soát nó và rủi ro lượng tử của khoá đó.</p>
      <form className="search" onSubmit={onSubmit}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Ví dụ: JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 hoặc Raydium"
          aria-label="Địa chỉ hoặc tên dự án"
        />
        <button type="submit" disabled={busy || !snapshot || !query.trim()}>
          {busy ? "Đang tra…" : "Tra cứu"}
        </button>
      </form>
      <p className="meta">
        {snapshot === null && "Đang tải dữ liệu Scanner…"}
        {snapshot?.status === "ready" &&
          `Dữ liệu Scanner: ${Object.keys(snapshot.data.programs).length} program, chụp ${at ? at.toLocaleString("vi-VN") : "không rõ thời điểm"}${snapshot.data.snapshot.slot ? `, slot ${snapshot.data.snapshot.slot}` : ""}.`}
        {snapshot?.status === "missing_snapshot" && "Chưa có dữ liệu Scanner: chỉ đọc trực tiếp từ chain."}
        {snapshot?.status === "invalid_snapshot" && "File dữ liệu Scanner bị lỗi: chỉ đọc trực tiếp từ chain."}
      </p>

      {error && <div className="notice notice-error">{error}</div>}

      {result?.kind === "address" && (
        <>
          {result.authorityChanged && (
            <div className="notice notice-warn">Upgrade authority trên chain khác với dữ liệu Scanner: quyền đã đổi sau lần quét.</div>
          )}
          {result.scanner && <ScannerCard record={result.scanner} />}
          {result.live && <LiveCard live={result.live} reason={result.liveReason} />}
        </>
      )}

      {result?.kind === "project" && (
        <section className="card">
          <h2>Kết quả theo tên dự án “{result.query}”</h2>
          {result.matches.length === 0 ? (
            <p className="meta">Không có dự án nào khớp trong dữ liệu Scanner.</p>
          ) : (
            <ul className="matches">
              {result.matches.map(({ programId, record }) => (
                <li key={programId}>
                  <button
                    className="link"
                    type="button"
                    onClick={() => {
                      setQuery(programId);
                      void run(programId);
                    }}
                  >
                    {record.evidence.project} · <code>{programId}</code>
                  </button>
                  <Tier tier={record.assessment_status === "revoked" ? "Thấp" : record.tier} />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {!result && !error && (
        <div className="paths">
          <Link href="/drill">
            <strong>Xem một vụ tấn công bị chặn</strong>
            <span>Diễn tập trên devnet: khoá bị lộ, guardian Falcon-512 khoá lại, rồi đổi khoá mới.</span>
          </Link>
          <Link href="/guard/new">
            <strong>Tạo Authority Guard</strong>
            <span>Đặt time lock và nhóm guardian đứng trước upgrade authority hoặc mint authority.</span>
          </Link>
        </div>
      )}

      {usage && (
        <footer className="usage">
          RPC tra cứu: {LOOKUP_RPC_URL} · đã dùng {usage.used}/{usage.limit} credit tháng {usage.month} (dừng ở 80% của {usage.budget}).
        </footer>
      )}
    </>
  );
}
