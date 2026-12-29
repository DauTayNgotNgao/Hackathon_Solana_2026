import { address, type Address } from "@solana/kit";
import type { FixtureBatch } from "./batch.js";
import type { Settings } from "./config.js";
import type { Account } from "./decode.js";
import { decodeGuard, decodeProposal, proposalAddress } from "./guard-account.js";
import type { FixtureSource, Proposal } from "./guard-fixture.js";
import { MeteredRpc, RpcQuota, systemClock, type AccountTransport, type Clock, type CreditStore } from "./rpc.js";

// Read-only chain access. Nothing here signs or sends a transaction (AC11).

/** JSON-RPC `getMultipleAccounts` (base64, commitment confirmed). The URL comes from an environment variable. */
export function rpcTransport(url: string, fetchImpl: typeof fetch = fetch): AccountTransport<Account | null> {
  const endpoint = new URL(url);
  if (!["https:", "http:"].includes(endpoint.protocol)) throw new Error("Invalid RPC URL");
  return async (addresses, signal, slice) => {
    const options: Record<string, unknown> = { encoding: "base64", commitment: "confirmed" };
    if (slice) options.dataSlice = slice;
    const response = await fetchImpl(endpoint, {
      method: "POST",
      signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [addresses, options] }),
    });
    if (response.status === 429) throw new RpcQuota("RPC rate limited");
    if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
    const body = await response.json() as {
      error?: unknown;
      result?: { value?: ({ owner: string; data: [string, string] } | null)[] };
    };
    const rows = body.result?.value;
    if (body.error || !Array.isArray(rows) || rows.length !== addresses.length) throw new Error("Invalid RPC response");
    return rows.map((row) => {
      if (!row) return null;
      if (row.data?.[1] !== "base64") throw new Error("Unexpected account encoding");
      return { owner: address(row.owner), data: new Uint8Array(Buffer.from(row.data[0], "base64")) };
    });
  };
}

export interface LiveOptions {
  program: Address;
  settings: Settings;
  ledger: CreditStore;
  externalUsage: (month: string) => number | undefined;
  transport: AccountTransport<Account | null>;
  clock?: Clock;
}

/** One batch per RPC endpoint and Guard program: every Guard read in one call, Proposals in lots of 100. */
export function liveBatch({ program, settings, ledger, externalUsage, transport, clock = systemClock }: LiveOptions):
  FixtureBatch {
  const guards: AccountTransport<ReturnType<typeof decodeGuard> | null> = async (addresses, signal) => {
    const rows = await transport(addresses, signal);
    return rows.map((row, i) => row && decodeGuard(addresses[i], row, program));
  };
  const proposals: AccountTransport<Proposal | null> = async (addresses, signal) => {
    const rows = await transport(addresses, signal);
    return rows.map((row) => row && decodeProposal(row, program));
  };
  return {
    guards: new MeteredRpc(settings, ledger, externalUsage, guards, clock),
    proposals: new MeteredRpc(settings, ledger, externalUsage, proposals, clock),
    proposalAddress: (guard, index) => proposalAddress(program, guard, index),
  };
}

/**
 * Source for one Guard. On the first run (no snapshot yet) the caller passes the Proposals that were
 * already Pending, so a proposal created before the bot started is still followed (see `pendingAtStart`).
 */
export function liveSource(batch: FixtureBatch, guard: Address, initialPending?: readonly Proposal[]): FixtureSource {
  return {
    kind: "idl",
    firstIndex: 0n,
    initialPending,
    async read(indices) {
      const keys = await Promise.all(indices.map((index) => batch.proposalAddress(guard, index)));
      const rows = await batch.proposals.getMultipleAccounts(keys);
      return new Map(indices.map((index, i) => [index, rows[i]]));
    },
  };
}

/** Reads every Proposal of a Guard once (lots of 100) and keeps the Pending ones. */
export async function pendingAtStart(batch: FixtureBatch, guard: Address) {
  const [row] = await batch.guards.getMultipleAccounts([guard]);
  if (!row) throw new Error("Guard not found");
  const indices = Array.from({ length: Number(row.proposal_count) }, (_, i) => BigInt(i));
  const rows = await liveSource(batch, guard).read(indices);
  return [...rows.values()].filter((proposal): proposal is Proposal => proposal?.status === 0);
}
