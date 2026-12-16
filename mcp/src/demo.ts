import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readRiskCsv } from "./risk-csv.js";

const fixture = fileURLToPath(new URL("../test/fixtures/", import.meta.url));
const snapshot = await readRiskCsv(fileURLToPath(new URL("../test/fixtures/data/risk_scores.csv", import.meta.url)), 100);
if (snapshot.status !== "ready") throw new Error("Không đọc được fixture.");
const program = snapshot.records.find((row) => row.authority_type === "upgrade");
if (!program) throw new Error("Fixture thiếu quyền upgrade.");

const client = new Client({ name: "risk-demo", version: "1.0.0" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL("./server.js", import.meta.url))],
  env: { LOCAL_DIR: fixture },
});
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  const tool = tools.find(({ name }) => name === "check_program_risk");
  if (!tool) throw new Error("Thiếu tool check_program_risk.");
  const result = await client.callTool({ name: tool.name, arguments: { program_id: program.target } });
  if (result.isError || !result.structuredContent) throw new Error("Tra cứu thất bại.");
  console.log(JSON.stringify(result.structuredContent, null, 2));
} finally {
  await client.close();
}
