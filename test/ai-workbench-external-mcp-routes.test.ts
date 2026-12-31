/*
 * Phase 4 批 7 外部 MCP 管理端点测试（AC-12）：Cookie-only / PAT 403 / 匿名 401 / no-store /
 * 限流 60/30 / GET 形状/分页/上限/零写库 / PUT 校验顺序/错误码/幂等/审计 / 角色删除清理。
 * 临时 DATA_DIR；零外呼/零解密（列表与授权只读缓存投影）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { auditRows, createPatContext, patAuth } from './helpers/pat-app.ts';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import { EXTERNAL_AUDIT_ACTIONS } from '../src/shared/external-mcp/constants.js';
import type { PlatformDatabase } from '../src/types/db.js';

type PatCtx = Awaited<ReturnType<typeof createPatContext>>;
type Row = Record<string, unknown>;
const BASE = '/api/v1/ai-workbench/external-tools';
const URL_SYNTH = 'https://mcp.example.test/mcp';
const HEADER_VALUE = 'sentinel-hidden-header-value';

function dbOf(pat: PatCtx): PlatformDatabase {
  return pat.db as unknown as PlatformDatabase;
}

interface AdminLike {
  crypto: { encryptSecret(plain: string): string };
  cache: { saveToolCache(kind: string, id: number, options: { tools: unknown[] }): unknown };
}

function adminOf(pat: PatCtx): AdminLike {
  const services = (pat.app.services ?? {}) as { b5b?: { admin: AdminLike } };
  if (!services.b5b?.admin) throw new Error('缺少 b5b 管理服务');
  return services.b5b.admin;
}

function seedServer(
  pat: PatCtx,
  input: {
    id: number;
    name?: string;
    transport?: string;
    enabled?: number;
    config?: Record<string, unknown>;
    tools?: unknown[];
    prefs?: Record<string, boolean>;
    updatedAt?: string;
  },
): void {
  const admin = adminOf(pat);
  const now = input.updatedAt ?? '2026-12-01T00:00:00.000Z';
  const config = {
    url: URL_SYNTH,
    headers: [{ key: 'X-Secret-Header', value: HEADER_VALUE }],
    env: [{ key: 'API_ENV', value: 'sentinel-hidden-env-value' }],
    allowPrivate: true,
    timeout: 5,
    ...(input.config ?? {}),
  };
  pat.db
    .prepare(
      `INSERT INTO mcp_servers
         (id, name, slug, transport, config_cipher, host, enabled, direct_enabled, builtin,
          last_check_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '', ?, 0, 0, 'unknown', ?, ?)`,
    )
    .run(
      input.id,
      input.name ?? `示例只读服务器 ${input.id}`,
      `mcp-${input.id}`,
      input.transport ?? 'http',
      admin.crypto.encryptSecret(JSON.stringify(config)),
      input.enabled ?? 1,
      now,
      now,
    );
  if (input.tools) admin.cache.saveToolCache('resource', input.id, { tools: input.tools });
  for (const [toolName, enabled] of Object.entries(input.prefs ?? {})) {
    pat.db
      .prepare(
        `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(server_id, tool_name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
      )
      .run(input.id, toolName, enabled ? 1 : 0, now);
  }
}

function tool(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    originalName: name,
    title: `工具 ${name}`,
    description: `读取 ${name} 的数据`,
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    annotations: { readOnlyHint: true },
    ...overrides,
  };
}

function agentIdOf(pat: PatCtx, name: string): number {
  const row = pat.db.prepare('SELECT id FROM ai_workbench_agents WHERE name = ?').get(name) as
    { id: number } | undefined;
  if (!row) throw new Error(`角色不存在：${name}`);
  return Number(row.id);
}

function bodyOf(res: { json(): unknown }): Record<string, unknown> {
  return res.json() as Record<string, unknown>;
}

async function assertGetQueryValidation(pat: PatCtx, agentId: number): Promise<void> {
  for (const url of [
    `${BASE}`,
    `${BASE}?agentId=0`,
    `${BASE}?agentId=${agentId}&limit=0`,
    `${BASE}?agentId=${agentId}&limit=101`,
    `${BASE}?agentId=${agentId}&cursor=not-a-cursor`,
    `${BASE}?agentId=${agentId}&unknown=1`,
  ]) {
    const res = await pat.request('GET', url);
    assert.equal(res.statusCode, 422, url);
    assert.equal(res.headers['cache-control']?.includes('no-store'), true);
  }
  const missingRole = await pat.request('GET', `${BASE}?agentId=99999`);
  assert.equal(missingRole.statusCode, 404);
  assert.equal((bodyOf(missingRole).error as Row).code, 'not_found');
  assert.equal((bodyOf(missingRole).error as Row).message, '角色不存在');
  const missingServer = await pat.request('GET', `${BASE}?agentId=${agentId}&serverId=999`);
  assert.equal(missingServer.statusCode, 404);
  assert.equal((bodyOf(missingServer).error as Row).message, 'MCP 服务器不存在');
}

function assertItemShapes(items: Row[]): void {
  for (const item of items) {
    assert.deepEqual(Object.keys(item).sort(), [
      'available',
      'description',
      'granted',
      'serverId',
      'title',
      'toolName',
      'unavailableReason',
      'workbenchName',
    ]);
  }
  const getStatus = items.find((item) => item.toolName === 'get_status') as Row;
  assert.equal(getStatus.available, true);
  assert.equal(getStatus.granted, false);
  assert.equal(getStatus.workbenchName, 'ext_101_get_status');
  assert.equal(String(getStatus.title).includes('http'), false);
  assert.equal(String(getStatus.title).length <= 120, true);
  assert.equal(String(getStatus.description).includes('/opt'), false);
  assert.equal(String(getStatus.description).includes('sk-'), false);
  const empty = items.find((item) => item.toolName === 'empty_title') as Row;
  assert.equal(empty.title, '外部工具');
  assert.equal(empty.description, '外部工具说明');
  const write = items.find((item) => item.toolName === 'write_tool') as Row;
  assert.equal(write.available, false);
  assert.equal(write.unavailableReason, 'readonly_missing');
}

async function assertGetListProjection(
  pat: PatCtx,
  agentId: number,
  auditBefore: number,
): Promise<void> {
  const res = await pat.request('GET', `${BASE}?agentId=${agentId}&limit=50`);
  assert.equal(res.statusCode, 200, res.body);
  const data = bodyOf(res).data as Row;
  assert.deepEqual(Object.keys(data).sort(), [
    'agent',
    'items',
    'nextCursor',
    'servers',
    'truncatedServers',
  ]);
  assert.deepEqual(data.agent, { id: agentId, name: '值班诊断员', enabled: true });
  const servers = data.servers as Row[];
  assert.equal(servers.length, 1);
  assert.deepEqual(servers[0], {
    serverId: 101,
    name: '示例只读服务器',
    transport: 'http',
    enabled: true,
    cacheState: 'ready',
  });
  const items = data.items as Row[];
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((item) => item.toolName),
    ['empty_title', 'get_status', 'write_tool'],
  );
  assertItemShapes(items);
  for (const banned of [
    'https://leak.example.test',
    'mcp.example.test',
    HEADER_VALUE,
    'config_cipher',
    'allowPrivate',
  ]) {
    assert.equal(res.body.includes(banned), false, `响应不得含 ${banned}`);
  }
  assert.equal(auditRows(dbOf(pat), EXTERNAL_AUDIT_ACTIONS.grant_updated).length, auditBefore);
}

async function assertGrantedInvalidation(pat: PatCtx, agentId: number): Promise<void> {
  const put = await pat.request('PUT', `${BASE}/grants`, {
    body: { agentId, grants: [{ serverId: 101, toolName: 'get_status' }] },
  });
  assert.equal(put.statusCode, 200, put.body);
  const grantedRes = await pat.request('GET', `${BASE}?agentId=${agentId}`);
  const grantedItem = ((bodyOf(grantedRes).data as Row).items as Row[]).find(
    (item) => item.toolName === 'get_status',
  );
  assert.equal(grantedItem?.granted, true);
  pat.db
    .prepare('UPDATE ai_workbench_external_mcp_grants SET state_fingerprint = ? WHERE agent_id = ?')
    .run('0'.repeat(64), agentId);
  const staleRes = await pat.request('GET', `${BASE}?agentId=${agentId}`);
  const staleItem = ((bodyOf(staleRes).data as Row).items as Row[]).find(
    (item) => item.toolName === 'get_status',
  );
  assert.equal(staleItem?.granted, false, '指纹失效只报 granted=false');
  const rowCount = pat.db
    .prepare('SELECT COUNT(*) AS n FROM ai_workbench_external_mcp_grants WHERE agent_id = ?')
    .get(agentId) as { n: number };
  assert.equal(rowCount.n, 1, 'GET 不删行');
}

test('AC-12 鉴权与门禁：匿名 401、只读/读写 PAT 403 cookie_only、no-store、ai:false 理由', async (t) => {
  const pat = await createPatContext(t);
  seedServer(pat, {
    id: 101,
    tools: [tool('get_status')],
    prefs: { get_status: true },
  });
  const agentId = agentIdOf(pat, '值班诊断员');
  const anonymousGet = await pat.inject('GET', `${BASE}?agentId=${agentId}`);
  assert.equal(anonymousGet.statusCode, 401);
  const anonymousPut = await pat.inject('PUT', `${BASE}/grants`, {
    body: { agentId, grants: [] },
  });
  assert.equal(anonymousPut.statusCode, 401);

  const readonly = await pat.createToken({ name: 'ext-ro' });
  const readwrite = await pat.createToken({ name: 'ext-rw', permission: 'readwrite' });
  for (const token of [readonly, readwrite]) {
    const getRes = await pat.inject('GET', `${BASE}?agentId=${agentId}`, {
      headers: patAuth(token.token as string),
    });
    assert.equal(getRes.statusCode, 403, 'PAT GET 403');
    assert.equal(getRes.headers['cache-control']?.includes('no-store'), true);
    const putRes = await pat.inject('PUT', `${BASE}/grants`, {
      headers: patAuth(token.token as string),
      body: { agentId, grants: [] },
    });
    assert.equal(putRes.statusCode, 403, 'PAT PUT 403');
  }
  const denied = auditRows(dbOf(pat), 'pat.write_denied');
  assert.equal(denied.length, 4);
  assert.equal(
    denied.every((row) => row.detail.reason === 'cookie_only'),
    true,
  );

  const openapi = JSON.parse(
    (await import('node:fs')).readFileSync('contracts/openapi.json', 'utf8'),
  ) as { paths: Record<string, Record<string, Record<string, unknown>>> };
  for (const [path, method] of [
    ['/api/v1/ai-workbench/external-tools', 'get'],
    ['/api/v1/ai-workbench/external-tools/grants', 'put'],
  ] as const) {
    const op = openapi.paths[path][method];
    assert.equal(op['x-ai'], false);
    assert.equal(
      op['x-ai-reason'],
      method === 'get'
        ? '敏感：外部 MCP 授权管理面，不暴露给模型上下文'
        : '敏感：外部 MCP 角色授权写入面，不暴露给模型上下文',
    );
  }
  const ok = await pat.request('GET', `${BASE}?agentId=${agentId}`);
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.headers['cache-control']?.includes('no-store'), true);
});

test('AC-12 GET 列表：查询校验/错误码/安全投影/清洗/零写库/授权失效只报 granted=false', async (t) => {
  const pat = await createPatContext(t);
  seedServer(pat, {
    id: 101,
    name: '示例只读服务器',
    tools: [
      tool('get_status', {
        title: `标题 https://leak.example.test/x ${'长'.repeat(140)}`,
        description: '说明 https://leak.example.test/y sk-fixture-1234567890 /srv/secret',
      }),
      tool('empty_title', { title: '', description: '' }),
      tool('write_tool', { annotations: { readOnlyHint: false } }),
    ],
    prefs: { get_status: true, empty_title: true, write_tool: true },
  });
  const agentId = agentIdOf(pat, '值班诊断员');
  const auditBefore = auditRows(dbOf(pat), EXTERNAL_AUDIT_ACTIONS.grant_updated).length;
  await assertGetQueryValidation(pat, agentId);
  await assertGetListProjection(pat, agentId, auditBefore);
  await assertGrantedInvalidation(pat, agentId);
});

function seedHundredServers(pat: PatCtx): void {
  for (let id = 1; id <= 100; id += 1) {
    seedServer(pat, { id, name: `服务器 ${id}` });
  }
}

async function assertToolPagination(
  pat: PatCtx,
  agentId: number,
  manyTools: Array<{ name: string }>,
): Promise<void> {
  const page1 = await pat.request('GET', `${BASE}?agentId=${agentId}&serverId=102&limit=50`);
  assert.equal(page1.statusCode, 200, page1.body);
  const data1 = bodyOf(page1).data as Row;
  assert.equal((data1.items as Row[]).length, 50);
  assert.equal(typeof data1.nextCursor, 'string');
  assert.equal(data1.truncatedServers, false);
  const cursor2 = encodeURIComponent(String(data1.nextCursor));
  const page2 = await pat.request(
    'GET',
    `${BASE}?agentId=${agentId}&serverId=102&limit=50&cursor=${cursor2}`,
  );
  const data2 = bodyOf(page2).data as Row;
  assert.equal((data2.items as Row[]).length, 50);
  const cursor3 = encodeURIComponent(String(data2.nextCursor));
  const page3 = await pat.request(
    'GET',
    `${BASE}?agentId=${agentId}&serverId=102&limit=50&cursor=${cursor3}`,
  );
  const data3 = bodyOf(page3).data as Row;
  assert.equal((data3.items as Row[]).length, 1);
  assert.equal(data3.nextCursor, null);
  const allNames = [
    ...(data1.items as Row[]),
    ...(data2.items as Row[]),
    ...(data3.items as Row[]),
  ].map((item) => item.toolName);
  assert.deepEqual(
    allNames,
    manyTools.map((item) => item.name),
    '分页无重无漏且升序',
  );
}

async function assertServerTruncation(pat: PatCtx, agentId: number): Promise<void> {
  seedHundredServers(pat);
  seedServer(pat, {
    id: 103,
    name: '第 101 个服务器',
    tools: [tool('hidden_tool')],
    prefs: { hidden_tool: true },
  });
  const truncated = await pat.request('GET', `${BASE}?agentId=${agentId}&limit=100`);
  assert.equal(truncated.statusCode, 200, truncated.body);
  const tData = bodyOf(truncated).data as Row;
  const serverIds = (tData.servers as Row[]).map((server) => server.serverId);
  assert.equal(serverIds.length, 100);
  assert.equal(tData.truncatedServers, true);
  assert.equal(serverIds.includes(103), false, '第 101 个服务器不在本次 servers');
  const itemServerIds = (tData.items as Row[]).map((item) => item.serverId);
  assert.equal(itemServerIds.includes(103), false, 'items 限定在返回的 servers 内');
  assert.equal(
    itemServerIds.every((id) => serverIds.includes(id)),
    true,
  );
  const filtered = await pat.request('GET', `${BASE}?agentId=${agentId}&serverId=103`);
  const fData = bodyOf(filtered).data as Row;
  assert.equal(fData.truncatedServers, false);
  assert.equal((fData.items as Row[])[0].toolName, 'hidden_tool');
}

test('AC-12 GET 分页与 >100 服务器边界：items 限定在返回 servers 内、truncatedServers', async (t) => {
  const pat = await createPatContext(t);
  const manyTools = Array.from({ length: 101 }, (_, i) =>
    tool(`t${String(i).padStart(3, '0')}`, { name: `t${String(i).padStart(3, '0')}` }),
  );
  seedServer(pat, {
    id: 102,
    tools: manyTools,
    prefs: Object.fromEntries(manyTools.map((item) => [item.name, true])),
  });
  const agentId = agentIdOf(pat, '值班诊断员');
  await assertToolPagination(pat, agentId, manyTools);
  await assertServerTruncation(pat, agentId);
});

type PutFn = (body: unknown) => Promise<{
  statusCode: number | undefined;
  body: string;
  headers: Record<string, string | undefined>;
  json(): unknown;
}>;

async function assertPutShapeErrors(pat: PatCtx, put: PutFn, agentId: number): Promise<void> {
  for (const bad of [
    {},
    { agentId },
    { agentId, grants: 'x' },
    { agentId, grants: [], extra: 1 },
    { agentId, grants: [{ serverId: 101, toolName: 'get_status', extra: 1 }] },
    { agentId, grants: [{ serverId: 101 }] },
    { agentId, grants: [{ serverId: 0, toolName: 'get_status' }] },
    { agentId, grants: [{ serverId: 101, toolName: '' }] },
    {
      agentId,
      grants: Array.from({ length: 101 }, (_, i) => ({ serverId: 101, toolName: `t${i}` })),
    },
  ]) {
    const res = await put(bad);
    assert.equal(res.statusCode, 422, JSON.stringify(bad));
    assert.equal(res.headers['cache-control']?.includes('no-store'), true);
  }
  const duplicate = await put({
    agentId,
    grants: [
      { serverId: 101, toolName: 'get_status' },
      { serverId: 101, toolName: 'get_status' },
    ],
  });
  assert.equal(duplicate.statusCode, 422);
  assert.equal((bodyOf(duplicate).error as Row).code, 'validation_failed');
}

async function assertPutEligibilityErrors(
  pat: PatCtx,
  put: PutFn,
  agentId: number,
  disabledId: number,
): Promise<void> {
  const missingRole = await put({ agentId: 99999, grants: [] });
  assert.equal(missingRole.statusCode, 404);
  assert.equal((bodyOf(missingRole).error as Row).code, 'not_found');
  assert.equal((bodyOf(missingRole).error as Row).message, '角色不存在');
  const disabledRes = await put({ agentId: disabledId, grants: [] });
  assert.equal(disabledRes.statusCode, 422, disabledRes.body);
  assert.equal((bodyOf(disabledRes).error as Row).code, 'agent_disabled');
  assert.equal((bodyOf(disabledRes).error as Row).message, '角色已停用，请先启用后再授权');
  for (const grant of [
    { serverId: 101, toolName: 'write_tool' },
    { serverId: 102, toolName: 'stdio_tool' },
    { serverId: 999, toolName: 'get_status' },
    { serverId: 101, toolName: 'missing' },
  ]) {
    const res = await put({ agentId, grants: [grant] });
    assert.equal(res.statusCode, 422, JSON.stringify(grant));
    const err = bodyOf(res).error as Row;
    assert.equal(err.code, 'external_tool_not_eligible');
    assert.equal(err.message, '所选外部工具不可授权，请刷新后重试');
    assert.equal(res.body.includes(grant.toolName), false, '不回显提交值');
  }
  const count = pat.db
    .prepare('SELECT COUNT(*) AS n FROM ai_workbench_external_mcp_grants')
    .get() as { n: number };
  assert.equal(count.n, 0);
}

async function assertPutSuccessAndIdempotent(
  pat: PatCtx,
  put: PutFn,
  agentId: number,
): Promise<void> {
  const auditBefore = auditRows(dbOf(pat), EXTERNAL_AUDIT_ACTIONS.grant_updated).length;
  const ok = await put({ agentId, grants: [{ serverId: 101, toolName: 'get_status' }] });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.deepEqual(bodyOf(ok).data, { agentId, count: 1, added: 1, removed: 0 });
  const grantsAudit = auditRows(dbOf(pat), EXTERNAL_AUDIT_ACTIONS.grant_updated);
  assert.equal(grantsAudit.length, auditBefore + 1);
  const lastAudit = grantsAudit.at(-1) as Row;
  assert.equal(lastAudit.target_type, 'ai_agent');
  assert.equal(Number(lastAudit.target_id), agentId);
  assert.equal(lastAudit.username, 'admin');
  assert.deepEqual(lastAudit.detail, {
    agentId,
    agentName: '值班诊断员',
    addedCount: 1,
    removedCount: 0,
    totalCount: 1,
    serverIds: [101],
  });
  const idem = await put({ agentId, grants: [{ serverId: 101, toolName: 'get_status' }] });
  assert.equal(idem.statusCode, 200);
  assert.deepEqual(bodyOf(idem).data, { agentId, count: 1, added: 0, removed: 0 });
  assert.equal(auditRows(dbOf(pat), EXTERNAL_AUDIT_ACTIONS.grant_updated).length, auditBefore + 1);
  const replace = await put({ agentId, grants: [{ serverId: 101, toolName: 'other_tool' }] });
  assert.equal(replace.statusCode, 200);
  assert.deepEqual(bodyOf(replace).data, { agentId, count: 1, added: 1, removed: 1 });
  const list = await pat.request('GET', `${BASE}?agentId=${agentId}`);
  const grantedNames = ((bodyOf(list).data as Row).items as Row[])
    .filter((item) => item.granted === true)
    .map((item) => item.toolName);
  assert.deepEqual(grantedNames, ['other_tool']);
}

async function assertRoleDeleteCleanup(pat: PatCtx, put: PutFn): Promise<void> {
  const created = await pat.request('POST', '/api/v1/ai-workbench/roles', {
    body: { name: '临时外部角色', systemPrompt: '临时角色提示词' },
  });
  assert.equal(created.statusCode, 201, created.body);
  const tempId = Number((bodyOf(created).data as Row).id);
  const tempGrant = await put({
    agentId: tempId,
    grants: [{ serverId: 101, toolName: 'get_status' }],
  });
  assert.equal(tempGrant.statusCode, 200, tempGrant.body);
  const deleted = await pat.request('DELETE', `/api/v1/ai-workbench/roles/${tempId}`);
  assert.equal(deleted.statusCode, 204, deleted.body);
  const left = pat.db
    .prepare('SELECT COUNT(*) AS n FROM ai_workbench_external_mcp_grants WHERE agent_id = ?')
    .get(tempId) as { n: number };
  assert.equal(left.n, 0, '角色删除后授权行 0');
}

async function assertEndpointRateLimits(pat: PatCtx, put: PutFn, agentId: number): Promise<void> {
  pat.clock.advance(60_000);
  for (let i = 0; i < 60; i += 1) {
    const res = await pat.request('GET', `${BASE}?agentId=${agentId}`);
    assert.equal(res.statusCode, 200, `GET #${i + 1}`);
  }
  const getLimited = await pat.request('GET', `${BASE}?agentId=${agentId}`);
  assert.equal(getLimited.statusCode, 429);
  assert.equal(getLimited.headers['cache-control']?.includes('no-store'), true);
  assert.ok(getLimited.headers['retry-after']);
  let putLimited: { statusCode?: number; headers: Record<string, string | undefined> } | null =
    null;
  for (let i = 0; i < 31; i += 1) {
    const res = await put({ agentId, grants: [{ serverId: 101, toolName: 'other_tool' }] });
    if (i < 30) assert.equal(res.statusCode, 200, `PUT #${i + 1}`);
    else putLimited = res;
  }
  assert.equal(putLimited?.statusCode, 429);
  assert.equal(putLimited?.headers['cache-control']?.includes('no-store'), true);
}

test('AC-12 PUT 授权：校验顺序/错误码/幂等/全量替换/审计/角色删除清理/限流', async (t) => {
  const pat = await createPatContext(t);
  seedServer(pat, {
    id: 101,
    tools: [
      tool('get_status'),
      tool('other_tool'),
      tool('write_tool', { annotations: { readOnlyHint: false } }),
    ],
    prefs: { get_status: true, other_tool: true, write_tool: true },
  });
  seedServer(pat, { id: 102, transport: 'stdio', config: { command: 'sh', args: [] } });
  adminOf(pat).cache.saveToolCache('resource', 102, { tools: [tool('stdio_tool')] });
  const agentId = agentIdOf(pat, '值班诊断员');
  const disabledAgent = await pat.request('POST', '/api/v1/ai-workbench/roles', {
    body: { name: '停用外部角色', systemPrompt: '停用角色提示词' },
  });
  assert.equal(disabledAgent.statusCode, 201, disabledAgent.body);
  const disabledId = Number((bodyOf(disabledAgent).data as Row).id);
  await pat.request('PATCH', `/api/v1/ai-workbench/roles/${disabledId}`, {
    body: { expectedRevision: 1, enabled: false },
  });
  const put: PutFn = (body) => pat.request('PUT', `${BASE}/grants`, { body });
  await assertPutShapeErrors(pat, put, agentId);
  await assertPutEligibilityErrors(pat, put, agentId, disabledId);
  await assertPutSuccessAndIdempotent(pat, put, agentId);
  await assertRoleDeleteCleanup(pat, put);
  await assertEndpointRateLimits(pat, put, agentId);
});

test('AC-11 触发器隔离静态/计划白名单：selectAgentCapabilities 不含外部工具；propose_plan 拒绝 ext_*', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(pat.app.routeManifest),
    db,
  });
  const { selectAgentCapabilities } =
    await import('../src/modules/ai-workbench/runtime/conversations.js');
  const { parseToolPolicy } = await import('../src/modules/ai-workbench/runtime/agents.js');
  const row = db
    .prepare('SELECT tool_policy FROM ai_workbench_agents WHERE name = ?')
    .get('值班诊断员') as { tool_policy: string } | undefined;
  const caps = selectAgentCapabilities(db, '值班诊断员', parseToolPolicy(row?.tool_policy ?? '[]'));
  assert.equal(
    caps.some((cap) => String(cap.tool_name).startsWith('ext_')),
    false,
  );
  const { PLAN_STEP_TOOLS, PLAN_TOOL_NAME_ENUM, PLAN_WRITE_TOOL_INPUT_SCHEMAS } =
    await import('../src/modules/ai-workbench/tools/plan-write-schemas.js');
  assert.equal(
    PLAN_STEP_TOOLS.some((name) => name.startsWith('ext_')),
    false,
  );
  assert.equal(
    PLAN_TOOL_NAME_ENUM.some((name) => name.startsWith('ext_')),
    false,
  );
  const { validateWriteArgs } = await import('../src/modules/ai-workbench/tools/dispatcher.js');
  assert.throws(
    () =>
      validateWriteArgs(
        JSON.stringify(PLAN_WRITE_TOOL_INPUT_SCHEMAS.propose_plan),
        {
          body: {
            goal: '测试目标',
            steps: [
              { toolName: 'ext_101_get_status', argsJson: '{}' },
              { toolName: 'update_resource', argsJson: '{}' },
            ],
          },
        } satisfies Record<string, unknown>,
        'tool:plan/propose',
        'propose_plan',
      ),
    (err: unknown) => err instanceof Error && (err as { code?: string }).code === 'invalid_args',
  );
  assert.equal(
    auditRows(db, EXTERNAL_AUDIT_ACTIONS.denied).length,
    0,
    'propose_plan 拒绝外部工具不写外部审计',
  );
});
