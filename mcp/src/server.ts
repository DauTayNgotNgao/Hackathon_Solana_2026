import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createRiskServer } from "./tool.js";

const server = createRiskServer();
await server.connect(new StdioServerTransport());
process.stdin.once("end", () => void server.close());
