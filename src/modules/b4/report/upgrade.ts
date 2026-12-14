import type { AgentAssets } from '../agent/assets.js';
import { isNewerVersion, mapReportArch } from '../agent/assets.js';
import type { SettingsStore } from '../common/settings.js';
import type { HostRow } from '../hosts/store.js';

/*
 * 3.0-B4 上报响应中的升级指令（外部契约冻结）。
 *
 * - 只有上报成功（200）路径调用；任一条件不满足返回 null，调用方保持 `{ok:true}`；
 * - URL 只由服务端官方产物路径构造：public_base_url 优先，否则可信代理/请求 Host；
 *   强制 HTTPS、只允许站点根前缀（4.1 起不再接受 `/deck`，否则 fail closed）、
 *   无 userinfo/query/fragment；
 * - 公开 URL 解析与可信代理由组合根注入 seam（不在本模块加载期 import 旧
 *   `infra/public-url.js`），测试可按 app 注入信任模型；
 * - 二进制、`.sig` 与 `SHA256SUMS` 必须同根同版本；`.sig` 只在这里读取，不公开；
 * - sha256 取实际字节并与清单一致；按 version+arch+stat 缓存，文件变化即失效；
 * - 不记录 URL/token/签名内容，异常一律 fail closed。
 */

export interface ResolvedPublicUrl {
  publicUrlAvailable: boolean;
  baseUrl?: string;
  urlSource?: string;
}

export interface PublicUrlSeam {
  resolvePublicUrl(request: unknown, options: { configured: string }): ResolvedPublicUrl;
  isTrustedProxyRequest(request: unknown): boolean;
}

export interface UpgradeCommand {
  version: string;
  url: string;
  sha256: string;
  arch: string;
  signature: string;
}

export interface BuildUpgradeCommandArgs {
  request: unknown;
  hostRow: HostRow | null;
  reportedAgentVersion: unknown;
  arch: unknown;
  settings: SettingsStore | null;
  assets: AgentAssets;
  agentVersion: string;
  publicUrl?: PublicUrlSeam | null;
}

function resolveUpgradeBaseUrl(
  request: unknown,
  settings: SettingsStore | null,
  publicUrl: PublicUrlSeam,
): string | null {
  let configured: string;
  try {
    configured = String(settings?.get?.('public_base_url', '') || '').trim();
  } catch {
    return null;
  }
  const resolved = publicUrl.resolvePublicUrl(request, { configured });
  if (!resolved.publicUrlAvailable || !resolved.baseUrl) return null;
  if (resolved.urlSource === 'request' && !publicUrl.isTrustedProxyRequest(request)) return null;
  let parsed: URL;
  try {
    parsed = new URL(resolved.baseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  // 4.1 起公开链接只允许站点根；含 `/deck` 等非根前缀一律 fail closed（不回落旧路径）。
  const prefix = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  if (prefix !== '') return null;
  return `${parsed.protocol}//${parsed.host}`;
}

/**
 * 生成升级指令；任一条件不满足返回 null。调用方只应在 200 成功路径调用，
 * 不得让本函数异常改变上报状态码。
 */
export function buildUpgradeCommand({
  request,
  hostRow,
  reportedAgentVersion,
  arch,
  settings,
  assets,
  agentVersion,
  publicUrl = null,
}: BuildUpgradeCommandArgs): UpgradeCommand | null {
  if (!publicUrl || typeof publicUrl.resolvePublicUrl !== 'function') return null;
  if (typeof publicUrl.isTrustedProxyRequest !== 'function') return null;
  if (!hostRow || hostRow.auto_update !== 1) return null;
  if (!isNewerVersion(reportedAgentVersion, agentVersion)) return null;
  const archName = mapReportArch(arch);
  if (!archName) return null;
  const facts = assets.upgradeFacts(agentVersion, archName);
  if (!facts) return null;
  const baseUrl = resolveUpgradeBaseUrl(request, settings, publicUrl);
  if (!baseUrl) return null;
  // 4.1 起只下发新路径；旧采集器（只认 /api/host/agent/*）必须先升级。
  return {
    version: agentVersion,
    url: `${baseUrl}/api/v1/host/agent/${agentVersion}/${archName}`,
    sha256: facts.sha256,
    arch: archName,
    signature: facts.signature,
  };
}
