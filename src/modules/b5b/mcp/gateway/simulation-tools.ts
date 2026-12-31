/*
 * B5b MCP 虚拟模拟步骤：initialize 与 cache-only tools/list（Phase 4 批 2，R-16～R-18/R-21）。
 * 外部端点只读 getToolCache，不调用 ensure/refresh/save，不写缓存、不触发上游。
 */
import { MCP_PROTOCOL_VERSION } from '../constants.js';
import { parseToolScope, pageTools, toolScopeAllows } from './rpc.js';
import { createToolsList } from './tools-list.js';
import type { AdminService } from '../admin-service.js';
import type { McpTokenRow } from '../repository.js';
import type { McpEndpoint } from './paths.js';
import {
  MCP_SIMULATION_MAX_PAGES,
  type McpSimulationInitialize,
  type McpSimulationStepError,
  type McpSimulationToolsList,
  type ResolvedTarget,
} from './simulation-target.js';

type PageOutcome = { error: McpSimulationStepError } | { names: unknown[]; nextCursor: string };

function pageOf(names: unknown[], cursor: unknown): PageOutcome {
  const paged = pageTools(names, cursor);
  if (paged.error) return { error: { code: 'rpc_error', httpStatus: 200 } };
  return { names: paged.page, nextCursor: paged.nextCursor };
}

function builtinToolNames(admin: AdminService, token: McpTokenRow): unknown[] {
  const scope = parseToolScope(token);
  return admin.builtin
    .getEffectiveTools({ profile: token.profile, toolScope: scope })
    .map((tool) => tool.name);
}

function aggregationToolNames(
  admin: AdminService,
  aggregationId: number,
  token: McpTokenRow,
): string[] | 'cache_cold' {
  const members = admin.repo
    .listMemberRows(aggregationId)
    .filter((member) => Number(member.enabled) === 1)
    .sort((left, right) => String(left.slug).localeCompare(String(right.slug)));
  const prefs = new Map<string, boolean>(
    admin.repo
      .listAggregationToolPrefs(aggregationId)
      .map((row): [string, boolean] => [`${row.server_id}:${row.tool_name}`, Boolean(row.enabled)]),
  );
  const scope = parseToolScope(token);
  const names: string[] = [];
  for (const member of members) {
    const cache = admin.cache.getToolCache('aggregation_server', member.id);
    if (!cache) return 'cache_cold';
    for (const tool of cache.tools || []) {
      if (prefs.get(`${member.id}:${tool.name}`) !== true) continue;
      const name = `${member.slug}__${tool.name}`;
      if (!toolScopeAllows(scope, name)) continue;
      names.push(name);
    }
  }
  names.sort((left, right) => left.localeCompare(right));
  return names;
}

function listNamesForPage(
  admin: AdminService,
  target: ResolvedTarget,
  token: McpTokenRow,
): unknown[] | { error: McpSimulationStepError } {
  const endpoint = target.endpoint;
  if (!endpoint) return { error: { code: 'internal_error', httpStatus: 0 } };
  if (endpoint.builtin) return builtinToolNames(admin, token);
  if (endpoint.type === 'aggregation') {
    const names = aggregationToolNames(admin, endpoint.id, token);
    if (names === 'cache_cold') return { error: { code: 'cache_cold', httpStatus: 0 } };
    return names;
  }
  const prefs = new Map<string, boolean>();
  for (const row of admin.repo.listResourceToolPrefs(endpoint.id)) {
    prefs.set(row.tool_name, Boolean(row.enabled));
  }
  const cache = admin.cache.getToolCache('resource', endpoint.id);
  if (!cache) return { error: { code: 'cache_cold', httpStatus: 0 } };
  const scope = parseToolScope(token);
  const names: string[] = [];
  for (const tool of cache.tools || []) {
    if (prefs.get(tool.name) !== true) continue;
    if (!toolScopeAllows(scope, tool.name)) continue;
    names.push(tool.name);
  }
  return names;
}

function stepError(
  code: McpSimulationStepError['code'],
  httpStatus: number,
  started: number,
  clock: () => number,
): McpSimulationToolsList {
  return {
    status: httpStatus === 0 ? 0 : httpStatus,
    latencyMs: Math.max(0, Number(clock()) - started),
    ok: false,
    toolCount: 0,
    truncated: false,
    error: { code, httpStatus },
  };
}

export function runInitialize(
  admin: AdminService,
  endpoint: McpEndpoint,
  clock: () => number,
): McpSimulationInitialize {
  const started = Number(clock());
  try {
    const result = createToolsList({ admin }).initializeResult(endpoint) as {
      protocolVersion?: unknown;
    };
    const latencyMs = Math.max(0, Number(clock()) - started);
    const protocolVersionOk = result.protocolVersion === MCP_PROTOCOL_VERSION;
    return { status: 200, latencyMs, ok: true, protocolVersionOk };
  } catch {
    const latencyMs = Math.max(0, Number(clock()) - started);
    return {
      status: 0,
      latencyMs,
      ok: false,
      protocolVersionOk: false,
      error: { code: 'internal_error', httpStatus: 0 },
    };
  }
}

export function runToolsList(
  admin: AdminService,
  target: ResolvedTarget,
  token: McpTokenRow,
  clock: () => number,
): McpSimulationToolsList {
  const started = Number(clock());
  let cursor: unknown;
  let toolCount = 0;
  let truncated = false;
  for (let page = 0; page < MCP_SIMULATION_MAX_PAGES; page += 1) {
    let names: unknown[] | { error: McpSimulationStepError };
    try {
      names = listNamesForPage(admin, target, token);
    } catch {
      return stepError('internal_error', 0, started, clock);
    }
    if (!Array.isArray(names)) {
      return stepError(names.error.code, names.error.httpStatus, started, clock);
    }
    const outcome = pageOf(names, cursor);
    if ('error' in outcome) {
      return stepError(outcome.error.code, outcome.error.httpStatus, started, clock);
    }
    toolCount += outcome.names.length;
    if (!outcome.nextCursor) break;
    if (page === MCP_SIMULATION_MAX_PAGES - 1) {
      truncated = true;
      break;
    }
    cursor = outcome.nextCursor;
  }
  return {
    status: 200,
    latencyMs: Math.max(0, Number(clock()) - started),
    ok: true,
    toolCount,
    truncated,
  };
}
