/*
 * 提案域（Phase 1 批次 3，AC-05/06/07/09/10/11）：状态机初始态与迁移、confirm 强制、
 * 版本号乐观锁、执行单链路（预演复核 → 目标比对 → 快照 → 业务方法 → 领域审计 → 回写）、
 * 快照脱敏 / 限长失败关闭、能力状态复核、可重试 vs 不可重试、启动收敛、到期自动取消。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  createProposalDraft,
  type ProposalExecutorDeps,
} from '../src/modules/ai-workbench/proposals/executors.js';
import { WRITE_TOOL_INPUT_SCHEMAS } from '../src/modules/ai-workbench/tools/write-schemas.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { createWriteToolPort } from '../src/modules/ai-workbench/tools/write-tools.js';
import {
  createProposalAdminService,
  PROPOSAL_STATUS_LABELS,
} from '../src/modules/ai-workbench/proposals/service.js';
import { createProposalApprovalService } from '../src/modules/ai-workbench/proposals/proposal-admin.js';
import { convergeExecutingProposals } from '../src/modules/ai-workbench/proposals/proposal-create.js';
import { getProposal, proposalNumber } from '../src/modules/ai-workbench/proposals/state.js';
import { resourceDomain } from '../src/modules/ai-workbench/proposals/domain-resources.js';
import { overrideCapabilityRow } from '../src/modules/ai-workbench/proposals/override.js';
import type { WriteDomainPort } from '../src/modules/ai-workbench/proposals/executors.js';
import type { PlatformDatabase } from '../src/types/db.js';

interface Fixture {
  db: PlatformDatabase;
  audit: Array<Record<string, unknown>>;
  executed: Array<Record<string, unknown>>;
  capability: { enabled: number; stale: number; schema_hash: string };
  setTargetChanged(changed: boolean): void;
  setDryOk(ok: boolean): void;
  setExecOutcome(outcome: { ok: boolean; engineSyncPending?: boolean }): void;
  setSnapshot(content: Record<string, unknown>): void;
  executor: ProposalExecutorDeps;
  service: ReturnType<typeof createProposalAdminService>;
  now: () => number;
  clock: { now: number };
}

interface ToggleE2EResult {
  capability: { enabled: number; stale: number; schema_hash: string; input_schema: string };
  executor: ProposalExecutorDeps;
}

interface PortState {
  executed: Array<Record<string, unknown>>;
  tc: () => boolean;
  dry: () => boolean;
  out: () => { ok: boolean; engineSyncPending?: boolean };
  snap: () => Record<string, unknown>;
}

function makePorts(state: PortState): { toggle: WriteDomainPort; delete: WriteDomainPort } {
  const togglePort: WriteDomainPort = {
    kind: 'toggle',
    targetType: 'aggregate',
    dryRun: () =>
      state.dry()
        ? {
            ok: true,
            summary: '启用或停用聚合',
            targetRevision: 3,
            diff: { before: { enabled: true }, after: { enabled: false } },
            targetName: '聚合一号',
          }
        : { ok: false, errors: ['校验失败'] },
    checkTarget: (_targetId, expectedRevision) => {
      if (state.tc()) return { ok: false, code: 'target_changed' };
      if (expectedRevision !== 3) return { ok: false, code: 'target_changed' };
      return { ok: true };
    },
    execute: (args, targetId) => {
      state.executed.push({ args, targetId });
      return state.out();
    },
    domainAudit: () => ({
      action: 'aggregate.enable_disable',
      targetType: 'aggregate',
      targetId: null,
      targetName: '聚合一号',
      detail: { enabled: false },
    }),
  };
  const deletePort: WriteDomainPort = {
    kind: 'delete',
    targetType: 'aggregate',
    dryRun: () => ({
      ok: true,
      summary: '删除聚合',
      targetRevision: 3,
      diff: { willDelete: { name: '聚合一号' } },
      targetName: '聚合一号',
    }),
    checkTarget: () => (state.tc() ? { ok: false, code: 'target_changed' } : { ok: true }),
    execute: (args, targetId) => {
      state.executed.push({ args, targetId });
      return state.out();
    },
    snapshot: async () => ({ projection: state.snap() }),
    domainAudit: () => ({
      action: 'aggregate.delete',
      targetType: 'aggregate',
      targetId: null,
      targetName: '聚合一号',
      detail: {},
    }),
  };
  return { toggle: togglePort, delete: deletePort };
}

function makeFixture(t: { after(fn: () => unknown): unknown }): Fixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-prop-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const audit: Array<Record<string, unknown>> = [];
  const executed: Array<Record<string, unknown>> = [];
  const capability = { enabled: 1, stale: 0, schema_hash: 'hash-1' };
  let targetChanged = false;
  let dryOk = true;
  let execOutcome: { ok: boolean; engineSyncPending?: boolean } = { ok: true };
  let snapshotContent: Record<string, unknown> = { id: 7, accessToken: 'secret-token-xyz' };
  const clock = { now: 1_700_000_000_000 };
  const now = () => clock.now;

  const state: PortState = {
    executed,
    tc: () => targetChanged,
    dry: () => dryOk,
    out: () => execOutcome,
    snap: () => snapshotContent,
  };
  const { toggle: togglePort, delete: deletePort } = makePorts(state);
  const executor: ProposalExecutorDeps = {
    db,
    audit: { write: (entry) => void audit.push(entry as Record<string, unknown>) },
    warn: () => {},
    now,
    domains: { toggle_aggregate: togglePort, delete_aggregate: deletePort },
    reloadCapability: () => ({ ...capability, input_schema: '{}' }),
  };
  const service = createProposalAdminService({
    db,
    audit: { write: (entry) => void audit.push(entry as Record<string, unknown>) },
    now,
    warn: () => {},
    executor,
  });
  return {
    db,
    audit,
    executed,
    capability,
    setTargetChanged: (value) => (targetChanged = value),
    setDryOk: (value) => (dryOk = value),
    setExecOutcome: (value) => (execOutcome = value),
    setSnapshot: (value) => (snapshotContent = value),
    executor,
    service,
    now,
    clock,
  };
}

function makeCapability(
  risk: 'write' | 'delete',
  elevated: boolean,
  tool = 'toggle_aggregate',
  op = 'aggregateSetEnabled',
) {
  return {
    risk,
    elevated: elevated ? 1 : 0,
    schema_hash: 'hash-1',
    method: risk === 'delete' ? 'DELETE' : 'PUT',
    path: '/api/v1/aggregates/:id',
    operation_id: op,
    toolName: tool,
  };
}

function draft(
  f: Fixture,
  opts: { risk?: 'write' | 'delete'; elevated?: boolean; args?: Record<string, unknown> } = {},
) {
  const risk = opts.risk ?? 'write';
  const elevated = opts.elevated ?? false;
  const capability = makeCapability(
    risk,
    elevated,
    risk === 'delete' ? 'delete_aggregate' : 'toggle_aggregate',
    risk === 'delete' ? 'aggregateDelete' : 'aggregateSetEnabled',
  );
  return createProposalDraft(f.executor, {
    toolName: capability.toolName,
    capability: {
      risk,
      elevated: capability.elevated,
      schema_hash: capability.schema_hash,
      method: capability.method,
      path: capability.path,
      operation_id: capability.operation_id,
    },
    args: opts.args ?? { id: 7, expectedRevision: 3, enabled: false },
    runContext: { runId: 0, actor: 'admin' },
    origin: { seq: 1, objectTypes: ['aggregate'] },
  }) as { proposal: { id: number; number: string; status: string; requiresConfirm: boolean } };
}

test('AC-06/S1：初始状态由动作类型与高危决定；编号 PB- + 6 位；创建审计一条', (t) => {
  const f = makeFixture(t);
  const pending = draft(f, { risk: 'write', elevated: false });
  // 仅 create + 未标高危为 pending：toggle（非 create）恒 awaiting_approval
  assert.equal(pending.proposal.status, 'awaiting_approval');
  assert.match(pending.proposal.number, /^PB-\d{6}$/);
  assert.equal(pending.proposal.requiresConfirm, false);
  const elevated = draft(f, { risk: 'write', elevated: true });
  assert.equal(elevated.proposal.requiresConfirm, true);
  const del = draft(f, { risk: 'delete' });
  assert.equal(del.proposal.requiresConfirm, true, '删除类天然需确认');
  assert.equal(PROPOSAL_STATUS_LABELS.pending, '待确认');
  assert.equal(PROPOSAL_STATUS_LABELS.awaiting_approval, '待审批');
  assert.equal(PROPOSAL_STATUS_LABELS.completed, '执行完成');
  assert.equal(PROPOSAL_STATUS_LABELS.failed, '执行失败');
  assert.equal(PROPOSAL_STATUS_LABELS.aborted, undefined);
  assert.equal(f.audit.filter((item) => item.action === 'ai.proposal.created').length, 3);
  const row = getProposal(f.db, pending.proposal.id);
  assert.ok(row && row.title.includes(pending.proposal.number), '标题固定句式含编号');
  assert.equal(row?.origin.includes('"tool"'), true, 'origin 记录溯源（工具 + 序号）');
});

test('AC-07/A2/A3：confirm 严格布尔；版本号缺失或不匹配 409；状态不变不写审计', async (t) => {
  const f = makeFixture(t);
  const del = draft(f, { risk: 'delete' });
  const rev = getProposal(f.db, del.proposal.id)?.proposal_revision ?? 1;
  const beforeAudit = f.audit.length;
  for (const bad of [undefined, false, 'true', 1, {}, null]) {
    await assert.rejects(
      () =>
        f.service.approve(
          del.proposal.id,
          { proposalRevision: rev, confirm: bad },
          { username: 'admin' },
        ),
      (err: { status?: number; extra?: { code?: string } }) =>
        err.status === 422 && err.extra?.code === 'explicit_confirmation_required',
      `confirm=${JSON.stringify(bad)} 必须 422`,
    );
  }
  assert.equal(getProposal(f.db, del.proposal.id)?.status, 'awaiting_approval', '状态不变');
  assert.equal(f.audit.length, beforeAudit, '未写审计');
  assert.equal(f.executed.length, 0, '未执行');

  await assert.rejects(
    () =>
      f.service.approve(
        del.proposal.id,
        { proposalRevision: rev + 5, confirm: true },
        { username: 'admin' },
      ),
    (err: { status?: number; extra?: { code?: string } }) =>
      err.status === 409 && err.extra?.code === 'proposal_revision_conflict',
  );
  const result = await f.service.approve(
    del.proposal.id,
    { proposalRevision: rev, confirm: true },
    { username: 'admin' },
  );
  assert.equal((result as { data: { status: string } }).data.status, 'completed');
  await assert.rejects(
    () =>
      f.service.approve(
        del.proposal.id,
        { proposalRevision: rev + 1, confirm: true },
        { username: 'admin' },
      ),
    (err: { status?: number }) => err.status === 409,
    '重复批准 409',
  );
  assert.equal(f.executed.length, 1, '业务只被执行一次');
});

test('AC-09/E1/AC-10/AC-11/AU1：执行单链路——域审计含 via 标记、快照落库不含凭据、审计序列恰为三段', async (t) => {
  const f = makeFixture(t);
  const del = draft(f, { risk: 'delete' });
  const rev = getProposal(f.db, del.proposal.id)?.proposal_revision ?? 1;
  await f.service.approve(
    del.proposal.id,
    { proposalRevision: rev, confirm: true },
    { username: 'admin' },
  );
  const row = getProposal(f.db, del.proposal.id);
  assert.equal(row?.status, 'completed');
  assert.ok(row?.snapshot_json, '删除前快照落库');
  assert.equal(typeof row?.snapshot_size, 'number');
  assert.doesNotMatch(String(row?.snapshot_json), /secret-token-xyz/, '快照不含凭据原值');
  assert.ok(String(row?.snapshot_json).includes('accessToken'), '凭据字段保留字段名、值替换占位');
  const domainAudit = f.audit.find((item) => item.action === 'aggregate.delete');
  assert.ok(domainAudit, '执行后补写域审计');
  assert.equal((domainAudit?.detail as { via?: string }).via, 'ai_proposal');
  assert.equal(
    (domainAudit?.detail as { proposal?: string }).proposal,
    proposalNumber(del.proposal.id),
  );
  assert.deepEqual(
    f.audit.filter((item) => item.targetId === del.proposal.id).map((item) => item.action),
    ['ai.proposal.created', 'ai.proposal.approved', 'ai.proposal.executed'],
    '审计序列恰为 created → approved → executed',
  );
  const detailJson = JSON.stringify(f.audit.filter((item) => item.targetId === del.proposal.id));
  assert.doesNotMatch(detailJson, /secret-token-xyz/, '审计不记值');
});

test('AC-10/SN3/SN4：快照残留 / 超限失败关闭——删除不执行，提案 failed 不可重试', async (t) => {
  const f = makeFixture(t);
  const big = draft(f, { risk: 'delete' });
  f.setSnapshot({ huge: 'x'.repeat(300 * 1024) });
  const rev = getProposal(f.db, big.proposal.id)?.proposal_revision ?? 1;
  await f.service.approve(
    big.proposal.id,
    { proposalRevision: rev, confirm: true },
    { username: 'admin' },
  );
  const after = getProposal(f.db, big.proposal.id);
  assert.equal(after?.status, 'failed');
  assert.equal(after?.failure_kind, 'snapshot_too_large');
  assert.equal(f.executed.length, 0, '快照超限时不执行删除');
  await assert.rejects(
    () =>
      f.service.approve(
        big.proposal.id,
        { proposalRevision: after?.proposal_revision ?? 1, confirm: true },
        { username: 'admin' },
      ),
    (err: { status?: number }) => err.status === 409,
    '不可重试失败再次批准 409',
  );
});

test('AC-09/E8/E9：目标被改过 / 能力被停用 → 批准时置 failed；执行链不调用业务方法', async (t) => {
  const f = makeFixture(t);
  const changed = draft(f, { risk: 'write', elevated: true });
  f.setTargetChanged(true);
  const rev = getProposal(f.db, changed.proposal.id)?.proposal_revision ?? 1;
  await f.service.approve(
    changed.proposal.id,
    { proposalRevision: rev, confirm: true },
    { username: 'admin' },
  );
  assert.equal(getProposal(f.db, changed.proposal.id)?.status, 'failed');
  assert.equal(getProposal(f.db, changed.proposal.id)?.failure_kind, 'target_changed');
  assert.equal(f.executed.length, 0);

  f.setTargetChanged(false);
  f.capability.enabled = 0;
  const disabled = draft(f, { risk: 'write', elevated: true });
  const rev2 = getProposal(f.db, disabled.proposal.id)?.proposal_revision ?? 1;
  await f.service.approve(
    disabled.proposal.id,
    { proposalRevision: rev2, confirm: true },
    { username: 'admin' },
  );
  assert.equal(getProposal(f.db, disabled.proposal.id)?.status, 'failed');
  assert.equal(getProposal(f.db, disabled.proposal.id)?.failure_kind, 'capability_disabled');
  assert.equal(f.executed.length, 0);
});

test('AC-06/S4/S5/S12：取消仅 pending、拒绝仅 awaiting_approval；其他状态 409；不存在 404', (t) => {
  const f = makeFixture(t);
  const awaiting = draft(f, { risk: 'write', elevated: false });
  const rev = getProposal(f.db, awaiting.proposal.id)?.proposal_revision ?? 1;
  assert.throws(
    () => f.service.cancel(awaiting.proposal.id, { proposalRevision: rev }, { username: 'admin' }),
    (err: { status?: number }) => err.status === 409,
    'awaiting_approval 不可取消',
  );
  const rejected = f.service.reject(
    awaiting.proposal.id,
    { proposalRevision: rev },
    { username: 'admin' },
  );
  assert.equal((rejected as { data: { status: string } }).data.status, 'rejected');
  assert.throws(
    () =>
      f.service.reject(awaiting.proposal.id, { proposalRevision: rev + 1 }, { username: 'admin' }),
    (err: { status?: number }) => err.status === 409,
  );
  assert.throws(
    () => f.service.cancel(99999, { proposalRevision: 1 }, { username: 'admin' }),
    (err: { status?: number }) => err.status === 404,
  );
  // pending 的受控行：新建类未标高危
  const pendingRow = draft(f, { risk: 'write', elevated: false });
  f.db
    .prepare("UPDATE ai_workbench_proposals SET kind = 'create', status = 'pending' WHERE id = ?")
    .run(pendingRow.proposal.id);
  const revP = getProposal(f.db, pendingRow.proposal.id)?.proposal_revision ?? 1;
  const cancelled = f.service.cancel(
    pendingRow.proposal.id,
    { proposalRevision: revP },
    { username: 'admin' },
  );
  assert.equal((cancelled as { data: { status: string } }).data.status, 'cancelled');
  assert.throws(
    () =>
      f.service.reject(
        pendingRow.proposal.id,
        { proposalRevision: revP + 1 },
        { username: 'admin' },
      ),
    (err: { status?: number }) => err.status === 409,
    '取消后拒绝 409',
  );
});

test('执行超时标记 exec_timeout 且不可重试，迟到写不得再次执行', async (t) => {
  const f = makeFixture(t);
  const late = { resolve: () => {} };
  f.executor.domains.toggle_aggregate = {
    ...f.executor.domains.toggle_aggregate,
    execute: () => {
      f.executed.push({ timedOut: true });
      return new Promise((resolve) => {
        late.resolve = () => resolve({ ok: true });
      });
    },
  };
  f.executor.executeTimeoutMs = 20;
  const row = draft(f, { risk: 'write', elevated: true });
  const rev = getProposal(f.db, row.proposal.id)?.proposal_revision ?? 1;
  const result = await f.service.approve(
    row.proposal.id,
    { proposalRevision: rev, confirm: true },
    { username: 'admin' },
  );
  assert.equal((result as { data: { status: string } }).data.status, 'failed');
  const failed = getProposal(f.db, row.proposal.id);
  assert.equal(failed?.status, 'failed');
  assert.equal(failed?.failure_kind, 'exec_timeout', '超时归因为结果未确认类别');
  assert.equal(failed?.retryable, 0, '超时不可重试');
  assert.match(String(failed?.exec_result), /结果未确认/);

  const executedBeforeRetry = f.executed.length;
  await assert.rejects(
    () =>
      f.service.approve(
        row.proposal.id,
        { proposalRevision: failed?.proposal_revision ?? 1, confirm: true },
        { username: 'admin' },
      ),
    (err: { status?: number; extra?: { code?: string } }) =>
      err.status === 409 && err.extra?.code === 'proposal_revision_conflict',
    '超时失败提案不得重试',
  );
  assert.equal(f.executed.length, executedBeforeRetry, '拒绝重试时不得再次调用写域');

  late.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(getProposal(f.db, row.proposal.id)?.status, 'failed', '迟到完成不得改写终态');
});

test('AC-06/S9：可重试失败再次批准成功；不可重试失败拒绝；启动收敛为「执行被中断」', async (t) => {
  const f = makeFixture(t);
  const retry = draft(f, { risk: 'write', elevated: true });
  f.setExecOutcome({ ok: false, engineSyncPending: true });
  const rev = getProposal(f.db, retry.proposal.id)?.proposal_revision ?? 1;
  await f.service.approve(
    retry.proposal.id,
    { proposalRevision: rev, confirm: true },
    { username: 'admin' },
  );
  const failedRow = getProposal(f.db, retry.proposal.id);
  assert.equal(failedRow?.status, 'failed');
  assert.equal(failedRow?.retryable, 1, '引擎未同步归可重试');
  f.setExecOutcome({ ok: true });
  const again = await f.service.approve(
    retry.proposal.id,
    { proposalRevision: failedRow?.proposal_revision ?? 1, confirm: true },
    { username: 'admin' },
  );
  assert.equal((again as { data: { status: string } }).data.status, 'completed');
  assert.equal((getProposal(f.db, retry.proposal.id)?.attempts ?? 0) >= 1, true);

  // 启动收敛：预置 executing 行
  const row = draft(f, { risk: 'write', elevated: true });
  f.db
    .prepare(
      "UPDATE ai_workbench_proposals SET status = 'executing', proposal_revision = proposal_revision + 1 WHERE id = ?",
    )
    .run(row.proposal.id);
  const count = convergeExecutingProposals(f.executor);
  assert.equal(count, 1);
  const converged = getProposal(f.db, row.proposal.id);
  assert.equal(converged?.status, 'failed');
  assert.equal(converged?.failure_kind, 'interrupted');
  assert.equal(converged?.retryable, 0);
});

test('AC-13/裁决 5：到期未决提案系统自动取消（actor=system），未到期零变化', (t) => {
  const f = makeFixture(t);
  const old = draft(f, { risk: 'write', elevated: true });
  const fresh = draft(f, { risk: 'write', elevated: true });
  const oldRev = getProposal(f.db, old.proposal.id)?.proposal_revision ?? 1;
  const freshRev = getProposal(f.db, fresh.proposal.id)?.proposal_revision ?? 1;
  f.clock.now += 91 * 24 * 3600 * 1000;
  f.db
    .prepare('UPDATE ai_workbench_proposals SET created_at = ? WHERE id = ?')
    .run(f.clock.now, fresh.proposal.id);
  const count = f.service.autoCancelExpired(90 * 24 * 3600 * 1000);
  assert.equal(count, 1);
  const oldRow = getProposal(f.db, old.proposal.id);
  assert.equal(oldRow?.status, 'cancelled');
  assert.equal(oldRow?.decided_by, 'system');
  assert.equal(getProposal(f.db, fresh.proposal.id)?.status, 'awaiting_approval');
  void oldRev;
  void freshRev;
});

test('AC-09 静态断言：提案状态列 UPDATE 仅在状态机模块；写工具执行器不含迁移函数', () => {
  const root = path.resolve(process.cwd());
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith('.ts')) files.push(rel);
    }
  };
  walk('src/modules/ai-workbench');
  const statusUpdates = files.filter((file) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    return /UPDATE\s+ai_workbench_proposals\s+SET\s+status\s*=/i.test(text);
  });
  assert.deepEqual(
    statusUpdates,
    ['src/modules/ai-workbench/proposals/state.ts'],
    '状态列 UPDATE 单点',
  );
  const writeTools = fs.readFileSync(
    path.join(root, 'src/modules/ai-workbench/tools/write-tools.ts'),
    'utf8',
  );
  assert.doesNotMatch(
    writeTools,
    /transitionProposal|approve|reject|cancel/i,
    '写工具端口只含创建；无迁移入口',
  );
});

/* ---------------- 返工轮（安全审查 2026-12-25 第二轮）：B-1 端到端 / B-3 / M-1 / M-2 / M-5 ---------------- */

function makeToggleE2E(
  db: PlatformDatabase,
  audit: Array<Record<string, unknown>>,
  executed: Array<{ args: Record<string, unknown>; targetId: string | null }>,
): ToggleE2EResult {
  const capability = {
    enabled: 1,
    stale: 0,
    schema_hash: 'hash-1',
    input_schema: JSON.stringify(WRITE_TOOL_INPUT_SCHEMAS.toggle_aggregate),
  };
  db.prepare(
    "INSERT INTO ai_workbench_capabilities (tool_name, operation_id, method, path, description, input_schema, risk, elevated, enabled, role_visibility, source, schema_hash, stale, created_at, updated_at) VALUES ('toggle_aggregate', 'aggregateSetEnabled', 'PUT', '/api/v1/aggregates/:id/enabled', '启停聚合的能力描述文字（不少于二十个字符以上的长度）', ?, 'write', 1, 1, '[\"管理员\"]', 'route', 'hash-1', 0, 0, 0)",
  ).run(JSON.stringify(WRITE_TOOL_INPUT_SCHEMAS.toggle_aggregate));
  const executor: ProposalExecutorDeps = {
    db,
    audit: { write: (entry) => void audit.push(entry as Record<string, unknown>) },
    warn: () => {},
    now: Date.now,
    domains: {
      toggle_aggregate: {
        kind: 'toggle',
        targetType: 'aggregate',
        dryRun: () => ({ ok: true, summary: '启停', targetRevision: 3, targetName: '聚合一号' }),
        checkTarget: (_targetId, expectedRevision) =>
          expectedRevision === 3 ? { ok: true } : { ok: false, code: 'target_changed' },
        execute: (args, targetId) => {
          executed.push({ args, targetId });
          return {
            ok: true,
            auditAction: 'aggregate.disable',
            auditTargetName: '聚合一号',
            auditDetail: { enabled: args.enabled === true },
          };
        },
        domainAudit: (_toolName, outcome) => ({
          action: outcome.auditAction ?? '',
          targetType: 'aggregate',
          targetId: null,
          targetName: outcome.auditTargetName ?? '聚合',
          detail: outcome.auditDetail ?? {},
        }),
      },
    },
    reloadCapability: () => capability,
  };
  return { capability, executor };
}

async function runToggleE2ECase(t: { after(fn: () => unknown): unknown }): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-e2e-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const audit: Array<Record<string, unknown>> = [];
  const executed: Array<{ args: Record<string, unknown>; targetId: string | null }> = [];
  const e2e = makeToggleE2E(db, audit, executed);
  const { executor } = e2e;
  const dispatcher = createToolDispatcher({
    db,
    writeTools: createWriteToolPort(e2e.executor),
  });
  const result = (await dispatcher({
    toolName: 'toggle_aggregate',
    args: { id: 7, expectedRevision: 3, enabled: true },
    allowedTools: ['toggle_aggregate'],
    signal: new AbortController().signal,
    context: { runId: 0, actor: 'admin' },
  })) as { proposal: { id: number; status: string } };
  assert.equal(result.proposal.status, 'awaiting_approval', '启停类恒待审批');
  const row = getProposal(db, result.proposal.id);
  const payload = JSON.parse(String((row as unknown as Record<string, unknown>).payload)) as Record<
    string,
    unknown
  >;
  assert.equal(payload.enabled, true, 'B-1：enabled 进入 payload');
  assert.equal(payload.expectedRevision, 3, 'B-1：expectedRevision 进入 payload');
  assert.equal(payload.id, 7);
  const service = createProposalAdminService({
    db,
    audit: { write: (entry) => void audit.push(entry as Record<string, unknown>) },
    now: Date.now,
    warn: () => {},
    executor,
  });

  await assertToggleApprove(service, dispatcher, result.proposal.id, 1, executed);
}
async function assertToggleApprove(
  service: {
    approve(
      id: number,
      input: { proposalRevision: number; confirm?: unknown },
      actor: { username: string },
    ): Promise<unknown>;
  },
  dispatcher: ReturnType<typeof createToolDispatcher>,
  proposalId: number,
  revision: number,
  executed: Array<{ args: Record<string, unknown>; targetId: string | null }>,
): Promise<void> {
  await service
    .approve(proposalId, { proposalRevision: revision, confirm: false }, { username: 'admin' })
    .then(
      () => assert.fail('非严格 confirm 不得通过'),
      (err: { status?: number }) => assert.equal(err.status, 422),
    );
  await service.approve(
    proposalId,
    { proposalRevision: revision, confirm: true },
    { username: 'admin' },
  );
  assert.equal(executed.length, 1);
  assert.equal(executed[0].args.enabled, true, 'B-1：执行时 enabled 与提案一致');
  assert.equal(
    executed[0].args.expectedRevision,
    3,
    'B-1：执行时 expectedRevision 与提案一致（CAS 生效）',
  );
  await assert.rejects(
    async () =>
      await dispatcher({
        toolName: 'toggle_aggregate',
        args: { id: 7, expectedRevision: 3 },
        allowedTools: ['toggle_aggregate'],
        signal: new AbortController().signal,
        context: { runId: 0, actor: 'admin' },
      }),
    (err: { code?: string }) => err.code === 'invalid_args',
    '缺 required enabled 得 invalid_args',
  );
  await assert.rejects(
    async () =>
      await dispatcher({
        toolName: 'toggle_aggregate',
        args: { id: 7, expectedRevision: 3, enabled: 'true' },
        allowedTools: ['toggle_aggregate'],
        signal: new AbortController().signal,
        context: { runId: 0, actor: 'admin' },
      }),
    (err: { code?: string }) => err.code === 'invalid_args',
    'enabled 字符串不强转',
  );
}

test('返工-B-1（端到端）：经真实分发器 toggle_aggregate {id, expectedRevision, enabled} → payload 含三键 → approve → execute 收到一致参数', async (t) => {
  await runToggleE2ECase(t);
});

/** 分发一次启停提案并返回落库行（复验 ① 会话归属用例专用夹具）。 */
async function dispatchToggleAndFetch(
  db: PlatformDatabase,
  dispatcher: ReturnType<typeof createToolDispatcher>,
  context: { runId: number; actor: string; conversationId?: number },
): Promise<Record<string, unknown>> {
  const result = (await dispatcher({
    toolName: 'toggle_aggregate',
    args: { id: 7, expectedRevision: 3, enabled: true },
    allowedTools: ['toggle_aggregate'],
    signal: new AbortController().signal,
    context,
  })) as { proposal: { id: number } };
  return getProposal(db, result.proposal.id) as unknown as Record<string, unknown>;
}

test('复验-conversation_id：分发上下文带会话 id 落库，缺省为 null（复验轮 ①）', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-conv-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  // 外键前提：会话与运行行真实存在（conversation_id REFERENCES ai_workbench_conversations）。
  const conversation = db
    .prepare(
      "INSERT INTO ai_workbench_conversations (title, created_at, updated_at) VALUES ('归属会话', 100, 100)",
    )
    .run() as { lastInsertRowid: number | bigint };
  const conversationId = Number(conversation.lastInsertRowid);
  const run = db
    .prepare(
      `INSERT INTO ai_workbench_runs
         (conversation_id, source, agent_id, agent_reason, status, input, title, model,
          started_by, started_at, created_at)
       VALUES (?, 'conversation', NULL, 'auto', 'running', '输入', '', 'm', 'admin', 100, 100)`,
    )
    .run(conversationId) as { lastInsertRowid: number | bigint };
  const runId = Number(run.lastInsertRowid);
  const e2e = makeToggleE2E(db, [], []);
  const dispatcher = createToolDispatcher({
    db,
    writeTools: createWriteToolPort(e2e.executor),
  });

  // 运行上下文带会话（真实链路由 runtime/tool-call 传 live.conversationId）→ 落库归属。
  const row = await dispatchToggleAndFetch(db, dispatcher, {
    runId,
    actor: 'admin',
    conversationId,
  });
  assert.equal(row.run_id, runId);
  assert.equal(row.conversation_id, conversationId, 'conversation_id = 运行所属会话');
  // 缺省 / 非正数会话 id：视为无会话（落库 null）。
  const row2 = await dispatchToggleAndFetch(db, dispatcher, { runId: 0, actor: 'admin' });
  assert.equal(row2.conversation_id, null, '无会话上下文落库 null');
  const row3 = await dispatchToggleAndFetch(db, dispatcher, {
    runId: 0,
    actor: 'admin',
    conversationId: 0,
  });
  assert.equal(row3.conversation_id, null, '非正数会话 id 视为无会话（落库 null）');
});

/* ------- 返工轮补录用例（安全审查返工 2026-12-25）：B-2 / B-3 / M-1 / M-2 / M-3·M-4·M-5 ------- */

test('返工-B-2（直调）：resourceDomain 接 resourcesWrite——create 固定 origin=manual；update/remove 透传 expectedRevision；conflict 归失败', async () => {
  const calls: Array<{ fn: string; args: unknown[] }> = [];
  const write = {
    create: (input: Record<string, unknown>) => {
      calls.push({ fn: 'create', args: [input] });
      return { resource: { id: 11, name: '资源甲' } };
    },
    update: (id: unknown, input: Record<string, unknown>, revision: unknown) => {
      calls.push({ fn: 'update', args: [id, input, revision] });
      return { conflict: false, resource: { id: 11, name: '资源甲', revision: 2 } };
    },
    remove: (id: unknown, revision: unknown) => {
      calls.push({ fn: 'remove', args: [id, revision] });
      return { ok: true, resourceName: '资源甲', revision: 2 };
    },
  };
  const createPort = resourceDomain(null as never, 'create', null, write);
  const created = (await createPort.execute({ body: { name: '资源甲' } }, null)) as { ok: boolean };
  assert.equal(created.ok, true);
  assert.equal(calls[0].fn, 'create');
  assert.equal(
    (calls[0].args[0] as Record<string, unknown>).origin,
    'manual',
    'B-2：create 固定 origin=manual（版本来源不得由模型指定）',
  );
  // 复验轮 ③（E1b 根因）：create 无目标对象，目标复核恒通过；不误判 target_missing。
  assert.deepEqual(createPort.checkTarget(null, null, null), { ok: true });

  const updatePort = resourceDomain(null as never, 'update', null, write);
  const updated = (await updatePort.execute(
    { body: { name: '资源甲改' }, expectedRevision: 3 },
    'r-11',
  )) as { ok: boolean };
  assert.equal(updated.ok, true);
  assert.equal(calls[1].fn, 'update');
  assert.equal(calls[1].args[0], 'r-11');
  assert.equal(calls[1].args[2], 3, 'B-2：update 透传调用方 expectedRevision（CAS）');

  const conflictWrite = {
    ...write,
    update: () => ({ conflict: true }),
    remove: () => ({ conflict: true }),
  };
  const conflictPort = resourceDomain(null as never, 'update', null, conflictWrite);
  const conflict = (await conflictPort.execute({ body: {}, expectedRevision: 9 }, 'r-11')) as {
    ok: boolean;
    conflict?: boolean;
  };
  assert.equal(conflict.ok, false, 'B-2：业务 conflict 归执行失败（target_changed）');
  assert.equal(conflict.conflict, true);
});

interface ResourceE2E {
  executor: ProposalExecutorDeps;
  service: ReturnType<typeof createProposalAdminService>;
  audit: Array<Record<string, unknown>>;
  removeCalls: Array<{ id: unknown; revision: unknown }>;
  resourceId: number;
}

function makeResourceDeleteE2E(
  t: { after(fn: () => unknown): unknown },
  removeResult: () => Record<string, unknown>,
): ResourceE2E {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-res-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const info = db
    .prepare(
      "INSERT INTO resources (slug, name, kind, created_at, updated_at) VALUES ('subdeck-rework-b2-fixture', '资源乙', 'raw', '2026-12-25T00:00:00Z', '2026-12-25T00:00:00Z')",
    )
    .run() as { lastInsertRowid: number | bigint };
  const resourceId = Number(info.lastInsertRowid);
  const audit: Array<Record<string, unknown>> = [];
  const removeCalls: Array<{ id: unknown; revision: unknown }> = [];
  const domain = resourceDomain(db, 'delete', null, {
    create: () => ({}),
    update: () => ({}),
    remove: (id: unknown, revision: unknown) => {
      removeCalls.push({ id, revision });
      return removeResult();
    },
  });
  const executor: ProposalExecutorDeps = {
    db,
    audit: { write: (entry) => void audit.push(entry as Record<string, unknown>) },
    warn: () => {},
    now: Date.now,
    domains: { delete_resource: domain },
    reloadCapability: () => ({ enabled: 1, stale: 0, schema_hash: 'hash-1', input_schema: '{}' }),
  };
  const service = createProposalAdminService({
    db,
    audit: { write: (entry) => void audit.push(entry as Record<string, unknown>) },
    now: Date.now,
    warn: () => {},
    executor,
  });
  return { executor, service, audit, removeCalls, resourceId };
}

async function runResourceDeleteCase(
  t: { after(fn: () => unknown): unknown },
  removeResult: () => Record<string, unknown>,
): Promise<{ row: Record<string, unknown>; e2e: ResourceE2E }> {
  const e2e = makeResourceDeleteE2E(t, removeResult);
  const created = createProposalDraft(e2e.executor, {
    toolName: 'delete_resource',
    capability: {
      risk: 'delete',
      elevated: 0,
      schema_hash: 'hash-1',
      method: 'DELETE',
      path: '/api/v1/resources/:id',
      operation_id: 'resourceDelete',
    },
    args: { id: e2e.resourceId, expectedRevision: 1 },
    runContext: { runId: 0, actor: 'admin' },
    origin: { seq: 1, objectTypes: ['resource'] },
  }) as { proposal: { id: number } };
  await e2e.service.approve(
    created.proposal.id,
    { proposalRevision: 1, confirm: true },
    { username: '操作员乙', ip: '192.0.2.10', requestId: 'req-b2' },
  );
  const row = getProposal(e2e.executor.db, created.proposal.id) as unknown as Record<
    string,
    unknown
  >;
  return { row, e2e };
}

test('返工-B-2（端到端）：delete_resource 经执行链 → remove 收到 (id, expectedRevision)；域审计 targetId 非空、via=ai_proposal', async (t) => {
  const { row, e2e } = await runResourceDeleteCase(t, () => ({
    ok: true,
    resourceName: '资源乙',
    revision: 2,
  }));
  assert.equal(row.status, 'completed');
  assert.equal(e2e.removeCalls.length, 1, 'B-2：业务写方法被真实调用');
  assert.equal(
    Number(e2e.removeCalls[0].id),
    e2e.resourceId,
    'B-2：目标 id 透传（target_id 列 TEXT，repo 内部 Number 化）',
  );
  assert.equal(Number(e2e.removeCalls[0].revision), 1, 'B-2：expectedRevision 透传业务方法（CAS）');
  const domainAudit = e2e.audit.find(
    (entry) =>
      entry.action === 'resource.delete' &&
      (entry.detail as Record<string, unknown> | undefined)?.via === 'ai_proposal',
  ) as Record<string, unknown> | undefined;
  assert.ok(domainAudit, 'B-2/M-4：域审计补写且带 via 标记');
  assert.equal(domainAudit.targetId, e2e.resourceId, 'M-4：域审计 targetId 非空且为资源 id');
  assert.equal(domainAudit.targetName, '资源乙');
  // remove 后行已删除：revision 如实为 null；detail 含 via 与提案编号（审计补写标记）
  assert.deepEqual(domainAudit.detail, {
    kind: 'delete',
    revision: null,
    via: 'ai_proposal',
    proposal: 'PB-000001',
  });
});

test('返工-B-2（端到端·conflict）：remove 返回 conflict → 提案 failed/target_revision_conflict，业务方法确被调用', async (t) => {
  const { row, e2e } = await runResourceDeleteCase(t, () => ({ conflict: true }));
  assert.equal(row.status, 'failed');
  assert.equal(row.failure_kind, 'target_changed', 'B-2：业务冲突归因 target_changed');
  const exec = JSON.parse(String(row.exec_result)) as { failureKind?: string };
  assert.equal(
    exec.failureKind,
    'target_changed',
    'B-2：exec_result 归因 target_changed（错误码 target_revision_conflict 由响应层映射）',
  );
  assert.equal(e2e.removeCalls.length, 1, '冲突来自业务返回而非预检');
});

test('返工-B-3：审批 actor 全链透传——decided_by 与审计 username/ip 逐条一致（不可抵赖）', async (t) => {
  const f = makeFixture(t);
  const a = draft(f, { risk: 'write' });
  const b = draft(f, { risk: 'write' });
  await f.service.approve(
    a.proposal.id,
    { proposalRevision: 1, confirm: true },
    { username: '操作员甲', ip: '192.0.2.10', requestId: 'req-b3-1' },
  );
  f.service.reject(
    b.proposal.id,
    { proposalRevision: 1 },
    { username: '操作员乙', ip: '192.0.2.11', requestId: 'req-b3-2' },
  );
  const rowA = getProposal(f.db, a.proposal.id) as unknown as Record<string, unknown>;
  const rowB = getProposal(f.db, b.proposal.id) as unknown as Record<string, unknown>;
  assert.equal(rowA.decided_by, '操作员甲', 'B-3：decided_by 为真实批准人');
  assert.equal(rowB.decided_by, '操作员乙', 'B-3：decided_by 为真实拒绝人');
  const approved = f.audit.find((entry) => entry.action === 'ai.proposal.approved') as Record<
    string,
    unknown
  >;
  const rejected = f.audit.find((entry) => entry.action === 'ai.proposal.rejected') as Record<
    string,
    unknown
  >;
  assert.equal(approved.username, '操作员甲', 'B-3：批准审计归属批准人');
  assert.equal(approved.ip, '192.0.2.10');
  assert.equal(approved.requestId, 'req-b3-1');
  assert.equal(rejected.username, '操作员乙', 'B-3：拒绝审计归属拒绝人');
  assert.equal(rejected.ip, '192.0.2.11');
});

interface OverrideFixture {
  db: PlatformDatabase;
  audit: Array<Record<string, unknown>>;
  auditDep: { write: (entry: Record<string, unknown>) => void };
  rowBefore: () => Record<string, unknown>;
  rejectsOverride: (input: Record<string, unknown>, why: string) => void;
}

function makeOverrideFixture(t: { after(fn: () => unknown): unknown }): OverrideFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-ovr-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.prepare(
    "INSERT INTO ai_workbench_capabilities (tool_name, operation_id, method, path, description, input_schema, risk, elevated, enabled, role_visibility, source, schema_hash, stale, created_at, updated_at) VALUES ('toggle_aggregate', 'aggregateSetEnabled', 'PUT', '/api/v1/aggregates/:id/enabled', '内置描述文字（不少于二十个字符以上的长度占位）', '{}', 'write', 1, 1, '[]', 'route', 'hash-1', 0, 0, 0)",
  ).run();
  const audit: Array<Record<string, unknown>> = [];
  const auditDep = { write: (entry: Record<string, unknown>) => void audit.push(entry) };
  const rowBefore = () =>
    db
      .prepare('SELECT description_override, role_visibility FROM ai_workbench_capabilities')
      .get() as Record<string, unknown>;
  const rejectsOverride = (input: Record<string, unknown>, why: string): void => {
    assert.throws(
      () =>
        overrideCapabilityRow(
          db,
          'toggle_aggregate',
          input as never,
          1,
          { username: '管理员' },
          auditDep,
          () => {},
        ),
      (err: { status?: number }) => err.status === 422,
      why,
    );
  };
  return { db, audit, auditDep, rowBefore, rejectsOverride };
}

test('返工-M-1：覆盖入口卫生——描述地址样式/敏感词/短文本与非法 roleVisibility 均 422 且零写入；合法覆盖才落库并写审计', (t) => {
  const fx = makeOverrideFixture(t);
  fx.rejectsOverride({ descriptionOverride: '太短的描述' }, 'M-1：描述覆盖不足 20 字拒绝');
  fx.rejectsOverride(
    { descriptionOverride: '这段描述里包含 https://example.com 地址样式文本足够长' },
    'M-1：描述覆盖含 URL 样式拒绝',
  );
  fx.rejectsOverride(
    { descriptionOverride: '这段描述里包含 cookie 凭据词样式文本足够长' },
    'M-1：描述覆盖含敏感词拒绝',
  );
  fx.rejectsOverride({ roleVisibility: ['含 空格'] }, 'M-1：roleVisibility 元素含空白拒绝');
  fx.rejectsOverride({ roleVisibility: '管理员' }, 'M-1：roleVisibility 非数组拒绝');
  const before = fx.rowBefore();
  assert.equal(fx.audit.length, 0, 'M-1：全部拒绝不写审计');
  overrideCapabilityRow(
    fx.db,
    'toggle_aggregate',
    {
      descriptionOverride: '用于测试的合法描述覆盖文本（长度合规且无地址样式）',
      roleVisibility: ['管理员'],
    } as never,
    2,
    { username: '管理员' },
    fx.auditDep,
    () => {},
  );
  const after = fx.rowBefore();
  assert.notEqual(after.description_override, before.description_override, 'M-1：合法覆盖落库');
  assert.equal(after.role_visibility, '["管理员"]');
  const entry = fx.audit[0] as Record<string, unknown>;
  assert.equal(entry.action, 'ai.capability.updated');
  assert.deepEqual(
    [...((entry.detail as Record<string, unknown>).changed as string[])].sort(),
    ['descriptionOverride', 'roleVisibility'],
    'M-1：审计只记变更字段名',
  );
});

test('返工-M-2：删除类执行失败先清快照三列再 failed；成功对照保留快照', async (t) => {
  const f = makeFixture(t);
  const bad = draft(f, { risk: 'delete', args: { id: 7 } });
  const rowBadBefore = getProposal(f.db, bad.proposal.id) as unknown as Record<string, unknown>;
  assert.equal(rowBadBefore.snapshot_json, null, '前置：草稿期不拍快照（快照在执行链步序拍）');
  f.setExecOutcome({ ok: false });
  await f.service.approve(
    bad.proposal.id,
    { proposalRevision: 1, confirm: true },
    { username: 'admin' },
  );
  const rowBad = getProposal(f.db, bad.proposal.id) as unknown as Record<string, unknown>;
  assert.equal(rowBad.status, 'failed');
  assert.equal(rowBad.snapshot_json, null, 'M-2：失败后快照正文清除');
  assert.equal(rowBad.snapshot_size, null, 'M-2：失败后快照大小清除');
  assert.equal(rowBad.snapshot_taken_at, null, 'M-2：失败后快照时间清除');
  const good = draft(f, { risk: 'delete', args: { id: 7 } });
  f.setExecOutcome({ ok: true });
  await f.service.approve(
    good.proposal.id,
    { proposalRevision: 1, confirm: true },
    { username: 'admin' },
  );
  const rowGood = getProposal(f.db, good.proposal.id) as unknown as Record<string, unknown>;
  assert.equal(rowGood.status, 'completed');
  assert.ok(rowGood.snapshot_json, '对照：成功路径快照保留');
});

test('返工-M-3/M-4/M-5/B-2 静态断言：预算 CAS 透传、订阅端口如实派生、域审计动作名逐字对齐路由、资源 create 固定 origin', () => {
  const read = (rel: string): string => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
  const mutations = read('src/modules/b3b/aggregates/service-mutations.ts');
  assert.match(mutations, /expectedRevision\?: unknown/, 'M-3：服务签名含可选 revision');
  const aggregates = read('src/modules/ai-workbench/proposals/domain-aggregates.ts');
  assert.match(aggregates, /aiBudgetUpdate\(/, 'M-3：执行链调 aiBudgetUpdate');
  assert.match(
    aggregates,
    /args\.expectedRevision/,
    'M-3：第三参透传调用方 revision（CAS 不重试）',
  );
  const subscriptions = read('src/modules/ai-workbench/proposals/domain-subscriptions.ts');
  assert.match(subscriptions, /audit\.localOnly === true/, 'M-5：localOnly 由端口审计派生');
  assert.match(
    subscriptions,
    /result\.engineSyncPending === true/,
    'M-5：engineSyncPending 由业务结果派生',
  );
  const resources = read('src/modules/ai-workbench/proposals/domain-resources.ts');
  assert.match(resources, /origin: 'manual'/, 'B-2：资源 create 固定 origin=manual');

  const routesDir = path.resolve(process.cwd(), 'src/http/fastify/routes');
  const routeText = fs
    .readdirSync(routesDir)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => fs.readFileSync(path.join(routesDir, name), 'utf8'))
    .join('\n');
  const domainText = [
    'src/modules/ai-workbench/proposals/domain-aggregates.ts',
    'src/modules/ai-workbench/proposals/domain-resources.ts',
    'src/modules/ai-workbench/proposals/domain-subscriptions.ts',
    'src/modules/ai-workbench/proposals/domain-b4.ts',
  ]
    .map(read)
    .join('\n');
  const actions = [
    ...new Set(
      [
        ...domainText.matchAll(
          /'((?:aggregate|subscription|resource|monitor|maintenance|status_event)(?:\.[a-z_]+)+)'/g,
        ),
      ].map((m) => m[1]),
    ),
  ].sort();
  assert.ok(actions.length >= 8, `M-4：域动作名应成体系（实际 ${actions.length}）`);
  for (const action of actions) {
    assert.ok(
      routeText.includes(`'${action}'`),
      `M-4：域审计动作名 ${action} 必须与路由 handler 逐字一致`,
    );
  }
});

/** R1 夹具：插入一条工作台运行（会话内或无会话；字面量列名，迁移 017/018）。 */
function insertFilterRun(db: PlatformDatabase, conversationId: number | null, now: number): number {
  return Number(
    db
      .prepare(
        `INSERT INTO ai_workbench_runs
           (conversation_id, source, agent_id, agent_reason, status, input, title, model,
            started_by, started_at, created_at)
         VALUES (?, 'conversation', NULL, 'auto', 'completed', '输入', '', 'm', 'admin', ?, ?)`,
      )
      .run(conversationId, now, now).lastInsertRowid,
  );
}

/** R1 夹具：按 (run, conversation) 计划插入提案行，返回 id 列表（编号 PB-8x0001）。 */
function insertFilterProposals(
  db: PlatformDatabase,
  plans: Array<{ run: number | null; conversation: number | null }>,
  now: number,
): number[] {
  const insert = db.prepare(
    `INSERT INTO ai_workbench_proposals
       (number_text, run_id, conversation_id, tool_name, operation_id, method, path,
        title, payload, created_at)
     VALUES (?, ?, ?, 'toggle_aggregate', 'aggregateSetEnabled', 'PUT',
             '/api/v1/aggregates/:id', '提案标题', '{}', ?)`,
  );
  const ids: number[] = [];
  for (const [index, plan] of plans.entries()) {
    const info = insert.run(`PB-8${index}0001`, plan.run, plan.conversation, now + index);
    ids.push(Number(info.lastInsertRowid));
  }
  return ids;
}

/** R1 审批服务构造（与既有用例同参：夹具 db/now/executor）。 */
function approvalOf(f: Fixture) {
  return createProposalApprovalService({
    db: f.db,
    now: f.now,
    warn: () => {},
    executor: f.executor,
  });
}

test('R1：审批服务 listQuery 支持 runId 筛选、与 conversationId 组合，游标语义不变', (t) => {
  const f = makeFixture(t);
  const now = f.now();
  const conversation = f.db
    .prepare(
      'INSERT INTO ai_workbench_conversations (title, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?)',
    )
    .run('筛选会话', now, now, now);
  const conversationId = Number(conversation.lastInsertRowid);
  const runA = insertFilterRun(f.db, conversationId, now);
  const runB = insertFilterRun(f.db, null, now);
  const ids = insertFilterProposals(
    f.db,
    [
      { run: runA, conversation: conversationId },
      { run: runA, conversation: null },
      { run: runB, conversation: conversationId },
    ],
    now,
  );
  const approval = approvalOf(f);

  assert.equal(approval.list({ limit: 10 }).data.length, 3, '无筛选返回全部');
  const idsOf = (page: { data: Array<{ id: number }> }) =>
    page.data.map((row) => row.id).sort((a, b) => a - b);
  assert.deepEqual(
    idsOf(approval.list({ runId: runA, limit: 10 })),
    [ids[0], ids[1]].sort((a, b) => a - b),
    'runId 筛选只留该运行',
  );
  assert.deepEqual(
    idsOf(approval.list({ conversationId, limit: 10 })),
    [ids[0], ids[2]].sort((a, b) => a - b),
    'conversationId 筛选',
  );
  assert.deepEqual(
    idsOf(approval.list({ conversationId, runId: runA, limit: 10 })),
    [ids[0]],
    '组合筛选取交集',
  );
  assert.deepEqual(
    idsOf(approval.list({ runId: runB, conversationId, limit: 10 })),
    [ids[2]],
    'runB×会话交集恰为该行',
  );
  assert.deepEqual(approval.list({ runId: 999999, limit: 10 }).data, [], '不存在的 runId 空列表');

  // 游标语义不变：runId 筛选下游标从该筛选结果集继续。
  const page1 = approval.list({ runId: runA, limit: 1 });
  assert.equal(page1.data.length, 1);
  const cursor = page1.nextCursor;
  assert.equal(typeof cursor, 'number', '还有剩余行时给出游标');
  const page2 = approval.list({ runId: runA, limit: 10, cursor: cursor ?? undefined });
  assert.equal(page2.data.length, 1);
  assert.equal(page2.nextCursor, null, '筛选结果耗尽后游标为 null');
  assert.notEqual(page2.data[0].id, page1.data[0].id, '两页不重叠');
});

test('F5 P2-2：域执行抛未知异常 → exec_result 固定「执行出错」，原样异常文本不透出', async (t) => {
  const f = makeFixture(t);
  const created = draft(f, { risk: 'write', elevated: false });
  const domain = f.executor.domains.toggle_aggregate;
  const original = domain.execute;
  domain.execute = () => {
    throw new Error('原样异常文本-RAW-XYZ internal.example.test');
  };
  t.after(() => {
    domain.execute = original;
  });
  const rev = getProposal(f.db, created.proposal.id)?.proposal_revision ?? 1;
  const result = await f.service.approve(
    created.proposal.id,
    { proposalRevision: rev, confirm: true },
    { username: 'admin' },
  );
  assert.equal((result as { data: { status: string } }).data.status, 'failed');
  const row = getProposal(f.db, created.proposal.id);
  assert.equal(row?.status, 'failed');
  assert.equal(row?.failure_kind, 'validation_failed');
  const exec = JSON.parse(String(row?.exec_result)) as Record<string, unknown>;
  assert.equal(exec.ok, false);
  assert.equal(exec.message, '执行出错');
  const serialized = JSON.stringify(row?.exec_result);
  assert.equal(serialized.includes('RAW-XYZ'), false, '原样异常文本不得进入 exec_result');
  assert.equal(serialized.includes('internal.example.test'), false);
  assert.equal(JSON.stringify(f.audit).includes('RAW-XYZ'), false, '审计不含原样异常文本');
});
