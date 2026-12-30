"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { LiveAuthority } from "@/lib/authorities";
import { lookup, type LiveReason, type LookupResult } from "@/lib/lookup";
import { CreditMeter, DEFAULT_BUDGET, LOOKUP_RPC_URL, createCountedRpc, type Usage } from "@/lib/rpc";
import { capturedAt, loadSnapshot, type ProgramRisk, type SnapshotResult } from "@/lib/scanner";
import { Reveal } from "./reveal";

/** Khoá là giá trị hạng trong dữ liệu Scanner (docs/data-contract.md). */
const TIERS: Record<string, [label: string, className: string]> = {
  "Đỏ": ["High", "tier-red"],
  "Vàng": ["Medium", "tier-amber"],
  "Thấp": ["Low", "tier-green"],
};

const REASON_TEXT: Record<LiveReason, string> = {
  not_in_scanner: "This program is not in the Scanner data, so this comes straight from the chain.",
  stale_snapshot: "The Scanner data is more than 24 hours old, so the authority was read again from the chain.",
  no_snapshot: "There is no Scanner data yet, so this comes straight from the chain.",
};

function Tier({ tier }: { tier: string | null }) {
  const [label, className] = (tier && TIERS[tier]) || ["Unknown", "tier-grey"];
  return <span className={`tier ${className}`}>{label}</span>;
}

function usd(value: number | null) {
  return value === null ? "—" : value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function ScannerCard({ record }: { record: ProgramRisk }) {
  return (
    <section className="card">
      <h2>From the Scanner</h2>
      <dl>
        <dt>Project</dt>
        <dd>{record.evidence.project ?? "Not labelled"}</dd>
        <dt>Risk tier</dt>
        <dd>
          {record.assessment_status === "revoked" ? <span className="tier tier-green">Locked for good</span> : <Tier tier={record.tier} />}
        </dd>
        <dt>Risk (V · k_pq · k_active)</dt>
        <dd>{usd(record.risk)}</dd>
        <dt>Value (V)</dt>
        <dd>{usd(record.v)}</dd>
        <dt>Key holding the upgrade authority</dt>
        <dd>{record.key ? <Reveal value={record.key} /> : "No one (locked)"}</dd>
        <dt>Key structure</dt>
        <dd>{record.structure ?? "—"}</dd>
        {record.assessment_status === "insufficient_data" && (
          <>
            <dt>Missing data</dt>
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
      <h2>On chain (read live)</h2>
      {reason && <p className="meta">{REASON_TEXT[reason]}</p>}
      <dl>
        {live.kind === "not_found" && (
          <>
            <dt>Result</dt>
            <dd>There is no account at this address.</dd>
          </>
        )}
        {live.kind === "program_upgradeable" && (
          <>
            <dt>Type</dt>
            <dd>Upgradeable program (loader v3)</dd>
            <dt>Upgrade authority</dt>
            <dd>{live.upgradeAuthority ? <Reveal value={live.upgradeAuthority} /> : "No one (locked for good)"}</dd>
            <dt>Last upgraded at slot</dt>
            <dd>{live.lastDeploySlot.toString()}</dd>
          </>
        )}
        {live.kind === "program_upgradeable_missing_data" && (
          <>
            <dt>Type</dt>
            <dd>Loader v3 program, but its ProgramData could not be read</dd>
          </>
        )}
        {live.kind === "program_immutable" && (
          <>
            <dt>Type</dt>
            <dd>Program that can’t be upgraded (old loader)</dd>
          </>
        )}
        {live.kind === "mint" && (
          <>
            <dt>Type</dt>
            <dd>Mint {live.tokenProgram.startsWith("Tokenz") ? "Token-2022" : "SPL Token"}</dd>
            <dt>Mint authority</dt>
            <dd>{live.mintAuthority ? <Reveal value={live.mintAuthority} /> : "No one"}</dd>
            <dt>Freeze authority</dt>
            <dd>{live.freezeAuthority ? <Reveal value={live.freezeAuthority} /> : "No one"}</dd>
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
            <dt>Type</dt>
            <dd>
              Regular account, owned by <code>{live.owner}</code>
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
      <h1 className="hero">Who can upgrade your program?</h1>
      <p className="lede">Enter a program address, a mint, or a project name to see which key controls it and how exposed that key is to quantum attacks.</p>
      <form className="search" data-busy={busy} onSubmit={onSubmit}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="For example: JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 or Raydium"
          aria-label="Address or project name"
        />
        <button type="submit" disabled={busy || !snapshot || !query.trim()}>
          {busy ? "Looking up…" : "Look up"}
        </button>
      </form>
      <p className="meta">
        {snapshot === null && "Loading Scanner data…"}
        {snapshot?.status === "ready" &&
          `Scanner data: ${Object.keys(snapshot.data.programs).length} programs, captured ${at ? at.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "at an unknown time"}${snapshot.data.snapshot.slot ? `, slot ${snapshot.data.snapshot.slot}` : ""}.`}
        {snapshot?.status === "missing_snapshot" && "No Scanner data yet: reading from the chain only."}
        {snapshot?.status === "invalid_snapshot" && "The Scanner data file is broken: reading from the chain only."}
      </p>

      {error && <div className="notice notice-error">{error}</div>}

      {result?.kind === "address" && (
        <>
          {result.authorityChanged && (
            <div className="notice notice-warn">The upgrade authority on chain differs from the Scanner data: it changed after the scan.</div>
          )}
          {result.scanner && <ScannerCard record={result.scanner} />}
          {result.live && <LiveCard live={result.live} reason={result.liveReason} />}
        </>
      )}

      {result?.kind === "project" && (
        <section className="card">
          <h2>Projects matching “{result.query}”</h2>
          {result.matches.length === 0 ? (
            <p className="meta">No matching project in the Scanner data.</p>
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
            <strong>Watch an attack get stopped</strong>
            <span>A devnet drill: a key leaks, a Falcon-512 guardian locks the Guard, then a new key takes over.</span>
          </Link>
          <Link href="/guard/new">
            <strong>Create an Authority Guard</strong>
            <span>Put a time lock and a group of guardians in front of an upgrade or mint authority.</span>
          </Link>
        </div>
      )}

      {usage && (
        <footer className="usage">
          Lookup RPC: {LOOKUP_RPC_URL} · {usage.used}/{usage.limit} credits used in {usage.month} (stops at 80% of {usage.budget}).
        </footer>
      )}
    </>
  );
}
