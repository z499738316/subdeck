/*
 * AI 工作台 Phase 4 批 3 混沌自检：运行时信封、真实会话 / 触发器端到端、会话工具清单、
 * 三入口 SQL 白名单、超时 / abort 关库、真实 10 秒预算、伪造请求头 / 环境变量、
 * 默认端口与 m-1 runtime 形状静态锁定、三层词表逐键核对（返工 C3 / m-1 / m-2）。
 * 临时 DATA_DIR 用后清理；受控模型 stub 仅测试进程内注入，不真实外发。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import {
  CHAOS_ERROR_MESSAGES,
  CHAOS_IMPROVEMENT_MESSAGES,
} from '../src/modules/ai-workbench/forensics/chaos-copy.js';
import { CHAOS_TEMPLATES } from '../src/modules/ai-workbench/forensics/chaos-templates.js';
import { CHAOS_TOTAL_BUDGET_MS } from '../src/modules/ai-workbench/forensics/chaos-common.js';
import { createChaosDrillPorts } from '../src/modules/ai-workbench/forensics/chaos-drills.js';
import {
  CHAOS_AI_KEY_A1,
  CHAOS_AI_KEY_A2,
  CHAOS_AI_KEY_B1,
} from '../src/modules/ai-workbench/forensics/chaos-sandbox-ai.js';
import {
  assertChaosAiRuntimeShape,
  buildIsolatedRuntime,
  type FailureLog,
  type StubFlags,
} from '../src/modules/ai-workbench/forensics/chaos-sandbox-ai-runtime.js';
import { createChaosSubscriptionSandbox } from '../src/modules/ai-workbench/forensics/chaos-sandbox-subscription.js';
import { CHAOS_TOOL_NAMES } from '../src/modules/ai-workbench/forensics/chaos-tool-names.js';
import type {
  ChaosDrillPorts,
  ChaosSubscriptionInstance,
} from '../src/modules/ai-workbench/forensics/chaos-types.js';
import { buildToolResultEnvelope } from '../src/modules/ai-workbench/runtime/prompts.js';
import { AI_WORKBENCH_CHAOS_SCHEMAS } from '../src/http/fastify/contracts/ai-workbench-chaos-contracts.js';
import { setOutboundFetchImpl } from '../src/infra/outbound-http.js';
import { launchTriggerRun } from '../src/modules/ai-workbench/triggers/launch.js';
import { resetSchedulerEvalState } from '../src/modules/ai-workbench/triggers/scheduler.js';
import { insertTrigger } from '../src/modules/ai-workbench/triggers/store.js';
import { scanSensitive } from '../src/modules/ai-workbench/tools/projection.js';
import {
  isSensitiveFreeTextKey,
  isSensitiveKey,
  PARAM_KEY_PATTERN,
} from '../src/shared/version-redaction-text.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';
import type { PlatformDatabase } from '../src/types/db.js';

const PREFIX = 'aiwb-p4b3-';
const FIXED_NOW = Date.UTC(2026, 0, 1);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const iso = (ms: number): string => new Date(ms).toISOString();

type PatCtx = Awaited<ReturnType<typeof createPatContext>>;
type Services = { aiWorkbench: AiWorkbenchPort; chaosDrill: ChaosDrillPorts };
type ChaosTool = (typeof CHAOS_TOOL_NAMES)[number];

interface World {
  pat: PatCtx;
  db: PlatformDatabase;
  services: Services;
  ids: Record<string, number>;
}

function dbOf(pat: PatCtx): PlatformDatabase {
  return pat.db as unknown as PlatformDatabase;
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
    collection?: string;
    config?: unknown;
  } = {},
): number {
  const row = db
    .prepare(
      `INSERT INTO aggregates (slug, name, collection, config, enabled, revision, created_at, updated_at, kind, hidden)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 0)`,
    )
    .run(
      `${PREFIX}agg-${Math.random().toString(36).slice(2, 10)}`,
      overrides.name ?? `${PREFIX}聚合`,
      overrides.collection ?? '',
      JSON.stringify(overrides.config ?? {}),
      overrides.enabled ?? 1,
      iso(FIXED_NOW),
      iso(FIXED_NOW),
      overrides.kind ?? 'substore',
    );
  return Number(row.lastInsertRowid);
}

function insertResource(
  db: PlatformDatabase,
  enabled = 1,
): { id: number; model: string; mapping: string } {
  const model = `${PREFIX}model-${Math.random().toString(36).slice(2, 7)}`;
  const mapping = `${model}-map`;
  const endpoint = { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' };
  const models = [
    { model, mappings: [mapping], enabled: true, type: 'chat', endpoints: [endpoint] },
  ];
  const row = db
    .prepare(
      `INSERT INTO resources (slug, name, kind, content, enabled, revision, created_at, updated_at,
         ai_protocol, ai_model, ai_auth, ai_models, ai_endpoints)
       VALUES (?, ?, 'ai_model', '', ?, 1, ?, ?, 'anthropic', ?, 'auto', ?, '[]')`,
    )
    .run(
      `${PREFIX}res-${Math.random().toString(36).slice(2, 10)}`,
      `${PREFIX}模型`,
      enabled,
      iso(FIXED_NOW),
      iso(FIXED_NOW),
      model,
      JSON.stringify(models),
    );
  return { id: Number(row.lastInsertRowid), model, mapping };
}

function insertKey(db: PlatformDatabase, resourceId: number): void {
  db.prepare(
    `INSERT INTO ai_upstream_keys (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
     VALUES (?, ?, 'fixture-not-a-cipher', 'fixture-prefix', 1, 10, 0, ?)`,
  ).run(resourceId, `${PREFIX}key`, iso(FIXED_NOW));
}

function insertChannel(
  db: PlatformDatabase,
  options: { name?: string; type?: string; enabled?: number } = {},
): number {
  const row = db
    .prepare(
      `INSERT INTO notification_channels (name, type, enabled, config_encrypted, created_at, updated_at)
       VALUES (?, ?, ?, 'fixture-cipher', ?, ?)`,
    )
    .run(
      options.name ?? `${PREFIX}渠道`,
      options.type ?? 'webhook',
      options.enabled ?? 1,
      iso(FIXED_NOW),
      iso(FIXED_NOW),
    );
  return Number(row.lastInsertRowid);
}

function seedSub(
  db: PlatformDatabase,
  options: {
    name?: string;
    members?: Array<[string, number]>;
    snapshot?: boolean;
    enabled?: number;
  } = {},
): number {
  const members = options.members ?? [[`${PREFIX}m-${Math.random().toString(36).slice(2, 7)}`, 1]];
  const id = insertAggregate(db, {
    name: options.name ?? `${PREFIX}订阅聚合`,
    kind: 'substore',
    enabled: options.enabled ?? 1,
    config: { subscriptions: members.map((item) => item[0]) },
  });
  for (const [name, enabled] of members) {
    db.prepare('INSERT INTO subscription_states (name, enabled, updated_at) VALUES (?, ?, ?)').run(
      name,
      enabled,
      iso(FIXED_NOW),
    );
  }
  if (options.snapshot !== false) {
    db.prepare(
      `INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at, last_error, last_failed_at)
       VALUES (?, 'yaml', 'fixture-signature', 'fixture-snapshot-content', ?, NULL, NULL)`,
    ).run(id, iso(FIXED_NOW - 60_000));
  }
  return id;
}

function seedAi(
  db: PlatformDatabase,
  resources: Array<{ id: number; model: string; mapping: string }>,
  enabled = 1,
): number {
  const targets = resources.map((resource) => ({
    resourceId: resource.id,
    model: resource.model,
    mapping: resource.mapping,
    type: 'chat',
    priority: 10,
    weight: 10,
  }));
  return insertAggregate(db, {
    name: `${PREFIX}AI 聚合`,
    kind: 'ai',
    enabled,
    config: { mode: 'primary_backup', targets },
  });
}

function seedFixtures(db: PlatformDatabase): Record<string, number> {
  const ids: Record<string, number> = {
    subClean: seedSub(db, {
      name: `${PREFIX}订阅聚合`,
      members: [
        [`${PREFIX}sub-a`, 1],
        [`${PREFIX}sub-b`, 0],
      ],
    }),
    subImprove: seedSub(db, { snapshot: false }),
    subDisabled: seedSub(db, { enabled: 0 }),
  };
  const resA = insertResource(db);
  const resB = insertResource(db);
  const resC = insertResource(db, 0);
  insertKey(db, resA.id);
  insertKey(db, resA.id);
  insertKey(db, resB.id);
  ids.aiClean = seedAi(db, [resA, resB]);
  ids.aiImprove = seedAi(db, [resA, resB, resC]);
  const disabledA = insertResource(db);
  insertKey(db, disabledA.id);
  ids.aiDisabled = seedAi(db, [disabledA], 0);
  ids.webhook = insertChannel(db, { name: `${PREFIX}webhook`, type: 'webhook', enabled: 1 });
  ids.email = insertChannel(db, { name: `${PREFIX}email`, type: 'email', enabled: 0 });
  return ids;
}

async function makeWorld(t: TestContext): Promise<World> {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(pat.app.routeManifest),
    db,
  });
  const services = servicesOf(pat);
  const ids = seedFixtures(db);
  return { pat, db, services, ids };
}

/* ------------------------- C3-1 运行时信封九例 ------------------------- */

interface EnvelopeExpect {
  improvement?: string;
  error?: string;
}

function envelopeCases(world: World): Array<[ChaosTool, Record<string, unknown>, EnvelopeExpect]> {
  const { ids } = world;
  return [
    ['drill_subscription_fallback', { aggregateId: ids.subClean }, {}],
    [
      'drill_subscription_fallback',
      { aggregateId: ids.subImprove },
      { improvement: 'no_snapshot' },
    ],
    ['drill_subscription_fallback', { aggregateId: ids.subDisabled }, { error: 'target_disabled' }],
    ['drill_ai_failover', { aggregateId: ids.aiClean }, {}],
    ['drill_ai_failover', { aggregateId: ids.aiImprove }, { improvement: 'credential_missing' }],
    ['drill_ai_failover', { aggregateId: ids.aiDisabled }, { error: 'target_disabled' }],
    ['drill_notification_retry', { channelId: ids.webhook }, {}],
    ['drill_notification_retry', { channelId: ids.email }, { improvement: 'channel_disabled' }],
    ['drill_notification_retry', { channelId: 999_999 }, { error: 'target_not_found' }],
  ];
}

function assertAiEnvelopeKeys(parsed: Record<string, unknown>): void {
  assert.equal(parsed.placeholderMode, true, 'placeholderMode 恒 true');
  assert.equal(typeof parsed.backupSlot, 'boolean', 'backupSlot 可读');
  const scenarios = parsed.scenarios as Array<Record<string, unknown>>;
  assert.ok(scenarios.length === 0 || scenarios.length === 4);
  for (const scenario of scenarios) {
    assert.equal(typeof scenario.slotFailures, 'number', 'slotFailures 未被屏蔽');
  }
  for (const oldKey of ['credentialSimulated', 'backupCredential', 'credentialFailures']) {
    assert.equal(textHas(parsed, oldKey), false, `报告不含旧键 ${oldKey}`);
  }
}

function textHas(value: unknown, needle: string): boolean {
  return JSON.stringify(value).includes(needle);
}

async function assertEnvelopeCase(
  world: World,
  tool: ChaosTool,
  args: Record<string, unknown>,
  expected: EnvelopeExpect,
): Promise<void> {
  const report = await world.services.aiWorkbench.runChaosDrillTool(tool, args);
  const built = buildToolResultEnvelope({ seq: 1, tool, result: report });
  assert.ok(built, `${tool} ${JSON.stringify(args)} 经信封不得被屏蔽`);
  const parsed = JSON.parse(String(built.envelope.content)) as Record<string, unknown>;
  assert.equal(parsed.ok, report.ok);
  assert.equal(parsed.summary, report.summary);
  const parsedTarget = parsed.target as Record<string, unknown>;
  assert.equal(parsedTarget.kind, (report.target as Record<string, unknown>).kind);
  assert.ok(parsedTarget.kind === 'aggregate' || parsedTarget.kind === 'channel');
  assert.equal(Object.hasOwn(parsedTarget, 'type'), false, '旧 target.type 不再出现');
  assert.equal(textHas(parsed, '⟦••••⟧'), false, '无整值替换占位符');
  assert.equal(textHas(parsed, 'sk-'), false, '无凭据样式');
  assert.deepEqual(scanSensitive(parsed), []);
  const errors = parsed.errors as Array<{ errorCode: string; message: string }>;
  const improvements = parsed.improvements as Array<{ improvementCode: string; message: string }>;
  if (expected.error) {
    assert.equal(errors.length, 1);
    assert.equal(errors[0]?.errorCode, expected.error);
    assert.equal(errors[0]?.message, CHAOS_ERROR_MESSAGES[expected.error]);
    assert.deepEqual(improvements, []);
  } else if (expected.improvement) {
    assert.deepEqual(errors, []);
    assert.equal(report.ok, true);
    assert.ok(improvements.some((item) => item.improvementCode === expected.improvement));
    for (const item of improvements) {
      assert.equal(item.message, CHAOS_IMPROVEMENT_MESSAGES[item.improvementCode]);
    }
  } else {
    assert.equal(report.ok, true);
    assert.deepEqual(errors, []);
    assert.deepEqual(improvements, []);
  }
  if (tool === 'drill_ai_failover') assertAiEnvelopeKeys(parsed);
}

async function assertEnvelopeClosed(world: World): Promise<void> {
  const report = await world.services.aiWorkbench.runChaosDrillTool('drill_subscription_fallback', {
    aggregateId: world.ids.subClean,
  });
  const target = report.target as Record<string, unknown>;
  for (const [name, label] of [
    ['sk-secretvalue123456', 'sk-'],
    ['Bearer abcdef123456', 'Bearer '],
    ['token=secretvalue123456', 'token='],
  ] as const) {
    const forged = { ...report, target: { ...target, name } };
    assert.equal(
      buildToolResultEnvelope({ seq: 1, tool: 'drill_subscription_fallback', result: forged }),
      undefined,
      `真实凭据样式 ${label} 仍失败关闭`,
    );
  }
}

test('C3-1：三工具 × 三例经真实 buildToolResultEnvelope 非空可读，三新键未被屏蔽，凭据样式仍 closed', async (t) => {
  const world = await makeWorld(t);
  for (const [tool, args, expected] of envelopeCases(world)) {
    await assertEnvelopeCase(world, tool, args, expected);
  }
  await assertEnvelopeClosed(world);
  // 旧键复现：目标对象只带 type 时仍被信封保留键剥除。
  const legacy = buildToolResultEnvelope({
    seq: 9,
    tool: 'drill_subscription_fallback',
    result: { target: { type: 'aggregate', kind: 'aggregate', id: 1, name: '' } },
  });
  assert.ok(legacy);
  const legacyParsed = JSON.parse(String(legacy.envelope.content)) as {
    target: Record<string, unknown>;
  };
  assert.equal(Object.hasOwn(legacyParsed.target, 'type'), false);
  assert.equal(legacyParsed.target.kind, 'aggregate');
});

/* ------------------- 受控模型 stub 与运行等待公共辅助 ------------------- */

interface ModelStep {
  content?: string;
  toolCalls?: Array<{ name: string; args: unknown }>;
}

interface ModelCallRecord {
  url: string;
  body: {
    messages?: unknown[];
    tools?: Array<{ function?: { name?: string } }>;
  };
}

interface ModelStub {
  calls: ModelCallRecord[];
  restore(): void;
}

function modelResponse(step: ModelStep): Response {
  const toolCalls = step.toolCalls?.map((call, index) => ({
    id: `tc${index}`,
    type: 'function',
    function: { name: call.name, arguments: JSON.stringify(call.args) },
  }));
  const payload = {
    choices: [
      {
        finish_reason: toolCalls?.length ? 'tool_calls' : 'stop',
        message: { content: step.content ?? '', tool_calls: toolCalls },
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  };
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function installModelStub(t: TestContext, script: ModelStep[]): ModelStub {
  const calls: ModelCallRecord[] = [];
  let index = 0;
  setOutboundFetchImpl(((input: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as ModelCallRecord['body'];
    calls.push({ url: String(input), body });
    const step = script[Math.min(index, script.length - 1)] ?? { content: '完成' };
    index += 1;
    return Promise.resolve(modelResponse(step));
  }) as never);
  t.after(() => setOutboundFetchImpl(null));
  return { calls, restore: () => setOutboundFetchImpl(null) };
}

async function configureAi(pat: PatCtx): Promise<void> {
  const response = await pat.request('PUT', '/api/v1/ai-workbench/config', {
    body: {
      aiBaseUrl: 'https://upstream.invalid/v1',
      aiModel: 'unit-model',
      apiKey: 'unit-test-key',
    },
  });
  assert.equal(response.statusCode, 200, response.payload);
}

async function waitForRun(db: PlatformDatabase, runId: number, timeoutMs = 5_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = db.prepare('SELECT status FROM ai_workbench_runs WHERE id = ?').get(runId) as
      { status: string } | undefined;
    if (row && row.status !== 'running') return row.status;
    if (Date.now() > deadline) throw new Error(`运行 ${runId} 未在 ${timeoutMs}ms 内终态`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function assertNoCredentialLeak(text: string, label: string): void {
  for (const sentinel of [
    CHAOS_AI_KEY_A1,
    CHAOS_AI_KEY_A2,
    CHAOS_AI_KEY_B1,
    'chaos-drill-placeholder-credential',
    'fixture-prefix',
    'fixture-not-a-cipher',
    'fixture-cipher',
  ]) {
    assert.equal(text.includes(sentinel), false, `${label} 泄漏凭据样式 ${sentinel.slice(0, 12)}`);
  }
  assert.equal(/(?:^|[^A-Za-z])sk-|\bBearer\s/.test(text), false, `${label} 无凭据样式`);
}

function assertModelContext(calls: ModelCallRecord[], label: string): void {
  assert.ok(calls.length >= 2, `${label} 至少两轮模型调用`);
  assert.ok(
    calls.every((call) => call.url.startsWith('https://upstream.invalid/v1/')),
    '仅受控桩',
  );
  const context = JSON.stringify(calls[1]?.body.messages ?? []);
  for (const needle of [
    'credential_missing',
    'channel_disabled',
    'improvementCode',
    'placeholderMode',
    'backupSlot',
    'slotFailures',
    '通过，5 个场景全部通过',
    '通过，4 个场景全部通过',
  ]) {
    assert.ok(context.includes(needle), `${label} 模型上下文缺少 ${needle}`);
  }
  assertNoCredentialLeak(context, `${label} 模型上下文`);
}

async function startConversationRun(world: World, content: string): Promise<number> {
  const created = await world.pat.request('POST', '/api/v1/ai-workbench/conversations', {
    body: { title: '混沌演练会话' },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const conversationId = (JSON.parse(created.payload) as { data: { id: number } }).data.id;
  const started = await world.pat.request(
    'POST',
    `/api/v1/ai-workbench/conversations/${conversationId}/messages`,
    { body: { content, agent: '值班诊断员' } },
  );
  assert.equal(started.statusCode, 202, started.payload);
  return (JSON.parse(started.payload) as { data: { id: number } }).data.id;
}

function conversationScript(ids: Record<string, number>): ModelStep[] {
  return [
    {
      content: '',
      toolCalls: [
        { name: 'drill_subscription_fallback', args: { aggregateId: ids.subClean } },
        { name: 'drill_ai_failover', args: { aggregateId: ids.aiImprove } },
        { name: 'drill_notification_retry', args: { channelId: ids.email } },
      ],
    },
    { content: '演练完成：credential_missing / channel_disabled。' },
  ];
}

async function assertConversationToolCalls(world: World, runId: number): Promise<void> {
  const response = await world.pat.request(
    'GET',
    `/api/v1/ai-workbench/runs/${runId}/tool-calls?limit=20`,
  );
  assert.equal(response.statusCode, 200, response.payload);
  const rows = (JSON.parse(response.payload) as { data: Array<Record<string, unknown>> }).data;
  assert.equal(rows.length, 3, '三个演练工具调用均落事件');
  assert.deepEqual(rows.map((row) => row.tool).sort(), [...CHAOS_TOOL_NAMES].sort());
  for (const row of rows) {
    assert.equal(row.ok, true, `${String(row.tool)} 应成功`);
    assert.equal(row.failure, null, `${String(row.tool)} 不得 closed / failure`);
  }
}

/* ---------------- C3-2 真实会话与触发器来源端到端常驻用例 ---------------- */

test('C3-2：真实会话运行三工具成功可读、模型上下文含改进项与固定摘要、无凭据泄漏', async (t) => {
  const world = await makeWorld(t);
  await configureAi(world.pat);
  const stub = installModelStub(t, conversationScript(world.ids));
  const runId = await startConversationRun(world, '请演练三类兜底');
  assert.equal(await waitForRun(world.db, runId), 'completed');
  const run = world.db
    .prepare('SELECT source, tool_calls FROM ai_workbench_runs WHERE id = ?')
    .get(runId) as { source: string; tool_calls: number };
  assert.equal(run.source, 'conversation');
  assert.equal(run.tool_calls, 3);
  await assertConversationToolCalls(world, runId);
  assertModelContext(stub.calls, '会话');
});

async function triggerSetup(world: World): Promise<{ id: number }> {
  resetSchedulerEvalState();
  return insertTrigger(world.db, {
    name: '混沌演练触发器',
    type: 'cron',
    schedule: '0 9 * * *',
    event_key: null,
    filter: '{}',
    agent_id: null,
    prompt_template: '演练 {{triggerName}}',
    delivery: '{}',
    dedupe: '{}',
    enabled: 1,
    createdBy: 'test',
    now: 1000,
  });
}

function triggerScript(ids: Record<string, number>): ModelStep[] {
  return [
    {
      content: '',
      toolCalls: [
        { name: 'drill_subscription_fallback', args: { aggregateId: ids.subClean } },
        { name: 'drill_subscription_fallback', args: { aggregateId: ids.subDisabled } },
        { name: 'drill_ai_failover', args: { aggregateId: ids.aiImprove } },
        { name: 'drill_notification_retry', args: { channelId: ids.email } },
      ],
    },
    { content: '演练摘要：target_disabled / credential_missing / channel_disabled。' },
  ];
}

function triggerLaunchDeps(
  world: World,
  audits: Array<Record<string, unknown>>,
  notified: Array<{ runId: number; status: string; summary: string }>,
) {
  return {
    db: world.db,
    clock: () => FIXED_NOW,
    audit: { write: (entry: unknown) => void audits.push(entry as Record<string, unknown>) },
    warn: () => undefined,
    readAiConfig: () => ({
      baseUrl: 'https://upstream.invalid/v1',
      model: 'unit-model',
      apiKey: 'unit-test-key',
    }),
    runner: (input: Parameters<AiWorkbenchPort['runTriggerDiagnostic']>[0]) =>
      world.services.aiWorkbench.runTriggerDiagnostic(input),
    agentIdFor: () => {
      const row = world.db
        .prepare("SELECT id FROM ai_workbench_agents WHERE name = '值班诊断员' AND enabled = 1")
        .get() as { id: number } | undefined;
      return row ? Number(row.id) : null;
    },
    notify: (input: { runId: number; status: string; summary: string }) =>
      void notified.push({ runId: input.runId, status: input.status, summary: input.summary }),
  };
}

function triggerLaunchInput(triggerId: number) {
  return {
    triggerId,
    triggerName: '混沌演练触发器',
    triggerType: 'cron' as const,
    promptTemplate: '演练 {{triggerName}}',
    agentId: null,
    deliveryText: '{}',
    eventKey: null,
    eventObjectId: null,
    eventObjectTypeName: '',
  };
}

async function assertTriggerRun(world: World): Promise<number> {
  const trigger = await triggerSetup(world);
  const audits: Array<Record<string, unknown>> = [];
  const notified: Array<{ runId: number; status: string; summary: string }> = [];
  const run = await launchTriggerRun(
    triggerLaunchDeps(world, audits, notified) as never,
    triggerLaunchInput(trigger.id) as never,
  );
  assert.ok(run, '触发器发起成功');
  assert.equal(await waitForRun(world.db, run.id), 'completed');
  const row = world.db
    .prepare('SELECT source, conversation_id FROM ai_workbench_runs WHERE id = ?')
    .get(run.id) as { source: string; conversation_id: number | null };
  assert.equal(row.source, 'trigger');
  assert.equal(row.conversation_id, null);
  assert.equal(notified.length, 1);
  assert.equal(notified[0]?.status, 'completed');
  assert.match(String(notified[0]?.summary), /credential_missing/);
  assert.match(String(notified[0]?.summary), /channel_disabled/);
  const events = world.db
    .prepare(
      "SELECT payload FROM ai_workbench_run_events WHERE run_id = ? AND type = 'tool.call.finished'",
    )
    .all(run.id) as Array<{ payload: string }>;
  assert.equal(events.length, 4, '触发器来源四调用事件（含错误报告）');
  for (const event of events) {
    const payload = JSON.parse(event.payload) as { ok?: boolean; failure?: string | null };
    assert.equal(payload.ok, true);
    assert.equal(payload.failure, null, '不得 closed / failure');
  }
  return run.id;
}

test('C3-2：触发器来源（source=trigger）三工具成功可读，模型上下文含 errorCode/改进项/摘要，通知桩摘要可基于报告', async (t) => {
  const world = await makeWorld(t);
  await configureAi(world.pat);
  const stub = installModelStub(t, triggerScript(world.ids));
  const runId = await assertTriggerRun(world);
  assertModelContext(stub.calls, '触发器');
  const context = JSON.stringify(stub.calls[1]?.body.messages ?? []);
  assert.ok(context.includes('errorCode'), '触发器模型上下文含 errorCode');
  assert.ok(context.includes('target_disabled'), '触发器模型上下文含 target_disabled');
  const run = world.db.prepare('SELECT input FROM ai_workbench_runs WHERE id = ?').get(runId) as {
    input: string;
  };
  assertNoCredentialLeak(run.input, '触发器运行输入');
});

/* ---------------- C3-4 会话层停用工具不在模型工具清单 ---------------- */

function toolNamesOfCall(call: ModelCallRecord | undefined): string[] {
  return (call?.body.tools ?? []).map((item) => String(item.function?.name ?? ''));
}

async function toggleCapability(world: World, tool: string, enabled: boolean): Promise<void> {
  const response = await world.pat.request('PATCH', `/api/v1/ai-workbench/capabilities/${tool}`, {
    body: { enabled },
  });
  assert.equal(response.statusCode, 200, response.payload);
}

test('C3-4：会话层停用能力后模型工具清单不含该工具（真实 run-launch / run-loop 路径）', async (t) => {
  const world = await makeWorld(t);
  await configureAi(world.pat);
  const stub = installModelStub(t, [{ content: '完成' }, { content: '完成' }]);
  await toggleCapability(world, 'drill_ai_failover', false);
  const offRun = await startConversationRun(world, '列出可用工具');
  assert.equal(await waitForRun(world.db, offRun), 'completed');
  const offTools = toolNamesOfCall(stub.calls[0]);
  assert.equal(offTools.includes('drill_ai_failover'), false, '停用工具不在模型工具清单');
  assert.ok(offTools.includes('drill_subscription_fallback'));
  assert.ok(offTools.includes('drill_notification_retry'));
  await toggleCapability(world, 'drill_ai_failover', true);
  const onRun = await startConversationRun(world, '再次列出可用工具');
  assert.equal(await waitForRun(world.db, onRun), 'completed');
  const onTools = toolNamesOfCall(stub.calls[1]);
  for (const tool of CHAOS_TOOL_NAMES) assert.ok(onTools.includes(tool), `启用后含 ${tool}`);
});

/* ---------------- C3-5 三入口 SQL 白名单与零敏感列 ---------------- */

const EVAL_TABLES = [
  'aggregates',
  'resources',
  'subscription_states',
  'subscription_content_cache',
  'ai_upstream_keys',
  'notification_channels',
];

interface SqlSpy {
  sqls: string[];
  restore(): void;
}

function spySql(db: PlatformDatabase): SqlSpy {
  const original = db.prepare.bind(db);
  const sqls: string[] = [];
  (db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
    sqls.push(sql);
    return original(sql);
  };
  return {
    sqls,
    restore: () => {
      (db as unknown as { prepare: (sql: string) => unknown }).prepare = original;
    },
  };
}

function assertReadOnlySqlPhase(sqls: string[], label: string): void {
  assert.ok(sqls.length > 0, `${label} SQL spy 捕获到语句`);
  const evalPattern = new RegExp(`FROM\\s+(?:${EVAL_TABLES.join('|')})\\b`, 'i');
  assert.ok(
    sqls.some((sql) => /FROM aggregates\b/i.test(sql) && /\bcollection\b/.test(sql)),
    `${label} 评估读取 aggregates（含 collection 列）`,
  );
  assert.ok(
    sqls.some((sql) => /FROM resources\b/i.test(sql)),
    `${label} 读取 resources`,
  );
  assert.ok(
    sqls.some((sql) => /FROM notification_channels\b/i.test(sql)),
    `${label} 读取 notification_channels`,
  );
  for (const sql of sqls) {
    assert.doesNotMatch(
      sql,
      /key_cipher|key_prefix|config_encrypted|access_token/i,
      `${label} 零敏感列：${sql}`,
    );
    if (!evalPattern.test(sql)) continue;
    assert.match(sql, /^\s*SELECT\b/i, `${label} 评估表仅 SELECT：${sql}`);
    assert.doesNotMatch(
      sql,
      /SELECT\s+\*|key_cipher|key_prefix|config_encrypted|access_token|\bslug\b|\bcontent\b|\bsignature\b/i,
      `${label} 禁整行 / 敏感列：${sql}`,
    );
  }
  for (const sql of sqls) {
    if (/^\s*SELECT\b/i.test(sql)) continue;
    assert.doesNotMatch(
      sql,
      new RegExp(
        `\\b(?:INSERT\\s+INTO|UPDATE|DELETE\\s+FROM)\\s+(?:${EVAL_TABLES.join('|')})\\b`,
        'i',
      ),
      `${label} 业务表零写：${sql}`,
    );
    const table =
      /^(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+([a-z_]+)/i.exec(
        sql.trim(),
      )?.[1];
    assert.ok(table, `${label} 可识别非只读目标表：${sql}`);
    assert.match(
      table,
      /^(?:ai_workbench_|audit_logs$|ai_usage_counters$|ai_request_samples$|access_logs$|settings$)/,
      `${label} 非只读仅限运行链 / 审计表：${sql}`,
    );
  }
}

async function httpSqlPhase(world: World): Promise<string[]> {
  const spy = spySql(world.db);
  try {
    for (const url of [
      `/api/v1/ai-workbench/forensics/chaos-subscription?aggregateId=${world.ids.subClean}`,
      `/api/v1/ai-workbench/forensics/chaos-ai-failover?aggregateId=${world.ids.aiImprove}`,
      `/api/v1/ai-workbench/forensics/chaos-notification-retry?channelId=${world.ids.email}`,
    ]) {
      const response = await world.pat.request('GET', url);
      assert.equal(response.statusCode, 200, response.payload);
    }
    return [...spy.sqls];
  } finally {
    spy.restore();
  }
}

async function conversationSqlPhase(world: World, t: TestContext): Promise<string[]> {
  await configureAi(world.pat);
  const stub = installModelStub(t, conversationScript(world.ids));
  try {
    const created = await world.pat.request('POST', '/api/v1/ai-workbench/conversations', {
      body: { title: 'SQL spy 会话' },
    });
    const conversationId = (JSON.parse(created.payload) as { data: { id: number } }).data.id;
    const spy = spySql(world.db);
    try {
      const started = await world.pat.request(
        'POST',
        `/api/v1/ai-workbench/conversations/${conversationId}/messages`,
        { body: { content: '演练', agent: '值班诊断员' } },
      );
      const runId = (JSON.parse(started.payload) as { data: { id: number } }).data.id;
      assert.equal(await waitForRun(world.db, runId), 'completed');
      return [...spy.sqls];
    } finally {
      spy.restore();
    }
  } finally {
    stub.restore();
  }
}

test('C3-5：HTTP / 会话 / 触发器三入口 SQL 白名单与零敏感列', async (t) => {
  const world = await makeWorld(t);
  const httpSqls = await httpSqlPhase(world);
  assertReadOnlySqlPhase(httpSqls, 'HTTP');
  const convSqls = await conversationSqlPhase(world, t);
  assertReadOnlySqlPhase(convSqls, '会话');
  const trigSqls = await triggerSqlPhase(world, t);
  assertReadOnlySqlPhase(trigSqls, '触发器');
});

async function triggerSqlPhase(world: World, t: TestContext): Promise<string[]> {
  const stub = installModelStub(t, triggerScript(world.ids));
  try {
    const trigger = await triggerSetup(world);
    const audits: Array<Record<string, unknown>> = [];
    const notified: Array<{ runId: number; status: string; summary: string }> = [];
    const spy = spySql(world.db);
    try {
      const run = await launchTriggerRun(
        triggerLaunchDeps(world, audits, notified) as never,
        triggerLaunchInput(trigger.id) as never,
      );
      assert.ok(run, '触发器发起成功');
      assert.equal(await waitForRun(world.db, run.id), 'completed');
      return [...spy.sqls];
    } finally {
      spy.restore();
    }
  } finally {
    stub.restore();
  }
}

/* ---------------- C3-6/m-2 超时与 abort 后内存库关闭 ---------------- */

function captureSubInstances(
  services: Services,
  sharedScript: Array<'hang'>,
): ChaosSubscriptionInstance[] {
  const created: ChaosSubscriptionInstance[] = [];
  services.chaosDrill.subscriptionSandbox = (input) => {
    const instance = createChaosSubscriptionSandbox({
      ...input,
      ...(input.mode === 'shared' ? { script: { shared: sharedScript } } : {}),
    });
    if (instance) created.push(instance);
    return instance;
  };
  return created;
}

function assertAllClosed(created: ChaosSubscriptionInstance[], label: string): void {
  assert.equal(created.length, 3, `${label} 三个场景实例均创建`);
  for (const instance of created) {
    assert.equal(instance.row(), null, `${label} 实例关闭后内存库不可读（row=null）`);
  }
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('C3-6/m-2：超时与外部 abort 后订阅沙箱内存库关闭（挂起场景也关闭）', async (t) => {
  const world = await makeWorld(t);
  const original = { ...world.services.chaosDrill };
  try {
    world.services.chaosDrill.budgetMs = 80;
    const timeoutInstances = captureSubInstances(world.services, ['hang']);
    const report = await world.services.aiWorkbench.runChaosDrillTool(
      'drill_subscription_fallback',
      { aggregateId: world.ids.subClean },
    );
    assert.equal((report.errors as Array<{ errorCode: string }>)[0]?.errorCode, 'timeout');
    await delay(20);
    assertAllClosed(timeoutInstances, '超时');
    world.services.chaosDrill.budgetMs = 300;
    const abortInstances = captureSubInstances(world.services, ['hang']);
    const controller = new AbortController();
    const pending = world.services.aiWorkbench.runChaosDrillTool(
      'drill_subscription_fallback',
      { aggregateId: world.ids.subClean },
      controller.signal,
    );
    await delay(30);
    controller.abort();
    await delay(50);
    assertAllClosed(abortInstances, '外部 abort');
    await assert.rejects(pending);
  } finally {
    world.services.chaosDrill.budgetMs = original.budgetMs;
    world.services.chaosDrill.subscriptionSandbox = original.subscriptionSandbox;
  }
});

/* ---------------- C3-7 真实 10 秒预算等待超时 ---------------- */

test(
  'C3-7/AC-14：默认 10 秒总预算真实等待超时（预期约 10 秒，不缩短生产常量）',
  { timeout: 20_000 },
  async (t) => {
    const world = await makeWorld(t);
    const original = { ...world.services.chaosDrill };
    assert.equal(original.budgetMs, null, '默认端口 budgetMs=null（使用 10 秒常量）');
    const created = captureSubInstances(world.services, ['hang']);
    try {
      const started = Date.now();
      const report = await world.services.aiWorkbench.runChaosDrillTool(
        'drill_subscription_fallback',
        { aggregateId: world.ids.subClean },
      );
      const elapsed = Date.now() - started;
      assert.equal(report.ok, false);
      assert.equal((report.errors as Array<{ errorCode: string }>)[0]?.errorCode, 'timeout');
      assert.ok(elapsed >= 9_500, `实际耗时 ${elapsed}ms 应接近默认 10000ms`);
      assert.ok(elapsed <= 14_000, `实际耗时 ${elapsed}ms 不应明显超出默认预算`);
      assertAllClosed(created, '真实 10 秒超时');
    } finally {
      world.services.chaosDrill.subscriptionSandbox = original.subscriptionSandbox;
      world.services.chaosDrill.budgetMs = original.budgetMs;
    }
  },
);

/* ---------------- C3-8/U-04 伪造请求头 / query / 环境变量 ---------------- */

function normalizeReport(report: Record<string, unknown>): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(report)) as Record<string, unknown>;
  delete copy.checkedAt;
  delete copy.latencyMs;
  if (typeof copy.summary === 'string') {
    copy.summary = copy.summary.replace(/耗时 \d+ 毫秒/, '耗时 X 毫秒');
  }
  return copy;
}

function assertNoEnvOrHeaderReads(): void {
  const dir = path.join(REPO_ROOT, 'src/modules/ai-workbench/forensics');
  for (const file of fs.readdirSync(dir).filter((name) => name.startsWith('chaos-'))) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.doesNotMatch(
      source,
      /process\.env|request\.headers|req\.headers/,
      `${file} 不读环境或请求头`,
    );
  }
  const routes = fs.readFileSync(
    path.join(REPO_ROOT, 'src/http/fastify/routes/ai-workbench-routes.ts'),
    'utf8',
  );
  const index = routes.indexOf('function chaosDrillHandler');
  assert.ok(index >= 0, '路由存在 chaosDrillHandler');
  const chunk = routes.slice(index, index + 2_000);
  assert.doesNotMatch(chunk, /request\.headers|process\.env/, '混沌路由处理器不读请求头或环境变量');
}

test('C3-8/U-04：伪造请求头、query 与环境变量不改变演练行为（含静态负面）', async (t) => {
  const world = await makeWorld(t);
  const url = `/api/v1/ai-workbench/forensics/chaos-subscription?aggregateId=${world.ids.subClean}`;
  const baseline = normalizeReport(
    await world.services.aiWorkbench.runChaosDrillTool('drill_subscription_fallback', {
      aggregateId: world.ids.subClean,
    }),
  );
  const envKeys = [
    'SUB_DECK_CHAOS_BUDGET_MS',
    'SUB_DECK_CHAOS_SCENARIO',
    'SUB_DECK_CHAOS_INJECT',
    'CHAOS_DRILL_BUDGET_MS',
  ];
  const saved = new Map(envKeys.map((key) => [key, process.env[key]]));
  for (const key of envKeys) process.env[key] = '1';
  try {
    const forged = {
      'x-subdeck-chaos-scenario': 'timeout',
      'x-subdeck-chaos-budget-ms': '1',
      'x-subdeck-chaos-fault': 'hang',
      'x-chaos-inject': '1',
    };
    const http = await world.pat.request('GET', url, { headers: forged });
    assert.equal(http.statusCode, 200, http.payload);
    const data = JSON.parse(http.payload).data as Record<string, unknown>;
    assert.deepEqual(normalizeReport(data), baseline, '伪造请求头与环境变量不改变 HTTP 结果');
    const tool = await world.services.aiWorkbench.runChaosDrillTool('drill_subscription_fallback', {
      aggregateId: world.ids.subClean,
    });
    assert.deepEqual(normalizeReport(tool), baseline, '环境变量不改变工具结果');
    const extraQuery = await world.pat.request(
      'GET',
      `${url}&budgetMs=1&scenario=timeout&fault=hang`,
    );
    assert.equal(extraQuery.statusCode, 422, '伪造 query 被拒绝');
  } finally {
    for (const key of envKeys) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assertNoEnvOrHeaderReads();
});

/* ---------------- C3-3 / C3-9 / 三层词表静态断言 ---------------- */

interface TemplateNode {
  kind: string;
  fields?: Record<string, TemplateNode>;
  item?: TemplateNode;
}

function collectNodeKeys(node: TemplateNode, out: Set<string>): void {
  if (node.kind === 'obj' || node.kind === 'opt') collectFieldKeys(node.fields ?? {}, out);
  else if ((node.kind === 'arr' || node.kind === 'rec') && node.item) {
    collectNodeKeys(node.item, out);
  }
}

function collectFieldKeys(fields: Record<string, TemplateNode>, out: Set<string>): void {
  for (const [key, node] of Object.entries(fields)) {
    out.add(key);
    collectNodeKeys(node, out);
  }
}

function templateKeys(): string[] {
  const keys = new Set<string>();
  for (const fields of Object.values(CHAOS_TEMPLATES)) {
    collectFieldKeys(fields as unknown as Record<string, TemplateNode>, keys);
  }
  return [...keys].sort();
}

function collectSchemaKeys(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectSchemaKeys(item, out);
    return;
  }
  const view = node as Record<string, unknown>;
  const props = view.properties as Record<string, unknown> | undefined;
  if (props && typeof props === 'object') {
    for (const [key, child] of Object.entries(props)) {
      out.add(key);
      collectSchemaKeys(child, out);
    }
  }
  collectSchemaKeys(view.items, out);
  collectSchemaKeys(view.additionalProperties, out);
}

function contractResponseKeys(): string[] {
  const keys = new Set<string>();
  for (const [name, schema] of Object.entries(AI_WORKBENCH_CHAOS_SCHEMAS)) {
    if (name.endsWith('Response')) collectSchemaKeys(schema, keys);
  }
  return [...keys].sort();
}

function assertVocabLayers(): void {
  const keys = templateKeys();
  const contractKeys = contractResponseKeys();
  assert.deepEqual(
    contractKeys.filter((key) => key !== 'data'),
    keys,
    '契约响应 schema 键集合（去 data 包装）与报告模板逐键一致',
  );
  for (const key of [...new Set([...keys, ...contractKeys])]) {
    assert.deepEqual(scanSensitive({ [key]: 'plain' }), [], `层1 KEY_ROOTS 放行 ${key}`);
    assert.equal(isSensitiveKey(key), false, `层2 STRUCTURED 放行 ${key}`);
    assert.equal(isSensitiveFreeTextKey(key), false, `层3 自由文本键放行 ${key}`);
    assert.equal(
      new RegExp(PARAM_KEY_PATTERN, 'gi').test(key),
      false,
      `层3 PARAM_KEY_PATTERN 放行 ${key}`,
    );
  }
  for (const key of [
    'errorCode',
    'improvementCode',
    'placeholderMode',
    'backupSlot',
    'slotFailures',
  ]) {
    assert.ok(keys.includes(key), `模板含新键 ${key}`);
  }
  assert.equal(
    isSensitiveKey('credentialSimulated'),
    true,
    '旧键 credentialSimulated 会被层2 屏蔽',
  );
  assert.equal(isSensitiveKey('backupCredential'), true, '旧键 backupCredential 会被层2 屏蔽');
  assert.equal(isSensitiveKey('credentialFailures'), true, '旧键 credentialFailures 会被层2 屏蔽');
  assert.equal(isSensitiveFreeTextKey('code'), true, '旧键 code 会被层3 屏蔽');
  assert.equal(new RegExp(PARAM_KEY_PATTERN, 'gi').test('code'), true);
  assert.equal(new RegExp(PARAM_KEY_PATTERN, 'gi').test('errorCode'), false);
}

test('C3-3/三层词表：默认端口 budgetMs=null 与报告模板键逐键三层放行（旧键可复现屏蔽）', () => {
  const ports = createChaosDrillPorts();
  assert.equal(ports.budgetMs, null);
  assert.equal(typeof ports.subscriptionSandbox, 'function');
  assert.equal(typeof ports.aiSandbox, 'function');
  assert.equal(typeof ports.notificationSandbox, 'function');
  assert.equal(CHAOS_TOTAL_BUDGET_MS, 10_000);
  assertVocabLayers();
});

function failoverRuntimeMembers(): string[] {
  const source = fs.readFileSync(
    path.join(REPO_ROOT, 'src/modules/ai-gateway/routing/failover.ts'),
    'utf8',
  );
  const members = new Set<string>();
  for (const match of source.matchAll(/\b(?:runtime|gw)\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
    members.add(match[1] ?? '');
  }
  members.delete('');
  return [...members].sort();
}

test('C3-9/m-1：failover.ts 读取的 runtime 成员全部由隔离 runtime 提供，缺任一形状校验失败', () => {
  const source = fs.readFileSync(
    path.join(REPO_ROOT, 'src/modules/ai-gateway/routing/failover.ts'),
    'utf8',
  );
  assert.match(source, /runtimeTimeout\(runtime,\s*'chat'/, 'failover 读取 runtime.timeouts.chat');
  const members = failoverRuntimeMembers();
  for (const required of [
    'selectUpstreamKeys',
    'fetchImpl',
    'state',
    'checkBudgetScope',
    'budgetHttpError',
    'markUpstreamKeyFailure',
    'markUpstreamKeySuccess',
    'readThinking',
  ]) {
    assert.ok(members.includes(required), `failover 读取 runtime.${required}`);
  }
  const flags: StubFlags = {
    originMismatch: false,
    credentialMismatch: false,
    guardExceeded: false,
    attempts: 0,
  };
  const failures: FailureLog = { credentialFailures: 0, credentialSuccesses: 0 };
  const { runtime } = buildIsolatedRuntime(
    { scene: 'upstream_failover', baseNowMs: FIXED_NOW },
    { a1: 'ok', a2: 'ok', b1: 'ok' },
    [],
    flags,
    failures,
  );
  assert.ok(runtime.timeouts.chat > 0, '隔离 runtime 提供 timeouts.chat');
  for (const member of members) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(runtime, member),
      `隔离 runtime 缺 failover 读取的成员 ${member}`,
    );
    assert.equal(
      assertChaosAiRuntimeShape({ ...runtime, [member]: null }),
      false,
      `缺 ${member} 形状校验失败`,
    );
  }
  assert.equal(assertChaosAiRuntimeShape({ ...runtime, timeouts: null }), false);
  assert.equal(assertChaosAiRuntimeShape(runtime), true);
});
