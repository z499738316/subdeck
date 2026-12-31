/*
 * AI 工作台 Phase 4 批 3 混沌自检用例（临时 DATA_DIR / 临时子库，前缀 aiwb-p4b3-）：
 * - AC-03/04/05 三类演练成功路径、场景矩阵、固定摘要与改进项；
 * - AC-06 真实兜底代码驱动（桩调用序 / 槽位 / 队列）与机制不符注入；
 * - AC-07 目标类失败类别（不存在 / 类型不符 / 停用 / 到期 / 异常渠道类型 / 隐藏聚合）；
 * - AC-12 九个改进项码与固定文案派生；AC-13 可复现（固定时钟连调 + 重启）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import {
  CHAOS_ERROR_MESSAGE_TABLE,
  CHAOS_IMPROVEMENT_MESSAGES,
  CHAOS_IMPROVEMENT_TABLE,
  CHAOS_NOTE_TABLE,
  CHAOS_NOTES,
} from '../src/modules/ai-workbench/forensics/chaos-copy.js';
import { CHAOS_TEMPLATES } from '../src/modules/ai-workbench/forensics/chaos-templates.js';
import {
  CHAOS_AI_KEY_A1,
  CHAOS_AI_KEY_A2,
  CHAOS_AI_KEY_B1,
  createChaosAiSandbox,
} from '../src/modules/ai-workbench/forensics/chaos-sandbox-ai.js';
import { createChaosNotificationSandbox } from '../src/modules/ai-workbench/forensics/chaos-sandbox-notification.js';
import {
  createChaosSubscriptionSandbox,
  CHAOS_SUB_REFRESHED_CONTENT,
  CHAOS_SUB_SNAPSHOT_CONTENT,
} from '../src/modules/ai-workbench/forensics/chaos-sandbox-subscription.js';
import { runChaosDrillRead } from '../src/modules/ai-workbench/forensics/chaos-drills.js';
import type { ChaosDrillPorts } from '../src/modules/ai-workbench/forensics/chaos-types.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';
import type { PlatformDatabase } from '../src/types/db.js';

const PREFIX = 'aiwb-p4b3-';
const FIXED_NOW = Date.UTC(2026, 0, 1);
const iso = (ms: number): string => new Date(ms).toISOString();

type PatCtx = Awaited<ReturnType<typeof createPatContext>>;
type Services = { aiWorkbench: AiWorkbenchPort; chaosDrill: ChaosDrillPorts };

interface World {
  pat: PatCtx;
  services: Services;
  ids: Record<string, number>;
}

function servicesOf(pat: PatCtx): Services {
  return (pat.app as unknown as { services: Services }).services;
}

function insertAggregate(
  db: PlatformDatabase,
  overrides: {
    name?: string;
    kind?: string;
    enabled?: number;
    hidden?: number;
    expiresAt?: string | null;
    collection?: string;
    config?: unknown;
    suffix?: string;
  } = {},
): number {
  const slug = `${PREFIX}agg-${overrides.suffix ?? Math.random().toString(36).slice(2, 8)}`;
  const row = db
    .prepare(
      `INSERT INTO aggregates (slug, name, collection, config, enabled, revision, expires_at, created_at, updated_at, kind, hidden)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
    )
    .run(
      slug,
      overrides.name ?? `${PREFIX}聚合`,
      overrides.collection ?? '',
      typeof overrides.config === 'string'
        ? overrides.config
        : JSON.stringify(overrides.config ?? {}),
      overrides.enabled ?? 1,
      overrides.expiresAt ?? null,
      iso(FIXED_NOW),
      iso(FIXED_NOW),
      overrides.kind ?? 'substore',
      overrides.hidden ?? 0,
    );
  return Number(row.lastInsertRowid);
}

function insertResource(
  db: PlatformDatabase,
  overrides: {
    name?: string;
    enabled?: number;
    model?: string;
    mapping?: string;
    endpoints?: unknown[];
    aiType?: string;
  } = {},
): number {
  const model = overrides.model ?? `${PREFIX}model-${Math.random().toString(36).slice(2, 7)}`;
  const mapping = overrides.mapping ?? `${model}-map`;
  const endpoint = overrides.endpoints ?? [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ];
  const models = [
    {
      model,
      mappings: [mapping],
      enabled: true,
      type: overrides.aiType ?? 'chat',
      endpoints: endpoint,
    },
  ];
  const row = db
    .prepare(
      `INSERT INTO resources (slug, name, kind, content, enabled, revision, created_at, updated_at,
         ai_protocol, ai_model, ai_auth, ai_models, ai_endpoints)
       VALUES (?, ?, 'ai_model', '', ?, 1, ?, ?, 'anthropic', ?, 'auto', ?, '[]')`,
    )
    .run(
      `${PREFIX}res-${Math.random().toString(36).slice(2, 10)}`,
      overrides.name ?? `${PREFIX}模型`,
      overrides.enabled ?? 1,
      iso(FIXED_NOW),
      iso(FIXED_NOW),
      model,
      JSON.stringify(models),
    );
  return Number(row.lastInsertRowid);
}

function insertKey(db: PlatformDatabase, resourceId: number, enabled = 1): void {
  db.prepare(
    `INSERT INTO ai_upstream_keys (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
     VALUES (?, ?, 'fixture-not-a-cipher', 'fixture-prefix', ?, 10, 0, ?)`,
  ).run(resourceId, `${PREFIX}key`, enabled, iso(FIXED_NOW));
}

function insertChannel(
  db: PlatformDatabase,
  overrides: { name?: string; type?: string; enabled?: number } = {},
): number {
  const row = db
    .prepare(
      `INSERT INTO notification_channels (name, type, enabled, config_encrypted, created_at, updated_at)
       VALUES (?, ?, ?, 'fixture-cipher', ?, ?)`,
    )
    .run(
      overrides.name ?? `${PREFIX}渠道`,
      overrides.type ?? 'webhook',
      overrides.enabled ?? 1,
      iso(FIXED_NOW),
      iso(FIXED_NOW),
    );
  return Number(row.lastInsertRowid);
}

function insertCacheRow(
  db: PlatformDatabase,
  aggregateId: number,
  overrides: { lastFailedAt?: string | null; lastError?: string | null } = {},
): void {
  db.prepare(
    `INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at, last_error, last_failed_at)
     VALUES (?, 'yaml', 'fixture-signature', 'fixture-snapshot-content', ?, ?, ?)`,
  ).run(
    aggregateId,
    iso(FIXED_NOW - 60_000),
    overrides.lastError ?? null,
    overrides.lastFailedAt ?? null,
  );
}

function insertSubState(db: PlatformDatabase, name: string, enabled: number): void {
  db.prepare('INSERT INTO subscription_states (name, enabled, updated_at) VALUES (?, ?, ?)').run(
    name,
    enabled,
    iso(FIXED_NOW),
  );
}

function seedSub(
  db: PlatformDatabase,
  members: Array<[string, number]>,
  options: {
    snapshot?: 'present' | 'absent';
    recentFailure?: boolean;
    collection?: string;
    hidden?: number;
  } = {},
): number {
  const id = insertAggregate(db, {
    kind: 'substore',
    collection: options.collection ?? '',
    hidden: options.hidden ?? 0,
    config: { subscriptions: members.map((item) => item[0]) },
  });
  for (const [name, enabled] of members) insertSubState(db, name, enabled);
  if (options.snapshot !== 'absent') {
    insertCacheRow(
      db,
      id,
      options.recentFailure
        ? {
            lastFailedAt: new Date(Date.now() - 60_000).toISOString(),
            lastError: 'fixture-last-error',
          }
        : {},
    );
  }
  return id;
}

function seedAi(db: PlatformDatabase, targets: Array<[number, number]>): number {
  const config = {
    mode: 'primary_backup',
    targets: targets.map(([resourceId], index) => ({
      resourceId,
      model: 'ignored',
      mapping: `m${index}`,
      type: 'chat',
      priority: 10,
      weight: 10,
    })),
  };
  // 资源模型行/映射由调用方通过 modelRows 显式准备；简化：直接读取资源 ai_model 生成 targets。
  const rows = targets.map(([resourceId], index) => {
    const resource = db.prepare('SELECT ai_models FROM resources WHERE id = ?').get(resourceId) as
      { ai_models: string } | undefined;
    const models = JSON.parse(String(resource?.ai_models ?? '[]')) as Array<{
      model: string;
      mappings: string[];
    }>;
    const model = models[0]?.model ?? '';
    const mapping = models[0]?.mappings?.[0] ?? `m${index}`;
    return { resourceId, model, mapping, type: 'chat', priority: 10, weight: 10 };
  });
  return insertAggregate(db, { kind: 'ai', config: { ...config, targets: rows } });
}

interface SeedCore {
  sub: number;
  ai: number;
  webhook: number;
  email: number;
  resA: number;
  resB: number;
  resC: number;
}

function seedCore(db: PlatformDatabase): SeedCore {
  const sub = seedSub(db, [
    [`${PREFIX}sub-a`, 1],
    [`${PREFIX}sub-b`, 0],
  ]);
  const resA = insertResource(db, { model: `${PREFIX}model-a`, mapping: `${PREFIX}map-a` });
  const resB = insertResource(db, { model: `${PREFIX}model-b`, mapping: `${PREFIX}map-b` });
  const resC = insertResource(db, {
    model: `${PREFIX}model-c`,
    mapping: `${PREFIX}map-c`,
    enabled: 0,
  });
  insertKey(db, resA);
  insertKey(db, resA);
  insertKey(db, resB);
  const ai = seedAi(db, [
    [resA, 2],
    [resB, 1],
    [resC, 0],
  ]);
  const webhook = insertChannel(db, { name: `${PREFIX}webhook`, type: 'webhook', enabled: 1 });
  const email = insertChannel(db, { name: `${PREFIX}email`, type: 'email', enabled: 0 });
  return { sub, ai, webhook, email, resA, resB, resC };
}

function seedSubExtras(db: PlatformDatabase, ids: Record<string, number>): void {
  ids.subNoSnapshot = seedSub(db, [[`${PREFIX}ns-m`, 1]], { snapshot: 'absent' });
  ids.subRecentFail = seedSub(db, [[`${PREFIX}rf-m`, 1]], { recentFailure: true });
  ids.subNoMembers = seedSub(db, [], { collection: '' });
  ids.subAllDisabled = seedSub(db, [
    [`${PREFIX}ad-a`, 0],
    [`${PREFIX}ad-b`, 0],
  ]);
  ids.subHidden = seedSub(db, [[`${PREFIX}hd-m`, 1]], { hidden: 1 });
  ids.subDisabled = insertAggregate(db, { kind: 'substore', enabled: 0, config: {} });
  ids.subExpired = insertAggregate(db, {
    kind: 'substore',
    expiresAt: '2000-01-01T00:00:00.000Z',
    config: {},
  });
  ids.aiDisabled = insertAggregate(db, { kind: 'ai', enabled: 0, config: { targets: [] } });
  ids.aiExpired = insertAggregate(db, {
    kind: 'ai',
    expiresAt: '2000-01-01T00:00:00.000Z',
    config: { targets: [] },
  });
  ids.channelInvalid = insertChannel(db, { name: `${PREFIX}wechat`, type: 'wechat', enabled: 1 });
}

function seedImprovementFixtures(db: PlatformDatabase, ids: Record<string, number>): void {
  const badEndpoint = [
    { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
  ];
  const r1 = insertResource(db, { endpoints: badEndpoint });
  const r2 = insertResource(db, { endpoints: badEndpoint });
  insertKey(db, r1);
  insertKey(db, r1);
  insertKey(db, r2);
  insertKey(db, r2);
  ids.aiNoUsable = seedAi(db, [
    [r1, 2],
    [r2, 2],
  ]);
  const s1 = insertResource(db, {});
  insertKey(db, s1);
  insertKey(db, s1);
  ids.aiSingleCandidate = seedAi(db, [[s1, 2]]);
  const c1 = insertResource(db, {});
  const c2 = insertResource(db, {});
  insertKey(db, c1);
  insertKey(db, c2);
  insertKey(db, c2);
  ids.aiSingleCredential = seedAi(db, [
    [c1, 1],
    [c2, 2],
  ]);
  const m1 = insertResource(db, {});
  const m2 = insertResource(db, {});
  const m3 = insertResource(db, {});
  insertKey(db, m1);
  insertKey(db, m1);
  insertKey(db, m2);
  insertKey(db, m2);
  ids.aiCredentialMissing = seedAi(db, [
    [m1, 2],
    [m2, 2],
    [m3, 0],
  ]);
}

async function seedWorld(t: TestContext): Promise<World> {
  const pat = await createPatContext(t);
  const db = pat.db as PlatformDatabase;
  syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(pat.app.routeManifest),
    db,
  });
  const services = servicesOf(pat);
  const core = seedCore(db);
  const ids: Record<string, number> = { ...core };
  seedSubExtras(db, ids);
  seedImprovementFixtures(db, ids);
  return { pat, services, ids };
}

function normalizeReport(report: Record<string, unknown>): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(report)) as Record<string, unknown>;
  delete copy.checkedAt;
  delete copy.latencyMs;
  if (typeof copy.summary === 'string') {
    copy.summary = copy.summary.replace(/耗时 \d+ 毫秒/, '耗时 X 毫秒');
  }
  return copy;
}

function assertScenarioKeys(
  scenario: Record<string, unknown>,
  expectedKeys: readonly string[],
): void {
  assert.deepEqual(Object.keys(scenario).sort(), [...expectedKeys].sort());
}

function assertCleanReport(report: Record<string, unknown>, forbidden: readonly string[]): void {
  const text = JSON.stringify(report);
  assert.doesNotMatch(text, /https?:\/\//, '报告不得含 URL');
  assert.doesNotMatch(text, /\b\d{1,3}(?:\.\d{1,3}){3}\b/, '报告不得含 IPv4');
  assert.doesNotMatch(text, /sk-|pat_|Bearer\s|token=/, '报告不得含凭据样式');
  for (const value of forbidden) {
    assert.equal(text.includes(value), false, `报告不得含敏感或合成占位值 ${value.slice(0, 6)}`);
  }
  for (const item of report.errors as Array<Record<string, unknown>>) {
    assert.ok(
      CHAOS_ERROR_MESSAGE_TABLE.includes(String(item.message)) ||
        String(item.message).startsWith('目标对象类型不符（需要「') ||
        String(item.message) === '渠道类型不受支持（需要 Webhook 或邮件）',
      `错误文案必须来自固定文案表：${String(item.message)}`,
    );
  }
  for (const note of report.notes as string[]) {
    assert.ok(CHAOS_NOTE_TABLE.includes(note), `提示必须来自固定文案表：${note}`);
  }
  for (const item of report.improvements as Array<Record<string, unknown>>) {
    assert.ok(CHAOS_IMPROVEMENT_TABLE.includes(String(item.message)));
  }
  assert.equal(Object.keys(CHAOS_TEMPLATES).length, 3);
  assert.equal(CHAOS_IMPROVEMENT_TABLE.length, 9);
  assert.equal(CHAOS_NOTES.sandbox, '沙箱演练，故障由桩注入，驱动真实兜底代码，不产生真实出站');
}

function assertSubScenarios(sub: Record<string, unknown>): void {
  const scenarios = sub.scenarios as Array<Record<string, unknown>>;
  assert.deepEqual(
    scenarios.map((item) => item.scene),
    [
      'stale_fallback',
      'cooldown_window',
      'refresh_then_fallback',
      'no_snapshot_error',
      'all_members_disabled',
    ],
  );
  assert.ok(scenarios.every((item) => item.passed === true));
  assert.deepEqual(
    scenarios.map((item) => [item.cacheState, item.engineCalls, item.fallbackUsed]),
    [
      ['stale', 1, true],
      ['stale', 0, true],
      ['stale', 2, true],
      ['error', 2, false],
      ['error', 0, false],
    ],
  );
  assertScenarioKeys(scenarios[0] ?? {}, [
    'scene',
    'passed',
    'cacheState',
    'engineCalls',
    'fallbackUsed',
  ]);
}

async function assertSubSuccess(world: World): Promise<Record<string, unknown>> {
  const sub = await world.services.aiWorkbench.runChaosDrillTool('drill_subscription_fallback', {
    aggregateId: world.ids.sub,
  });
  assert.equal(sub.ok, true, JSON.stringify(sub));
  assert.match(String(sub.summary), /^订阅快照回退演练：聚合「/);
  assert.match(String(sub.summary), /通过，5 个场景全部通过/);
  assert.equal(sub.snapshotPresent, true);
  assert.equal(sub.recentFailure, false);
  assert.equal(sub.memberCount, 2);
  assert.equal(sub.enabledMemberCount, 1);
  assertSubScenarios(sub);
  assert.deepEqual(sub.improvements, []);
  assertCleanReport(sub, [
    `${PREFIX}sub-a`,
    'fixture-snapshot-content',
    'fixture-signature',
    'chaos-drill',
    CHAOS_SUB_SNAPSHOT_CONTENT,
    CHAOS_SUB_REFRESHED_CONTENT,
  ]);
  return sub;
}

async function assertAiSuccess(world: World): Promise<void> {
  const ai = await world.services.aiWorkbench.runChaosDrillTool('drill_ai_failover', {
    aggregateId: world.ids.ai,
  });
  assert.equal(ai.ok, true, JSON.stringify(ai));
  assert.equal(ai.placeholderMode, true);
  assert.equal(ai.candidateCount, 3);
  assert.equal(ai.usableCandidateCount, 2);
  assert.equal(ai.backupCandidate, true);
  assert.equal(ai.backupSlot, true);
  const scenarios = ai.scenarios as Array<Record<string, unknown>>;
  assert.deepEqual(
    scenarios.map((item) => item.scene),
    ['upstream_failover', 'credential_failover', 'non_retryable_stop', 'all_candidates_failed'],
  );
  assert.deepEqual(
    scenarios.map((item) => [
      item.passed,
      item.attempts,
      item.failoverCount,
      item.slotFailures,
      item.cooldowns,
    ]),
    [
      [true, 3, 1, 2, 1],
      [true, 2, 0, 1, 0],
      [true, 1, 0, 0, 0],
      [true, 3, 1, 3, 2],
    ],
  );
  assert.deepEqual(
    (ai.improvements as Array<{ improvementCode: string }>).map((item) => item.improvementCode),
    ['credential_missing'],
  );
  assertCleanReport(ai, [
    CHAOS_AI_KEY_A1,
    CHAOS_AI_KEY_A2,
    CHAOS_AI_KEY_B1,
    `${PREFIX}model-a`,
    'chaos-drill',
  ]);
}

async function assertNotificationSuccess(world: World): Promise<void> {
  const { services, ids } = world;
  const webhook = await services.aiWorkbench.runChaosDrillTool('drill_notification_retry', {
    channelId: ids.webhook,
  });
  const email = await services.aiWorkbench.runChaosDrillTool('drill_notification_retry', {
    channelId: ids.email,
  });
  for (const [report, type, enabled] of [
    [webhook, 'webhook', true],
    [email, 'email', false],
  ] as const) {
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal(report.channelType, type);
    assert.equal(report.enabled, enabled);
    const scenarios = report.scenarios as Array<Record<string, unknown>>;
    assert.deepEqual(
      scenarios.map((item) => item.scene),
      ['retry_then_success', 'all_attempts_failed', 'non_retryable_stop', 'type_difference'],
    );
    assert.ok(scenarios.every((item) => item.passed === true));
    assert.deepEqual(
      scenarios.map((item) => [item.attempts, item.result]),
      type === 'webhook'
        ? [
            [3, 'sent'],
            [3, 'failed'],
            [1, 'failed'],
            [3, 'failed'],
          ]
        : [
            [3, 'sent'],
            [3, 'failed'],
            [1, 'failed'],
            [1, 'failed'],
          ],
    );
  }
  assert.deepEqual(
    (email.improvements as Array<{ improvementCode: string }>).map((item) => item.improvementCode),
    ['channel_disabled'],
  );
  assert.match(String(email.summary), /渠道类型 邮件，已停用/);
  assertCleanReport(webhook, ['fixture-cipher']);
}

async function assertHttpSameSource(world: World, sub: Record<string, unknown>): Promise<void> {
  const viaHttp = await world.pat.request(
    'GET',
    `/api/v1/ai-workbench/forensics/chaos-subscription?aggregateId=${world.ids.sub}`,
  );
  assert.equal(viaHttp.statusCode, 200, viaHttp.payload);
  assert.match(String(viaHttp.headers['cache-control'] ?? ''), /no-store/);
  const httpData = JSON.parse(viaHttp.payload).data as Record<string, unknown>;
  assert.deepEqual(normalizeReport(httpData), normalizeReport(sub));
}

async function assertSuccessPaths(world: World): Promise<void> {
  const sub = await assertSubSuccess(world);
  await assertAiSuccess(world);
  await assertNotificationSuccess(world);
  await assertHttpSameSource(world, sub);
}

test('AC-03/04/05/13/15：三类演练成功路径、固定摘要、脱敏与 HTTP 同源', async (t) => {
  const world = await seedWorld(t);
  await assertSuccessPaths(world);
});

test('AC-13：固定时钟连调三次与重启后结果可复现（除 checkedAt/latencyMs 逐字段相等）', async (t) => {
  const world = await seedWorld(t);
  const { pat, services, ids } = world;
  const ports = services.chaosDrill;
  const fixed = await runChaosDrillRead(
    pat.db as PlatformDatabase,
    'drill_ai_failover',
    { aggregateId: ids.ai },
    () => FIXED_NOW,
    ports,
  );
  const again = await runChaosDrillRead(
    pat.db as PlatformDatabase,
    'drill_ai_failover',
    { aggregateId: ids.ai },
    () => FIXED_NOW,
    ports,
  );
  const third = await runChaosDrillRead(
    pat.db as PlatformDatabase,
    'drill_ai_failover',
    { aggregateId: ids.ai },
    () => FIXED_NOW,
    ports,
  );
  assert.deepEqual(again, fixed);
  assert.deepEqual(third, fixed);
  const beforeRestart = await pat.request(
    'GET',
    `/api/v1/ai-workbench/forensics/chaos-ai-failover?aggregateId=${ids.ai}`,
  );
  const before = JSON.parse(beforeRestart.payload).data as Record<string, unknown>;
  await pat.restart();
  const afterRestart = await pat.request(
    'GET',
    `/api/v1/ai-workbench/forensics/chaos-ai-failover?aggregateId=${ids.ai}`,
  );
  assert.equal(afterRestart.statusCode, 200, afterRestart.payload);
  assert.deepEqual(
    normalizeReport(JSON.parse(afterRestart.payload).data as Record<string, unknown>),
    normalizeReport(before),
  );
});

async function assertImprovementFixture(
  world: World,
  tool: 'drill_subscription_fallback' | 'drill_ai_failover' | 'drill_notification_retry',
  key: 'aggregateId' | 'channelId',
  fixtureId: number,
  expectedCodes: readonly string[],
): Promise<void> {
  const report = await world.services.aiWorkbench.runChaosDrillTool(tool, { [key]: fixtureId });
  assert.equal(report.ok, true, `${tool}#${fixtureId} 应 ok:true：${JSON.stringify(report)}`);
  const improvements = report.improvements as Array<{
    improvementCode: string;
    message: string;
  }>;
  assert.deepEqual(
    improvements.map((item) => item.improvementCode),
    [...expectedCodes],
    `${tool}#${fixtureId} 改进项码`,
  );
  for (const item of improvements) {
    assert.equal(item.message, CHAOS_IMPROVEMENT_MESSAGES[item.improvementCode]);
  }
}

const IMPROVEMENT_CASES: Array<
  [
    'drill_subscription_fallback' | 'drill_ai_failover' | 'drill_notification_retry',
    'aggregateId' | 'channelId',
    string,
    string[],
  ]
> = [
  ['drill_subscription_fallback', 'aggregateId', 'subNoSnapshot', ['no_snapshot']],
  ['drill_subscription_fallback', 'aggregateId', 'subRecentFail', ['snapshot_failed_recently']],
  ['drill_subscription_fallback', 'aggregateId', 'subNoMembers', ['no_members']],
  ['drill_subscription_fallback', 'aggregateId', 'subAllDisabled', ['all_members_disabled']],
  ['drill_ai_failover', 'aggregateId', 'aiNoUsable', ['no_usable_candidate']],
  ['drill_ai_failover', 'aggregateId', 'aiSingleCandidate', ['single_candidate']],
  ['drill_ai_failover', 'aggregateId', 'aiSingleCredential', ['single_credential']],
  ['drill_ai_failover', 'aggregateId', 'aiCredentialMissing', ['credential_missing']],
  ['drill_notification_retry', 'channelId', 'email', ['channel_disabled']],
];

test('AC-12：九个改进项码与固定文案按条件派生，改进项存在时 ok 仍为 true', async (t) => {
  const world = await seedWorld(t);
  for (const [tool, key, idKey, expected] of IMPROVEMENT_CASES) {
    await assertImprovementFixture(world, tool, key, world.ids[idKey] as number, expected);
  }
});

async function assertTargetFailure(
  world: World,
  tool: 'drill_subscription_fallback' | 'drill_ai_failover' | 'drill_notification_retry',
  key: 'aggregateId' | 'channelId',
  id: number,
  code: string,
  message?: string,
): Promise<void> {
  const report = await world.services.aiWorkbench.runChaosDrillTool(tool, { [key]: id });
  assert.equal(report.ok, false, JSON.stringify(report));
  assert.deepEqual(report.scenarios, []);
  const errors = report.errors as Array<{
    step: string;
    errorCode: string;
    httpStatus: number;
    message: string;
  }>;
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.step, 'target');
  assert.equal(errors[0]?.errorCode, code);
  assert.equal(errors[0]?.httpStatus, 0);
  if (message) assert.equal(errors[0]?.message, message);
  assert.match(String(report.summary), /未通过：/);
}

const KIND_SUB = '目标对象类型不符（需要「订阅聚合」类聚合）';
const KIND_AI = '目标对象类型不符（需要「AI 网关」类聚合）';
const KIND_CH = '渠道类型不受支持（需要 Webhook 或邮件）';
const DISABLED_MSG = '目标已停用，演练未执行';
const EXPIRED_MSG = '目标已到期，演练未执行';
type TargetTool = 'drill_subscription_fallback' | 'drill_ai_failover' | 'drill_notification_retry';
type TargetKey = 'aggregateId' | 'channelId';

function targetFailureCases(world: World): Array<[TargetTool, TargetKey, number, string, string?]> {
  const { ids } = world;
  const sub = 'drill_subscription_fallback' as const;
  const ai = 'drill_ai_failover' as const;
  const notify = 'drill_notification_retry' as const;
  return [
    [sub, 'aggregateId', 999_999, 'target_not_found'],
    [ai, 'aggregateId', 999_999, 'target_not_found'],
    [notify, 'channelId', 999_999, 'target_not_found'],
    [sub, 'aggregateId', ids.ai as number, 'target_kind_mismatch', KIND_SUB],
    [ai, 'aggregateId', ids.sub as number, 'target_kind_mismatch', KIND_AI],
    [notify, 'channelId', ids.subNoMembers as number, 'target_kind_mismatch', KIND_CH],
    [notify, 'channelId', ids.channelInvalid as number, 'target_kind_mismatch', KIND_CH],
    [sub, 'aggregateId', ids.subDisabled as number, 'target_disabled', DISABLED_MSG],
    [ai, 'aggregateId', ids.aiDisabled as number, 'target_disabled', DISABLED_MSG],
    [sub, 'aggregateId', ids.subExpired as number, 'target_expired', EXPIRED_MSG],
    [ai, 'aggregateId', ids.aiExpired as number, 'target_expired', EXPIRED_MSG],
  ];
}

test('AC-07：目标类失败类别（不存在 / 类型不符 / 停用 / 到期 / 异常渠道类型）与隐藏聚合照常演练', async (t) => {
  const world = await seedWorld(t);
  for (const [tool, key, id, code, message] of targetFailureCases(world)) {
    await assertTargetFailure(world, tool, key, id, code, message);
  }
  const hidden = await world.services.aiWorkbench.runChaosDrillTool('drill_subscription_fallback', {
    aggregateId: world.ids.subHidden,
  });
  assert.equal(hidden.ok, true, JSON.stringify(hidden));
  assert.equal((hidden.scenarios as unknown[]).length, 5);
});

test('AC-06：真实兜底代码驱动证据（调用序 / 凭据槽位 / 队列尝试）与机制不符注入', async (t) => {
  const world = await seedWorld(t);
  const subShared = createChaosSubscriptionSandbox({ baseNowMs: FIXED_NOW, mode: 'shared' });
  assert.ok(subShared);
  const ns = createChaosSubscriptionSandbox({ baseNowMs: FIXED_NOW, mode: 'no_snapshot' });
  assert.ok(ns);
  const staleOutcome = await subShared.build(FIXED_NOW);
  assert.equal(staleOutcome.kind, 'ok');
  if (staleOutcome.kind === 'ok') assert.equal(staleOutcome.cache, 'stale');
  assert.equal(subShared.engineQueries().length, 1);
  const failOutcome = await ns.build(FIXED_NOW);
  assert.equal(failOutcome.kind, 'error');
  assert.equal(ns.engineCalls(), 2);
  assert.equal(ns.engineQueries()[1]?.ignoreFailedRemoteSub, true);
  subShared.close();
  ns.close();
  const aiSandbox = createChaosAiSandbox({
    scene: 'upstream_failover',
    baseNowMs: FIXED_NOW,
  });
  const aiOutcome = await aiSandbox.run();
  assert.equal(aiOutcome.kind, 'success');
  assert.deepEqual(
    aiSandbox.requests().map((item) => item.credentialSlot),
    ['a1', 'a2', 'b1'],
  );
  assert.ok(aiSandbox.requests().every((item) => item.originOk));
  aiSandbox.close();
  const notify = createChaosNotificationSandbox({
    scene: 'retry_then_success',
    channelType: 'webhook',
    baseNowMs: FIXED_NOW,
  });
  const notifyOutcome = await notify.run();
  assert.equal(notifyOutcome.kind, 'finished');
  if (notifyOutcome.kind === 'finished') {
    assert.equal(notifyOutcome.attempts, 3);
    assert.equal(notifyOutcome.calls, 3);
    assert.equal(notifyOutcome.records, 1);
  }
  await assertAiMechanismFailure(world);
});

async function assertAiMechanismFailure(world: World): Promise<void> {
  const { services, ids } = world;
  const originalFactory = services.chaosDrill.aiSandbox;
  services.chaosDrill.aiSandbox = (input) =>
    input.scene === 'upstream_failover'
      ? createChaosAiSandbox({ ...input, script: { a1: 'ok' } })
      : (originalFactory?.(input) ?? null);
  try {
    const report = await services.aiWorkbench.runChaosDrillTool('drill_ai_failover', {
      aggregateId: ids.ai,
    });
    assert.equal(report.ok, false);
    const scenarios = report.scenarios as Array<{ scene: string; passed: boolean }>;
    assert.deepEqual(
      scenarios.map((item) => [item.scene, item.passed]),
      [
        ['upstream_failover', false],
        ['credential_failover', true],
        ['non_retryable_stop', true],
        ['all_candidates_failed', true],
      ],
    );
    const errors = report.errors as Array<{
      step: string;
      errorCode: string;
      httpStatus: number;
    }>;
    assert.deepEqual(
      errors.map((item) => [item.step, item.errorCode, item.httpStatus]),
      [['upstream_failover', 'mechanism_failed', 0]],
    );
    assert.match(String(report.summary), /未通过：3\/4 个场景通过/);
  } finally {
    services.chaosDrill.aiSandbox = originalFactory;
  }
}
