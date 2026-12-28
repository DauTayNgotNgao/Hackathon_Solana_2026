import { address } from "@solana/kit";
import type { AlertConfig, Routes } from "./alerts.js";
import type { ExpectationConfig } from "./expectations.js";
import { telegram } from "./channels/telegram.js";
import { discord } from "./channels/discord.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

// Guard decoder checked against real program accounts (test/guard-account.test.ts); `npm run watch` may send.
export const liveEnabled = true;

export function watcherDirectory() {
  const base = "../../";
  const repo = fileURLToPath(new URL(base, import.meta.url));
  return resolve(repo, process.env.LOCAL_DIR || "local", "watcher");
}

export interface Settings {
  credit_budget_monthly: number;
  prices: { getMultipleAccounts: number };
  retries: number;
  timeout_ms: number;
  backoff_ms: number;
}

export function validateSettings(settings: Settings) {
  const { credit_budget_monthly, prices, retries, timeout_ms, backoff_ms } = settings;
  const positive = [credit_budget_monthly, prices?.getMultipleAccounts, timeout_ms, backoff_ms];
  if (!positive.every((v) => Number.isSafeInteger(v) && v > 0)
      || credit_budget_monthly > 1_000_000 || !Number.isInteger(retries) || retries < 0 || retries > 5
      || timeout_ms > 120_000 || backoff_ms > 30_000) {
    throw new Error("Invalid watcher limits");
  }
}

/** Program hoặc quyền của mint mà Guard giữ, khai báo tay (bổ sung cho tự dò; bắt buộc với quyền trong extension). */
export type ProtectedSetting = { program: string } | { mint: string; authority?: string };

interface GuardSettings extends AlertConfig {
  address: string;
  guardians: (Routes & { address: string })[];
  protected?: ProtectedSetting[];
}

export function guardRouting(config: GuardSettings) {
  const guard = address(config.address);
  const routes = new Map(config.guardians.map((guardian) => {
    const contacts = [guardian.primary, ...guardian.additional];
    for (const contact of contacts) {
      if (!["telegram", "discord"].includes(contact.channel) || !contact.destination?.trim()) {
        throw new Error("Invalid guardian destination");
      }
    }
    for (const identity of guardian.identities ?? []) {
      if (!["telegram", "discord"].includes(identity.channel) || !identity.userId?.trim()) {
        throw new Error("Invalid guardian identity");
      }
    }
    return [address(guardian.address), guardian] as const;
  }));
  if (routes.size !== config.guardians.length || !config.name.trim()) throw new Error("Invalid Guard routes");
  return { guard, config, routes };
}

export function loadConfig() {
  const data = parse(readFileSync(resolve(watcherDirectory(), "watcher.config.yaml"), "utf8"));
  validateSettings(data);
  const names: string[] = [data.rpc_url_env, data.telegram_token_env, data.discord_webhook_env];
  if (!names.every((name) => typeof name === "string" && /^[A-Z][A-Z0-9_]*$/.test(name))) {
    throw new Error("Invalid environment variable name");
  }
  return data as Settings & Partial<ExpectationConfig> & { guards?: GuardSettings[]; rpc_url_env: string; telegram_token_env: string; discord_webhook_env: string };
}

export function configuredSenders(
  config: ReturnType<typeof loadConfig>,
  readEnv: (name: string) => string | undefined,
  transport: typeof fetch = fetch,
) {
  if (!liveEnabled && transport === fetch) throw new Error("Offline sender requires injected transport");
  const token = readEnv(config.telegram_token_env);
  const hook = readEnv(config.discord_webhook_env);
  if (!token || !hook) throw new Error("Channel configuration missing");
  return { telegram: telegram(token, transport), discord: discord(new Map([["main", hook]]), transport) };
}
