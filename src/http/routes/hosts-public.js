/*
 * 主机公开端点（上报 + 采集器产物下载）。与 /deck 前缀共用同一实现；
 * 匿名路由必须显式 auth:false，且只有这里的两类路径。
 */
const AGENT_ASSET =
  /^\/api\/host\/agent\/(\d+\.\d+\.\d+)\/(install\.sh|SHA256SUMS|linux-amd64|linux-arm64)$/;

function publicRoute(method, path, handler) {
  return { method, path, auth: false, handler };
}

export function createHostPublicRoutes(handlers) {
  const { hostsHandlers } = handlers;
  return [
    publicRoute('POST', '/api/host/report', hostsHandlers.handleHostReport),
    publicRoute('GET', '/api/host/report', hostsHandlers.handleHostReportMethodNotAllowed),
    publicRoute('PUT', '/api/host/report', hostsHandlers.handleHostReportMethodNotAllowed),
    publicRoute('PATCH', '/api/host/report', hostsHandlers.handleHostReportMethodNotAllowed),
    publicRoute('DELETE', '/api/host/report', hostsHandlers.handleHostReportMethodNotAllowed),
    publicRoute('OPTIONS', '/api/host/report', hostsHandlers.handleHostReportMethodNotAllowed),
    publicRoute('HEAD', '/api/host/report', hostsHandlers.handleHostReportMethodNotAllowed),
    publicRoute('GET', AGENT_ASSET, hostsHandlers.handleAgentAsset),
    publicRoute('HEAD', AGENT_ASSET, hostsHandlers.handleAgentAsset),
  ];
}
