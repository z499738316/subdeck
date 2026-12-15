// 内置 MCP 公共常量与版本位点（S6-6b-1 自 src/mcp-server.js 移入）。
// scripts/release.mjs 白名单位点在本行之下（packageInfo.version 兜底），相对深度 4 层到仓库根。
import fs from 'node:fs';

interface PackageInfo {
  version?: string;
}

const packageInfo = JSON.parse(
  fs.readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'),
) as PackageInfo;

export const MCP_SERVER_NAME = 'subdeck';
export const MCP_SERVER_VERSION = packageInfo.version || '4.20.0';
export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_TOOLS_PAGE_SIZE = 100;
export const MCP_TOOL_CALL_TIMEOUT_MS = 60_000;
export const MCP_TOOL_CALL_MAX_TIMEOUT_MS = 300_000;
