import type { Sender } from "../store.js";

export function discord(webhooks: ReadonlyMap<string, string>, transport: typeof fetch = fetch): Sender {
  return async (destination, message) => {
    const url = webhooks.get(destination);
    if (!url) throw new Error("Unknown Discord destination");
    try {
      const endpoint = new URL(url);
      endpoint.searchParams.set("wait", "true");
      const response = await transport(endpoint, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: message, allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return;
    } catch {
      // Keep the webhook URL out of error reports.
    }
    throw new Error("Discord delivery failed");
  };
}
