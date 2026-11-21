/*
 * MCP server 归一化域入口（S4-18，owner=src/mcp.js，prep 方案 A）。
 *
 * 根门面定义并 Object.freeze deps 后调用本工厂一次，取回
 * normalizeMcpServerInput 实现并以同名薄包装保持公共签名
 * (input, existing = null, options = {})（arity=1）。deps 键：
 * decodeMcpConfig、MCP_TRANSPORTS、MCP_NAME_MAX、MCP_COMMAND_MAX、
 * MCP_ARGS_MAX、MCP_ARGS_TOTAL_MAX、MCP_ARG_MAX、MCP_URL_MAX、MCP_ENV_MAX、
 * MCP_HEADER_MAX、MCP_VALUE_MAX、MCP_TIMEOUT_DEFAULT、MCP_TIMEOUT_MIN、
 * MCP_TIMEOUT_MAX、isPrivateIp、DATA_DIR——均为根单主共享项。
 * 本目录不反向 import src/mcp.js，不引用 export/ 或 profiles/。
 */
import { normalizeMcpServerInput } from './input.js';

export function createMcpServerNormalize(deps) {
  return {
    normalizeMcpServerInput: (input, existing, options) =>
      normalizeMcpServerInput(deps, input, existing, options),
  };
}
