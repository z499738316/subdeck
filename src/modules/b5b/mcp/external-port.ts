/*
 * 外部 MCP 窄端口（Phase 4 批 7 / F9，R-02/R-03/R-12/R-14）：
 * - 组合根注入工作台运行时的唯一边界：候选安全投影（含 state_fingerprint/资格输入）、
 *   受控只读调用（解码后配置副本 allowPrivate=false 再调既有 callUpstreamTool）；
 * - 零外呼/零解密/零写库的列表投影；stdio 永不放行、零 spawn；
 * - 配置字面量剥离/复检（Q-03）只在端口内完成，失败关闭为固定错误码；
 * - 不改 decodeMcpConfig / upstream / 网关 / 试调用 / 巡检既有语义。
 */
import type {
  ExternalCallOutcome,
  ExternalMcpPort,
  ExternalServerProjection,
  ExternalToolProjection,
} from '../../../shared/external-mcp/port.js';
import {
  EXTERNAL_SUPPORTED_TRANSPORTS,
  EXTERNAL_TOOL_NAME_MAX,
} from '../../../shared/external-mcp/constants.js';
import { stateFingerprint } from '../../../shared/external-mcp/fingerprint.js';
import { schemaBounds } from '../../../shared/external-mcp/schema-bounds.js';
import {
  collectConfigLiterals,
  containsAnyLiteral,
  stripLiteralsDeep,
  truncateCodePoints,
} from '../../../shared/external-mcp/text.js';
import { decodeMcpConfig, type McpConfig, type McpUpstreamPort } from './config.js';
import type { McpCryptoService } from './crypto.js';
import type { ToolCacheService } from './cache.js';
import type { McpRepository, McpServerRow } from './repository.js';

const RAW_NAME_CAP = 512;
const RAW_TITLE_CAP = 1024;
const RAW_DESC_CAP = 4096;

export interface ExternalPortDeps {
  repo: McpRepository;
  crypto: McpCryptoService;
  cache: ToolCacheService;
  upstream: McpUpstreamPort;
}

type RawTool = Record<string, unknown>;
type PrefVersion = { enabled: boolean; updatedAt: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cappedString(value: unknown, cap: number): { value: string; truncated: boolean } {
  const raw = typeof value === 'string' ? value : '';
  const truncated = Array.from(raw).length > cap;
  return { value: truncated ? truncateCodePoints(raw, cap) : raw, truncated };
}

function isResourceRow(row: McpServerRow | null): row is McpServerRow {
  if (!row) return false;
  return Number(row.id) > 0 && Number(row.builtin) === 0;
}

function cacheStateOf(
  cache: ToolCacheService,
  serverId: number,
): {
  state: ExternalServerProjection['cacheState'];
  tools: RawTool[];
} {
  const view = cache.getToolCache('resource', serverId);
  if (!view) return { state: 'missing', tools: [] };
  const tools = Array.isArray(view.tools) ? (view.tools as unknown as RawTool[]) : [];
  return { state: tools.length === 0 ? 'empty' : 'ready', tools };
}

function serverProjection(row: McpServerRow, state: ExternalServerProjection['cacheState']) {
  return {
    serverId: Number(row.id),
    name: String(row.name ?? ''),
    transport: String(row.transport ?? ''),
    enabled: Number(row.enabled) === 1,
    cacheState: state,
  };
}

function prefVersionsOf(repo: McpRepository, serverId: number): Map<string, PrefVersion> {
  const rows = repo.listResourceToolPrefVersions(serverId);
  return new Map(
    rows.map((row): [string, PrefVersion] => [
      String(row.tool_name),
      { enabled: Number(row.enabled) === 1, updatedAt: String(row.updated_at ?? '') },
    ]),
  );
}

function projectTool(
  row: McpServerRow,
  raw: RawTool,
  pref: PrefVersion | undefined,
): ExternalToolProjection {
  const nameRaw = typeof raw.name === 'string' ? raw.name : '';
  const nameCap = cappedString(nameRaw, RAW_NAME_CAP);
  const originalRaw = typeof raw.originalName === 'string' ? raw.originalName : '';
  const callSource = originalRaw || nameCap.value;
  const callCap = cappedString(callSource, RAW_NAME_CAP);
  const annotations = isPlainRecord(raw.annotations) ? raw.annotations : {};
  const bounds = schemaBounds(raw.inputSchema);
  const title = cappedString(typeof raw.title === 'string' ? raw.title : '', RAW_TITLE_CAP).value;
  const description = cappedString(
    typeof raw.description === 'string' ? raw.description : '',
    RAW_DESC_CAP,
  ).value;
  const state = pref
    ? stateFingerprint({
        server: {
          transport: row.transport,
          config_cipher: row.config_cipher,
          enabled: row.enabled,
          updated_at: row.updated_at,
        },
        pref: { enabled: pref.enabled, updated_at: pref.updatedAt },
      })
    : null;
  return {
    toolName: nameCap.value,
    callName: callCap.value,
    identityTruncated:
      nameCap.truncated ||
      callCap.truncated ||
      Array.from(callSource).length > EXTERNAL_TOOL_NAME_MAX,
    title,
    description,
    readOnlyHint: annotations.readOnlyHint === true,
    destructiveHint: annotations.destructiveHint === true,
    prefEnabled: pref?.enabled === true,
    inputSchema: bounds.ok ? raw.inputSchema : null,
    schemaWithinBounds: bounds.ok,
    stateFingerprint: state,
  };
}

function listToolsOf(
  deps: ExternalPortDeps,
  row: McpServerRow,
): { state: ExternalServerProjection['cacheState']; tools: ExternalToolProjection[] } {
  const { state, tools } = cacheStateOf(deps.cache, Number(row.id));
  const prefs = prefVersionsOf(deps.repo, Number(row.id));
  const projected = tools.map((raw) => projectTool(row, raw, prefs.get(String(raw?.name ?? ''))));
  return { state, tools: projected };
}

const SSRF_MESSAGE_PATTERN =
  /上游地址被安全策略拒绝|上游 URL 不合法|上游 URL 协议不支持|上游 URL 不允许包含账号密码|上游重定向次数过多/;

function classifyUpstreamError(
  err: unknown,
  signal?: AbortSignal,
): 'timeout' | 'ssrf_blocked' | 'upstream_error' {
  if (signal?.aborted) return 'timeout';
  const view = (err ?? {}) as { code?: unknown; name?: unknown; message?: unknown };
  if (view.name === 'AbortError' || view.code === 'ABORT_ERR' || view.code === 'upstream_timeout') {
    return 'timeout';
  }
  if (typeof view.message === 'string' && SSRF_MESSAGE_PATTERN.test(view.message)) {
    return 'ssrf_blocked';
  }
  return 'upstream_error';
}

function effectiveTimeoutMs(config: McpConfig, requested: unknown): number {
  const configMs = Math.max(1000, Math.min(300_000, Math.round(Number(config.timeout) * 1000)));
  const fallback = Math.min(15_000, configMs);
  const ms =
    typeof requested === 'number' && Number.isFinite(requested) && requested > 0
      ? requested
      : fallback;
  return Math.max(1, Math.min(Math.round(ms), configMs));
}

async function callTool(
  deps: ExternalPortDeps,
  request: Parameters<ExternalMcpPort['callTool']>[0],
): Promise<ExternalCallOutcome> {
  const unavailable: ExternalCallOutcome = { attempted: false, ok: false, code: 'unavailable' };
  const row = deps.repo.getResourceRow(request.serverId);
  if (!isResourceRow(row) || Number(row.enabled) !== 1) return unavailable;
  const transport = String(row.transport ?? '');
  if (!EXTERNAL_SUPPORTED_TRANSPORTS.includes(transport)) return unavailable;
  let config: McpConfig;
  try {
    config = decodeMcpConfig(deps.crypto, row.config_cipher);
  } catch {
    return unavailable;
  }
  if (typeof config.url !== 'string' || !config.url.trim()) return unavailable;
  // Q-12：解码后构造配置副本强制 allowPrivate=false；不改共享 decode/upstream 语义。
  const safeConfig: McpConfig = { ...config, allowPrivate: false };
  const timeoutMs = effectiveTimeoutMs(config, request.timeoutMs);
  let result: unknown;
  try {
    result = await deps.upstream.callUpstreamTool(
      { transport, config: safeConfig },
      request.callName,
      request.args,
      { timeoutMs, signal: request.signal ?? null },
    );
  } catch (err) {
    return { attempted: true, ok: false, code: classifyUpstreamError(err, request.signal) };
  }
  const literals = collectConfigLiterals(safeConfig);
  const stripped = stripLiteralsDeep(result, literals);
  if (!stripped.ok || containsAnyLiteral(stripped.value, literals)) {
    return { attempted: true, ok: false, code: 'result_blocked' };
  }
  return { attempted: true, ok: true, result: stripped.value };
}

export function createExternalMcpPort(deps: ExternalPortDeps): ExternalMcpPort {
  return {
    listServers(serverId?: number): ExternalServerProjection[] {
      const rows = deps.repo
        .listResourceRows()
        .filter((row) => isResourceRow(row))
        .filter((row) => serverId === undefined || Number(row.id) === serverId);
      return rows.map((row) => {
        const { state } = cacheStateOf(deps.cache, Number(row.id));
        return serverProjection(row, state);
      });
    },
    getServer(serverId: number): ExternalServerProjection | null {
      const row = deps.repo.getResourceRow(serverId);
      if (!isResourceRow(row)) return null;
      const { state } = cacheStateOf(deps.cache, Number(row.id));
      return serverProjection(row, state);
    },
    listTools(serverId: number): ExternalToolProjection[] {
      const row = deps.repo.getResourceRow(serverId);
      if (!isResourceRow(row)) return [];
      return listToolsOf(deps, row).tools;
    },
    callTool: (request) => callTool(deps, request),
  };
}

/** 组合根便捷构造：从 b5b.admin 取窄端口依赖（不暴露给工作台域）。 */
export function createExternalMcpPortFromAdmin(admin: ExternalPortDeps): ExternalMcpPort {
  return createExternalMcpPort({
    repo: admin.repo,
    crypto: admin.crypto,
    cache: admin.cache,
    upstream: admin.upstream,
  });
}
