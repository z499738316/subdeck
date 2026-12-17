/* B5b MCP aggregations handler 实现（聚合/成员/工具/Token/版本，路由见 b5b-mcp-aggregations-routes.js）。 */
import { assertIfMatch, etagForRevision, preconditionFailed } from '../../../modules/b3b/etag.js';
import { denyPatRequest } from './pat-cookie-only.js';
import {
  audit,
  paramsId,
  paramsSid,
  publicInfoFor,
  queryText,
  requestAbortSignal,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
  slice,
  textIncludes,
} from './b5b-mcp-route-utils.js';

/** 聚合视图 seam：本文件只读 id/name/slug/enabled 与成员既有字段。 */
interface AggregationViewLike {
  id: unknown;
  name: unknown;
  slug: unknown;
  enabled: unknown;
  [key: string]: unknown;
}

interface MemberViewLike {
  id: unknown;
  name: unknown;
  slug: unknown;
  transport: unknown;
  enabled: unknown;
  envCount: unknown;
  headerCount: unknown;
  [key: string]: unknown;
}

/** 工具配置 seam：GET/PUT 会回填 aggregation 快照（运行期原地赋值）。 */
interface ToolsConfigLike {
  aggregation?: { name?: unknown } | null;
  [key: string]: unknown;
}

interface ToolsPrefsResultLike {
  changed?: unknown;
  listChangedSent?: unknown;
  config?: ToolsConfigLike;
  [key: string]: unknown;
}

interface TokenViewLike {
  id: unknown;
  name: unknown;
  profile: unknown;
  tokenPrefix: unknown;
  expiresAt: unknown;
  rateLimit: unknown;
  [key: string]: unknown;
}

/** MCP 管理服务 seam（本文件只调用这些方法）。 */
interface McpAdminLike {
  repo: {
    listAggregationRows(): unknown[];
    getAggregationRow(id: unknown): unknown;
    getMemberRow(aggregationId: unknown, serverId: unknown): MemberViewLike | null;
  };
  aggregations: {
    assertExists(id: unknown): AggregationViewLike;
    serialize(row: unknown, info: unknown): AggregationViewLike;
    create(body: Record<string, unknown>, info: unknown): AggregationViewLike;
    update(id: unknown, body: Record<string, unknown>, info: unknown): AggregationViewLike;
    remove(
      id: unknown,
      options: { confirm: unknown },
    ): { tokenIds?: unknown[]; memberIds?: unknown[] };
    createMember(id: unknown, body: Record<string, unknown>): MemberViewLike;
    updateMember(id: unknown, sid: unknown, body: Record<string, unknown>): MemberViewLike;
    removeMember(id: unknown, sid: unknown): { server: MemberViewLike };
  };
  tokens: {
    list(filter: { endpointType: string; endpointId: unknown }): unknown[];
    summaryFor(filter: { endpointType: string; endpointId: unknown }): unknown;
    create(
      body: Record<string, unknown>,
      options: {
        endpointType: string;
        endpointId: unknown;
        validateToolScope?: (toolScope: unknown) => unknown;
      },
    ): { item: TokenViewLike };
  };
  versions?: {
    list(
      id: unknown,
      query: Record<string, unknown>,
    ): { items: unknown[]; pagination: unknown; meta?: unknown };
    get(id: unknown, versionId: unknown): unknown;
    diff(id: unknown, from: unknown, to: unknown): unknown;
    restore(
      id: unknown,
      versionId: unknown,
      expectedRevision: unknown,
    ): {
      conflict?: boolean;
      currentRevision?: number;
      aggregationRow?: unknown;
      version?: { versionNo?: unknown } | null;
      restoredFromVersionNo?: number;
    };
  };
  builtin: { listProfiles(): unknown };
  tokenScope: { assert(input: Record<string, unknown>): unknown };
  tools: {
    getAggregationToolsConfig(
      id: unknown,
      options?: { refresh?: unknown; signal?: AbortSignal | null },
    ): Promise<ToolsConfigLike>;
    saveAggregationToolPrefs(id: unknown, body: Record<string, unknown>): ToolsPrefsResultLike;
  };
  checks: {
    checkAggregation(
      id: unknown,
      options?: { signal?: AbortSignal | null },
    ): Promise<{
      results: unknown[];
      aggregation?: { name?: unknown } | null;
      [key: string]: unknown;
    }>;
    checkMember(
      id: unknown,
      sid: unknown,
      options?: { signal?: AbortSignal | null },
    ): Promise<{
      member?: { name?: unknown } | null;
      result: { status: unknown; toolCount: unknown; errorCode: unknown };
      [key: string]: unknown;
    }>;
  };
}

interface RouteContext {
  b5b: {
    admin: McpAdminLike;
    gateway: {
      broadcastToolsChanged(kind: string, id: unknown): number;
      closeForEndpoint(kind: string, id: unknown, reason: string): unknown;
      closeForToken(tokenId: unknown, reason: string): unknown;
    };
  };
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  params: Record<string, string>;
  headers?: Record<string, unknown>;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
}

/** Fastify reply seam。 */
interface RouteReply {
  raw?: {
    once?: (event: string, listener: () => void) => unknown;
    removeListener?: (event: string, listener: () => void) => unknown;
    writableEnded?: boolean;
  };
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
}

function listMatches(item: Record<string, unknown>, needle: string): boolean {
  if (!needle) return true;
  return ['name', 'slug', 'description'].some((key) => textIncludes(item[key], needle));
}

function aggregationStats(all: Array<Record<string, unknown>>) {
  const now = Date.now();
  let enabled = 0;
  let expired = 0;
  let protectedCount = 0;
  for (const item of all) {
    const expires = typeof item.expiresAt === 'string' ? Date.parse(item.expiresAt) : NaN;
    const isExpired = Number.isFinite(expires) && expires <= now;
    if (isExpired) expired += 1;
    if (item.enabled === true && !isExpired) enabled += 1;
    if (Number(item.activeTokenCount) > 0) protectedCount += 1;
  }
  return { total: all.length, enabled, expired, protected: protectedCount };
}

function assertAggregationExists(context: RouteContext, id: unknown) {
  return context.b5b.admin.aggregations.assertExists(id);
}

export async function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const info = publicInfoFor(context, request);
  const admin = context.b5b.admin;
  const rows = admin.repo.listAggregationRows();
  const all = rows.map((row) => admin.aggregations.serialize(row, info)) as unknown as Array<
    Record<string, unknown>
  >;
  const needle = queryText(request.query);
  const filtered = all.filter((item) => listMatches(item, needle));
  const page = slice(filtered, request.query);
  return sendList(reply, page.page, page.pagination, {
    ...info,
    aggregationCount: rows.length,
    stats: aggregationStats(all),
  });
}

export async function handleCreate(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const info = publicInfoFor(context, request);
  const aggregation = context.b5b.admin.aggregations.create(request.body || {}, info);
  await audit(context, request, 'mcp.aggregation_create', {
    targetType: 'mcp_aggregation',
    targetId: aggregation.id,
    targetName: aggregation.name,
    detail: { slug: aggregation.slug },
  });
  return sendCreated(reply, request, `/api/v1/mcp/aggregations/${aggregation.id}`, { aggregation });
}

export async function handleGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const id = paramsId(request);
  assertAggregationExists(context, id);
  const info = publicInfoFor(context, request);
  const row = context.b5b.admin.repo.getAggregationRow(id);
  return sendData(reply, { aggregation: context.b5b.admin.aggregations.serialize(row, info) });
}

export async function handleUpdate(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = paramsId(request);
  const before = assertAggregationExists(context, id);
  const info = publicInfoFor(context, request);
  const admin = context.b5b.admin;
  const aggregation = admin.aggregations.update(id, request.body || {}, info);
  if (aggregation.enabled) context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  else context.b5b.gateway.closeForEndpoint('aggregation', id, 'endpoint_disabled');
  await audit(context, request, 'mcp.aggregation_update', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: aggregation.name,
    detail: {
      slug: aggregation.slug,
      slugChanged: before.slug !== aggregation.slug,
      enabled: aggregation.enabled,
    },
  });
  return sendData(reply, { aggregation });
}

export async function handleDelete(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = paramsId(request);
  const existing = assertAggregationExists(context, id);
  const result = context.b5b.admin.aggregations.remove(id, {
    confirm: request.query?.confirm === true,
  });
  context.b5b.gateway.closeForEndpoint('aggregation', id, 'endpoint_deleted');
  for (const tokenId of result.tokenIds || []) {
    context.b5b.gateway.closeForToken(tokenId, 'token_revoked');
  }
  await audit(context, request, 'mcp.aggregation_delete', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: existing.name,
    detail: {
      members: (result.memberIds || []).length,
      revokedTokens: (result.tokenIds || []).length,
    },
  });
  return sendNoContent(reply);
}

export async function handleToolsGet(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  // S-09：PAT 403 先于 refresh=true 的 ensureMemberTools 上游请求。
  await denyPatRequest(context, request);
  const id = paramsId(request);
  const info = publicInfoFor(context, request);
  const admin = context.b5b.admin;
  const { signal, cleanup } = requestAbortSignal(request, reply);
  let config: ToolsConfigLike;
  try {
    config = await admin.tools.getAggregationToolsConfig(id, {
      refresh: request.query?.refresh === true,
      signal,
    });
  } finally {
    cleanup();
  }
  const row = admin.repo.getAggregationRow(id);
  config.aggregation = admin.aggregations.serialize(row, info);
  return sendData(reply, config);
}

export async function handleToolsUpdate(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  // S-09：PAT 403 先于 getAggregationToolsConfig 刷新与工具开关写入。
  await denyPatRequest(context, request);
  const id = paramsId(request);
  const info = publicInfoFor(context, request);
  const admin = context.b5b.admin;
  // 先做需要解密的序列化校验，再做写入/广播/审计：缺 key/坏密文时数据不变。
  const { signal, cleanup } = requestAbortSignal(request, reply);
  try {
    await admin.tools.getAggregationToolsConfig(id, { signal });
    if (signal.aborted) return sendData(reply, { cancelled: true });
  } finally {
    cleanup();
  }
  const result = admin.tools.saveAggregationToolPrefs(id, request.body || {});
  result.config = await admin.tools.getAggregationToolsConfig(id);
  result.config.aggregation = admin.aggregations.serialize(admin.repo.getAggregationRow(id), info);
  result.listChangedSent = context.b5b.gateway.broadcastToolsChanged('aggregation', id) > 0;
  await audit(context, request, 'mcp.tools_update', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: result.config.aggregation?.name || '',
    detail: { changed: result.changed, listChangedSent: result.listChangedSent },
  });
  return sendData(reply, result);
}

export async function handleListTokens(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = paramsId(request);
  const admin = context.b5b.admin;
  assertAggregationExists(context, id);
  const items = admin.tokens.list({ endpointType: 'aggregation', endpointId: id });
  const needle = queryText(request.query);
  const filtered = items.filter(
    (item) => !needle || textIncludes((item as { name?: unknown }).name, needle),
  );
  const page = slice(filtered, request.query);
  return sendList(reply, page.page, page.pagination, {
    summary: admin.tokens.summaryFor({ endpointType: 'aggregation', endpointId: id }),
    endpointType: 'aggregation',
    endpointId: id,
    profiles: admin.builtin.listProfiles(),
  });
}

export async function handleCreateToken(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = paramsId(request);
  const admin = context.b5b.admin;
  assertAggregationExists(context, id);
  const result = admin.tokens.create(request.body || {}, {
    endpointType: 'aggregation',
    endpointId: id,
    validateToolScope: (toolScope: unknown) =>
      admin.tokenScope.assert({ endpointType: 'aggregation', endpointId: id, toolScope }),
  });
  await audit(context, request, 'mcp.token_create', {
    targetType: 'mcp_token',
    targetId: result.item.id,
    targetName: result.item.name,
    detail: {
      endpointType: 'aggregation',
      endpointId: id,
      profile: result.item.profile,
      prefix: result.item.tokenPrefix,
      expiresAt: result.item.expiresAt,
      rateLimit: result.item.rateLimit,
    },
  });
  return sendCreated(reply, request, `/api/v1/mcp/tokens/${result.item.id}`, result);
}

export async function handleCheckAggregation(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = paramsId(request);
  const info = publicInfoFor(context, request);
  const admin = context.b5b.admin;
  const { signal, cleanup } = requestAbortSignal(request, reply);
  let result: Awaited<ReturnType<McpAdminLike['checks']['checkAggregation']>>;
  try {
    result = await admin.checks.checkAggregation(id, { signal });
  } finally {
    cleanup();
  }
  if (signal.aborted) return sendData(reply, { cancelled: true });
  context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  await audit(context, request, 'mcp.aggregation_check', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: result.aggregation?.name || '',
    detail: { checked: result.results.length },
  });
  result.aggregation = admin.aggregations.serialize(admin.repo.getAggregationRow(id), info);
  return sendData(reply, result);
}

export async function handleCreateMember(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = paramsId(request);
  assertAggregationExists(context, id);
  const member = context.b5b.admin.aggregations.createMember(id, request.body || {});
  context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  await audit(context, request, 'mcp.member_create', {
    targetType: 'mcp_aggregation_member',
    targetId: member.id,
    targetName: member.name,
    detail: {
      aggregationId: id,
      slug: member.slug,
      transport: member.transport,
      envCount: member.envCount,
      headerCount: member.headerCount,
    },
  });
  return sendCreated(reply, request, `/api/v1/mcp/aggregations/${id}/servers/${member.id}`, {
    server: member,
  });
}

export async function handleUpdateMember(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = paramsId(request);
  const sid = paramsSid(request);
  const before = context.b5b.admin.repo.getMemberRow(id, sid);
  const member = context.b5b.admin.aggregations.updateMember(id, sid, request.body || {});
  context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  await audit(context, request, 'mcp.member_update', {
    targetType: 'mcp_aggregation_member',
    targetId: sid,
    targetName: member.name,
    detail: {
      aggregationId: id,
      slug: member.slug,
      slugChanged: Boolean(before) && before?.slug !== member.slug,
      transport: member.transport,
      enabled: member.enabled,
      envCount: member.envCount,
      headerCount: member.headerCount,
    },
  });
  return sendData(reply, { server: member });
}

export async function handleDeleteMember(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = paramsId(request);
  const sid = paramsSid(request);
  const result = context.b5b.admin.aggregations.removeMember(id, sid);
  context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  await audit(context, request, 'mcp.member_delete', {
    targetType: 'mcp_aggregation_member',
    targetId: sid,
    targetName: result.server.name,
    detail: { aggregationId: id, slug: result.server.slug },
  });
  return sendNoContent(reply);
}

export async function handleCheckMember(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = paramsId(request);
  const sid = paramsSid(request);
  const { signal, cleanup } = requestAbortSignal(request, reply);
  let result: Awaited<ReturnType<McpAdminLike['checks']['checkMember']>>;
  try {
    result = await context.b5b.admin.checks.checkMember(id, sid, { signal });
  } finally {
    cleanup();
  }
  if (signal.aborted) return sendData(reply, { cancelled: true });
  context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  await audit(context, request, 'mcp.member_check', {
    targetType: 'mcp_aggregation_member',
    targetId: sid,
    targetName: result.member?.name || '',
    detail: {
      aggregationId: id,
      status: result.result.status,
      toolCount: result.result.toolCount,
      errorCode: result.result.errorCode,
    },
  });
  return sendData(reply, result);
}

function versionService(context: RouteContext): NonNullable<McpAdminLike['versions']> {
  const versions = context.b5b.admin.versions;
  if (!versions) throw new TypeError('b5b versions 服务未注入');
  return versions;
}
export async function handleVersionsList(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  reply.header('Cache-Control', 'no-store');
  const id = paramsId(request);
  const result = versionService(context).list(id, request.query || {});
  return sendList(reply, result.items, result.pagination, result.meta);
}
export async function handleVersionGet(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  reply.header('Cache-Control', 'no-store');
  const id = paramsId(request);
  return sendData(reply, versionService(context).get(id, request.params.versionId));
}
export async function handleVersionDiff(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  reply.header('Cache-Control', 'no-store');
  const id = paramsId(request);
  const query = request.query || {};
  return sendData(reply, versionService(context).diff(id, query.from, query.to));
}
export async function handleVersionRestore(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  reply.header('Cache-Control', 'no-store');
  const id = paramsId(request);
  const admin = context.b5b.admin;
  const current = admin.aggregations.assertExists(id);
  const revision = assertIfMatch(request, reply, current.revision);
  const result = versionService(context).restore(id, request.params.versionId, revision);
  if (result.conflict) throw preconditionFailed(reply, result.currentRevision);
  const info = publicInfoFor(context, request);
  const aggregation = admin.aggregations.serialize(result.aggregationRow, info);
  reply.header(
    'ETag',
    etagForRevision((result.aggregationRow as { revision?: unknown } | undefined)?.revision ?? 1),
  );
  await audit(context, request, 'mcp.aggregation_version_restore', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: aggregation.name,
    detail: {
      kind: 'mcp_aggregation',
      versionNo: result.version?.versionNo ?? null,
      restoredFromVersionNo: result.restoredFromVersionNo,
    },
  });
  return sendData(reply, {
    aggregation,
    version: result.version,
    restoredFromVersionNo: result.restoredFromVersionNo,
  });
}
