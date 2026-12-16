import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { queryProgramRisk } from "./program-risk.js";

const toolName = "check_program_risk";

export function queryTool(params: { name: string; arguments?: Record<string, unknown> }) {
  const args = params.arguments ?? {};
  const validShape = params.name === toolName && Object.keys(args).length === 1 && Object.hasOwn(args, "program_id");
  return queryProgramRisk(validShape ? args.program_id : null);
}

export function createRiskServer(query = queryTool) {
  const server = new Server(
    { name: "quantum-exposure", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [{
      name: toolName,
      description: "Tra rủi ro upgrade authority trong snapshot Scanner cục bộ.",
      inputSchema: {
        type: "object" as const,
        properties: { program_id: { type: "string", minLength: 32, maxLength: 44 } },
        required: ["program_id"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }],
  }));

  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const result = await query(params);
      return {
        structuredContent: { ...result },
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        isError: ["invalid_input", "missing_snapshot", "invalid_snapshot"].includes(result.assessment_status),
      };
    } catch {
      return { isError: true, content: [{ type: "text" as const, text: "Không thể tra cứu snapshot." }] };
    }
  });

  server.onerror = () => console.error("Lỗi giao thức MCP.");
  return server;
}
