import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const fixture = path("./fixtures/");
const tool = "check_program_risk";

async function withServer(localDir: string, run: (client: Client) => Promise<void>) {
  const client = new Client({ name: "integration", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      "--permission", "--allow-fs-read=*", "--import", new URL("./offline.mjs", import.meta.url).href,
      path("../dist/server.js"),
    ],
    env: { LOCAL_DIR: localDir },
    stderr: "pipe",
  });
  const errors: string[] = [];
  client.onerror = (error) => errors.push(error.message);
  transport.stderr?.on("data", (data) => errors.push(String(data)));
  let pid: number | null = null;
  try {
    await client.connect(transport);
    pid = transport.pid;
    expect(client.getServerVersion()?.name).toBe("quantum-exposure");
    await run(client);
  } finally {
    await client.close();
  }
  expect(pid).toBeTypeOf("number");
  expect(() => process.kill(pid!, 0)).toThrow();
  expect(errors).toEqual([]);
}

it("ac5_discovers_and_calls_the_stdio_tool", async () => {
  const programId = "US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx";
  await withServer(fixture, async (client) => {
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([tool]);
    expect(tools[0].inputSchema).toMatchObject({ required: ["program_id"], additionalProperties: false });
    const result = await client.callTool({ name: tool, arguments: { program_id: programId } });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({
      snapshot: { source: "fixture", slot: 424242, snapshot_id: "offline-v1" },
      assessment_status: "assessed",
      missing_reasons: [],
      records: [{
        target: programId, authority_type: "upgrade", evidence: { source: "fixture" },
        structure: "Khoá đơn", risk: 5_000_000, tier: "Đỏ", m: null, n: null,
        time_lock_seconds: null, pq_status: null,
      }],
    });
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
    const changedCase = await client.callTool({
      name: tool, arguments: { program_id: programId.replace("a", "A") },
    });
    expect(changedCase).toMatchObject({ isError: false, structuredContent: { assessment_status: "not_found" } });
    const absent = await client.callTool({ name: tool, arguments: { program_id: "1".repeat(32) } });
    expect(absent).toMatchObject({
      isError: false, structuredContent: { assessment_status: "not_found", records: [] },
    });
  });
});

it("ac6_rejects_extra_input_and_keeps_query_read_only", async () => {
  await withServer(fixture, async (client) => {
    for (const args of [{}, { program_id: "invalid-id" }, { program_id: "1".repeat(32), path: "private.json" }]) {
      const response = await client.callTool({ name: tool, arguments: args });
      expect(response).toMatchObject({ isError: true, structuredContent: { assessment_status: "invalid_input" } });
      expect(JSON.stringify(response)).not.toMatch(/private\.json|invalid-id/);
    }
  });
});

it("ac5 returns Scanner status and reasons through the same session", async () => {
  await withServer(fixture, async (client) => {
    for (const [program_id, status, reasons, tier] of [
      ["YMN9Qj5jPNp7j14VPcML1B6xGgcPWVZUGLFU3Mnyfaf", "assessed", [], "Thấp"],
      ["4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi", "insufficient_data", ["missing_value"], "Chưa xác định"],
      ["8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR", "revoked", [], null],
    ] as const) {
      const result = await client.callTool({ name: tool, arguments: { program_id } });
      expect(result).toMatchObject({
        isError: false,
        structuredContent: {
          program_id, assessment_status: status, missing_reasons: reasons,
          records: [{ tier, risk: status === "assessed" ? 0 : null }],
        },
      });
    }
  });
});

it.each([
  ["broken", "invalid_snapshot", "invalid_json"],
  ["schema", "invalid_snapshot", "invalid_schema"],
  ["missing", "missing_snapshot", "missing_snapshot"],
])(
  "ac5_safe_error_for_%s_snapshot",
  async (directory, status, reason) => {
    await withServer(path(`./fixtures/${directory}/`), async (client) => {
      const response = await client.callTool({ name: tool, arguments: { program_id: "1".repeat(32) } });
      expect(response).toMatchObject({ isError: true, structuredContent: { assessment_status: status, missing_reasons: [reason], records: [] } });
      expect(JSON.stringify(response)).not.toMatch(/program_risk|fixtures|ENOENT|stack/i);
    });
  },
);
