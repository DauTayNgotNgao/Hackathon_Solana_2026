import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";
import { readRiskCsv } from "../src/risk-csv.js";
import { lookupProgramRisk } from "../src/program-risk.js";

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
  const snapshot = await readRiskCsv(path("./fixtures/data/risk_scores.csv"));
  if (snapshot.status !== "ready") throw new Error("Fixture unavailable");
  const program = snapshot.records.find((row) => row.authority_type === "upgrade")!;
  await withServer(fixture, async (client) => {
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([tool]);
    expect(tools[0].inputSchema).toMatchObject({ required: ["program_id"], additionalProperties: false });
    const result = await client.callTool({ name: tool, arguments: { program_id: program.target } });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual(lookupProgramRisk(program.target, snapshot));
    expect(result.structuredContent).toMatchObject({
      snapshot: { source: "csv", slot: null, timestamp: null, snapshot_id: null },
      assessment_status: "insufficient_data",
      records: [1, 3].map((record_number) => ({
        target: program.target,
        authority_type: "upgrade",
        evidence: { record_number, source: "fixture", key: program.evidence.key, pubkey: null },
      })),
    });
    const absent = await client.callTool({ name: tool, arguments: { program_id: "1".repeat(32) } });
    expect(absent).toMatchObject({
      isError: false, structuredContent: { assessment_status: "not_found", records: [] },
    });
  });
});

it("ac6_rejects_extra_input_and_keeps_query_read_only", async () => {
  await withServer(fixture, async (client) => {
    for (const args of [{}, { program_id: "invalid-id" }, { program_id: "1".repeat(32), path: "private.csv" }]) {
      const response = await client.callTool({ name: tool, arguments: args });
      expect(response).toMatchObject({ isError: true, structuredContent: { assessment_status: "invalid_input" } });
      expect(JSON.stringify(response)).not.toMatch(/private\.csv|invalid-id/);
    }
  });
});

it.each([["broken", "invalid_snapshot"], ["missing", "missing_snapshot"]])(
  "ac5_safe_error_for_%s_snapshot",
  async (directory, status) => {
    await withServer(path(`./fixtures/${directory}/`), async (client) => {
      const response = await client.callTool({ name: tool, arguments: { program_id: "1".repeat(32) } });
      expect(response).toMatchObject({ isError: true, structuredContent: { assessment_status: status, records: [] } });
      expect(JSON.stringify(response)).not.toMatch(/risk_scores|fixtures|ENOENT|stack/i);
    });
  },
);
