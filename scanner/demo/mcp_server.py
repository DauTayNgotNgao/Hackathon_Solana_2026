"""MCP server cục bộ cho kết quả Scanner."""

from typing import Any

from mcp.server import MCPServer
from mcp.types import ToolAnnotations

from .query_risk import query_program_risk

server = MCPServer("Quantum Exposure")


@server.tool(annotations=ToolAnnotations(read_only_hint=True, open_world_hint=False), structured_output=True)
def check_program_risk(program_id: str) -> dict[str, Any]:
    """Tra rủi ro upgrade authority theo program ID Solana từ snapshot Scanner cục bộ."""
    return query_program_risk(program_id)


if __name__ == "__main__":
    server.run(transport="stdio")
