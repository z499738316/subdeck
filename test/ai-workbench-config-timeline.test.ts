/*
 * Phase 4 批 1：配置时光机只读三工具（时间线 / 版本对比 / 影响分析）单测与集成：
 * - 时间线：范围过滤、对象过滤、空窗口、排除运行/登录类、PAT 最小化、AI 提案来源、
 *   50 条截断 + 总数、无 detail 原文 / IP / UA / slug / 地址、查询走既有索引 + LIMIT；
 * - 版本对比：资源五类/聚合两类的 diff 投影与截断、URL/IPv4 占位、凭据复扫失败关闭、
 *   非法入参类别化、ai_model 固定拒绝、省略快照拒绝、不存在返回类别码；
 * - 影响分析：反引用形态（profile/rules/tvbox/file/ai/book_source）、缓存/令牌/订阅计数、
 *   隐藏聚合标记、不出 slug/Token/缓存内容、键名不命中敏感词根；
 * - 全部临时 DATA_DIR（前缀 subdeck-aiwb-p4b1-），用后清理。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { runForensicsRead } from '../src/modules/ai-workbench/forensics/executors.js';
import {
  CONFIG_CHANGE_ACTIONS,
  TIMELINE_EVENT_LIMIT,
  buildTimelineEventsSql,
} from '../src/modules/ai-workbench/forensics/config-timeline.js';
import { buildToolResultEnvelope } from '../src/modules/ai-workbench/runtime/prompts.js';
import { createB3bApp, closeB3b, json } from './helpers/b3b-app.ts';
import { seedAggregate, seedAiResource, seedResource } from './helpers/b3b-seed.ts';
import {
  syncCapabilitiesFromManifest,
  capabilityManifestEntries,
} from '../src/composition/ai-workbench-startup.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';
import type { PlatformDatabase } from '../src/types/db.js';

const PREFIX = 'aiwb-p4b1-';
const NOW = Date.UTC(2026, 11, 29, 12, 0, 0);

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${PREFIX}db-`));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

interface AuditSeed {
  at: string;
  action: string;
  targetType?: string;
  targetId?: number | null;
  targetName?: string;
  username?: string;
  detail?: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
}

function insertAudit(db: PlatformDatabase, seed: AuditSeed): void {
  db.prepare(
    `INSERT INTO audit_logs
       (created_at, action, target_type, target_id, target_name, detail, username, ip, user_agent, request_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    seed.at,
    seed.action,
    seed.targetType ?? '',
    seed.targetId ?? null,
    seed.targetName ?? '',
    JSON.stringify(seed.detail ?? {}),
    seed.username ?? 'admin',
    seed.ip ?? '203.0.113.9',
    seed.userAgent ?? 'fixture-agent',
    'req-fixture',
  );
}

function seedTimelineWindowAudits(db: PlatformDatabase): void {
  const iso = (offsetHours: number) => new Date(NOW - offsetHours * 3_600_000).toISOString();
  insertAudit(db, {
    at: iso(2),
    action: 'resource.update',
    targetType: 'resource',
    targetId: 7,
    targetName: `${PREFIX}规则集`,
    username: 'admin',
  });
  insertAudit(db, {
    at: iso(1),
    action: 'aggregate.version_restore',
    targetType: 'aggregate',
    targetId: 3,
    targetName: `${PREFIX}聚合`,
    username: 'admin',
    detail: { via: 'ai_proposal', proposal: 'PB-000123', content: 'detail 原文不应出现' },
  });
  insertAudit(db, { at: iso(0.5), action: 'ai.run.started', targetType: 'ai_run', targetId: 1 });
  insertAudit(db, { at: iso(0.4), action: 'auth.login', targetType: 'auth' });
  insertAudit(db, {
    at: iso(5),
    action: 'pat.create',
    targetType: 'pat_token',
    targetId: 9,
    targetName: 'secret-pat-name',
    username: 'admin',
    detail: { name: 'secret-pat-name' },
  });
  insertAudit(db, {
    at: iso(0.2),
    action: 'resource.restore',
    targetType: 'resource',
    targetId: 7,
    targetName: `${PREFIX}规则集`,
    username: 'admin',
    detail: { via: 'ai_proposal', proposal: 'PB-999999' },
  });
  insertAudit(db, { at: iso(31), action: 'resource.update', targetType: 'resource', targetId: 8 });
}

function assertTimelineEvents(all: Record<string, unknown>): void {
  const events = all.events as Array<Record<string, unknown>>;
  assert.equal(all.range, '24h');
  assert.equal(all.empty, false);
  assert.equal(all.cut, false);
  assert.equal(events.length, 4, '只含 24h 内配置变更（排除运行/登录/31h 旧变更）');
  assert.equal(events[0].action, 'resource.restore', '时间倒序');
  assert.equal(events[0].origin, 'ai_proposal');
  assert.equal(events[0].proposal, 'PB-999999');
  assert.equal(events[1].action, 'aggregate.version_restore');
  assert.equal(events[1].origin, 'ai_proposal');
  assert.equal(events[1].proposal, 'PB-000123');
  assert.equal(events[1].username, 'admin');
  assert.equal(events[2].action, 'resource.update');
  assert.equal(events[2].origin, 'manual');
  assert.equal(events[3].action, 'pat.create', 'PAT 动作保留最小投影');
  assert.equal(events[3].targetName, '');
  assert.equal(events[3].targetId, 0);
  assert.equal(events[3].username, '');
  assert.equal(events[3].origin, 'manual');
}

function assertTimelineMinimized(all: Record<string, unknown>): void {
  const serialized = JSON.stringify(all);
  assert.equal(serialized.includes('203.0.113.9'), false, '不含 IP');
  assert.equal(serialized.includes('fixture-agent'), false, '不含 UA');
  assert.equal(serialized.includes('detail 原文'), false, '不含 detail 原文');
  assert.equal(serialized.includes('secret-pat-name'), false, 'PAT 名称不外泄');
}

function assertTimelineFiltersAndErrors(
  db: PlatformDatabase,
  t: { after(fn: () => unknown): unknown },
): void {
  const filtered = runForensicsRead(
    db,
    'get_config_changes',
    { range: '24h', objectType: 'resource', objectId: 7 },
    NOW,
  ) as Record<string, unknown>;
  const filteredEvents = filtered.events as Array<Record<string, unknown>>;
  assert.equal(filteredEvents.length, 2);
  assert.ok(filteredEvents.every((item) => item.targetType === 'resource' && item.targetId === 7));

  const emptyDb = makeDb(t);
  const empty = runForensicsRead(emptyDb, 'get_config_changes', { range: '1h' }, NOW) as Record<
    string,
    unknown
  >;
  assert.equal(empty.empty, true);
  assert.equal((empty.events as unknown[]).length, 0);
  assert.match(String(empty.retentionNote), /365/);

  // 非法对象过滤：缺编号 / 非订阅使用 subscriptionId / 订阅缺标识。
  for (const args of [
    { range: '24h', objectType: 'resource' },
    { range: '24h', objectId: 1 },
    { range: '24h', objectType: 'subscription' },
    { range: '24h', objectType: 'subscription', objectId: 1 },
    { range: '24h', objectType: 'resource', objectId: 1, subscriptionId: `sub_${'a'.repeat(40)}` },
  ]) {
    assert.throws(
      () => runForensicsRead(db, 'get_config_changes', args, NOW),
      /objectType|对象|参数|订阅|编号/,
    );
  }
}

test('get_config_changes：窗口/对象过滤/空窗口/排除运行登录类/PAT 最小化/AI 来源', (t) => {
  const db = makeDb(t);
  seedTimelineWindowAudits(db);
  const all = runForensicsRead(db, 'get_config_changes', { range: '24h' }, NOW) as Record<
    string,
    unknown
  >;
  assertTimelineEvents(all);
  assertTimelineMinimized(all);
  assertTimelineFiltersAndErrors(db, t);
});

test('get_config_changes：超过 50 条截断并标注总数', (t) => {
  const db = makeDb(t);
  const at = new Date(NOW - 60_000).toISOString();
  for (let index = 0; index < 55; index += 1) {
    insertAudit(db, {
      at,
      action: 'resource.update',
      targetType: 'resource',
      targetId: index + 1,
      targetName: `${PREFIX}资源 ${index + 1}`,
      username: 'admin',
    });
  }
  const result = runForensicsRead(db, 'get_config_changes', { range: '24h' }, NOW) as Record<
    string,
    unknown
  >;
  assert.equal((result.events as unknown[]).length, 50);
  assert.equal(result.total, 55);
  assert.equal(result.cut, true);
});

test('get_config_changes：查询计划走既有 created_at / action_created 索引并带 LIMIT', (t) => {
  const db = makeDb(t);
  const placeholders = CONFIG_CHANGE_ACTIONS.map(() => '?').join(', ');
  const sql = buildTimelineEventsSql(
    `created_at >= ? AND created_at < ? AND action IN (${placeholders})`,
  );
  const plan = db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(
      new Date(NOW - 86_400_000).toISOString(),
      new Date(NOW).toISOString(),
      ...CONFIG_CHANGE_ACTIONS,
      TIMELINE_EVENT_LIMIT + 1,
    ) as Array<{ detail?: unknown }>;
  const text = plan.map((row) => String(row.detail ?? '')).join('\n');
  assert.match(text, /idx_audit_logs_(?:created|action_created)/);
  assert.ok(sql.includes('LIMIT ?'), '真实语句以参数化 LIMIT 限制条数');
  assert.equal(TIMELINE_EVENT_LIMIT + 1, 51);
  const indexes = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='audit_logs' ORDER BY name",
    )
    .all() as Array<{ name: string }>;
  assert.deepEqual(
    indexes.map((row) => row.name),
    ['idx_audit_logs_action_created', 'idx_audit_logs_created', 'idx_audit_logs_request_id'],
    '不新增索引',
  );
});

test('get_config_changes：白名单动作是配置变更类包含式清单（不含运行/调用/登录类）', () => {
  assert.equal(CONFIG_CHANGE_ACTIONS.includes('ai.run.started'), false);
  assert.equal(CONFIG_CHANGE_ACTIONS.includes('auth.login'), false);
  assert.equal(CONFIG_CHANGE_ACTIONS.includes('mcp.call'), false);
  assert.equal(CONFIG_CHANGE_ACTIONS.includes('notification.test'), false);
  assert.ok(CONFIG_CHANGE_ACTIONS.includes('resource.update'));
  assert.ok(CONFIG_CHANGE_ACTIONS.includes('resource.restore'));
  assert.ok(CONFIG_CHANGE_ACTIONS.includes('aggregate.version_restore'));
  assert.ok(CONFIG_CHANGE_ACTIONS.includes('ai.trigger.updated'));
  assert.ok(CONFIG_CHANGE_ACTIONS.includes('ai.output.updated'));
});

interface AppCtx {
  app: Awaited<ReturnType<typeof createB3bApp>>['app'];
  db: PlatformDatabase;
  request: Awaited<ReturnType<typeof createB3bApp>>['request'];
  service: AiWorkbenchPort;
}

async function setupApp(t: { after(fn: () => unknown): unknown }): Promise<AppCtx> {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(ctx.app.routeManifest),
    db: ctx.db,
  });
  const services = ctx.app.services as unknown as { aiWorkbench: AiWorkbenchPort };
  return { app: ctx.app, db: ctx.db, request: ctx.request, service: services.aiWorkbench };
}

async function createResource(ctx: AppCtx, name: string, content: string): Promise<number> {
  const res = await ctx.request('POST', '/api/v1/resources', {
    body: { name, kind: 'rules', content },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return Number(json(res).data.resource.id);
}

async function updateResourceContent(ctx: AppCtx, id: number, content: string): Promise<void> {
  const current = await ctx.request('GET', `/api/v1/resources/${id}`);
  assert.equal(current.statusCode, 200);
  const body = json(current).data as { name: string };
  const res = await ctx.request('PUT', `/api/v1/resources/${id}`, {
    body: { name: body.name, content },
    ifMatch: String(current.headers.etag),
  });
  assert.equal(res.statusCode, 200, res.payload);
}

async function createAggregate(
  ctx: AppCtx,
  input: {
    name: string;
    slug: string;
    kind: string;
    config: Record<string, unknown>;
    ruleIds?: number[];
  },
): Promise<number> {
  const res = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: input.name,
      slug: input.slug,
      kind: input.kind,
      config: input.config,
      ...(input.ruleIds ? { ruleIds: input.ruleIds } : {}),
    },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return Number(json(res).data.aggregate.id);
}

async function updateAggregate(
  ctx: AppCtx,
  id: number,
  body: Record<string, unknown>,
): Promise<void> {
  const current = await ctx.request('GET', `/api/v1/aggregates/${id}`);
  assert.equal(current.statusCode, 200);
  const data = json(current).data as { name: string; revision: number };
  const res = await ctx.request('PUT', `/api/v1/aggregates/${id}`, {
    body: { name: data.name, config: body.config },
    ifMatch: `"rev-${data.revision}"`,
  });
  assert.equal(res.statusCode, 200, res.payload);
}

async function seedResourceDiffVersions(ctx: AppCtx): Promise<number> {
  const id = await createResource(ctx, `${PREFIX}规则集`, 'DOMAIN,v1.example.test,PROXY\n');
  await updateResourceContent(ctx, id, 'DOMAIN,v2.example.test,PROXY\n');
  await updateResourceContent(
    ctx,
    id,
    'DOMAIN,v2.example.test,PROXY\nIP-CIDR,203.0.113.0/24,DIRECT\n',
  );
  return id;
}

function assertResourceDiffShape(diff: Record<string, unknown>): void {
  assert.equal(diff.found, true);
  assert.equal(diff.identical, false);
  assert.equal(diff.objectType, 'resource');
  assert.equal(diff.objectKind, 'rules');
  assert.ok((diff.lines as unknown[]).length >= 2);
  const fields = diff.fields as Array<Record<string, unknown>>;
  assert.ok(
    fields.every((field) => field.field === 'behavior' || field.field === 'format'),
    '资源 fields 只允许 behavior/format',
  );
  const lines = diff.lines as Array<Record<string, unknown>>;
  assert.ok(lines.every((line) => line.change === 'add' || line.change === 'del'));
  assert.ok(
    lines.some((line) => line.change === 'add' && String(line.text).includes('v2.example.test')),
  );
  assert.ok(
    lines.some((line) => line.change === 'del' && String(line.text).includes('v1.example.test')),
  );
  const counts = diff.counts as Record<string, unknown>;
  assert.ok(Number(counts.added) >= 2);
  assert.ok(Number(counts.removed) >= 1);
  assert.equal(diff.note, '');
  const from = diff.from as Record<string, unknown>;
  assert.equal(from.versionNo, 1);
  assert.equal((diff.to as Record<string, unknown>).versionNo, 3);
}

function assertResourceDiffRejects(ctx: AppCtx, id: number): void {
  for (const args of [
    { objectType: 'resource', id, fromVersionNo: 1, toVersionNo: 1 },
    { objectType: 'resource', id, fromVersionNo: 3, toVersionNo: 1 },
    { objectType: 'resource', id, fromVersionNo: 1, toVersionNo: 3, at: 123 },
    { objectType: 'resource', id, fromVersionNo: 1.5, toVersionNo: 3 },
  ]) {
    assert.throws(
      () => ctx.service.runForensicsTool('diff_config_version', args),
      /参数|版本|未知|整数/,
    );
  }
}

function assertResourceDiffSpecial(ctx: AppCtx): void {
  const aiId = seedAiResource(ctx.db, { name: `${PREFIX}AI模型` });
  const ai = ctx.service.runForensicsTool('diff_config_version', {
    objectType: 'resource',
    id: aiId,
    fromVersionNo: 1,
    toVersionNo: 2,
  }) as Record<string, unknown>;
  assert.equal(ai.found, false);
  assert.equal(ai.error, 'ai_model_unsupported');
  assert.equal(ai.message, 'AI 模型资源不提供版本对比');
  assert.deepEqual(ai.lines, []);
  assert.deepEqual(ai.fields, []);
  const missing = ctx.service.runForensicsTool('diff_config_version', {
    objectType: 'resource',
    id: 9999,
    fromVersionNo: 1,
    toVersionNo: 2,
  }) as Record<string, unknown>;
  assert.equal(missing.found, false);
  assert.equal(missing.error, 'not_found');
  assert.equal(missing.message, '对象或版本不存在');
}

test('diff_config_version：资源版本对比（行级差异/URL 占位/同版本/非法/ai_model/不存在）', async (t) => {
  const ctx = await setupApp(t);
  const id = await seedResourceDiffVersions(ctx);
  const diff = ctx.service.runForensicsTool('diff_config_version', {
    objectType: 'resource',
    id,
    fromVersionNo: 1,
    toVersionNo: 3,
  }) as Record<string, unknown>;
  assertResourceDiffShape(diff);
  assertResourceDiffRejects(ctx, id);
  assertResourceDiffSpecial(ctx);
});

test('diff_config_version：聚合版本对比（字段类别级/前后字节/省略快照拒绝）', async (t) => {
  const ctx = await setupApp(t);
  const ruleId = seedResource(ctx.db, {
    name: `${PREFIX}聚合成员规则`,
    kind: 'rules',
    content: 'DOMAIN,agg.example.test,PROXY\n',
  });
  const id = await createAggregate(ctx, {
    name: `${PREFIX}规则聚合`,
    slug: `${PREFIX}rules-agg`,
    kind: 'rules',
    ruleIds: [ruleId],
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
  });
  await updateAggregate(ctx, id, {
    config: { ruleType: 'proxy', behavior: 'domain', format: 'yaml' },
  });
  const diff = ctx.service.runForensicsTool('diff_config_version', {
    objectType: 'aggregate',
    id,
    fromVersionNo: 1,
    toVersionNo: 2,
  }) as Record<string, unknown>;
  assert.equal(diff.found, true);
  assert.equal(diff.identical, false);
  assert.equal((diff.fields as unknown[]).length >= 1, true);
  const fields = diff.fields as Array<Record<string, unknown>>;
  assert.ok(
    fields.every((field) => typeof field.field === 'string' && Object.hasOwn(field, 'label')),
  );
  assert.equal(Object.hasOwn(fields[0], 'key'), false, '字段键名避开复扫词根 key');
  assert.equal(typeof (diff.counts as Record<string, unknown>).fromBytes, 'number');
  assert.equal(typeof (diff.counts as Record<string, unknown>).toBytes, 'number');
  assert.deepEqual(diff.lines, []);
  assert.equal(JSON.stringify(diff).includes('domain'), false, '不回传快照正文');

  // 省略快照版本：直接插入 stub 行（version_no=3）后对比 → 固定文案拒绝。
  const now = '2026-12-29T00:00:00.000Z';
  const latest = ctx.db
    .prepare(
      'SELECT version_no FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC LIMIT 1',
    )
    .get(id) as { version_no: number };
  ctx.db
    .prepare(
      `INSERT INTO aggregate_versions
         (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash, summary, config_json, restored_from_version_no)
       VALUES (?, ?, ?, 'admin', 'manual', 999999, 'hash-omitted', '{}', '{"__subdeck_omitted__":true}', NULL)`,
    )
    .run(id, latest.version_no + 1, now);
  const omitted = ctx.service.runForensicsTool('diff_config_version', {
    objectType: 'aggregate',
    id,
    fromVersionNo: 1,
    toVersionNo: latest.version_no + 1,
  }) as Record<string, unknown>;
  assert.equal(omitted.found, false);
  assert.equal(omitted.error, 'version_omitted');
  assert.equal(omitted.message, '该版本未保存完整内容，无法对比');
});

interface ImpactIds {
  rulesId: number;
  aiModelId: number;
  profileId: number;
  rulesAggId: number;
  tvboxId: number;
  fileId: number;
  aiAggId: number;
}

function seedImpactAggregates(ctx: AppCtx, rulesId: number, aiModelId: number): ImpactIds {
  const profileId = seedAggregate(ctx.db, {
    slug: `${PREFIX}profile-agg`,
    name: `${PREFIX}整包`,
    kind: 'profile',
    hidden: 0,
    config: JSON.stringify({
      subscriptions: [],
      rules: [{ type: 'resource', id: rulesId, interval: 86400 }],
      groups: [],
      settings: {},
      final: 'DIRECT',
    }),
  });
  const rulesAggId = seedAggregate(ctx.db, {
    slug: `${PREFIX}rules-ref-agg`,
    name: `${PREFIX}规则聚合`,
    kind: 'rules',
    hidden: 0,
    rule_ids: JSON.stringify([rulesId]),
    config: JSON.stringify({ ruleType: 'proxy' }),
  });
  const tvboxId = seedAggregate(ctx.db, {
    slug: `${PREFIX}tvbox-agg`,
    name: `${PREFIX}TVBox`,
    kind: 'tvbox',
    hidden: 1,
    config: JSON.stringify({ customResourceIds: [rulesId] }),
  });
  const fileId = seedAggregate(ctx.db, {
    slug: `${PREFIX}file-agg`,
    name: `${PREFIX}文件`,
    kind: 'file',
    hidden: 0,
    config: JSON.stringify({ resourceIds: [rulesId] }),
  });
  const aiAggId = seedAggregate(ctx.db, {
    slug: `${PREFIX}ai-agg`,
    name: `${PREFIX}AI聚合`,
    kind: 'ai',
    hidden: 0,
    config: JSON.stringify({
      mode: 'primary_backup',
      targets: [
        { resourceId: rulesId, model: 'x', type: 'chat', mapping: 'x' },
        { resourceId: aiModelId, model: 'fixture-model', type: 'chat', mapping: 'fixture-model' },
      ],
    }),
  });
  return { rulesId, aiModelId, profileId, rulesAggId, tvboxId, fileId, aiAggId };
}

function seedImpactCachesAndTokens(ctx: AppCtx, ids: ImpactIds): void {
  seedAggregate(ctx.db, {
    slug: `${PREFIX}book-agg`,
    name: `${PREFIX}书源`,
    kind: 'book_source',
    hidden: 0,
    config: JSON.stringify({ mode: 'all' }),
  });
  ctx.db
    .prepare(
      'INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(ids.profileId, 'mihomo', 'sig', 'secret cache content', '2026-12-29T00:00:00.000Z');
  ctx.db
    .prepare(
      'INSERT INTO aggregate_tvbox_cache (aggregate_id, content, cached_at, signature) VALUES (?, ?, ?, ?)',
    )
    .run(ids.tvboxId, 'secret tvbox cache', '2026-12-29T00:00:00.000Z', 'sig');
  const insertToken = (name: string, endpointType: string, endpointId: number, hash: string) =>
    ctx.db
      .prepare(
        "INSERT INTO mcp_tokens (name, endpoint_type, endpoint_id, profile, token_hash, token_prefix, scopes, created_at) VALUES (?, ?, ?, 'readonly', ?, 'sk-fixture', 'read', '2026-12-29T00:00:00.000Z')",
      )
      .run(name, endpointType, endpointId, hash);
  insertToken(`${PREFIX}token`, 'resource', ids.rulesId, 'h');
  insertToken(`${PREFIX}token2`, 'aggregate', ids.profileId, 'h2');
}

function assertResourceImpact(result: Record<string, unknown>, ids: ImpactIds): void {
  assert.equal(result.found, true);
  assert.equal(result.objectKind, 'rules');
  assert.equal(result.aggregates, 5, 'profile + rules + tvbox + file + ai 引用');
  assert.equal(result.publicLinks, 4);
  assert.equal(result.hiddenLinks, 1);
  assert.equal(result.aiMappings, 1);
  assert.equal(result.cacheEntries, 2);
  assert.equal(result.boundTokens, 1);
  assert.equal(result.cut, false);
  const items = result.impactAggregates as Array<Record<string, unknown>>;
  assert.deepEqual(
    items.map((item) => item.id).sort((a, b) => Number(a) - Number(b)),
    [ids.profileId, ids.rulesAggId, ids.tvboxId, ids.fileId, ids.aiAggId].sort((a, b) => a - b),
  );
  const tvboxItem = items.find((item) => item.id === ids.tvboxId);
  assert.equal(tvboxItem?.hidden, true);
  assert.deepEqual(result.notes, ['MCP 服务器与 MCP 聚合不引用该对象']);
}

function assertImpactSerialization(result: Record<string, unknown>): void {
  const serialized = JSON.stringify(result);
  for (const forbidden of [
    `${PREFIX}impact-rule`,
    'secret cache content',
    'secret tvbox cache',
    'sk-fixture',
    'fixture-access-token',
    'https://',
  ]) {
    assert.equal(serialized.includes(forbidden), false, `出参不得包含 ${forbidden}`);
  }
  for (const key of Object.keys(result)) {
    assert.equal(
      /^(?:key|secret|token|password|cookie|authorization|bearer|url|host|endpoint|proxy|ip)$/i.test(
        key,
      ),
      false,
      `键名 ${key} 不得命中敏感词根`,
    );
  }
}

function assertAggregateAndSpecialImpacts(ctx: AppCtx, ids: ImpactIds): void {
  const profileImpact = ctx.service.runForensicsTool('analyze_config_impact', {
    objectType: 'aggregate',
    id: ids.profileId,
  }) as Record<string, unknown>;
  assert.equal(profileImpact.found, true);
  assert.equal(profileImpact.publicLinkExists, true);
  assert.equal(profileImpact.aggregates, 0);
  assert.equal(profileImpact.publicLinks, 1);
  assert.equal(profileImpact.boundTokens, 1);
  assert.equal(profileImpact.cacheEntries, 1);
  assert.equal(profileImpact.subscriptions, 0);
  const missing = ctx.service.runForensicsTool('analyze_config_impact', {
    objectType: 'aggregate',
    id: 9999,
  }) as Record<string, unknown>;
  assert.equal(missing.found, false);
  assert.equal(missing.error, 'not_found');

  const bookRes = seedResource(ctx.db, {
    name: `${PREFIX}书源资源`,
    kind: 'legado_book_source',
    content: '[]',
  });
  const bookImpact = ctx.service.runForensicsTool('analyze_config_impact', {
    objectType: 'resource',
    id: bookRes,
  }) as Record<string, unknown>;
  const bookItems = bookImpact.impactAggregates as Array<Record<string, unknown>>;
  assert.ok(bookItems.some((item) => item.note === '引用全部书源'));

  const aiImpact = ctx.service.runForensicsTool('analyze_config_impact', {
    objectType: 'resource',
    id: ids.aiModelId,
  }) as Record<string, unknown>;
  assert.equal(aiImpact.aiMappings, 1);
  const aiText = JSON.stringify(aiImpact);
  assert.equal(aiText.includes('https://'), false);
  assert.equal(aiText.includes('fixture-upstream-key-sentinel'), false);
  assert.equal(aiText.includes('ai_base_url'), false);
}

test('analyze_config_impact：资源引用形态、计数、隐藏标记与 MCP 说明（无 slug/令牌值）', async (t) => {
  const ctx = await setupApp(t);
  const rulesId = seedResource(ctx.db, {
    name: `${PREFIX}被引用规则`,
    slug: `${PREFIX}impact-rule`,
    kind: 'rules',
    content: 'DOMAIN,impact.example.test,PROXY\n',
  });
  const aiModelId = seedAiResource(ctx.db, { name: `${PREFIX}AI模型影响` });
  const ids = seedImpactAggregates(ctx, rulesId, aiModelId);
  seedImpactCachesAndTokens(ctx, ids);
  const result = ctx.service.runForensicsTool('analyze_config_impact', {
    objectType: 'resource',
    id: rulesId,
  }) as Record<string, unknown>;
  assertResourceImpact(result, ids);
  assertImpactSerialization(result);
  assertAggregateAndSpecialImpacts(ctx, ids);
});

function assertDiffEnvelopeKeys(diff: Record<string, unknown>): void {
  const diffEnv = buildToolResultEnvelope({
    seq: 1,
    tool: 'diff_config_version',
    result: diff,
    delimiter: '<<F5-DIFF>>',
  });
  assert.ok(diffEnv);
  const parsed = JSON.parse(String(diffEnv.envelope.content)) as Record<string, unknown>;
  const lines = parsed.lines as Array<Record<string, unknown>>;
  assert.ok(lines.length > 0);
  assert.ok(lines.every((line) => Object.hasOwn(line, 'change') && !Object.hasOwn(line, 'type')));
  assert.ok(lines.some((line) => line.change === 'add'));
  const counts = parsed.counts as Record<string, unknown>;
  assert.equal(typeof counts.cut, 'boolean');
  assert.equal(Object.hasOwn(counts, 'truncated'), false);
  const from = parsed.from as Record<string, unknown>;
  assert.equal(typeof from.origin, 'string');
  assert.equal(Object.hasOwn(from, 'source'), false);
}

function assertImpactAndTimelineEnvelope(ctx: AppCtx, id: number): void {
  const impact = ctx.service.runForensicsTool('analyze_config_impact', {
    objectType: 'resource',
    id,
  }) as Record<string, unknown>;
  assert.equal(typeof impact.cut, 'boolean');
  assert.equal(Object.hasOwn(impact, 'truncated'), false);
  const impactEnv = buildToolResultEnvelope({
    seq: 2,
    tool: 'analyze_config_impact',
    result: impact,
    delimiter: '<<F5-IMPACT>>',
  });
  assert.ok(impactEnv);
  const parsedImpact = JSON.parse(String(impactEnv.envelope.content)) as Record<string, unknown>;
  assert.equal(parsedImpact.cut, false);
  const timeline = runForensicsRead(ctx.db, 'get_config_changes', { range: '30d' }, NOW) as Record<
    string,
    unknown
  >;
  assert.equal(typeof timeline.cut, 'boolean');
  assert.equal(Object.hasOwn(timeline, 'truncated'), false);
  const timelineEnv = buildToolResultEnvelope({
    seq: 3,
    tool: 'get_config_changes',
    result: timeline,
    delimiter: '<<F5-TIMELINE>>',
  });
  assert.ok(timelineEnv);
  const parsedTimeline = JSON.parse(String(timelineEnv.envelope.content)) as Record<
    string,
    unknown
  >;
  assert.equal(typeof parsedTimeline.cut, 'boolean');
  assert.equal(Object.hasOwn(parsedTimeline, 'truncated'), false);
  for (const event of parsedTimeline.events as Array<Record<string, unknown>>) {
    assert.equal(typeof event.origin, 'string');
    assert.equal(Object.hasOwn(event, 'source'), false);
  }
}

function assertLegacyKeysStripped(): void {
  const legacy = buildToolResultEnvelope({
    seq: 4,
    tool: 'diff_config_version',
    result: {
      found: true,
      truncated: true,
      source: 'legacy-source',
      counts: { cut: true, truncated: true },
      lines: [{ type: 'add', change: 'add', text: 'x', sensitive: false }],
      from: { origin: 'origin-value', source: 'legacy-source' },
    },
    delimiter: '<<F5-LEGACY>>',
  });
  assert.ok(legacy);
  const legacyParsed = JSON.parse(String(legacy.envelope.content)) as Record<string, unknown>;
  assert.equal(Object.hasOwn(legacyParsed, 'truncated'), false);
  assert.equal(Object.hasOwn(legacyParsed, 'source'), false);
  assert.equal(Object.hasOwn(legacyParsed.counts as object, 'truncated'), false);
  assert.equal((legacyParsed.counts as Record<string, unknown>).cut, true);
  const legacyLine = (legacyParsed.lines as Array<Record<string, unknown>>)[0];
  assert.equal(Object.hasOwn(legacyLine, 'type'), false);
  assert.equal(legacyLine.change, 'add');
  const legacyFrom = legacyParsed.from as Record<string, unknown>;
  assert.equal(Object.hasOwn(legacyFrom, 'source'), false);
  assert.equal(legacyFrom.origin, 'origin-value');
}

test('F5 键名改判：change/cut/origin 经真实信封可读，旧键 type/truncated/source 仍被保留键剥离', async (t) => {
  const ctx = await setupApp(t);
  const id = await seedResourceDiffVersions(ctx);
  const diff = ctx.service.runForensicsTool('diff_config_version', {
    objectType: 'resource',
    id,
    fromVersionNo: 1,
    toVersionNo: 3,
  }) as Record<string, unknown>;
  assertDiffEnvelopeKeys(diff);
  assertImpactAndTimelineEnvelope(ctx, id);
  assertLegacyKeysStripped();
});

test('R-23：影响分析在 200 聚合规模下同步完成（耗时断言，拒绝无界扫描）', (t) => {
  const db = makeDb(t);
  const rulesId = seedResource(db, {
    name: `${PREFIX}R23规则`,
    kind: 'rules',
    content: 'DOMAIN,r23.example.test,PROXY\n',
  });
  for (let index = 0; index < 200; index += 1) {
    seedAggregate(db, {
      slug: `${PREFIX}r23-${index}`,
      name: `${PREFIX}R23聚合${index}`,
      kind: 'profile',
      config: JSON.stringify({
        subscriptions: [],
        rules: [{ type: 'resource', id: rulesId, interval: 86400 }],
        groups: [],
        settings: {},
        final: 'DIRECT',
      }),
    });
  }
  const started = performance.now();
  const result = runForensicsRead(
    db,
    'analyze_config_impact',
    { objectType: 'resource', id: rulesId },
    NOW,
  ) as Record<string, unknown>;
  const elapsed = performance.now() - started;
  assert.equal(result.found, true);
  assert.equal(result.aggregates, 200);
  assert.ok(elapsed < 1500, `影响分析耗时 ${elapsed.toFixed(1)}ms 应在有界上限内`);
});
