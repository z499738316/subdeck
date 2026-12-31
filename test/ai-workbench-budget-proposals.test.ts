/*
 * AI 预算管家写提案测试（Phase 4 批 4）：
 * AC-11 密钥限额 / AC-12 密钥启停 / AC-13 路由调整 / AC-14 通用审批与触发器双层拒绝 /
 * AC-15 恢复说明、CAS 与域审计；dryRun 零副作用、服务恰调用一次且返回值丢弃、
 * 审计 detail 白名单（不含密钥名称 / 掩码 / slug）、结果形状不扩展。
 */
import assert from 'node:assert/strict';
import nodeCrypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { encryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { createWriteToolPort } from '../src/modules/ai-workbench/tools/write-tools.js';
import { createProposalAdminService } from '../src/modules/ai-workbench/proposals/service.js';
import { createProposalDomains } from '../src/modules/ai-workbench/proposals/domains.js';
import {
  createProposalDraft,
  ProposalValidationError,
} from '../src/modules/ai-workbench/proposals/proposal-create.js';
import { getProposal } from '../src/modules/ai-workbench/proposals/state.js';
import {
  BUDGET_WRITE_TOOL_DESCRIPTIONS,
  BUDGET_WRITE_TOOL_INPUT_SCHEMAS,
  BUDGET_WRITE_TOOL_NAMES,
  BUDGET_WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/budget-write-schemas.js';
import { BUDGET_RECOVERY_CLAUSE } from '../src/modules/ai-workbench/proposals/domain-budget-common.js';
import { setOutboundFetchImpl } from '../src/infra/outbound-http.js';
import {
  BUDGET_PREFIX,
  agentIdByName,
  assertProposalDiffDepth,
  assertProposalResponseSchema,
  insertAccessKey,
  insertAiAggregate,
  insertAiModelResource,
  seedUsageCounter,
  setAgentBudgetPolicy,
} from './helpers/budget-fixtures.ts';
import { budgetPeriodRange } from '../src/shared/ai/budget-config.js';
import type { PlatformDatabase } from '../src/types/db.js';
import type { ProposalExecutorDeps } from '../src/modules/ai-workbench/proposals/executors.js';

type Row = Record<string, unknown>;
const SCHEMA_HASH = 'c'.repeat(64);
const NOW_MS = Date.UTC(2026, 11, 30, 4, 0, 0);
const SECRET_MARKER = 'SECRET-RETURN-MARKER';

interface Calls {
  keyUpdates: Row[];
  keyToggles: Row[];
  aggUpdates: Row[];
  domainAudits: Row[];
  audits: Row[];
  failKeyUpdate: boolean;
  conflictOnUpdate: boolean;
}

interface Fixture {
  db: PlatformDatabase;
  calls: Calls;
  runId: number;
  aggregateId: number;
  resourceId: number;
  resource2Id: number;
  keyId: number;
  key2Id: number;
  aggregateName: string;
  dispatcher: ReturnType<typeof createToolDispatcher>;
  executor: ProposalExecutorDeps;
  service: ReturnType<typeof createProposalAdminService>;
  dispatch(tool: string, args: Row, options?: { runId?: number; allowed?: string[] }): Promise<Row>;
  approve(id: number, confirm?: boolean): Promise<Row>;
}

function makeTempDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-p4b4p-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db as unknown as PlatformDatabase;
}

function seedConversationRun(db: PlatformDatabase): number {
  const conv = db
    .prepare(
      "INSERT INTO ai_workbench_conversations (title, created_at, updated_at) VALUES ('预算提案会话', ?, ?)",
    )
    .run(NOW_MS, NOW_MS) as { lastInsertRowid: number | bigint };
  const run = db
    .prepare(
      `INSERT INTO ai_workbench_runs
       (conversation_id, source, agent_id, agent_reason, status, input, title, model,
        started_by, started_at, created_at)
     VALUES (?, 'conversation', NULL, 'auto', 'running', '会话输入', '会话运行', 'm', 'admin', ?, ?)`,
    )
    .run(Number(conv.lastInsertRowid), NOW_MS, NOW_MS) as { lastInsertRowid: number | bigint };
  return Number(run.lastInsertRowid);
}

function codeOf(err: { code?: string; extra?: { code?: string } }): string | undefined {
  return err.code ?? err.extra?.code;
}

function seedWriteCapabilities(db: PlatformDatabase): void {
  const insert = db.prepare(
    `INSERT INTO ai_workbench_capabilities
      (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
       enabled, role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'write', 1, 1, '[]', 'tool', ?, 0, ?, ?)`,
  );
  for (const tool of BUDGET_WRITE_TOOL_NAMES) {
    const op = BUDGET_WRITE_TOOL_OPERATIONS[tool];
    insert.run(
      tool,
      op.operationId,
      op.method,
      op.path,
      BUDGET_WRITE_TOOL_DESCRIPTIONS[tool],
      JSON.stringify(BUDGET_WRITE_TOOL_INPUT_SCHEMAS[tool]),
      SCHEMA_HASH,
      NOW_MS,
      NOW_MS,
    );
  }
}

function applyKeyUpdate(
  db: PlatformDatabase,
  aggregateId: number,
  keyId: number,
  input: Row,
): void {
  if (input.budget !== undefined) {
    db.prepare(
      'UPDATE aggregate_access_keys SET budget_json = ? WHERE id = ? AND aggregate_id = ?',
    ).run(JSON.stringify(input.budget), keyId, aggregateId);
  }
  if (input.quota !== undefined) {
    const quota = input.quota as {
      enabled?: boolean;
      rpm?: number | null;
      tpm?: number | null;
      concurrency?: number | null;
    };
    db.prepare(
      'UPDATE aggregate_access_keys SET quota_enabled = ?, quota_rpm = ?, quota_tpm = ?, quota_concurrency = ? WHERE id = ? AND aggregate_id = ?',
    ).run(
      quota.enabled ? 1 : 0,
      quota.rpm ?? null,
      quota.tpm ?? null,
      quota.concurrency ?? null,
      keyId,
      aggregateId,
    );
  }
}

function applyAggregateUpdate(
  db: PlatformDatabase,
  aggregateId: number,
  input: Row,
  expectedRevision: unknown,
): Row {
  const row = db
    .prepare('SELECT config, revision FROM aggregates WHERE id = ?')
    .get(aggregateId) as { config: string; revision: number };
  if (
    expectedRevision !== undefined &&
    expectedRevision !== null &&
    Number(row.revision) !== Number(expectedRevision)
  ) {
    return { conflict: true };
  }
  const config = JSON.parse(row.config || '{}') as unknown as Row;
  if (input.mode !== undefined) config.mode = input.mode;
  if (input.targets !== undefined) config.targets = input.targets;
  db.prepare('UPDATE aggregates SET config = ?, revision = revision + 1 WHERE id = ?').run(
    JSON.stringify(config),
    aggregateId,
  );
  return { aggregate: { id: aggregateId, name: SECRET_MARKER } };
}

function makeDomainDeps(db: PlatformDatabase, calls: Calls, now: () => number = () => NOW_MS) {
  return {
    db,
    resourcesNormalizeDeps: null,
    resourcesWrite: { create: () => null, update: () => null, remove: () => null },
    aggregates: {
      setEnabled: () => null,
      aiBudgetUpdate: () => null,
      remove: () => null,
      findInternalById: () => null,
      update: (id: unknown, input: Row, expectedRevision: unknown) => {
        calls.aggUpdates.push({ id, input, expectedRevision });
        if (calls.conflictOnUpdate) return { conflict: true };
        return applyAggregateUpdate(db, Number(id), input, expectedRevision);
      },
    },
    accessKeys: {
      update: (aggregateId: unknown, keyId: unknown, input: Row) => {
        calls.keyUpdates.push({ aggregateId, keyId, input });
        if (calls.failKeyUpdate) throw new Error(`${SECRET_MARKER}-key-update`);
        applyKeyUpdate(db, Number(aggregateId), Number(keyId), input);
        return { key: { name: SECRET_MARKER, key: 'plain-secret-value', audit: SECRET_MARKER } };
      },
      setEnabled: (aggregateId: unknown, keyId: unknown, enabled: unknown) => {
        calls.keyToggles.push({ aggregateId, keyId, enabled });
        db.prepare(
          'UPDATE aggregate_access_keys SET enabled = ? WHERE id = ? AND aggregate_id = ?',
        ).run(enabled ? 1 : 0, Number(keyId), Number(aggregateId));
        return { key: { name: SECRET_MARKER, key: 'plain-secret-value', audit: SECRET_MARKER } };
      },
    },
    subscriptions: {
      update: async () => null,
      setEnabled: async () => null,
      remove: async () => null,
      findNameById: () => null,
    },
    monitors: { create: async () => null, update: async () => null, setEnabled: async () => null },
    maintenance: { create: () => null },
    statusEvents: { create: () => null },
    monitorIdsNow: () => new Set<number>(),
    groupsNow: () => new Set<string>(),
    now,
  };
}

interface SeedIds {
  resourceId: number;
  resource2Id: number;
  aggregateId: number;
  aggregateName: string;
  keyId: number;
  key2Id: number;
}

function seedFixtureRows(db: PlatformDatabase): SeedIds {
  const resourceId = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}资源一`,
    models: [{ model: 'm1', mappings: ['pub1'], type: 'chat', enabled: true }],
  });
  const resource2Id = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}资源二`,
    models: [{ model: 'm2', mappings: ['pub2'], type: 'chat', enabled: true }],
  });
  const aggregateName = `${BUDGET_PREFIX}预算聚合`;
  const aggregateId = insertAiAggregate(db, {
    name: aggregateName,
    config: {
      mode: 'primary_backup',
      targets: [
        { resourceId, model: 'm1', type: 'chat', mapping: 'pub1', priority: 10, weight: 10 },
      ],
      budget: {
        enabled: true,
        dailyTokens: 1000,
        monthlyTokens: 5000,
        softPercent: 80,
        hardAction: 'reject',
      },
    },
    revision: 1,
  });
  const keyId = insertAccessKey(db, aggregateId, { name: 'key-one' });
  const key2Id = insertAccessKey(db, aggregateId, { name: 'key-two' });
  return { resourceId, resource2Id, aggregateId, aggregateName, keyId, key2Id };
}

function buildFixtureStack(
  db: PlatformDatabase,
  calls: Calls,
  defaultRunId: number,
): Pick<Fixture, 'dispatcher' | 'executor' | 'service' | 'dispatch' | 'approve'> {
  const domains = createProposalDomains(makeDomainDeps(db, calls) as never);
  const executor: ProposalExecutorDeps = {
    db,
    audit: {
      write: (entry: Row) => {
        calls.audits.push(entry);
        if (entry.targetType === 'aggregate' || entry.targetType === 'ai_agent')
          calls.domainAudits.push(entry);
        return true;
      },
    },
    warn: () => {},
    now: () => NOW_MS,
    domains,
    reloadCapability: (toolName: string) =>
      db
        .prepare(
          'SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = ?',
        )
        .get(toolName) as
        { enabled: number; stale: number; schema_hash: string; input_schema: string } | undefined,
  };
  const dispatcher = createToolDispatcher({
    db,
    clock: () => NOW_MS,
    writeTools: createWriteToolPort(executor),
  });
  const service = createProposalAdminService({
    db,
    audit: executor.audit,
    now: () => NOW_MS,
    warn: () => {},
    executor,
  });
  const dispatch = (
    tool: string,
    args: Row,
    options: { runId?: number; allowed?: string[] } = {},
  ) =>
    dispatcher({
      toolName: tool,
      args,
      allowedTools: options.allowed ?? [...BUDGET_WRITE_TOOL_NAMES],
      signal: new AbortController().signal,
      context: { runId: options.runId ?? defaultRunId, actor: 'admin' },
    }) as Promise<Row>;
  return { dispatcher, executor, service, dispatch, approve: makeApprove(db, service) };
}

function makeApprove(
  db: PlatformDatabase,
  service: ReturnType<typeof createProposalAdminService>,
): (id: number, confirm?: boolean) => Promise<Row> {
  return async (id: number, confirm = true) => {
    const row = getProposal(db, id) as unknown as Row;
    const result = (await service.approve(
      id,
      { proposalRevision: Number(row.proposal_revision), confirm },
      { username: 'admin' },
    )) as { data: Row };
    return result.data;
  };
}

function makeFixture(t: { after(fn: () => unknown): unknown }): Fixture {
  const db = makeTempDb(t);
  seedWriteCapabilities(db);
  const ids = seedFixtureRows(db);
  const calls: Calls = {
    keyUpdates: [],
    keyToggles: [],
    aggUpdates: [],
    domainAudits: [],
    audits: [],
    failKeyUpdate: false,
    conflictOnUpdate: false,
  };
  const runId = seedConversationRun(db);
  const stack = buildFixtureStack(db, calls, runId);
  return { db, calls, runId, ...ids, ...stack };
}

function proposalKeys(value: Row): string[] {
  return Object.keys(value).sort();
}

function assertProposalShape(result: Row, kind: string): Row {
  const proposal = result.proposal as Row;
  assert.deepEqual(proposalKeys(result), ['proposal']);
  assert.deepEqual(
    proposalKeys(proposal),
    ['elevated', 'id', 'kind', 'number', 'requiresConfirm', 'risk', 'status', 'title'],
    '写结果维持既有形状，不扩展 diff 投影',
  );
  assert.equal(proposal.kind, kind);
  assert.equal(proposal.risk, 'write');
  assert.equal(proposal.elevated, true);
  assert.equal(proposal.requiresConfirm, true);
  assert.equal(proposal.status, 'awaiting_approval');
  assert.match(String(proposal.number), /^PB-\d{6}$/);
  return proposal;
}

function storedPayload(db: PlatformDatabase, id: number): Row {
  const row = getProposal(db, id) as unknown as Row;
  return JSON.parse(String(row.payload)) as unknown as Row;
}

/* ------------------- AC-11 密钥限额 ------------------- */

function keyLimitsArgs(f: Fixture): Row {
  return {
    aggregateId: f.aggregateId,
    accessId: f.keyId,
    body: {
      budget: {
        enabled: true,
        dailyTokens: 500,
        dailyCost: 3,
        softPercent: 85,
        hardAction: 'warn',
      },
      quota: { enabled: true, rpm: 60, tpm: 1000, concurrency: 5 },
    },
  };
}

test('AC-11/AC-14：update_aggregate_key_limits 提案创建、零副作用、批准执行复用服务且丢弃返回', async (t) => {
  const f = makeFixture(t);
  const before = f.db
    .prepare('SELECT budget_json, quota_enabled, quota_rpm FROM aggregate_access_keys WHERE id = ?')
    .get(f.keyId) as unknown as Row;
  const result = await f.dispatch('update_aggregate_key_limits', keyLimitsArgs(f));
  const proposal = assertProposalShape(result, 'config');
  assert.match(String(proposal.title), /调整密钥限额/);
  assert.ok(String(proposal.title).includes(`#${f.keyId}`));
  const payload = storedPayload(f.db, proposal.id as number);
  assert.equal(payload.expectedRevision, null, '可选 expectedRevision 落库补 null 以匹配能力声明');
  assert.equal(payload.aggregateId, f.aggregateId);
  assert.equal(payload.accessId, f.keyId);
  const afterCreate = f.db
    .prepare('SELECT budget_json, quota_enabled, quota_rpm FROM aggregate_access_keys WHERE id = ?')
    .get(f.keyId) as unknown as Row;
  assert.deepEqual(afterCreate, before, 'dryRun 零副作用');
  assert.equal(f.calls.keyUpdates.length, 0);
  const row = getProposal(f.db, proposal.id as number) as unknown as Row;
  assert.equal(row.target_type, 'aggregate');
  assert.equal(row.target_id, String(f.keyId));
  assert.equal(row.target_revision, null);
  assert.ok(
    typeof row.target_fingerprint === 'string' && String(row.target_fingerprint).length === 64,
  );
  assert.equal(String(row.summary).includes(BUDGET_RECOVERY_CLAUSE), true);
  assert.equal(String(row.summary).includes('启用限额从 0 开始累计当前周期，不回算'), true);
  assert.equal(String(row.summary).includes('密钥名称'), false);
  await assertKeyLimitsApproved(f, proposal);
});

async function assertKeyLimitsApproved(f: Fixture, proposal: Row): Promise<void> {
  const approved = await f.approve(proposal.id as number);
  assert.equal(approved.status, 'completed');
  assert.equal(f.calls.keyUpdates.length, 1, '执行恰调用既有服务一次');
  assert.deepEqual(Object.keys(f.calls.keyUpdates[0].input as Row).sort(), ['budget', 'quota']);
  assert.deepEqual(f.calls.keyUpdates[0].input, keyLimitsArgs(f).body);
  assert.equal(f.calls.keyUpdates[0].aggregateId, f.aggregateId);
  assert.equal(f.calls.keyUpdates[0].keyId, f.keyId);
  const updated = f.db
    .prepare(
      'SELECT budget_json, quota_enabled, quota_rpm, quota_tpm, quota_concurrency FROM aggregate_access_keys WHERE id = ?',
    )
    .get(f.keyId) as unknown as Row;
  assert.equal(updated.quota_enabled, 1);
  assert.equal(updated.quota_rpm, 60);
  assert.equal(updated.quota_tpm, 1000);
  assert.equal(updated.quota_concurrency, 5);
  assert.equal(JSON.parse(String(updated.budget_json)).dailyTokens, 500);
  const domainAudit = f.calls.domainAudits.at(-1) as unknown as Row;
  assert.equal(domainAudit.action, 'aggregate.key_update');
  assert.equal(domainAudit.targetType, 'aggregate');
  assert.equal(domainAudit.targetId, f.aggregateId);
  assert.equal(domainAudit.targetName, `${f.aggregateName} #${f.keyId}`);
  const detail = domainAudit.detail as Row;
  assert.equal(detail.keyId, f.keyId);
  assert.deepEqual(detail.fields, ['budget', 'quota']);
  assert.equal(detail.via, 'ai_proposal');
  assert.equal(detail.proposal, proposal.number);
  assert.equal(String(domainAudit.targetName).includes('key-one'), false, '目标名不含密钥名称');
  const auditText = JSON.stringify(f.calls.audits);
  assert.equal(auditText.includes(SECRET_MARKER), false, '服务返回值被丢弃，不入审计/结果');
  assert.equal(auditText.includes('plain-secret-value'), false);
  const rowAfter = getProposal(f.db, proposal.id as number) as unknown as Row;
  assert.equal(String(rowAfter.exec_result).includes(SECRET_MARKER), false);
  assert.equal(String(rowAfter.exec_result).includes('plain-secret-value'), false);
}

test('AC-11/AC-15：密钥限额拒绝矩阵（目标缺失/类型不符/归属错误/入参封闭/无变化）', async (t) => {
  const f = makeFixture(t);
  const nonAi = insertAiAggregate(dbOf(f), { name: `${BUDGET_PREFIX}普通聚合` });
  f.db.prepare("UPDATE aggregates SET kind = 'substore' WHERE id = ?").run(nonAi);
  const badArgs: Array<[Row, RegExp]> = [
    [{ ...keyLimitsArgs(f), aggregateId: 999999 }, /目标聚合不存在/],
    [{ ...keyLimitsArgs(f), aggregateId: nonAi }, /只有 AI 聚合支持该操作/],
    [{ ...keyLimitsArgs(f), accessId: 999999 }, /访问密钥不存在或不属于该聚合/],
    [{ ...keyLimitsArgs(f), aggregateId: nonAi, accessId: f.keyId }, /只有 AI 聚合支持该操作/],
    [{ aggregateId: f.aggregateId, accessId: f.keyId, body: {} }, /预算与配额至少提供一项/],
    [
      { aggregateId: f.aggregateId, accessId: f.keyId, body: { budget: { dailyTokens: 5 } } },
      /缺少必填字段 enabled|预算配置必须显式提供启用状态/,
    ],
    [
      { aggregateId: f.aggregateId, accessId: f.keyId, body: { quota: { rpm: 5 } } },
      /缺少必填字段 enabled|配额配置必须显式提供启用状态/,
    ],
  ];
  for (const [args, pattern] of badArgs) {
    await assert.rejects(
      () => f.dispatch('update_aggregate_key_limits', args),
      (err: { message?: string }) => pattern.test(String(err.message)),
      JSON.stringify(args),
    );
  }
  // 校验器层面：浮点 / null / 未知键 / 缺必填 / 区间外
  for (const args of [
    { ...keyLimitsArgs(f), body: { budget: { enabled: true, dailyCost: 1.5 } } },
    { ...keyLimitsArgs(f), body: { budget: { enabled: true, monthlyCost: null } } },
    { ...keyLimitsArgs(f), extra: 1 },
    { ...keyLimitsArgs(f), risk: 'read' },
    { ...keyLimitsArgs(f), elevated: false },
    { ...keyLimitsArgs(f), kind: 'toggle' },
    { aggregateId: f.aggregateId, accessId: f.keyId },
    { ...keyLimitsArgs(f), body: { budget: { enabled: true, softPercent: 30 } } },
    { ...keyLimitsArgs(f), body: { budget: { enabled: true, monthlyCost: -1 } } },
  ]) {
    await assert.rejects(
      () => f.dispatch('update_aggregate_key_limits', args),
      (err: { code?: string; extra?: { code?: string } }) => codeOf(err) === 'invalid_args',
      JSON.stringify(args),
    );
  }
  // 无变化
  const args = keyLimitsArgs(f);
  const first = await f.dispatch('update_aggregate_key_limits', args);
  await f.approve((first.proposal as Row).id as number);
  await assert.rejects(
    () => f.dispatch('update_aggregate_key_limits', args),
    /与当前配置一致，无需变更/,
  );
});

function dbOf(f: Fixture): PlatformDatabase {
  return f.db;
}

/* ------------------- AC-12 密钥启停 ------------------- */

test('AC-12/AC-15：toggle_aggregate_key 删除语义、剩余数量与唯一密钥提示、执行与审计', async (t) => {
  const f = makeFixture(t);
  const onlyAgg = insertAiAggregate(dbOf(f), { name: `${BUDGET_PREFIX}单密钥聚合` });
  insertAccessKey(f.db, onlyAgg, { name: 'only-key' });
  const args = { aggregateId: f.aggregateId, accessId: f.keyId, enabled: false };
  const created = await f.dispatch('toggle_aggregate_key', args);
  const proposal = assertProposalShape(created, 'toggle');
  assert.match(String(proposal.title), /启停访问密钥/);
  const row = getProposal(f.db, proposal.id as number) as unknown as Row;
  assert.equal(String(row.summary).includes('剩余可用密钥 1 把'), true);
  assert.equal(String(row.summary).includes('全部客户端将被拒绝'), false);
  assert.equal(String(row.summary).includes('不轮换、不删除密钥'), true);
  assert.equal(String(row.summary).includes(BUDGET_RECOVERY_CLAUSE), true);
  assert.equal(
    (
      f.db
        .prepare('SELECT enabled FROM aggregate_access_keys WHERE id = ?')
        .get(f.keyId) as unknown as Row
    ).enabled,
    1,
    'dryRun 不改库',
  );
  const approved = await f.approve(proposal.id as number);
  assert.equal(approved.status, 'completed');
  assert.equal(f.calls.keyToggles.length, 1);
  assert.deepEqual(f.calls.keyToggles[0], {
    aggregateId: f.aggregateId,
    keyId: f.keyId,
    enabled: false,
  });
  assert.equal(
    (
      f.db
        .prepare('SELECT enabled FROM aggregate_access_keys WHERE id = ?')
        .get(f.keyId) as unknown as Row
    ).enabled,
    0,
  );
  const audit = f.calls.domainAudits.at(-1) as unknown as Row;
  assert.equal(audit.action, 'aggregate.key_disable');
  assert.deepEqual(audit.detail, {
    keyId: f.keyId,
    enabled: false,
    via: 'ai_proposal',
    proposal: proposal.number,
  });
  assert.equal(JSON.stringify(f.calls.audits).includes(SECRET_MARKER), false);

  const enableArgs = { aggregateId: f.aggregateId, accessId: f.keyId, enabled: true };
  const enabled = await f.dispatch('toggle_aggregate_key', enableArgs);
  const enabledRow = getProposal(f.db, (enabled.proposal as Row).id as number) as unknown as Row;
  assert.equal(String(enabledRow.summary).includes('启用后该密钥立即恢复可用'), true);
  assert.equal((await f.approve((enabled.proposal as Row).id as number)).status, 'completed');
  assert.equal((f.calls.domainAudits.at(-1) as unknown as Row).action, 'aggregate.key_enable');
});

test('AC-12：唯一启用密钥停用提示、与当前一致拒绝与缺省入参', async (t) => {
  const f = makeFixture(t);
  const onlyAgg = insertAiAggregate(dbOf(f), { name: `${BUDGET_PREFIX}单密钥聚合` });
  const onlyKey = insertAccessKey(f.db, onlyAgg, { name: 'only-key' });
  const last = await f.dispatch('toggle_aggregate_key', {
    aggregateId: onlyAgg,
    accessId: onlyKey,
    enabled: false,
  });
  const lastRow = getProposal(f.db, (last.proposal as Row).id as number) as unknown as Row;
  assert.ok(String(lastRow.summary).includes('剩余可用密钥 0 把'));
  assert.ok(String(lastRow.summary).includes('停用后该聚合将无可用密钥，全部客户端将被拒绝'));
  assert.equal((await f.approve((last.proposal as Row).id as number)).status, 'completed');
  await assert.rejects(
    () =>
      f.dispatch('toggle_aggregate_key', {
        aggregateId: onlyAgg,
        accessId: onlyKey,
        enabled: false,
      }),
    /与当前配置一致，无需变更/,
  );
  await assert.rejects(
    () => f.dispatch('toggle_aggregate_key', { aggregateId: onlyAgg, accessId: onlyKey }),
    (err: { code?: string; extra?: { code?: string } }) => codeOf(err) === 'invalid_args',
  );
});

/* ------------------- AC-13 路由调整 ------------------- */

function routingArgs(f: Fixture): Row {
  return {
    aggregateId: f.aggregateId,
    body: {
      mode: 'regular',
      targets: [
        {
          resourceId: f.resource2Id,
          model: 'm2',
          type: 'chat',
          mapping: 'pub2',
          priority: 20,
          weight: 30,
        },
      ],
    },
  };
}

test('AC-13/AC-15：update_aggregate_routing 完整替换提示、仅提交 mode/targets、审计无 slug', async (t) => {
  const f = makeFixture(t);
  const created = await f.dispatch('update_aggregate_routing', routingArgs(f));
  const proposal = assertProposalShape(created, 'update');
  assert.match(String(proposal.title), /调整路由/);
  const row = getProposal(f.db, proposal.id as number) as unknown as Row;
  assert.equal(row.target_id, String(f.aggregateId));
  assert.equal(row.target_revision, 1);
  assert.ok(typeof row.target_fingerprint === 'string');
  const summary = String(row.summary);
  assert.ok(summary.includes('移除对外名 1 个'), summary);
  assert.ok(summary.includes('模式 primary_backup→regular'), summary);
  assert.ok(summary.includes('新增 1 / 移除 1 / 变更 0'), summary);
  assert.ok(summary.includes('不触达上游'));
  assert.ok(summary.includes('targets 为完整替换'));
  assert.ok(summary.includes(BUDGET_RECOVERY_CLAUSE));
  await assertRoutingApplied(f, proposal);
});

async function assertRoutingApplied(f: Fixture, proposal: Row): Promise<void> {
  const row = getProposal(f.db, proposal.id as number) as unknown as Row;
  const diff = JSON.parse(String(row.diff_json)) as unknown as Row;
  assert.deepEqual(diff.added, [
    {
      resourceId: f.resource2Id,
      model: 'm2',
      targetType: 'chat',
      mapping: 'pub2',
      priority: 20,
      weight: 30,
    },
  ]);
  assert.equal((diff.removed as Row[]).length, 1);
  assert.equal(f.calls.aggUpdates.length, 0, 'dryRun 不调服务');
  const approved = await f.approve(proposal.id as number);
  assert.equal(approved.status, 'completed');
  assert.equal(f.calls.aggUpdates.length, 1);
  const call = f.calls.aggUpdates[0];
  assert.equal(call.id, f.aggregateId);
  assert.deepEqual(Object.keys(call.input as Row).sort(), ['mode', 'targets']);
  assert.equal(call.expectedRevision, 1);
  const config = JSON.parse(
    String(
      (
        f.db
          .prepare('SELECT config FROM aggregates WHERE id = ?')
          .get(f.aggregateId) as unknown as Row
      ).config,
    ),
  ) as unknown as Row;
  assert.equal(config.mode, 'regular');
  assert.deepEqual(config.targets, (routingArgs(f).body as Row).targets);
  assert.equal((config.budget as Row).dailyTokens, 1000, '其他配置保留');
  const audit = f.calls.domainAudits.at(-1) as unknown as Row;
  assert.equal(audit.action, 'aggregate.update');
  assert.equal(audit.targetType, 'aggregate');
  assert.equal(audit.targetId, f.aggregateId);
  assert.deepEqual(audit.detail, {
    fields: ['mode', 'targets'],
    mode: 'regular',
    targetCount: 1,
    via: 'ai_proposal',
    proposal: proposal.number,
  });
  assert.equal(JSON.stringify(f.calls.audits).includes('"slug"'), false);
  assert.equal(
    JSON.stringify(f.calls.audits).includes(BUDGET_PREFIX + 'agg-'),
    false,
    '审计无 slug',
  );
}

test('AC-13/AC-14：路由拒绝（无变化/目标不存在）', async (t) => {
  const f = makeFixture(t);
  await assert.rejects(
    () =>
      f.dispatch('update_aggregate_routing', {
        aggregateId: f.aggregateId,
        body: {
          mode: 'primary_backup',
          targets: [
            {
              resourceId: f.resourceId,
              model: 'm1',
              type: 'chat',
              mapping: 'pub1',
              priority: 10,
              weight: 10,
            },
          ],
        },
      }),
    /与当前配置一致，无需变更/,
  );
  await assert.rejects(() =>
    f.dispatch('update_aggregate_routing', {
      aggregateId: f.aggregateId,
      body: {
        mode: 'regular',
        targets: [{ resourceId: 999999, model: 'x', type: 'chat', mapping: 'y' }],
      },
    }),
  );
});

test('AC-13/AC-14：路由拒绝（到期聚合 / 超过 100 目标）', async (t) => {
  const f = makeFixture(t);
  const expired = insertAiAggregate(dbOf(f), {
    name: `${BUDGET_PREFIX}到期聚合`,
    expiresAt: '2020-01-01T00:00:00.000Z',
    config: { mode: 'regular', targets: [] },
  });
  await assert.rejects(
    () =>
      f.dispatch('update_aggregate_routing', {
        aggregateId: expired,
        body: {
          mode: 'primary_backup',
          targets: [{ resourceId: f.resourceId, model: 'm1', type: 'chat', mapping: 'pub1' }],
        },
      }),
    /目标聚合已到期，无法调整路由/,
  );
  const many = Array.from({ length: 101 }, () => ({
    resourceId: f.resourceId,
    model: 'm1',
    type: 'chat',
    mapping: 'pub1',
  }));
  await assert.rejects(
    () =>
      f.dispatch('update_aggregate_routing', {
        aggregateId: f.aggregateId,
        body: { mode: 'regular', targets: many },
      }),
    (err: { code?: string; extra?: { code?: string }; message?: string }) =>
      codeOf(err) === 'invalid_args' || /目标数量超过上限（100）/.test(String(err.message)),
  );
});

test('AC-14：路由 CAS 版本冲突失败不调服务，新版本可重新生成', async (t) => {
  const f = makeFixture(t);
  const created = await f.dispatch('update_aggregate_routing', routingArgs(f));
  const proposalId = (created.proposal as Row).id as number;
  f.db.prepare('UPDATE aggregates SET revision = revision + 1 WHERE id = ?').run(f.aggregateId);
  const failed = await f.approve(proposalId);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failureKind, 'target_changed');
  assert.equal((failed.execResult as Row).failureKind, 'target_changed');
  assert.equal(f.calls.aggUpdates.length, 0);
  assert.equal(f.calls.domainAudits.length, 0, '失败路径不写域审计');
  const again = await f.dispatch('update_aggregate_routing', routingArgs(f));
  assert.equal(
    (getProposal(f.db, (again.proposal as Row).id as number) as unknown as Row).target_revision,
    2,
  );
});

/* ------------------- AC-14 双层拒绝与能力默认停用 ------------------- */

function seedTriggerRun(db: PlatformDatabase): number {
  const run = db
    .prepare(
      `INSERT INTO ai_workbench_runs
       (conversation_id, source, agent_id, agent_reason, status, input, title, model,
        started_by, started_at, created_at)
     VALUES (NULL, 'trigger', NULL, 'auto', 'running', '无人值守', '触发器运行', 'm', 'admin', ?, ?)`,
    )
    .run(NOW_MS, NOW_MS) as { lastInsertRowid: number | bigint };
  return Number(run.lastInsertRowid);
}

test('AC-14：触发器来源双层拒绝（分发层 + 提案入口纵深）', async (t) => {
  const f = makeFixture(t);
  const runId = seedTriggerRun(f.db);
  await assert.rejects(
    () =>
      f.dispatch(
        'toggle_aggregate_key',
        { aggregateId: f.aggregateId, accessId: f.keyId, enabled: false },
        { runId },
      ),
    (err: { code?: string; extra?: { code?: string }; message?: string }) =>
      codeOf(err) === 'not_in_policy' || /不可调用/.test(String(err.message)),
  );
  assert.equal(f.calls.domainAudits.length, 0);
  assert.throws(
    () =>
      createProposalDraft(f.executor, {
        toolName: 'toggle_aggregate_key',
        capability: {
          risk: 'write',
          elevated: 1,
          schema_hash: SCHEMA_HASH,
          method: 'POST',
          path: 'tool:budget/key-toggle',
          operation_id: 'aiWorkbenchToolBudgetKeyToggle',
        },
        args: { aggregateId: f.aggregateId, accessId: f.keyId, enabled: false },
        runContext: { runId, actor: 'admin' },
      }),
    (err: unknown) =>
      err instanceof ProposalValidationError && /触发器来源运行不可生成/.test(err.message),
  );
});

test('AC-14：写能力默认停用无角色可达、执行前停用失败、未在策略拒绝', async (t) => {
  const f = makeFixture(t);
  for (const tool of BUDGET_WRITE_TOOL_NAMES) {
    const op = BUDGET_WRITE_TOOL_OPERATIONS[tool];
    assert.equal(op.source, 'tool');
    assert.equal(op.risk, 'write');
    assert.equal(op.elevated, true);
    const row = f.db
      .prepare('SELECT source, risk, elevated FROM ai_workbench_capabilities WHERE tool_name = ?')
      .get(tool) as unknown as Row;
    assert.equal(row.source, 'tool');
    assert.equal(row.risk, 'write');
    assert.equal(row.elevated, 1);
  }
  const args = { aggregateId: f.aggregateId, accessId: f.keyId, enabled: false };
  f.db
    .prepare(
      "UPDATE ai_workbench_capabilities SET enabled = 0 WHERE tool_name = 'toggle_aggregate_key'",
    )
    .run();
  await assert.rejects(
    () => f.dispatch('toggle_aggregate_key', args),
    (err: { code?: string; extra?: { code?: string } }) => codeOf(err) === 'not_dispatchable',
  );
  f.db
    .prepare(
      "UPDATE ai_workbench_capabilities SET enabled = 1 WHERE tool_name = 'toggle_aggregate_key'",
    )
    .run();
  const created = await f.dispatch('toggle_aggregate_key', args);
  f.db
    .prepare(
      "UPDATE ai_workbench_capabilities SET enabled = 0 WHERE tool_name = 'toggle_aggregate_key'",
    )
    .run();
  const failed = await f.approve((created.proposal as Row).id as number);
  assert.equal(failed.status, 'failed');
  assert.equal(f.calls.keyToggles.length, 0);
  f.db
    .prepare(
      "UPDATE ai_workbench_capabilities SET enabled = 1 WHERE tool_name = 'toggle_aggregate_key'",
    )
    .run();
  await assert.rejects(
    () => f.dispatch('toggle_aggregate_key', args, { allowed: [] }),
    (err: { code?: string; extra?: { code?: string } }) => codeOf(err) === 'not_in_policy',
  );
});

test('AC-14：同运行第 11 条写提案被既有每运行上限拒绝', async (t) => {
  const f = makeFixture(t);
  const keys: number[] = [];
  for (let index = 0; index < 11; index += 1) {
    keys.push(insertAccessKey(f.db, f.aggregateId, { name: `limit-key-${index}` }));
  }
  for (let index = 0; index < 10; index += 1) {
    const result = await f.dispatch('toggle_aggregate_key', {
      aggregateId: f.aggregateId,
      accessId: keys[index],
      enabled: false,
    });
    assert.equal((result.proposal as Row).status, 'awaiting_approval');
  }
  await assert.rejects(
    () =>
      f.dispatch('toggle_aggregate_key', {
        aggregateId: f.aggregateId,
        accessId: keys[10],
        enabled: false,
      }),
    /单运行提案数量已达上限/,
  );
  assert.equal(
    (f.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as Row).n,
    10,
  );
});

/* ------------------- AC-15 执行失败/冲突与服务异常归因 ------------------- */

test('AC-15：执行期服务异常与路由服务返回 conflict 归因，不泄露原始异常文本', async (t) => {
  const f = makeFixture(t);
  f.calls.failKeyUpdate = true;
  const created = await f.dispatch('update_aggregate_key_limits', keyLimitsArgs(f));
  const failed = await f.approve((created.proposal as Row).id as number);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failureKind, 'validation_failed');
  assert.equal(failed.retryable, false, '普通失败不可重试');
  const row = getProposal(f.db, (created.proposal as Row).id as number) as unknown as Row;
  assert.equal(String(row.exec_result).includes(SECRET_MARKER), false);
  assert.ok(String(row.exec_result).includes('密钥限额更新失败'));
  // 路由服务返回 conflict
  f.calls.failKeyUpdate = false;
  const routing = await f.dispatch('update_aggregate_routing', routingArgs(f));
  f.calls.conflictOnUpdate = true;
  const conflict = await f.approve((routing.proposal as Row).id as number);
  assert.equal(conflict.status, 'failed');
  assert.equal(conflict.failureKind, 'target_changed');
  assert.equal((conflict.execResult as Row).failureKind, 'target_changed');
  assert.equal(String((conflict.execResult as Row).message).includes('需要重新生成提案'), true);
  assert.equal(f.calls.domainAudits.length, 0);
});

test('AC-02 ⑥：路由 targets 0 项与 101 项均固定文案拒绝且不生成提案', async (t) => {
  const f = makeFixture(t);
  await assert.rejects(
    () =>
      f.dispatch('update_aggregate_routing', {
        aggregateId: f.aggregateId,
        body: { mode: 'regular', targets: [] },
      }),
    /请至少添加一个目标/,
  );
  const many = Array.from({ length: 101 }, () => ({
    resourceId: f.resourceId,
    model: 'm1',
    type: 'chat',
    mapping: 'pub1',
  }));
  await assert.rejects(
    () =>
      f.dispatch('update_aggregate_routing', {
        aggregateId: f.aggregateId,
        body: { mode: 'regular', targets: many },
      }),
    /目标数量超过上限（100），请到管理端操作/,
  );
  assert.equal(
    (f.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as Row).n,
    0,
    '拒绝不生成提案',
  );
});

/* ------------------- 返工补测：U-02 / U-05 / U-08 ------------------- */

function tamperBudgetCapability(db: PlatformDatabase, tool: string): void {
  db.prepare(
    'UPDATE ai_workbench_capabilities SET elevated = 0, enabled = 1, role_visibility = ? WHERE tool_name = ?',
  ).run('["预算管家"]', tool);
}

test('AC-14/U-02：直改能力行 elevated=0/enabled=1/role_visibility 非空仍强制 write/elevated/requiresConfirm', async (t) => {
  const f = makeFixture(t);
  for (const tool of BUDGET_WRITE_TOOL_NAMES) tamperBudgetCapability(f.db, tool);
  const roleId = agentIdByName(f.db, '预算管家');
  const toggleArgs = { aggregateId: f.aggregateId, accessId: f.keyId, enabled: false };
  const cases: Array<[string, Row, string]> = [
    ['update_aggregate_key_limits', keyLimitsArgs(f), 'config'],
    ['toggle_aggregate_key', toggleArgs, 'toggle'],
    ['update_aggregate_routing', routingArgs(f), 'update'],
    ['update_role_budget', { agentId: roleId, body: { dailyTokens: 50000 } }, 'config'],
  ];
  const ids: number[] = [];
  for (const [tool, args, kind] of cases) {
    const created = await f.dispatch(tool, args);
    const proposal = assertProposalShape(created, kind);
    const row = getProposal(f.db, proposal.id as number) as unknown as Row;
    assert.equal(row.risk, 'write', `${tool} 行风险 write`);
    assert.equal(Number(row.elevated), 1, `${tool} 行 elevated=1`);
    assertProposalDiffDepth(JSON.parse(String(row.diff_json)));
    assertProposalResponseSchema({ data: f.service.detail(proposal.id as number) });
    ids.push(proposal.id as number);
  }
  await assert.rejects(
    () => f.approve(ids[0], false),
    (err: { code?: string; extra?: { code?: string }; message?: string }) =>
      (err.extra?.code ?? err.code) === 'explicit_confirmation_required' ||
      /显式确认/.test(String(err.message)),
  );
  assert.equal(
    (getProposal(f.db, ids[0]) as unknown as Row).status,
    'awaiting_approval',
    '缺 confirm 状态不变',
  );
  assert.equal(
    f.calls.keyUpdates.length + f.calls.keyToggles.length + f.calls.aggUpdates.length,
    0,
  );
});

test('AC-13/U-08：现有目标超过 100 时拒绝固定文案、零提案零写入', async (t) => {
  const f = makeFixture(t);
  const target = {
    resourceId: f.resourceId,
    model: 'm1',
    type: 'chat',
    mapping: 'pub1',
    priority: 10,
    weight: 10,
  };
  const config = {
    mode: 'primary_backup',
    targets: Array.from({ length: 101 }, () => target),
    budget: { enabled: true, dailyTokens: 1000 },
  };
  f.db
    .prepare('UPDATE aggregates SET config = ? WHERE id = ?')
    .run(JSON.stringify(config), f.aggregateId);
  const before = f.db
    .prepare('SELECT config, revision FROM aggregates WHERE id = ?')
    .get(f.aggregateId) as unknown as Row;
  await assert.rejects(
    () => f.dispatch('update_aggregate_routing', routingArgs(f)),
    /目标数量超过上限（100），请到管理端操作/,
  );
  assert.equal(
    (f.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as Row).n,
    0,
    '零提案',
  );
  assert.deepEqual(
    f.db.prepare('SELECT config, revision FROM aggregates WHERE id = ?').get(f.aggregateId),
    before,
    '零写入',
  );
  assert.equal(f.calls.aggUpdates.length, 0);
});

function captureSqlSync<T>(
  db: PlatformDatabase,
  fn: () => T,
): { result: T; sqls: string[]; execs: number } {
  const sqls: string[] = [];
  let execs = 0;
  const origPrepare = db.prepare.bind(db);
  const origExec = db.exec.bind(db);
  db.prepare = ((sql: string) => {
    sqls.push(sql);
    return origPrepare(sql);
  }) as PlatformDatabase['prepare'];
  db.exec = ((sql: string) => {
    execs += 1;
    return origExec(sql);
  }) as PlatformDatabase['exec'];
  try {
    return { result: fn(), sqls, execs };
  } finally {
    db.prepare = origPrepare;
    db.exec = origExec;
  }
}

function assertBudgetDomainSqlWhitelist(sqls: string[], execs: number): void {
  assert.equal(execs, 0, 'exec 零调用');
  for (const raw of sqls) {
    const sql = raw.replace(/\s+/g, ' ').trim();
    assert.match(sql, /^SELECT\b/i, `只允许 SELECT：${sql.slice(0, 80)}`);
    assert.equal(/\bSELECT\s+\*/i.test(sql), false, `禁止 SELECT *：${sql.slice(0, 80)}`);
    for (const col of ['key_cipher', 'key_hint', 'key_digest', 'access_token'])
      assert.equal(sql.includes(col), false, `SQL 含敏感列 ${col}：${sql.slice(0, 80)}`);
    if (/FROM\s+aggregate_access_keys\b/i.test(sql)) {
      for (const col of ['name', 'remark', 'last_used_at', 'request_count'])
        assert.equal(new RegExp(`\\b${col}\\b`).test(sql), false, `密钥 SQL 读 ${col}`);
    }
    if (/FROM\s+aggregates\b/i.test(sql)) {
      for (const col of ['slug', 'access_token'])
        assert.equal(new RegExp(`\\b${col}\\b`).test(sql), false, `聚合 SQL 读 ${col}`);
    }
    if (/FROM\s+resources\b/i.test(sql)) {
      for (const col of ['name', 'slug', 'content', 'source_url', 'ai_base_url'])
        assert.equal(new RegExp(`\\b${col}\\b`).test(sql), false, `资源 SQL 读 ${col}`);
    }
  }
}

function runReadDomainSpy(f: Fixture): string[] {
  const domains = f.executor.domains;
  const all: string[] = [];
  const keyLimits = domains.update_aggregate_key_limits;
  const toggle = domains.toggle_aggregate_key;
  const routing = domains.update_aggregate_routing;
  const captures = [
    captureSqlSync(f.db, () => keyLimits.dryRun(keyLimitsArgs(f))),
    captureSqlSync(f.db, () =>
      toggle.dryRun({ aggregateId: f.aggregateId, accessId: f.keyId, enabled: false }),
    ),
    captureSqlSync(f.db, () => routing.dryRun(routingArgs(f))),
  ];
  for (const capture of captures) {
    assert.equal(capture.result.ok, true, JSON.stringify(capture.result));
    const domain = capture === captures[0] ? keyLimits : capture === captures[1] ? toggle : routing;
    const check = captureSqlSync(f.db, () =>
      domain.checkTarget(
        String(capture.result.targetId),
        capture.result.targetRevision ?? null,
        capture.result.targetFingerprint ?? null,
      ),
    );
    assert.equal(check.result.ok, true);
    assertBudgetDomainSqlWhitelist([...capture.sqls, ...check.sqls], capture.execs + check.execs);
    all.push(...capture.sqls, ...check.sqls);
  }
  return all;
}

test('AC-11/AC-13/U-05：密钥/路由写域 dryRun+checkTarget SQL 白名单、解密零调用、零出站/零 fetch', (t) => {
  const f = makeFixture(t);
  const cipher = encryptCiphertext(Buffer.alloc(32, 7), 'valid-cipher-secret');
  f.db.prepare('UPDATE aggregate_access_keys SET key_cipher = ? WHERE id = ?').run(cipher, f.keyId);
  const origDecipher = nodeCrypto.createDecipheriv;
  let decryptCalls = 0;
  nodeCrypto.createDecipheriv = ((...args: Parameters<typeof origDecipher>) => {
    decryptCalls += 1;
    return origDecipher(...args);
  }) as typeof origDecipher;
  let outboundCalls = 0;
  setOutboundFetchImpl((async () => {
    outboundCalls += 1;
    throw new Error('dryRun 禁止出站');
  }) as never);
  let globalFetchCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = ((...args: Parameters<typeof origFetch>) => {
    globalFetchCalls += 1;
    return origFetch(...args);
  }) as typeof origFetch;
  try {
    const sqls = runReadDomainSpy(f);
    assert.equal(decryptCalls, 0, '解密零调用');
    assert.equal(outboundCalls, 0, 'outboundFetch 零调用');
    assert.equal(globalFetchCalls, 0, 'global fetch 零调用');
    assert.ok(
      sqls.some((sql) => /FROM\s+aggregate_access_keys\b/i.test(sql)),
      '捕获密钥 SQL',
    );
    assert.ok(
      sqls.some((sql) => /FROM\s+resources\b/i.test(sql)),
      '捕获路由资源 SQL',
    );
    assert.ok(
      sqls.some((sql) => /FROM\s+aggregates\b/i.test(sql)),
      '捕获聚合 SQL',
    );
    assert.equal(f.calls.keyUpdates.length, 0);
    assert.equal(f.calls.keyToggles.length, 0);
    assert.equal(f.calls.aggUpdates.length, 0);
  } finally {
    nodeCrypto.createDecipheriv = origDecipher;
    setOutboundFetchImpl(null);
    globalThis.fetch = origFetch;
  }
});

test('F8 m-7：路由到期判定与角色 dryRun 周期读数走注入时钟（不回退 Date.now）', (t) => {
  const f = makeFixture(t);
  const FIXED = Date.UTC(2020, 0, 15, 12, 0, 0);
  const domains = createProposalDomains(makeDomainDeps(f.db, f.calls, () => FIXED) as never);
  const routing = domains.update_aggregate_routing;
  // 固定时钟下有效：到期时间晚于 FIXED（若回退真实 Date.now 早就过期）。
  f.db
    .prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?')
    .run(new Date(FIXED + 86_400_000).toISOString(), f.aggregateId);
  const valid = routing.dryRun(routingArgs(f));
  assert.equal(valid.ok, true, JSON.stringify(valid));
  // 固定时钟下已过期：到期时间早于 FIXED。
  f.db
    .prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?')
    .run(new Date(FIXED - 1_000).toISOString(), f.aggregateId);
  const expired = routing.dryRun(routingArgs(f));
  assert.equal(expired.ok, false);
  assert.ok(
    (expired.errors ?? []).some((item) => String(item).includes('已到期')),
    JSON.stringify(expired),
  );
  // 角色 dryRun 按注入时钟读取日/月用量计数。
  const roleId = agentIdByName(f.db, '通用助手');
  setAgentBudgetPolicy(f.db, roleId, { rounds: 8, dailyTokens: 1000 });
  seedUsageCounter(f.db, {
    scopeType: 'workbench',
    scopeId: roleId,
    periodType: 'day',
    periodKey: budgetPeriodRange('day', FIXED).key,
    tokensIn: 1234,
  });
  seedUsageCounter(f.db, {
    scopeType: 'workbench',
    scopeId: roleId,
    periodType: 'month',
    periodKey: budgetPeriodRange('month', FIXED).key,
    tokensIn: 5678,
  });
  const roleDry = domains.update_role_budget.dryRun({
    agentId: roleId,
    body: { dailyTokens: 5000 },
  });
  assert.equal(roleDry.ok, true, JSON.stringify(roleDry));
  const current = (roleDry.diff as Row).current as Row;
  assert.equal(current.dayUsedTokens, 1234, '日用量按注入时钟读取');
  assert.equal(current.monthUsedTokens, 5678, '月用量按注入时钟读取');
});
