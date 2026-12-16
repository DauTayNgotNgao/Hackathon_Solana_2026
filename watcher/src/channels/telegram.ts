import type { Sender } from "../store.js";

export function telegram(token: string, transport: typeof fetch = fetch): Sender {
  return async (destination, message) => {
    try {
      const response = await transport(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: destination, text: message }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok && (await response.json()).ok === true) return;
    } catch {
      // Transport errors can contain the request URL.
    }
    throw new Error("Telegram delivery failed");
  };
}
