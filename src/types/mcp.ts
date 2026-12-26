/*
 * MCP 类型骨架：归属 docs/ai-workbench-mcp.md 与 src/modules/mcp-server|mcp|b5b；
 * 批次 6 填充工具、消息与传输类型，与公开 wire 契约对齐。
 * 本文件只允许类型声明，不得有运行期 import 或副作用。
 */
export type McpToolName = string;

export type McpTransport = 'stdio' | 'sse' | 'streamable-http';

export interface McpToolDescriptor {
  name: McpToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}
