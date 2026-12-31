/*
 * AI 工作台 Phase 4 批 2 虚拟客户端模拟器用例（临时 DATA_DIR，前缀 aiwb-p4b2-）：
 * - 5 类客户端经真实构建实例 + Fastify inject 命中公开路由/处理器（F-1 选型）；
 * - 状态码 / 格式 / 计数 / 摘要 / 脱敏 / 同源；失败类别矩阵与资源上限；
 * - MCP 虚拟上下文 cache-only、令牌表零变化、匿名探针 mcp.denied 与伪造标记无旁路；
 * - 请求头构造白名单与固定 UA（不携带入站 Cookie / PAT / CSRF）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { parse as parseYaml } from 'yaml';
import { createB3bApp, closeB3b, json } from './helpers/b3b-app.ts';
import {
  seedAggregate,
  seedResource,
  seedSubscriptionAccessToken,
  seedSubscriptionState,
} from './helpers/b3b-seed.ts';
import { seedBookSourceResource, seedTvboxResource, bookSource } from './helpers/b3c-seed.ts';
import {
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
  registerSeedSecretKey as registerB5aSeedKey,
} from './helpers/b5a-app.ts';
import { buildInjectSimulationRequest } from '../src/composition/client-simulation-wiring.js';
import {
  CLIENT_ERROR_MESSAGES,
  CLIENT_ERROR_MESSAGE_TABLE,
  CLIENT_NOTE_TABLE,
  CLIENT_NOTES,
} from '../src/modules/ai-workbench/forensics/client-copy.js';
import { CLIENT_TEMPLATES } from '../src/modules/ai-workbench/forensics/client-templates.js';
import { buildToolResultEnvelope } from '../src/modules/ai-workbench/runtime/prompts.js';
import { scanSensitive } from '../src/modules/ai-workbench/tools/projection.js';
import {
  isSensitiveFreeTextKey,
  isSensitiveKey,
  PARAM_KEY_PATTERN,
} from '../src/shared/version-redaction-text.js';
import type { ClientSimulationPorts } from '../src/modules/ai-workbench/forensics/client-simulation-types.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';
import type { PlatformDatabase } from '../src/types/db.js';

const PREFIX = 'aiwb-p4b2-';
const PROFILE_TOKEN = `${PREFIX}profile-key`;
const TVBOX_TOKEN = `${PREFIX}tvbox-key`;
const BOOK_TOKEN = `${PREFIX}book-key`;
const AI_TOKEN = `${PREFIX}ai-key`;

type InjectResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type TestApp = {
  inject(options: Record<string, unknown>): Promise<InjectResponse>;
  services?: ServicesLike;
};
type ServicesLike = {
  aiWorkbench: AiWorkbenchPort;
  clientSimulation: ClientSimulationPorts;
  b3b: { aggregates: { prepareLinks(id: unknown): Promise<unknown> } };
  b5b: { admin: { builtin: { getEffectiveTools(options: unknown): unknown[] } } };
};
type B3bCtx = Awaited<ReturnType<typeof createB3bApp>>;

interface World {
  ctx: B3bCtx;
  profileId: number;
  tvboxId: number;
  bookId: number;
  aiId: number;
  serverId: number;
  aggregationId: number;
  builtinTokenCount: number;
  fetchCalls: string[];
}

function servicesOf(world: World): ServicesLike {
  const services = (world.ctx.app as unknown as TestApp).services;
  if (!services) throw new Error('缺少 services');
  return services;
}

function seedProfileAggregate(db: PlatformDatabase, key: Buffer): number {
  const ruleId = seedResource(db, {
    name: `${PREFIX}规则`,
    kind: 'rules',
    content: 'DOMAIN,a.example.test,PROXY\n',
  });
  seedSubscriptionState(db, `${PREFIX}sub`);
  seedSubscriptionAccessToken(db, key, `${PREFIX}sub`, `${PREFIX}sub-token`);
  return seedAggregate(db, {
    slug: `${PREFIX}profile`,
    name: `${PREFIX}整包`,
    kind: 'profile',
    access_token: PROFILE_TOKEN,
    config: JSON.stringify({
      subscriptions: [`${PREFIX}sub`],
      rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
      groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
      final: 'PROXY',
    }),
  });
}

function seedTvboxAggregate(db: PlatformDatabase): number {
  const first = seedTvboxResource(db, {
    name: `${PREFIX}TV1`,
    config: {
      sites: [{ key: 's1', name: '站点一', type: 0, api: 'https://site.example.test/api' }],
      lives: [{ name: '直播一', url: 'https://live.example.test/live' }],
    },
  });
  const second = seedTvboxResource(db, {
    name: `${PREFIX}TV2`,
    config: {
      sites: [{ key: 's2', name: '站点二', type: 0, api: 'https://site2.example.test/api' }],
    },
  });
  const disabled = seedTvboxResource(db, { name: `${PREFIX}TV3`, enabled: false, config: {} });
  return seedAggregate(db, {
    slug: `${PREFIX}tvbox`,
    name: `${PREFIX}TVBox`,
    kind: 'tvbox',
    access_token: TVBOX_TOKEN,
    config: JSON.stringify({ customResourceIds: [first, second, disabled] }),
  });
}

function seedBookAggregate(db: PlatformDatabase): number {
  const first = seedBookSourceResource(db, {
    name: `${PREFIX}书源一`,
    sources: [bookSource('书源一', 'https://book1.example.test')],
  });
  const second = seedBookSourceResource(db, {
    name: `${PREFIX}书源二`,
    sources: [bookSource('书源二', 'https://book2.example.test')],
  });
  const disabled = seedBookSourceResource(db, {
    name: `${PREFIX}书源三`,
    enabled: false,
    sources: [bookSource('书源三', 'https://book3.example.test')],
  });
  return seedAggregate(db, {
    slug: `${PREFIX}book`,
    name: `${PREFIX}书源`,
    kind: 'book_source',
    access_token: BOOK_TOKEN,
    config: JSON.stringify({
      mode: 'selected',
      resourceIds: [first, second, disabled],
      healthFilter: 'all',
    }),
  });
}

function seedAiAggregateFixture(db: PlatformDatabase, key: Buffer): number {
  registerB5aSeedKey(db, key);
  const targets: Array<Record<string, unknown>> = [];
  for (const model of ['m1', 'm2', 'm3']) {
    const resourceId = seedAiResource(db, { model, mappings: [model], protocol: 'openai' });
    seedUpstreamKey(db, key, resourceId, { key: `sk-${model}-fixture`, enabled: true });
    targets.push({ resourceId, model, mapping: model, type: 'chat', priority: 10, weight: 10 });
  }
  return seedAiAggregate(db, {
    slug: `${PREFIX}ai`,
    name: `${PREFIX}AI`,
    token: AI_TOKEN,
    targets,
  });
}

function prepareMcpTokenInserter(db: PlatformDatabase) {
  const statement = db.prepare(
    `INSERT INTO mcp_tokens (name, endpoint_type, endpoint_id, profile, token_hash, token_prefix,
      scopes, tool_scope, rate_limit, expires_at, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, 'sk-tokenp', 'read', '[]', 60, NULL, 1, ?)`,
  );
  return (
    name: string,
    endpointType: string,
    endpointId: number,
    profile: string,
    hash: string,
    now: string,
  ) => statement.run(name, endpointType, endpointId, profile, hash, now);
}

function seedMcpServerFixture(
  db: PlatformDatabase,
  now: string,
  insertToken: ReturnType<typeof prepareMcpTokenInserter>,
): number {
  const server = db
    .prepare(
      `INSERT INTO mcp_servers (name, slug, transport, config_cipher, host, enabled, direct_enabled,
         builtin, locked, created_at, updated_at)
       VALUES (?, ?, 'http', 'cipher', 'https://upstream.example.test', 1, 1, 0, 0, ?, ?)`,
    )
    .run(`${PREFIX}服务器`, `${PREFIX}server`, now, now);
  const serverId = Number(server.lastInsertRowid);
  insertToken(`${PREFIX}server-token`, 'resource', serverId, 'builder', `${PREFIX}hash-3`, now);
  const tools5 = ['t1', 't2', 't3', 't4', 't5'].map((name) => ({ name }));
  db.prepare(
    `INSERT INTO mcp_tool_cache (server_kind, server_id, tools_json, tool_count, last_seen_at)
     VALUES ('resource', ?, ?, 5, ?)`,
  ).run(serverId, JSON.stringify(tools5), now);
  for (const name of ['t1', 't2', 't3']) {
    db.prepare(
      `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at) VALUES (?, ?, 1, ?)`,
    ).run(serverId, name, now);
  }
  return serverId;
}

function seedMcpAggregationFixture(
  db: PlatformDatabase,
  now: string,
  insertToken: ReturnType<typeof prepareMcpTokenInserter>,
): number {
  const aggregation = db
    .prepare(
      `INSERT INTO mcp_aggregations (name, slug, description, enabled, expires_at, created_at, updated_at)
       VALUES (?, ?, '', 1, NULL, ?, ?)`,
    )
    .run(`${PREFIX}聚合`, `${PREFIX}agg`, now, now);
  const aggregationId = Number(aggregation.lastInsertRowid);
  const member = db
    .prepare(
      `INSERT INTO mcp_aggregation_servers (aggregation_id, name, slug, transport, config_cipher, host,
         enabled, created_at, updated_at)
       VALUES (?, ?, ?, 'http', 'cipher', '', 1, ?, ?)`,
    )
    .run(aggregationId, `${PREFIX}成员`, 'm1', now, now);
  const memberId = Number(member.lastInsertRowid);
  insertToken(`${PREFIX}agg-token`, 'aggregation', aggregationId, 'full', `${PREFIX}hash-4`, now);
  const tools4 = ['a1', 'a2', 'a3', 'a4'].map((name) => ({ name }));
  db.prepare(
    `INSERT INTO mcp_tool_cache (server_kind, server_id, tools_json, tool_count, last_seen_at)
     VALUES ('aggregation_server', ?, ?, 4, ?)`,
  ).run(memberId, JSON.stringify(tools4), now);
  for (const name of ['a1', 'a2', 'a3', 'a4']) {
    db.prepare(
      `INSERT INTO mcp_aggregation_tools (aggregation_id, server_id, tool_name, enabled)
       VALUES (?, ?, ?, 1)`,
    ).run(aggregationId, memberId, name);
  }
  return aggregationId;
}

function seedMcpFixture(db: PlatformDatabase): {
  serverId: number;
  aggregationId: number;
} {
  const now = new Date().toISOString();
  const insertToken = prepareMcpTokenInserter(db);
  insertToken(`${PREFIX}builtin-ro`, 'resource', 0, 'readonly', `${PREFIX}hash-1`, now);
  insertToken(`${PREFIX}builtin-builder`, 'resource', 0, 'builder', `${PREFIX}hash-2`, now);
  const serverId = seedMcpServerFixture(db, now, insertToken);
  const aggregationId = seedMcpAggregationFixture(db, now, insertToken);
  return { serverId, aggregationId };
}

async function setupWorld(t: TestContext): Promise<World> {
  const fetchCalls: string[] = [];
  const fetchImpl = async (input: string | URL | Request) => {
    fetchCalls.push(String(input));
    throw new Error('禁止真实出站');
  };
  const ctx = await createB3bApp({ fetchImpl: fetchImpl as never });
  t.after(() => closeB3b(ctx));
  const key = ctx.key;
  assert.ok(key, 'secret.key 未生成');
  const app = ctx.app as unknown as TestApp;
  const services = app.services as ServicesLike;
  const profileId = seedProfileAggregate(ctx.db, key);
  await services.b3b.aggregates.prepareLinks(profileId);
  const tvboxId = seedTvboxAggregate(ctx.db);
  const bookId = seedBookAggregate(ctx.db);
  const aiId = seedAiAggregateFixture(ctx.db, key);
  const { serverId, aggregationId } = seedMcpFixture(ctx.db);
  const builtinTokenCount = services.b5b.admin.builtin.getEffectiveTools({
    profile: 'builder',
    toolScope: [],
  }).length;
  return {
    ctx,
    profileId,
    tvboxId,
    bookId,
    aiId,
    serverId,
    aggregationId,
    builtinTokenCount,
    fetchCalls,
  };
}

function adminGet(world: World, url: string) {
  return world.ctx.request('GET', url);
}

function assertCleanReport(report: Record<string, unknown>, secrets: string[]): void {
  const text = JSON.stringify(report);
  assert.doesNotMatch(text, /https?:\/\//, '报告不得含 URL');
  assert.doesNotMatch(text, /\b\d{1,3}(?:\.\d{1,3}){3}\b/, '报告不得含 IPv4');
  assert.doesNotMatch(text, /sk-|pat_|Bearer\s|token=/, '报告不得含凭据样式');
  for (const secret of secrets) {
    assert.equal(text.includes(secret), false, `报告不得含敏感值 ${secret.slice(0, 4)}`);
  }
  for (const error of report.errors as Array<Record<string, unknown>>) {
    assert.ok(
      CLIENT_ERROR_MESSAGE_TABLE.includes(String(error.message)) ||
        String(error.message).startsWith('目标对象类型不符（需要「'),
      `错误文案必须来自固定文案表：${String(error.message)}`,
    );
  }
  for (const note of report.notes as string[]) {
    assert.ok(CLIENT_NOTE_TABLE.includes(note), `提示必须来自固定文案表：${note}`);
  }
}

function stripTiming(value: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...value };
  delete copy.checkedAt;
  delete copy.latencyMs;
  delete copy.summary;
  return copy;
}

async function assertMihomoHttp(world: World, secrets: string[]): Promise<void> {
  const mihomo = await adminGet(
    world,
    `/api/v1/ai-workbench/forensics/client-mihomo?aggregateId=${world.profileId}`,
  );
  assert.equal(mihomo.statusCode, 200, mihomo.payload);
  assert.match(String(mihomo.headers['cache-control']), /no-store/);
  const mihomoData = json(mihomo).data as Record<string, unknown>;
  assert.equal(mihomoData.ok, true, JSON.stringify(mihomoData));
  assert.equal(mihomoData.status, 200);
  assert.equal(mihomoData.contentTypeOk, true);
  const controlMihomo = await world.ctx.app.inject({
    method: 'GET',
    url: `/profile/${PREFIX}profile?token=${encodeURIComponent(PROFILE_TOKEN)}`,
  });
  assert.equal(controlMihomo.statusCode, 200);
  assert.equal(mihomoData.bytes, Buffer.byteLength(controlMihomo.payload, 'utf8'));
  const doc = parseYaml(controlMihomo.payload) as Record<string, unknown>;
  const counts = mihomoData.counts as Record<string, number>;
  assert.equal(counts.nodeProviders, Object.keys(doc['proxy-providers'] || {}).length);
  assert.equal(counts.groups, (doc['proxy-groups'] as unknown[]).length);
  assert.equal(counts.rules, (doc.rules as unknown[]).length);
  assert.equal(counts.ruleProviders, Object.keys(doc['rule-providers'] || {}).length);
  assert.ok(counts.nodeProviders >= 1, '整包应含订阅来源');
  assertCleanReport(mihomoData, [...secrets, `${PREFIX}profile`, 'a.example.test']);
  const toolMihomo = await servicesOf(world).aiWorkbench.runClientSimulationTool(
    'simulate_mihomo_client',
    { aggregateId: world.profileId },
  );
  assert.deepEqual(
    stripTiming(toolMihomo),
    stripTiming(mihomoData),
    'HTTP 响应与工具结果同源（除耗时/时间戳/摘要）',
  );
  assert.deepEqual(
    Object.keys(mihomoData).sort(),
    Object.keys(toolMihomo).sort(),
    '同源键集合一致',
  );
}

async function assertTvboxHttp(world: World, secrets: string[]): Promise<void> {
  const tvbox = await adminGet(
    world,
    `/api/v1/ai-workbench/forensics/client-tvbox?aggregateId=${world.tvboxId}`,
  );
  assert.equal(tvbox.statusCode, 200, tvbox.payload);
  const tvboxData = json(tvbox).data as Record<string, unknown>;
  assert.equal(tvboxData.ok, true, JSON.stringify(tvboxData));
  const variants = tvboxData.variants as Array<Record<string, unknown>>;
  assert.deepEqual(
    variants.map((item) => item.variant),
    ['multi', 'single'],
  );
  assert.ok(variants.every((item) => item.status === 200 && item.contentTypeOk === true));
  assert.equal(variants[0].countsConsistent, true);
  assert.equal(variants[1].countsConsistent, true);
  const controlMulti = await world.ctx.app.inject({
    method: 'GET',
    url: `/tvbox/${PREFIX}tvbox?token=${encodeURIComponent(TVBOX_TOKEN)}`,
  });
  assert.equal(controlMulti.statusCode, 200);
  assert.equal(variants[0].bytes, Buffer.byteLength(controlMulti.payload, 'utf8'));
  assert.equal(
    (variants[0].counts as Record<string, number>).sources,
    (JSON.parse(controlMulti.payload) as { urls: unknown[] }).urls.length,
  );
  const controlSingle = await world.ctx.app.inject({
    method: 'GET',
    url: `/tvbox/${PREFIX}tvbox?format=single&token=${encodeURIComponent(TVBOX_TOKEN)}`,
  });
  const singleBody = JSON.parse(controlSingle.payload) as Record<string, unknown[]>;
  assert.equal(
    (variants[1].counts as Record<string, number>).sites,
    (singleBody.sites || []).length,
  );
  assertCleanReport(tvboxData, [...secrets, `${PREFIX}tvbox`, 'site.example.test']);
}

async function assertLegadoHttp(world: World, secrets: string[]): Promise<void> {
  const legado = await adminGet(
    world,
    `/api/v1/ai-workbench/forensics/client-legado?aggregateId=${world.bookId}`,
  );
  assert.equal(legado.statusCode, 200, legado.payload);
  const legadoData = json(legado).data as Record<string, unknown>;
  assert.equal(legadoData.ok, true, JSON.stringify(legadoData));
  assert.equal((legadoData.counts as Record<string, number>).bookSources, 2);
  assert.equal((legadoData.counts as Record<string, number>).skipped, 1);
  assert.equal(legadoData.countsConsistent, true);
  assertCleanReport(legadoData, [...secrets, `${PREFIX}book`, 'book1.example.test']);
}

async function assertAiHttp(world: World, secrets: string[]): Promise<void> {
  const ai = await adminGet(
    world,
    `/api/v1/ai-workbench/forensics/client-ai-gateway?aggregateId=${world.aiId}`,
  );
  assert.equal(ai.statusCode, 200, ai.payload);
  const aiData = json(ai).data as Record<string, unknown>;
  assert.equal(aiData.ok, true, JSON.stringify(aiData));
  const protocols = aiData.protocols as Array<Record<string, unknown>>;
  assert.deepEqual(
    protocols.map((item) => item.protocol),
    ['openai', 'anthropic'],
  );
  assert.ok(protocols.every((item) => item.status === 200 && item.modelCount === 3));
  assert.ok(protocols.every((item) => item.structureOk === true));
  assert.equal(world.fetchCalls.length, 0, '模型清单模拟零上游调用');
  assertCleanReport(aiData, [...secrets, `${PREFIX}ai`, 'm1']);
}

async function assertBuiltinMcpHttp(world: World, secrets: string[]): Promise<void> {
  const builtin = await adminGet(
    world,
    '/api/v1/ai-workbench/forensics/client-mcp?targetType=builtin',
  );
  assert.equal(builtin.statusCode, 200, builtin.payload);
  const builtinData = json(builtin).data as Record<string, unknown>;
  assert.equal(builtinData.ok, true, JSON.stringify(builtinData));
  assert.equal(builtinData.virtualIdentity, true);
  assert.equal(builtinData.profile, 'builder');
  assert.deepEqual(builtinData.anonymousProbe, { status: 401, rejected: true });
  assert.equal((builtinData.initialize as Record<string, unknown>).protocolVersionOk, true);
  assert.equal(
    (builtinData.toolsList as Record<string, unknown>).toolCount,
    world.builtinTokenCount,
  );
  assertCleanReport(builtinData, [...secrets, 'subdeck']);
}

test('AC-03…AC-07/AC-09/AC-12：五类客户端经 HTTP 端点成功路径与对照一致、脱敏同源', async (t) => {
  const world = await setupWorld(t);
  const secrets = [PROFILE_TOKEN, TVBOX_TOKEN, BOOK_TOKEN, AI_TOKEN, `${PREFIX}sub-token`];
  await assertMihomoHttp(world, secrets);
  await assertTvboxHttp(world, secrets);
  await assertLegadoHttp(world, secrets);
  await assertAiHttp(world, secrets);
  await assertBuiltinMcpHttp(world, secrets);
});

function snapshotMcpTables(world: World) {
  const tokens = world.ctx.db
    .prepare('SELECT id, token_hash, token_prefix, last_used_at FROM mcp_tokens ORDER BY id')
    .all();
  const cache = world.ctx.db
    .prepare(
      'SELECT server_kind, server_id, tools_json, tool_count, last_seen_at FROM mcp_tool_cache ORDER BY server_kind, server_id',
    )
    .all();
  const denied = (
    world.ctx.db
      .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'mcp.denied'")
      .get() as { n: number }
  ).n;
  return { tokens, cache, denied };
}

async function assertMcpServerAndAggregation(world: World): Promise<Record<string, unknown>> {
  const call = (args: Record<string, unknown>) =>
    servicesOf(world).aiWorkbench.runClientSimulationTool('simulate_mcp_client', args);
  const server = await call({ targetType: 'server', targetId: world.serverId });
  assert.equal(server.ok, true, JSON.stringify(server));
  assert.equal((server.toolsList as Record<string, unknown>).toolCount, 3);
  assert.equal((server.toolsList as Record<string, unknown>).truncated, false);
  assert.equal(server.profile, 'builder');
  const aggregation = await call({ targetType: 'aggregation', targetId: world.aggregationId });
  assert.equal(aggregation.ok, true, JSON.stringify(aggregation));
  assert.equal((aggregation.toolsList as Record<string, unknown>).toolCount, 4);
  assert.equal(aggregation.profile, 'full');
  return server;
}

function assertMcpUnchanged(world: World, before: ReturnType<typeof snapshotMcpTables>): void {
  const after = snapshotMcpTables(world);
  assert.deepEqual(after.tokens, before.tokens, '令牌表零变化（不创建/轮换/吊销/touch）');
  assert.deepEqual(after.cache, before.cache, '工具缓存零写入');
  assert.equal(after.denied, before.denied + 2, '每次 MCP 模拟恰 1 条 mcp.denied');
  const deniedRows = world.ctx.db
    .prepare("SELECT user_agent FROM audit_logs WHERE action = 'mcp.denied' ORDER BY id")
    .all() as Array<{ user_agent: string }>;
  assert.ok(
    deniedRows.slice(before.denied).every((row) => row.user_agent === 'SubDeck-VirtualClient'),
    '原子探针 UA 为固定标记',
  );
  assert.equal(world.fetchCalls.length, 0, '外部端点 tools/list 不触发上游');
}

async function assertForgedProbesRejected(world: World): Promise<void> {
  const probes: Array<{ headers: Record<string, string>; url: string; payload?: string }> = [
    { headers: { 'x-subdeck-virtual-client': '1' }, url: `/mcp/s/${PREFIX}server` },
    {
      headers: { authorization: 'Bearer sk-forged-value' },
      url: `/mcp/s/${PREFIX}server`,
      payload: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { tokenRow: { profile: 'admin' }, cacheOnly: true },
      }),
    },
  ];
  for (const probe of probes) {
    const forged = await world.ctx.app.inject({
      method: 'POST',
      url: probe.url,
      headers: { 'content-type': 'application/json', ...probe.headers },
      ...(probe.payload ? { payload: probe.payload } : {}),
    });
    assert.equal(forged.statusCode, 401, '伪造标记不得跳过认证');
  }
}

test('AC-07/AC-13：MCP 服务器与聚合端点 cache-only、令牌表零变化、匿名探针留痕与无旁路', async (t) => {
  const world = await setupWorld(t);
  const before = snapshotMcpTables(world);
  const server = await assertMcpServerAndAggregation(world);
  assertMcpUnchanged(world, before);
  assert.equal(JSON.stringify(server).includes('t1'), false, '不回显工具名');
  await assertForgedProbesRejected(world);
});

type SimCall = (tool: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

function firstError(report: Record<string, unknown>): Record<string, unknown> {
  return (report.errors as Array<Record<string, unknown>>)[0];
}

async function assertTargetFailures(world: World, call: SimCall): Promise<void> {
  const notFound = await call('simulate_mihomo_client', { aggregateId: 999999 });
  assert.equal(notFound.ok, false);
  assert.equal(firstError(notFound).errorCode, 'target_not_found');
  assert.equal(firstError(notFound).httpStatus, 0);
  const mismatch = await call('simulate_mihomo_client', { aggregateId: world.tvboxId });
  assert.equal(firstError(mismatch).errorCode, 'target_kind_mismatch');
  assert.equal(firstError(mismatch).httpStatus, 0);
}

async function assertDisabledAndExpired(world: World, call: SimCall): Promise<void> {
  const disabledId = seedAggregate(world.ctx.db, {
    slug: `${PREFIX}disabled`,
    name: `${PREFIX}停用`,
    kind: 'tvbox',
    enabled: 0,
  });
  const disabled = await call('simulate_tvbox_client', { aggregateId: disabledId });
  assert.equal(firstError(disabled).errorCode, 'target_disabled');
  assert.equal(firstError(disabled).httpStatus, 404);
  const expiredId = seedAggregate(world.ctx.db, {
    slug: `${PREFIX}expired`,
    name: `${PREFIX}到期`,
    kind: 'ai',
    expires_at: '2000-01-01T00:00:00.000Z',
  });
  const expired = await call('simulate_ai_gateway_client', { aggregateId: expiredId });
  assert.equal(firstError(expired).errorCode, 'target_expired');
  assert.equal(firstError(expired).httpStatus, 404);
}

async function assertCredentialFailures(world: World, call: SimCall): Promise<void> {
  const noKeyProfile = seedAggregate(world.ctx.db, {
    slug: `${PREFIX}profile-nokey`,
    name: `${PREFIX}无密钥整包`,
    kind: 'profile',
    config: JSON.stringify({ subscriptions: [], rules: [], groups: [], final: 'DIRECT' }),
  });
  const missingCred = await call('simulate_mihomo_client', { aggregateId: noKeyProfile });
  assert.equal(firstError(missingCred).errorCode, 'credential_unavailable');
  assert.equal(firstError(missingCred).httpStatus, 404);
  const anonTvbox = seedAggregate(world.ctx.db, {
    slug: `${PREFIX}tvbox-anon`,
    name: `${PREFIX}TVBox 匿名`,
    kind: 'tvbox',
    config: JSON.stringify({ customResourceIds: [] }),
  });
  const anon = await call('simulate_tvbox_client', { aggregateId: anonTvbox });
  assert.ok((anon.notes as string[]).includes(CLIENT_NOTES.anonymousReadable));
}

async function assertColdServerCache(world: World, call: SimCall): Promise<void> {
  const coldServer = world.ctx.db
    .prepare(
      `INSERT INTO mcp_servers (name, slug, transport, config_cipher, host, enabled, direct_enabled,
         builtin, locked, created_at, updated_at)
       VALUES (?, ?, 'http', 'cipher', '', 1, 1, 0, 0, ?, ?)`,
    )
    .run(
      `${PREFIX}冷缓存`,
      `${PREFIX}cold`,
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );
  const coldId = Number(coldServer.lastInsertRowid);
  world.ctx.db
    .prepare(
      `INSERT INTO mcp_tokens (name, endpoint_type, endpoint_id, profile, token_hash, token_prefix,
         scopes, tool_scope, rate_limit, enabled, created_at)
       VALUES (?, 'resource', ?, 'builder', ?, 'sk-tokenp', 'read', '[]', 60, 1, ?)`,
    )
    .run(`${PREFIX}冷令牌`, coldId, `${PREFIX}hash-cold`, '2026-01-01T00:00:00.000Z');
  const cold = await call('simulate_mcp_client', { targetType: 'server', targetId: coldId });
  assert.equal(cold.ok, false);
  assert.equal(firstError(cold).errorCode, 'cache_cold');
  assert.equal(firstError(cold).httpStatus, 0);
  assert.deepEqual(cold.anonymousProbe, { status: 401, rejected: true });
  assert.equal(world.fetchCalls.length, 0);
}

test('AC-08：失败类别矩阵（不存在 / 类型不符 / 停用 / 到期 / 缺凭据 / 缓存未冷）', async (t) => {
  const world = await setupWorld(t);
  const call: SimCall = (tool, args) =>
    servicesOf(world).aiWorkbench.runClientSimulationTool(tool, args);
  await assertTargetFailures(world, call);
  await assertDisabledAndExpired(world, call);
  await assertCredentialFailures(world, call);
  await assertColdServerCache(world, call);
});

async function captureHeaderRequests(): Promise<
  Array<{ url: string; headers: Record<string, string> }>
> {
  const captured: Array<{ url: string; headers: Record<string, string> }> = [];
  const fakeApp = {
    async inject(options: { url: string; headers: Record<string, string> }) {
      captured.push({ url: options.url, headers: options.headers });
      return {
        statusCode: 200,
        headers: { 'content-type': 'text/yaml' },
        payload: 'proxies: []\n',
      };
    },
  };
  const fn = buildInjectSimulationRequest(fakeApp);
  const signal = new AbortController().signal;
  await fn({
    method: 'GET',
    path: '/profile/example',
    auth: { kind: 'queryToken', value: 'tok-1' },
    signal,
  });
  await fn({
    method: 'GET',
    path: '/ai/example/v1/models',
    auth: { kind: 'bearer', value: 'tok-2' },
    signal,
  });
  await fn({
    method: 'GET',
    path: '/ai/example/v1/models',
    auth: { kind: 'anthropic', value: 'tok-3' },
    signal,
  });
  await fn({
    method: 'POST',
    path: '/mcp',
    auth: { kind: 'none' },
    body: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}',
    signal,
  });
  return captured;
}

test('AC-10：请求头只由封闭凭据形态与固定常量构造（不携带入站 Cookie/PAT/CSRF）', async () => {
  const captured = await captureHeaderRequests();
  const allowed = new Set([
    'user-agent',
    'accept',
    'authorization',
    'x-api-key',
    'anthropic-version',
    'content-type',
  ]);
  for (const request of captured) {
    assert.ok(
      Object.keys(request.headers).every((key) => allowed.has(key)),
      `头键必须封闭：${Object.keys(request.headers).join(',')}`,
    );
    assert.equal(request.headers['user-agent'], 'SubDeck-VirtualClient');
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers['x-csrf-token'], undefined);
    assert.equal(request.headers['x-subdeck-proxy-token'], undefined);
  }
  assert.match(captured[0].url, /^\/profile\/example\?token=tok-1$/);
  assert.match(captured[3].headers['content-type'] || '', /application\/json/);
  const fakeApp = {
    async inject() {
      return { statusCode: 200, headers: {}, payload: '' };
    },
  };
  const fn = buildInjectSimulationRequest(fakeApp);
  await assert.rejects(() =>
    fn({
      method: 'GET',
      path: '/api/v1/secret',
      auth: { kind: 'none' },
      signal: new AbortController().signal,
    }),
  );
});

type StubResponder = () => Promise<{
  status: number;
  headers: Record<string, string>;
  body: string;
}>;

async function assertTimeoutOutcome(world: World, services: ServicesLike): Promise<void> {
  services.clientSimulation.request = async (spec) => {
    await new Promise<void>((resolve, reject) => {
      if (spec.signal.aborted) reject(new Error('aborted'));
      else
        spec.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    return { status: 200, headers: {}, body: '' };
  };
  const started = Date.now();
  const timed = await services.aiWorkbench.runClientSimulationTool('simulate_mihomo_client', {
    aggregateId: world.profileId,
  });
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 4500 && elapsed < 6500, `超时约 5 秒返回（实际 ${elapsed}ms）`);
  assert.equal(firstError(timed).errorCode, 'timeout');
  assert.equal(firstError(timed).httpStatus, 0);
}

async function assertTooLargeOutcomes(world: World, services: ServicesLike): Promise<void> {
  const run = () =>
    services.aiWorkbench.runClientSimulationTool('simulate_mihomo_client', {
      aggregateId: world.profileId,
    });
  services.clientSimulation.request = async () => ({
    status: 200,
    headers: { 'content-length': String(6 * 1024 * 1024), 'content-type': 'text/yaml' },
    body: 'proxies: []\n',
  });
  assert.equal(firstError(await run()).errorCode, 'response_too_large');
  services.clientSimulation.request = async () => ({
    status: 200,
    headers: { 'content-type': 'text/yaml' },
    body: `proxies: []\n${'#'.repeat(5 * 1024 * 1024)}`,
  });
  assert.equal(firstError(await run()).errorCode, 'response_too_large');
}

async function assertCategoryCases(world: World, services: ServicesLike): Promise<void> {
  const cases: Array<[StubResponder, string]> = [
    [
      async () => ({ status: 200, headers: { 'content-type': 'text/yaml' }, body: 'not: [yaml' }),
      'format_invalid',
    ],
    [
      async () => ({ status: 200, headers: { 'content-type': 'text/yaml' }, body: '- a\n- b\n' }),
      'format_invalid',
    ],
    [
      async () => ({
        status: 200,
        headers: { 'content-type': 'text/yaml' },
        body: 'proxy-groups: []\nrules: []\n',
      }),
      'empty_content',
    ],
    [async () => ({ status: 503, headers: {}, body: '' }), 'http_error'],
    [async () => ({ status: 429, headers: {}, body: '' }), 'rate_limited'],
    [async () => ({ status: 404, headers: {}, body: '' }), 'auth_failed'],
  ];
  for (const [respond, expected] of cases) {
    services.clientSimulation.request = respond;
    const report = await services.aiWorkbench.runClientSimulationTool('simulate_mihomo_client', {
      aggregateId: world.profileId,
    });
    assert.equal(report.ok, false);
    assert.equal(firstError(report).errorCode, expected, JSON.stringify(firstError(report)));
  }
}

async function assertInternalErrorReport(world: World, services: ServicesLike): Promise<void> {
  services.clientSimulation.request = async () => {
    throw new Error('boom https://leak.example.test?token=secret');
  };
  const internal = await services.aiWorkbench.runClientSimulationTool('simulate_mihomo_client', {
    aggregateId: world.profileId,
  });
  assert.equal(firstError(internal).errorCode, 'internal_error');
  assert.equal(JSON.stringify(internal).includes('leak.example.test'), false);
}

test('AC-08/AC-15：端口桩模拟超时中止、超限拒绝、格式/空内容/限流/异常收口', async (t) => {
  const world = await setupWorld(t);
  const services = servicesOf(world);
  const original = services.clientSimulation.request;
  t.after(() => {
    services.clientSimulation.request = original;
  });
  await assertTimeoutOutcome(world, services);
  await assertTooLargeOutcomes(world, services);
  await assertCategoryCases(world, services);
  await assertInternalErrorReport(world, services);
});

async function assertStaleTvboxReport(
  world: World,
  services: ServicesLike,
): Promise<Record<string, unknown>> {
  services.clientSimulation.request = async (spec) => {
    const isSingle = (spec.query || []).some((item) => item.name === 'format');
    if (!isSingle) {
      return {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-subdeck-cache': 'stale',
          warning: '110 - "Response is Stale"',
          'x-subdeck-urls': '1',
        },
        body: JSON.stringify({ urls: ['https://sub.example.test/a'] }),
      };
    }
    return {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'x-subdeck-partial': '1',
        'x-subdeck-sites': '1',
        'x-subdeck-lives': '0',
      },
      body: JSON.stringify({ sites: [{ key: 's' }], lives: [] }),
    };
  };
  return services.aiWorkbench.runClientSimulationTool('simulate_tvbox_client', {
    aggregateId: world.tvboxId,
  });
}

test('AC-04/AC-12：TVBox 过期快照/部分失败提示不影响 ok；模板键集合封闭', async (t) => {
  const world = await setupWorld(t);
  const services = servicesOf(world);
  const original = services.clientSimulation.request;
  t.after(() => {
    services.clientSimulation.request = original;
  });
  const report = await assertStaleTvboxReport(world, services);
  assert.equal(report.ok, true, JSON.stringify(report));
  const variants = report.variants as Array<Record<string, unknown>>;
  assert.equal(variants[0].stale, true);
  assert.equal(variants[1].partial, true);
  assert.ok((report.notes as string[]).includes(CLIENT_NOTES.staleSnapshot));
  assert.ok((report.notes as string[]).includes(CLIENT_NOTES.partialMembers));
  assert.deepEqual(
    Object.keys(report).sort(),
    Object.keys(CLIENT_TEMPLATES.simulate_tvbox_client).sort(),
    '报告键集合等于白名单模板',
  );
});

function templateKeyNames(template: Record<string, unknown>, out = new Set<string>()): Set<string> {
  for (const [key, value] of Object.entries(template)) {
    out.add(key);
    if (!value || typeof value !== 'object') continue;
    const node = value as Record<string, unknown>;
    const fields = node.fields;
    if (fields && typeof fields === 'object') {
      templateKeyNames(fields as Record<string, unknown>, out);
    }
    const item = node.item;
    if (item && typeof item === 'object') {
      const itemFields = (item as Record<string, unknown>).fields;
      if (itemFields && typeof itemFields === 'object') {
        templateKeyNames(itemFields as Record<string, unknown>, out);
      }
    }
  }
  return out;
}

function assertClientTemplateVocabulary(): void {
  const allKeys = new Set<string>();
  for (const template of Object.values(CLIENT_TEMPLATES)) {
    for (const key of templateKeyNames(template as unknown as Record<string, unknown>)) {
      allKeys.add(key);
    }
  }
  for (const key of ['errorCode', 'countsConsistent', 'virtualIdentity']) {
    assert.ok(allKeys.has(key), `模板含新键 ${key}`);
    assert.deepEqual(scanSensitive({ [key]: 'plain' }), [], `层1 放行 ${key}`);
    assert.equal(isSensitiveKey(key), false, `层2 放行 ${key}`);
    assert.equal(isSensitiveFreeTextKey(key), false, `层3 自由文本放行 ${key}`);
    assert.equal(new RegExp(PARAM_KEY_PATTERN, 'gi').test(key), false, `层3 PARAM 放行 ${key}`);
  }
  for (const key of allKeys) {
    assert.deepEqual(scanSensitive({ [key]: 'plain' }), [], `模板键层1 放行 ${key}`);
    assert.equal(isSensitiveKey(key), false, `模板键层2 放行 ${key}`);
    assert.equal(isSensitiveFreeTextKey(key), false, `模板键层3 放行 ${key}`);
    assert.equal(
      new RegExp(PARAM_KEY_PATTERN, 'gi').test(key),
      false,
      `模板键层3 PARAM 放行 ${key}`,
    );
  }
  assert.equal(isSensitiveFreeTextKey('code'), true, '旧键 code 会被层3 屏蔽');
  assert.equal(new RegExp(PARAM_KEY_PATTERN, 'gi').test('code'), true);
  assert.equal(isSensitiveKey('headerMatch'), true, '旧键 headerMatch 会被层2 屏蔽');
  assert.equal(isSensitiveKey('authSimulated'), true, '旧键 authSimulated 会被层2 屏蔽');
  assert.equal(allKeys.has('code'), false, '模板不再含旧键 code');
  assert.equal(allKeys.has('headerMatch'), false, '模板不再含旧键 headerMatch');
  assert.equal(allKeys.has('authSimulated'), false, '模板不再含旧键 authSimulated');
}

async function clientEnvelopeReport(
  world: World,
  tool: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const report = await servicesOf(world).aiWorkbench.runClientSimulationTool(tool, args);
  const built = buildToolResultEnvelope({ seq: 1, tool, result: report });
  assert.ok(built, `${tool} 报告经模型信封不得被 closed`);
  const parsed = JSON.parse(String(built.envelope.content)) as Record<string, unknown>;
  assert.equal(JSON.stringify(parsed).includes('⟦••••⟧'), false, `${tool} 无整值替换占位`);
  assert.equal(JSON.stringify(parsed).includes('sk-'), false, `${tool} 无凭据样式`);
  assert.deepEqual(scanSensitive(parsed), [], `${tool} scanSensitive 为空`);
  return parsed;
}

async function assertClientEnvelopeReadability(world: World): Promise<void> {
  const errorReport = await clientEnvelopeReport(world, 'simulate_mihomo_client', {
    aggregateId: 999999,
  });
  assert.equal(errorReport.ok, false);
  const errors = errorReport.errors as Array<Record<string, unknown>>;
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.errorCode, 'target_not_found', 'errorCode 在模型路径可读');
  assert.equal(errors[0]?.message, CLIENT_ERROR_MESSAGES.target_not_found);
  assert.equal(typeof errors[0]?.httpStatus, 'number');
  const errorTarget = errorReport.target as Record<string, unknown>;
  assert.equal(Object.hasOwn(errorTarget, 'type'), false, '保留键 target.type 在模型路径剔除');

  const tvboxReport = await clientEnvelopeReport(world, 'simulate_tvbox_client', {
    aggregateId: world.tvboxId,
  });
  assert.equal(tvboxReport.ok, true);
  const variants = tvboxReport.variants as Array<Record<string, unknown>>;
  assert.equal(variants[0]?.countsConsistent, true, 'TVBox countsConsistent 不被屏蔽');
  assert.equal(variants[1]?.countsConsistent, true);

  const legadoReport = await clientEnvelopeReport(world, 'simulate_legado_client', {
    aggregateId: world.bookId,
  });
  assert.equal(legadoReport.ok, true);
  assert.equal(legadoReport.countsConsistent, true, 'Legado countsConsistent 不被屏蔽');

  const mcpReport = await clientEnvelopeReport(world, 'simulate_mcp_client', {
    targetType: 'builtin',
  });
  assert.equal(mcpReport.ok, true);
  assert.equal(mcpReport.virtualIdentity, true, 'MCP virtualIdentity 不被屏蔽');
}

test('F6 L-10：新键名三层词表放行，旧键可复现命中；含 errors 报告经真实信封可读', async (t) => {
  assertClientTemplateVocabulary();
  const world = await setupWorld(t);
  await assertClientEnvelopeReadability(world);
});
