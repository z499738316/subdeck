/**
 * MCP 网关公共门面；实现位于 src/modules/mcp/gateway/。
 */
export {
  MCP_BODY_LIMIT,
  MCP_ENDPOINT_RATE_PER_MINUTE,
  MCP_IP_RATE_PER_MINUTE,
  MCP_NETWORK_TOOL_RATE_PER_MINUTE,
  MCP_TOOL_RATE_PER_MINUTE,
  broadcastAllToolsChanged,
  broadcastToolsChanged,
  closeAllMcpStreams,
  closeMcpStreamsForEndpoint,
  closeMcpStreamsForToken,
  handleMcpEndpoint,
  parseMcpPath,
  registerMcpStream,
  resetMcpRateLimits,
  resolveMcpEndpoint,
  rpcInternalError,
  unregisterMcpStream,
} from './modules/mcp/gateway/index.js';
