/**
 * 外部 MCP 工具面板纯模型（Phase 4 批 7，02-ui §6.1/§6.3/§8.1）：
 * 冻结文案、分组规则、草稿 overrides、全量替换 grants 构建、预取保留集合、
 * 100 上限与错误文案映射（全部纯函数，可单测）。
 */
import type { AiWorkbenchExternalToolsResponse } from '@/lib/contracts/generated';

export type ExternalToolsData = AiWorkbenchExternalToolsResponse['data'];
export type ExternalServerView = ExternalToolsData['servers'][number];
export type ExternalToolItem = ExternalToolsData['items'][number];
export type ExternalGrant = { serverId: number; toolName: string };

export const GRANTS_MAX = 100;
export const PREFETCH_PAGE_LIMIT = 50;
export const MAX_SAVE_PREFETCH_PAGES = 50;
export const DESCRIPTION_FOLD_CODE_POINTS = 60;

/** 冻结文案（01 §4.11 / 02 §6.1/§6.3；三处「已」例外：面板说明「已配置」、后端 agent_disabled 与 100 服务器截断提示）。 */
export const EXTERNAL_MCP_TEXT = {
  title: '外部 MCP 工具',
  description:
    '按角色授权调用已配置的外部 MCP 只读工具；未授权角色不可见、不可调用。外部工具返回内容视为不可信数据。',
  roleLabel: '角色',
  roleDisabledHint: '停用角色不可授权',
  thirdParty: '工具标题与说明来自第三方，仅作参考',
  serverEnabled: '启用',
  serverDisabled: '停用',
  transportUnsupported: '传输方式不支持',
  readonlyBadge: '上游只读',
  noCache: '尚未发现工具；请到 MCP 页面检查刷新',
  save: '保存授权',
  saving: '保存中…',
  saveReplaces: '保存将全量替换该角色授权',
  grantsLimit: '每个角色最多授权 100 个外部工具',
  saveSuccess: '授权保存成功',
  loading: '加载中…',
  loadFailed: '加载失败，请重试',
  retry: '重试',
  emptyTitle: '尚未配置外部 MCP 服务器；请先到 MCP 页面添加并检查工具',
  goMcp: '前往 MCP',
  truncatedServers: '外部服务器数量超过 100 个，仅显示前 100 个；保存将仅保留已显示服务器的授权',
  loadMore: '加载更多',
  expand: '展开',
  collapse: '收起',
  refresh: '刷新',
  reasonFallback: '不可授权',
  saveFailed: '保存失败，请重试',
  saveRateLimited: (seconds: number) => `保存过于频繁，请 ${seconds} 秒后再试`,
  loadRateLimited: (seconds: number) => `加载过于频繁，请 ${seconds} 秒后再试`,
  agentDisabled: '角色已停用，请先启用后再授权',
  toolNotEligible: '所选外部工具不可授权，请刷新后重试',
  roleNotFound: '角色不存在',
} as const;

export interface ExternalServerGroup {
  server: ExternalServerView;
  tools: ExternalToolItem[];
}

export function itemKey(serverId: number, toolName: string): string {
  return `${serverId}:${toolName}`;
}

export function grantKey(grant: ExternalGrant): string {
  return itemKey(grant.serverId, grant.toolName);
}

export function codepointLength(text: string): number {
  return Array.from(text).length;
}

export function descriptionNeedsFold(description: string): boolean {
  return codepointLength(description) > DESCRIPTION_FOLD_CODE_POINTS;
}

/**
 * 按服务器分组：保留 servers 顺序与 items 顺序；不在 servers 的条目忽略；
 * 组仅在 已加载工具>0 或 cacheState≠ready 或 nextCursor===null 时展示。
 */
export function groupExternalServers(
  servers: readonly ExternalServerView[],
  items: readonly ExternalToolItem[],
  nextCursor: string | null,
): ExternalServerGroup[] {
  const serverIds = new Set(servers.map((server) => server.serverId));
  const byServer = new Map<number, ExternalToolItem[]>();
  const seen = new Set<string>();
  for (const item of items) {
    if (!serverIds.has(item.serverId)) continue;
    const key = itemKey(item.serverId, item.toolName);
    if (seen.has(key)) continue;
    seen.add(key);
    const list = byServer.get(item.serverId) ?? [];
    list.push(item);
    byServer.set(item.serverId, list);
  }
  const groups: ExternalServerGroup[] = [];
  for (const server of servers) {
    const tools = byServer.get(server.serverId) ?? [];
    const visible = tools.length > 0 || server.cacheState !== 'ready' || nextCursor === null;
    if (visible) groups.push({ server, tools });
  }
  return groups;
}

export type DraftOverrides = ReadonlyMap<string, boolean>;

export function selectedOf(item: ExternalToolItem, overrides: DraftOverrides): boolean {
  const key = itemKey(item.serverId, item.toolName);
  return overrides.has(key) ? Boolean(overrides.get(key)) : item.granted;
}

export function selectedCountOf(
  items: readonly ExternalToolItem[],
  overrides: DraftOverrides,
): number {
  let count = 0;
  for (const item of items) if (selectedOf(item, overrides)) count += 1;
  return count;
}

export function isDraftDirty(
  items: readonly ExternalToolItem[],
  overrides: DraftOverrides,
): boolean {
  for (const item of items) {
    if (selectedOf(item, overrides) !== item.granted) return true;
  }
  return false;
}

export function toggleDraft(
  items: readonly ExternalToolItem[],
  overrides: DraftOverrides,
  item: ExternalToolItem,
  next: boolean,
): Map<string, boolean> {
  void items;
  const key = itemKey(item.serverId, item.toolName);
  const nextMap = new Map(overrides);
  if (next === item.granted) nextMap.delete(key);
  else nextMap.set(key, next);
  return nextMap;
}

export function buildLoadedGrants(
  items: readonly ExternalToolItem[],
  overrides: DraftOverrides,
): ExternalGrant[] {
  const grants: ExternalGrant[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!selectedOf(item, overrides)) continue;
    const key = itemKey(item.serverId, item.toolName);
    if (seen.has(key)) continue;
    seen.add(key);
    grants.push({ serverId: item.serverId, toolName: item.toolName });
  }
  return grants;
}

/** 未加载页既有授权：仅保留 granted===true 的条目（不替用户新增）。 */
export function collectUnseenGranted(
  loadedKeys: ReadonlySet<string>,
  items: readonly ExternalToolItem[],
): ExternalGrant[] {
  const grants: ExternalGrant[] = [];
  for (const item of items) {
    if (!item.granted) continue;
    const key = itemKey(item.serverId, item.toolName);
    if (loadedKeys.has(key)) continue;
    grants.push({ serverId: item.serverId, toolName: item.toolName });
  }
  return grants;
}

export function sortGrants(grants: readonly ExternalGrant[]): ExternalGrant[] {
  const dedup = new Map<string, ExternalGrant>();
  for (const grant of grants) dedup.set(grantKey(grant), grant);
  return [...dedup.values()].sort((left, right) => {
    if (left.serverId !== right.serverId) return left.serverId - right.serverId;
    return left.toolName < right.toolName ? -1 : left.toolName > right.toolName ? 1 : 0;
  });
}

export function mergeGrants(
  base: readonly ExternalGrant[],
  extra: readonly ExternalGrant[],
): ExternalGrant[] {
  return sortGrants([...base, ...extra]);
}

interface ErrorShape {
  status?: unknown;
  code?: unknown;
  message?: unknown;
  retryAfterSeconds?: unknown;
}

function errorFields(error: unknown): ErrorShape {
  if (!error || typeof error !== 'object') return { message: String(error ?? '') };
  return error as ErrorShape;
}

function retryAfterOf(error: unknown): number {
  const value = Number(errorFields(error).retryAfterSeconds);
  if (!Number.isFinite(value) || value <= 0) return 60;
  return Math.min(60, Math.max(1, Math.trunc(value)));
}

function statusOf(error: unknown): number {
  const value = Number(errorFields(error).status);
  return Number.isFinite(value) ? value : 0;
}

function codeOf(error: unknown): string {
  const value = errorFields(error).code;
  return typeof value === 'string' ? value : '';
}

export function loadFailureMessage(error: unknown): string {
  if (statusOf(error) === 429) return EXTERNAL_MCP_TEXT.loadRateLimited(retryAfterOf(error));
  return EXTERNAL_MCP_TEXT.loadFailed;
}

export function prefetchFailureMessage(error: unknown): string {
  if (statusOf(error) === 429) return EXTERNAL_MCP_TEXT.saveRateLimited(retryAfterOf(error));
  return EXTERNAL_MCP_TEXT.saveFailed;
}

export interface SaveFailure {
  message: string;
  canRefresh: boolean;
}

export function saveFailureOf(error: unknown): SaveFailure {
  const code = codeOf(error);
  const status = statusOf(error);
  if (code === 'agent_disabled') {
    return { message: EXTERNAL_MCP_TEXT.agentDisabled, canRefresh: true };
  }
  if (code === 'external_tool_not_eligible') {
    return { message: EXTERNAL_MCP_TEXT.toolNotEligible, canRefresh: true };
  }
  if (status === 404) return { message: EXTERNAL_MCP_TEXT.roleNotFound, canRefresh: true };
  if (status === 429) {
    return { message: EXTERNAL_MCP_TEXT.saveRateLimited(retryAfterOf(error)), canRefresh: false };
  }
  if (status === 422) {
    const message = errorFields(error).message;
    return {
      message: typeof message === 'string' && message ? message : EXTERNAL_MCP_TEXT.saveFailed,
      canRefresh: false,
    };
  }
  return { message: EXTERNAL_MCP_TEXT.saveFailed, canRefresh: false };
}
