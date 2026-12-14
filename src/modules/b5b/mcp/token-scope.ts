/*
 * B5b Token 工具范围校验（注入 repo/cache）：非空 toolScope 必须逐个匹配
 * 已发现且已启用的工具；内置 id=0 保持旧行为（不做存在性校验）。
 * 服务工厂只组装 ctx，校验流程在模块顶层复用。
 */
import { HttpError } from '../../../infra/errors.js';
import type { ToolCacheService } from './cache.js';
import type { McpAggregationServerRow, McpRepository } from './repository.js';

/** 范围校验上下文。 */
export interface TokenScopeContext {
  repo: McpRepository;
  cache: ToolCacheService;
}

/** 校验入参（endpointType 为 resource/aggregation）。 */
export interface TokenScopeOptions {
  endpointType?: unknown;
  endpointId?: unknown;
  toolScope?: unknown;
}

function unknown(name: unknown) {
  return new HttpError(400, `未知工具：${name}`, {
    code: 'unknown_tool',
    details: { tool: name },
    fieldErrors: [{ path: 'body.toolScope', message: '未知工具' }],
  });
}

function disabled(name: unknown) {
  return new HttpError(400, `工具未启用：${name}`, {
    code: 'tool_disabled',
    details: { tool: name },
    fieldErrors: [{ path: 'body.toolScope', message: '工具未启用' }],
  });
}

function validateResource(ctx: TokenScopeContext, names: string[], numericId: number) {
  const toolCache = ctx.cache.getToolCache('resource', numericId);
  const known = new Set((toolCache?.tools || []).map((tool) => tool.name));
  const prefs = new Map<string, boolean>(
    ctx.repo
      .listResourceToolPrefs(numericId)
      .map((row): [string, boolean] => [row.tool_name, Boolean(row.enabled)]),
  );
  for (const name of names) {
    if (!known.has(name)) throw unknown(name);
    if (prefs.get(name) !== true) throw disabled(name);
  }
}

function validateAggregation(ctx: TokenScopeContext, names: string[], numericId: number) {
  const members = new Map<string, McpAggregationServerRow>(
    ctx.repo
      .listMemberRows(numericId)
      .map((row): [string, McpAggregationServerRow] => [row.slug, row]),
  );
  const prefs = new Map<string, boolean>(
    ctx.repo
      .listAggregationToolPrefs(numericId)
      .map((row): [string, boolean] => [`${row.server_id}:${row.tool_name}`, Boolean(row.enabled)]),
  );
  for (const name of names) {
    const index = String(name).indexOf('__');
    const member = index > 0 ? members.get(name.slice(0, index)) : null;
    const toolName = index > 0 ? name.slice(index + 2) : '';
    const toolCache = member ? ctx.cache.getToolCache('aggregation_server', member.id) : null;
    const known = (toolCache?.tools || []).some((tool) => tool.name === toolName);
    if (!member || !known) throw unknown(name);
    if (prefs.get(`${member.id}:${toolName}`) !== true) throw disabled(name);
  }
}

function assertTokenScope(
  ctx: TokenScopeContext,
  { endpointType, endpointId, toolScope }: TokenScopeOptions = {},
) {
  const names = Array.isArray(toolScope) ? toolScope : [];
  if (!names.length) return names;
  const numericId = Number(endpointId);
  if (endpointType === 'resource') {
    if (numericId === 0) return names;
    validateResource(ctx, names, numericId);
    return names;
  }
  if (endpointType === 'aggregation') {
    validateAggregation(ctx, names, numericId);
    return names;
  }
  return names;
}

export function createTokenScopeValidator({
  repo,
  cache,
}: { repo?: McpRepository; cache?: ToolCacheService } = {}) {
  if (!repo || !cache) throw new Error('createTokenScopeValidator 需要 repo 与 cache');
  const ctx: TokenScopeContext = { repo, cache };
  return {
    assert: (options?: TokenScopeOptions) => assertTokenScope(ctx, options),
  };
}
