import { resolvePublicUrl } from '../infra/public-url.js';
import { getPublicBaseUrl } from '../settings.js';

/* 公开地址推导：管理端与 MCP 响应共用，配置非法时由 resolvePublicUrl 给出警告。 */
export function mcpPublicInfo(req) {
  const info = resolvePublicUrl(req, { configured: getPublicBaseUrl() });
  return {
    baseUrl: info.baseUrl,
    urlSource: info.urlSource,
    publicUrlAvailable: info.publicUrlAvailable,
    warning: info.warning,
    configuredInvalid: info.configuredInvalid,
  };
}

export function publicBaseFor(req) {
  return mcpPublicInfo(req).baseUrl;
}
