import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isAddress } from "@solana/kit";
import { parse } from "yaml";
import { watcherDirectory } from "./config.js";
import type { Proposal } from "./guard-fixture.js";

export interface Approval {
  actor: string;
  approved_at: string;
  sha256: string;
}

export interface ExpectationConfig {
  allowed_expecters: readonly string[];
  expectation_approval: Approval;
}

export interface HashEvidence {
  expectedSha256?: string;
  buffer: string;
  sha256: string;
}

export interface Matches {
  (proposal: Proposal, now: bigint, evidence?: HashEvidence): boolean;
  expectedHash?: (proposal: Proposal, now: bigint) => string | undefined;
}
const digest = /^[a-f0-9]{64}$/;
const pubkey = (value: unknown): value is string => typeof value === "string" && isAddress(value);

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function keys(value: Record<string, unknown>, fields: string[]) {
  return fields.length === Object.keys(value).length && fields.every((field) => Object.hasOwn(value, field));
}

function complete(action: string, params: Record<string, unknown>) {
  switch (action) {
    case "UpgradeProgram":
      return keys(params, ["program", "buffer", "spill"]) && Object.values(params).every(pubkey);
    case "SetProgramAuthority":
      return keys(params, ["program", "new_authority"]) && Object.values(params).every(pubkey);
    case "SetTokenAuthority":
      return keys(params, ["mint", "authority_type", "new_authority"]) && pubkey(params.mint) &&
        pubkey(params.new_authority) && typeof params.authority_type === "string" && !!params.authority_type.trim();
    case "UpdateConfig":
      return Object.keys(params).length > 0 && Object.entries(params).every(([field, value]) => {
        switch (field) {
          case "operator": return pubkey(value);
          case "guardians": return Array.isArray(value) && value.length > 0 && value.length <= 5 &&
            value.every(pubkey) && new Set(value).size === value.length;
          case "threshold": return typeof value === "bigint" && value >= 1n && value <= 5n;
          case "fast_track_threshold": return value === 0n || (typeof value === "bigint" && value >= 2n && value <= 5n);
          case "operator_delay":
          case "guardian_delay": return typeof value === "bigint" && value >= 0n && value < 2n ** 63n;
          default: return false;
        }
      });
    default: return false;
  }
}

export function loadExpectations(config: Partial<ExpectationConfig>): Matches {
  const deny = () => false;
  try {
    const approval = config.expectation_approval;
    if (!approval || typeof approval.approved_at !== "string" ||
        !Array.isArray(config.allowed_expecters) || !approval.actor?.trim() ||
        !config.allowed_expecters.includes(approval.actor) || !/^\d{1,19}$/.test(approval.approved_at)) return deny;
    const approvedAt = BigInt(approval.approved_at);
    const bytes = readFileSync(join(watcherDirectory(), "expectations.yaml"));
    if (createHash("sha256").update(bytes).digest("hex") !== approval.sha256) return deny;
    const entries: unknown = parse(bytes.toString("utf8"), { intAsBigInt: true, maxAliasCount: 0 });
    if (!Array.isArray(entries)) return deny;

    function valid(entry: unknown, proposal: Proposal, now: bigint): entry is Record<string, unknown> {
      if (!object(entry) || entry.guard !== proposal.guard || entry.action !== proposal.action.name ||
          !object(entry.params) || !complete(proposal.action.name, entry.params) ||
          !isDeepStrictEqual(entry.params, proposal.action.params)) return false;
      const fields = ["guard", "action", "params", "reason", "valid_until"];
      const until = entry.valid_until;
      if (typeof entry.reason !== "string" || !entry.reason.trim() || typeof until !== "bigint" ||
          approvedAt >= proposal.created_at || proposal.created_at > now || now >= until ||
          until - approvedAt > 604800n) return false;
      if (entry.action !== "UpgradeProgram") return keys(entry, fields);
      return keys(entry, [...fields, "sha256"]) && typeof entry.sha256 === "string" && digest.test(entry.sha256);
    }

    const matches: Matches = (proposal, now, evidence) => entries.some((entry: unknown) => {
      if (!valid(entry, proposal, now)) return false;
      if (entry.action !== "UpgradeProgram") return true;
      return !!evidence && evidence.buffer === proposal.action.params.buffer && evidence.sha256 === entry.sha256;
    });
    matches.expectedHash = (proposal, now) => {
      const hashes = new Set<string>();
      for (const entry of entries) {
        if (valid(entry, proposal, now) && typeof entry.sha256 === "string") hashes.add(entry.sha256);
      }
      return hashes.size === 1 ? [...hashes][0] : undefined;
    };
    return matches;
  } catch {
    // Missing or malformed declarations must never suppress an alert.
    return deny;
  }
}
