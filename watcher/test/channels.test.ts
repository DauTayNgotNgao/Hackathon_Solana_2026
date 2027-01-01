import { address } from "@solana/kit";
import { expect, it, vi } from "vitest";
import { discord } from "../src/channels/discord.js";
import { telegram } from "../src/channels/telegram.js";
import { formatAlert } from "../src/alerts.js";
import { guardRouting } from "../src/config.js";

const guard = address("11111111111111111111111111111111");

it.each(["ok", "body", "malformed", "400", "429", "503", "timeout", "network"])(
  "AC14 AC20 sender matrix %s with Unicode and disabled mentions", async outcome => {
    const text = "@everyone " + "Cảnh báo 🛡".repeat(500);
    const transport = vi.fn(async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (outcome === "timeout") throw new DOMException("private transport", "TimeoutError");
      if (outcome === "network") throw Error("private transport");
      if (outcome === "malformed") return new Response("invalid");
      if (outcome === "body") return Response.json({ ok: false });
      if (outcome === "ok") return String(init?.body).includes("chat_id")
        ? Response.json({ ok: true }) : new Response(null, { status: 204 });
      return new Response(null, { status: Number(outcome) });
    });
    const tg = telegram("fixture", transport)("chat", text);
    if (outcome === "ok") await tg;
    else await expect(tg).rejects.toThrow(/^Telegram delivery failed$/);
    const dc = discord(new Map([["main", "https://example.invalid/"]]), transport)("main", text);
    if (["ok", "body", "malformed"].includes(outcome)) await dc;
    else await expect(dc).rejects.toThrow(/^Discord delivery failed$/);
    expect(transport).toHaveBeenCalledTimes(2);
    const [first, second] = transport.mock.calls;
    for (const [, options] of transport.mock.calls) {
      expect(options?.redirect).toBe("error");
      expect(options?.signal).toBeDefined();
    }
    expect(JSON.parse(String(first[1]?.body))).toEqual({ chat_id: "chat", text });
    expect(JSON.parse(String(second[1]?.body))).toEqual({ content: text, allowed_mentions: { parse: [] } });
  });

it("AC14 rejects blank destinations and duplicate guardian mappings", () => {
  const route = { address: guard, primary: { channel: "telegram" as const, destination: " " }, additional: [] };
  expect(() => guardRouting({ address: guard, name: "demo", guardians: [route] })).toThrow();
  route.primary.destination = "fixture";
  expect(() => guardRouting({ address: guard, name: "demo", guardians: [route, route] })).toThrow();
});

it.each(["http://example.invalid/{guard}", "https://user@example.invalid/{guard}", "https://example.invalid/",
  "https://example.invalid/{guard}?callback=demo", "https://example.invalid/{guard}?token=fixture",
  "https://example.invalid/{guard}#transaction"])("AC20 refuses unsafe or incomplete template $#", template => {
  const message = formatAlert(guard, "E7", "Khẩn cấp", "initial",
    { name: "demo", console_url: template, explorer_url: template });
  expect(message).not.toContain("phục hồi:");
  expect(message).not.toContain("example.invalid");
});

it("W3.4 links the alert to the recovery page of that Guard", () => {
  const message = formatAlert(guard, "E1", "Khẩn cấp", "initial",
    { name: "demo", console_url: "https://console.example/recover/?guard={guard}" });
  expect(message).toContain(`Lockdown hoặc phục hồi: https://console.example/recover/?guard=${guard}`);
});
