/*
 * Phase 4 批 1：回滚写提案两件（restore_resource_version / restore_aggregate_version）：
 * - 默认停用 + 无角色可达；回滚 dryRun 结构化 diff / 固定摘要 / 零副作用；
 * - 审批二次确认、CAS 冲突、no_change 两阶段、提交后异常仍完成 + 警告 + 域审计；
 * - 复用既有恢复服务：新版本 source='restore'、revision CAS、访问密钥保留、缓存清理；
 * - 审计复用 resource.restore / aggregate.version_restore + via/proposal + 证据键；
 * - 触发器无人值守运行双层拒绝；内置角色追加 3 个配置只读工具且不改自定义。
 * 临时 DATA_DIR（前缀 subdeck-aiwb-p4b1-），用后清理。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createB3bApp, closeB3b, json } from './helpers/b3b-app.ts';
import { seedAggregate, seedAiResource, seedResource } from './helpers/b3b-seed.ts';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import { ToolDispatchError } from '../src/modules/ai-workbench/tools/types.js';
import { createConfigRollbackDomains } from '../src/modules/ai-workbench/proposals/domain-config-rollback.js';
import { validateArgs } from '../src/modules/ai-workbench/tools/validate.js';
import { WRITE_TOOL_INPUT_SCHEMAS } from '../src/modules/ai-workbench/tools/write-schemas.js';
import { selectAgentCapabilities } from '../src/modules/ai-workbench/runtime/conversations.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';
import type { PlatformDatabase } from '../src/types/db.js';

const PREFIX = 'aiwb-p4b1-';
const ACTOR = { username: 'admin', ip: '127.0.0.1', requestId: 'req-p4b1' };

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

function enableRollbackTool(db: PlatformDatabase, tool: string): void {
  db.prepare(
    'UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = ? WHERE tool_name = ?',
  ).run(JSON.stringify(['通用助手']), tool);
}

function capabilityOf(
  db: PlatformDatabase,
  tool: string,
): {
  method: string;
  path: string;
  operation_id: string;
  schema_hash: string;
  enabled: number;
  elevated: number;
  risk: string;
} {
  const row = db
    .prepare(
      'SELECT method, path, operation_id, schema_hash, enabled, elevated, risk FROM ai_workbench_capabilities WHERE tool_name = ?',
    )
    .get(tool) as {
    method: string;
    path: string;
    operation_id: string;
    schema_hash: string;
    enabled: number;
    elevated: number;
    risk: string;
  };
  assert.ok(row, `能力行 ${tool} 必须存在`);
  return row;
}

async function createProposal(
  ctx: AppCtx,
  toolName: string,
  args: Record<string, unknown>,
  runId = 0,
): Promise<{ id: number; number: string; title: string; elevated: boolean; kind: string }> {
  const cap = capabilityOf(ctx.db, toolName);
  const result = (await ctx.service.createWriteProposal({
    toolName,
    capability: {
      risk: cap.risk === 'delete' ? 'delete' : 'write',
      elevated: cap.elevated,
      schema_hash: cap.schema_hash,
      method: cap.method,
      path: cap.path,
      operation_id: cap.operation_id,
    },
    args,
    runContext: { runId, actor: 'admin' },
  })) as { proposal: Record<string, unknown> };
  return result.proposal as {
    id: number;
    number: string;
    title: string;
    elevated: boolean;
    kind: string;
  };
}

function proposalRow(db: PlatformDatabase, id: number): Record<string, unknown> {
  return db.prepare('SELECT * FROM ai_workbench_proposals WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
}

function auditRows(db: PlatformDatabase, action: string): Array<Record<string, unknown>> {
  return db
    .prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY id ASC')
    .all(action) as Array<Record<string, unknown>>;
}

async function createResourceWithVersions(ctx: AppCtx, name: string, contents: string[]) {
  const created = await ctx.request('POST', '/api/v1/resources', {
    body: { name, kind: 'rules', content: contents[0] },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.resource.id);
  for (const content of contents.slice(1)) {
    const current = await ctx.request('GET', `/api/v1/resources/${id}`);
    const detail = json(current).data as { name: string };
    const saved = await ctx.request('PUT', `/api/v1/resources/${id}`, {
      body: { name: detail.name, content },
      ifMatch: String(current.headers.etag),
    });
    assert.equal(saved.statusCode, 200, saved.payload);
  }
  return id;
}

async function createAggregateWithVersions(
  ctx: AppCtx,
  input: {
    name: string;
    slug: string;
    kind: string;
    configs: Array<Record<string, unknown>>;
    ruleIds?: number[];
  },
): Promise<number> {
  const created = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: input.name,
      slug: input.slug,
      kind: input.kind,
      config: input.configs[0],
      ...(input.ruleIds ? { ruleIds: input.ruleIds } : {}),
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.aggregate.id);
  for (const config of input.configs.slice(1)) {
    const current = await ctx.request('GET', `/api/v1/aggregates/${id}`);
    const detail = json(current).data as { name: string; revision: number };
    const saved = await ctx.request('PUT', `/api/v1/aggregates/${id}`, {
      body: { name: detail.name, config },
      ifMatch: `"rev-${detail.revision}"`,
    });
    assert.equal(saved.statusCode, 200, saved.payload);
  }
  return id;
}

test('回滚工具首落库默认停用、无角色可达；未启用前不在角色能力清单', async (t) => {
  const ctx = await setupApp(t);
  for (const tool of ['restore_resource_version', 'restore_aggregate_version']) {
    const row = ctx.db
      .prepare(
        'SELECT source, method, risk, elevated, enabled, role_visibility, path FROM ai_workbench_capabilities WHERE tool_name = ?',
      )
      .get(tool) as Record<string, unknown>;
    assert.ok(row, `${tool} 能力行存在`);
    assert.equal(row.source, 'tool');
    assert.equal(row.method, 'POST');
    assert.equal(row.risk, 'write');
    assert.equal(row.elevated, 1);
    assert.equal(row.enabled, 0);
    assert.equal(row.role_visibility, '[]');
    assert.match(String(row.path), /^tool:config\//);
  }
  const visible = selectAgentCapabilities(ctx.db, '通用助手', [
    'restore_resource_version',
    'restore_aggregate_version',
  ]);
  assert.deepEqual(
    visible.map((row) => row.tool_name),
    [],
  );
});

interface ResourceRollbackFixture {
  resourceId: number;
  profileId: number;
  before: { content: string; revision: number };
  versionsBefore: number;
  auditBefore: number;
}

async function seedResourceRollbackFixture(
  ctx: Awaited<ReturnType<typeof setupApp>>,
): Promise<ResourceRollbackFixture> {
  const resourceId = await createResourceWithVersions(ctx, `${PREFIX}规则资源`, [
    'DOMAIN,v1.example.test,PROXY\n',
    'DOMAIN,v2.example.test,PROXY\n',
    'DOMAIN,v3.example.test,PROXY\n',
    'DOMAIN,v4.example.test,PROXY\n',
  ]);
  const profileId = seedAggregate(ctx.db, {
    slug: `${PREFIX}rollback-profile`,
    name: `${PREFIX}引用聚合`,
    kind: 'profile',
    config: JSON.stringify({
      subscriptions: [],
      rules: [{ type: 'resource', id: resourceId, interval: 86400 }],
      groups: [],
      settings: {},
      final: 'DIRECT',
    }),
  });
  ctx.db
    .prepare(
      'INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(profileId, 'mihomo', 'sig', 'cached', '2026-12-29T00:00:00.000Z');
  const before = ctx.db
    .prepare('SELECT content, revision FROM resources WHERE id = ?')
    .get(resourceId) as { content: string; revision: number };
  const versionsBefore = Number(
    (
      ctx.db
        .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
        .get(resourceId) as { n: number }
    ).n,
  );
  const auditBefore = Number(
    (ctx.db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number }).n,
  );
  return { resourceId, profileId, before, versionsBefore, auditBefore };
}

function assertResourceRollbackProposal(
  row: Record<string, unknown>,
  proposal: { number: string },
  fixture: ResourceRollbackFixture,
): void {
  assert.equal(row.risk, 'write');
  assert.equal(row.elevated, 1);
  assert.equal(row.status, 'awaiting_approval');
  assert.equal(row.target_type, 'resource');
  assert.equal(row.target_id, String(fixture.resourceId));
  assert.equal(Number(row.target_revision), fixture.before.revision);
  assert.equal(row.snapshot_json, null);
  const diff = JSON.parse(String(row.diff_json)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(diff).sort(), [
    'counts',
    'fields',
    'impactAggregates',
    'impactCounts',
    'lines',
    'notes',
    'rollback',
  ]);
  const rollbackMeta = diff.rollback as Record<string, unknown>;
  assert.equal(rollbackMeta.objectType, 'resource');
  assert.equal(rollbackMeta.objectKind, 'rules');
  assert.equal(rollbackMeta.fromVersionNo, 4);
  assert.equal(rollbackMeta.toVersionNo, 2);
  assert.equal(rollbackMeta.currentRecorded, true);
  assert.ok(Number(rollbackMeta.targetSavedAt) > 0);
  const impactCounts = diff.impactCounts as Record<string, unknown>;
  assert.equal(impactCounts.aggregates, 1);
  assert.equal(impactCounts.cacheEntries, 1);
  assert.equal(impactCounts.publicLinks, 1);
  const lines = diff.lines as Array<Record<string, unknown>>;
  assert.ok(lines.some((line) => line.type === 'del' && String(line.text).includes('v4')));
  assert.ok(lines.some((line) => line.type === 'add' && String(line.text).includes('v2')));
  assert.match(
    String(row.summary),
    /^回滚到版本 2 · 影响 1 个聚合 · 公开链接 1 条 · 缓存 1 条 · 绑定 Token 0 个/,
  );
  void proposal;
}

function assertResourceDryRunZeroSideEffects(
  ctx: Awaited<ReturnType<typeof setupApp>>,
  fixture: ResourceRollbackFixture,
): void {
  const afterDry = ctx.db
    .prepare('SELECT content, revision FROM resources WHERE id = ?')
    .get(fixture.resourceId) as { content: string; revision: number };
  assert.deepEqual(afterDry, fixture.before);
  assert.equal(
    Number(
      (
        ctx.db
          .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
          .get(fixture.resourceId) as { n: number }
      ).n,
    ),
    fixture.versionsBefore,
  );
  assert.equal(
    Number(
      (
        ctx.db
          .prepare('SELECT COUNT(*) AS n FROM subscription_content_cache WHERE aggregate_id = ?')
          .get(fixture.profileId) as { n: number }
      ).n,
    ),
    1,
  );
  assert.equal(
    Number((ctx.db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number }).n),
    fixture.auditBefore + 1,
    '仅提案创建审计',
  );
}

function assertResourceApprovalOutcome(
  ctx: Awaited<ReturnType<typeof setupApp>>,
  proposalId: number,
  proposalNumber: string,
  fixture: ResourceRollbackFixture,
): void {
  const done = proposalRow(ctx.db, proposalId);
  assert.equal(done.status, 'completed');
  const execResult = JSON.parse(String(done.exec_result)) as Record<string, unknown>;
  assert.equal(execResult.ok, true);
  assert.match(
    String(execResult.message),
    /回滚到版本 2，生成新版本 5；清理订阅缓存 1 条，涉及引用聚合 1 个/,
  );
  assert.deepEqual(execResult.warnings, []);
  const restored = ctx.db
    .prepare('SELECT content, revision FROM resources WHERE id = ?')
    .get(fixture.resourceId) as { content: string; revision: number };
  assert.equal(restored.content, 'DOMAIN,v2.example.test,PROXY\n');
  assert.equal(restored.revision, fixture.before.revision + 1);
  const newVersion = ctx.db
    .prepare(
      'SELECT version_no, source, restored_from_version_no FROM resource_versions WHERE resource_id = ? ORDER BY version_no DESC LIMIT 1',
    )
    .get(fixture.resourceId) as {
    version_no: number;
    source: string;
    restored_from_version_no: number;
  };
  assert.equal(newVersion.version_no, 5);
  assert.equal(newVersion.source, 'restore');
  assert.equal(newVersion.restored_from_version_no, 2);
  assert.equal(
    Number(
      (
        ctx.db
          .prepare('SELECT COUNT(*) AS n FROM subscription_content_cache WHERE aggregate_id = ?')
          .get(fixture.profileId) as { n: number }
      ).n,
    ),
    0,
    '引用方订阅输出缓存已清',
  );
  assert.equal(String(done.snapshot_json), 'null');
  const domainAudits = auditRows(ctx.db, 'resource.restore');
  assert.equal(domainAudits.length, 1);
  const detail = JSON.parse(String(domainAudits[0].detail)) as Record<string, unknown>;
  assert.equal(detail.version, 5);
  assert.equal(detail.source, 2);
  assert.equal(detail.revision, fixture.before.revision + 1);
  assert.equal(detail.contentCacheCleared, 1);
  assert.equal(detail.affectedAggregates, 1);
  assert.equal(detail.via, 'ai_proposal');
  assert.equal(detail.proposal, proposalNumber);
  assert.equal(auditRows(ctx.db, 'ai.proposal.executed').length, 1);
}

function jsonDepth(value: unknown): number {
  if (Array.isArray(value)) {
    return 1 + value.reduce((max: number, item) => Math.max(max, jsonDepth(item)), 0);
  }
  if (value !== null && typeof value === 'object') {
    return (
      1 +
      Object.values(value as Record<string, unknown>).reduce(
        (max: number, item) => Math.max(max, jsonDepth(item)),
        0,
      )
    );
  }
  return 0;
}

async function assertProposalHttpRoundtrip(ctx: AppCtx, proposalId: number): Promise<void> {
  const res = await ctx.request('GET', `/api/v1/ai-workbench/proposals/${proposalId}`);
  assert.equal(res.statusCode, 200, res.payload);
  const data = json(res).data as Record<string, unknown>;
  assert.equal(data.kind, 'config');
  const diff = data.diff as Record<string, unknown>;
  assert.equal(Object.keys(diff).length, 7, '回滚 diff 顶层 7 键（≤ 8）');
  assert.ok(jsonDepth(diff) <= 3, '回滚 diff 不超过三层');
  const meta = diff.rollback as Record<string, unknown>;
  assert.equal(meta.objectType, 'resource');
  assert.equal(meta.toVersionNo, 2);
}

test('restore_resource_version：dryRun 结构化 diff / 零副作用 / 审批执行 / 审计证据', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_resource_version');
  const fixture = await seedResourceRollbackFixture(ctx);
  const proposal = await createProposal(ctx, 'restore_resource_version', {
    resourceId: fixture.resourceId,
    versionNo: 2,
  });
  assert.equal(proposal.kind, 'config');
  assert.equal(proposal.elevated, true);
  assert.equal(proposal.title, `提案 ${proposal.number} · 回滚 ${PREFIX}规则资源`);
  assertResourceRollbackProposal(proposalRow(ctx.db, proposal.id), proposal, fixture);
  await assertProposalHttpRoundtrip(ctx, proposal.id);
  assertResourceDryRunZeroSideEffects(ctx, fixture);

  // 无 confirm 批准 → 422 explicit_confirmation_required；状态不变。
  await assert.rejects(
    () => ctx.service.approveProposal(proposal.id, { proposalRevision: 1 }, ACTOR),
    /确认|confirm/,
  );
  assert.equal(proposalRow(ctx.db, proposal.id).status, 'awaiting_approval');
  await ctx.service.approveProposal(proposal.id, { proposalRevision: 1, confirm: true }, ACTOR);
  assertResourceApprovalOutcome(ctx, proposal.id, proposal.number, fixture);
});

async function assertRollbackRevisionConflict(
  ctx: Awaited<ReturnType<typeof setupApp>>,
): Promise<void> {
  const resourceId = await createResourceWithVersions(ctx, `${PREFIX}冲突资源`, [
    'DOMAIN,a1.example.test,PROXY\n',
    'DOMAIN,a2.example.test,PROXY\n',
    'DOMAIN,a3.example.test,PROXY\n',
  ]);
  await assert.rejects(
    () => createProposal(ctx, 'restore_resource_version', { resourceId, versionNo: 3 }),
    /该版本与当前内容一致，无需回滚/,
  );
  const proposal = await createProposal(ctx, 'restore_resource_version', {
    resourceId,
    versionNo: 1,
  });
  const current = await ctx.request('GET', `/api/v1/resources/${resourceId}`);
  const detail = json(current).data as { name: string };
  const updated = await ctx.request('PUT', `/api/v1/resources/${resourceId}`, {
    body: { name: detail.name, content: 'DOMAIN,b4.example.test,PROXY\n' },
    ifMatch: String(current.headers.etag),
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const versionRowsBefore = Number(
    (
      ctx.db
        .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
        .get(resourceId) as { n: number }
    ).n,
  );
  const auditsBefore = auditRows(ctx.db, 'resource.restore').length;
  await ctx.service.approveProposal(proposal.id, { proposalRevision: 1, confirm: true }, ACTOR);
  const failed = proposalRow(ctx.db, proposal.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failure_kind, 'target_changed');
  assert.equal(failed.retryable, 0);
  assert.equal(
    Number(
      (
        ctx.db
          .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
          .get(resourceId) as { n: number }
      ).n,
    ),
    versionRowsBefore,
    '冲突不产生新版本',
  );
  assert.equal(auditRows(ctx.db, 'resource.restore').length, auditsBefore, '冲突不写域审计');
}

async function assertRollbackNoChange(ctx: Awaited<ReturnType<typeof setupApp>>): Promise<void> {
  const resource2 = await createResourceWithVersions(ctx, `${PREFIX}相同资源`, [
    'DOMAIN,s1.example.test,PROXY\n',
    'DOMAIN,s2.example.test,PROXY\n',
  ]);
  const proposal2 = await createProposal(ctx, 'restore_resource_version', {
    resourceId: resource2,
    versionNo: 1,
  });
  const cur2 = await ctx.request('GET', `/api/v1/resources/${resource2}`);
  const saved = await ctx.request('PUT', `/api/v1/resources/${resource2}`, {
    body: {
      name: (json(cur2).data as { name: string }).name,
      content: 'DOMAIN,s1.example.test,PROXY\n',
    },
    ifMatch: String(cur2.headers.etag),
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  const revisionBeforeApprove = (
    ctx.db.prepare('SELECT revision FROM resources WHERE id = ?').get(resource2) as {
      revision: number;
    }
  ).revision;
  const versionsBefore = Number(
    (
      ctx.db
        .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
        .get(resource2) as { n: number }
    ).n,
  );
  await ctx.service.approveProposal(proposal2.id, { proposalRevision: 1, confirm: true }, ACTOR);
  const failed2 = proposalRow(ctx.db, proposal2.id);
  assert.equal(failed2.status, 'failed');
  assert.equal(failed2.failure_kind, 'validation_failed');
  assert.equal(failed2.retryable, 0);
  const exec2 = JSON.parse(String(failed2.exec_result)) as Record<string, unknown>;
  assert.equal(exec2.message, '该版本与当前内容一致，无需回滚');
  assert.equal(
    (
      ctx.db.prepare('SELECT revision FROM resources WHERE id = ?').get(resource2) as {
        revision: number;
      }
    ).revision,
    revisionBeforeApprove,
  );
  assert.equal(
    Number(
      (
        ctx.db
          .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
          .get(resource2) as { n: number }
      ).n,
    ),
    versionsBefore,
  );
}

test('restore_resource_version：CAS 冲突与 no_change 两阶段拒绝', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_resource_version');
  await assertRollbackRevisionConflict(ctx);
  await assertRollbackNoChange(ctx);
});

test('restore_resource_version：ai_model 与不存在对象拒绝；模型自定字段不采信', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_resource_version');
  const aiId = seedResource(ctx.db, { name: `${PREFIX}AI`, kind: 'ai_model', content: '' });
  await assert.rejects(
    () => createProposal(ctx, 'restore_resource_version', { resourceId: aiId, versionNo: 1 }),
    /提案只支持内容类资源，不含 AI 模型/,
  );
  await assert.rejects(
    () => createProposal(ctx, 'restore_resource_version', { resourceId: 9999, versionNo: 1 }),
    /对象或版本不存在/,
  );
  // 入参封闭：多余键/模型自定 risk/elevated/kind 由分发层 schema 校验拒绝。
  for (const args of [
    { resourceId: 1, versionNo: 1, risk: 'read' },
    { resourceId: 1, versionNo: 1, elevated: false },
    { resourceId: 1, versionNo: 1, kind: 'delete' },
    { resourceId: 1, versionNo: 1, id: 1 },
  ]) {
    assert.throws(
      () =>
        validateArgs(
          WRITE_TOOL_INPUT_SCHEMAS.restore_resource_version as Record<string, unknown>,
          args,
        ),
      (error: unknown) => error instanceof ToolDispatchError && error.code === 'invalid_args',
    );
  }
  // 模型自定 kind/elevated 不采信：服务端固定 kind=config / elevated=true / risk=write。
  const okId = await createResourceWithVersions(ctx, `${PREFIX}采信检查`, [
    'DOMAIN,c1.example.test,PROXY\n',
    'DOMAIN,c2.example.test,PROXY\n',
  ]);
  const proposal = await createProposal(ctx, 'restore_resource_version', {
    resourceId: okId,
    versionNo: 1,
  });
  const row = proposalRow(ctx.db, proposal.id);
  assert.equal(row.kind, 'config');
  assert.equal(row.risk, 'write');
  assert.equal(row.elevated, 1);
});

interface AggregateRollbackFixture {
  aggId: number;
  revisionBefore: number;
  keysBefore: unknown[];
}

async function seedAggregateRollbackFixture(
  ctx: Awaited<ReturnType<typeof setupApp>>,
): Promise<AggregateRollbackFixture> {
  const ruleId = seedResource(ctx.db, {
    name: `${PREFIX}聚合规则`,
    kind: 'rules',
    content: 'DOMAIN,agg1.example.test,PROXY\n',
  });
  const aggId = await createAggregateWithVersions(ctx, {
    name: `${PREFIX}规则聚合`,
    slug: `${PREFIX}agg-rollback`,
    kind: 'rules',
    ruleIds: [ruleId],
    configs: [
      { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      { ruleType: 'proxy', behavior: 'domain', format: 'yaml' },
    ],
  });
  ctx.db
    .prepare(
      'INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(aggId, 'mihomo', 'sig', 'cached', '2026-12-29T00:00:00.000Z');
  ctx.db
    .prepare(
      'INSERT INTO aggregate_tvbox_cache (aggregate_id, content, cached_at, signature) VALUES (?, ?, ?, ?)',
    )
    .run(aggId, 'tvbox-cache', '2026-12-29T00:00:00.000Z', 'sig');
  const keysBefore = ctx.db
    .prepare(
      'SELECT id, key_cipher, key_digest, enabled FROM aggregate_access_keys WHERE aggregate_id = ? ORDER BY id',
    )
    .all(aggId);
  const revisionBefore = (
    ctx.db.prepare('SELECT revision FROM aggregates WHERE id = ?').get(aggId) as {
      revision: number;
    }
  ).revision;
  return { aggId, revisionBefore, keysBefore };
}

function assertAggregateRollbackDryRun(
  ctx: Awaited<ReturnType<typeof setupApp>>,
  proposal: { id: number; number: string },
  fixture: AggregateRollbackFixture,
): void {
  const row = proposalRow(ctx.db, proposal.id);
  assert.equal(row.target_type, 'aggregate');
  assert.equal(row.target_id, String(fixture.aggId));
  assert.equal(Number(row.target_revision), fixture.revisionBefore);
  const diff = JSON.parse(String(row.diff_json)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(diff).sort(), [
    'counts',
    'fields',
    'impactAggregates',
    'impactCounts',
    'lines',
    'notes',
    'rollback',
  ]);
  const fields = diff.fields as Array<Record<string, unknown>>;
  assert.ok(fields.some((field) => field.field === 'config'));
  assert.match(String(row.summary), /^回滚到版本 1 · 影响 /);
  assert.equal(
    (
      ctx.db.prepare('SELECT revision FROM aggregates WHERE id = ?').get(fixture.aggId) as {
        revision: number;
      }
    ).revision,
    fixture.revisionBefore,
  );
  assert.equal(
    Number(
      (
        ctx.db
          .prepare('SELECT COUNT(*) AS n FROM subscription_content_cache WHERE aggregate_id = ?')
          .get(fixture.aggId) as { n: number }
      ).n,
    ),
    1,
  );
  assert.equal(
    Number(
      (
        ctx.db
          .prepare('SELECT COUNT(*) AS n FROM aggregate_tvbox_cache WHERE aggregate_id = ?')
          .get(fixture.aggId) as { n: number }
      ).n,
    ),
    1,
  );
}

function assertAggregateRestoredState(
  ctx: Awaited<ReturnType<typeof setupApp>>,
  proposalId: number,
  fixture: AggregateRollbackFixture,
): void {
  const done = proposalRow(ctx.db, proposalId);
  assert.equal(done.status, 'completed');
  const execResult = JSON.parse(String(done.exec_result)) as Record<string, unknown>;
  assert.equal(execResult.ok, true);
  assert.match(
    String(execResult.message),
    /回滚到版本 1，生成新版本 3；清理订阅缓存 1 条、TVBox 缓存 1 条/,
  );
  const restoredRow = ctx.db
    .prepare('SELECT config, revision FROM aggregates WHERE id = ?')
    .get(fixture.aggId) as { config: string; revision: number };
  assert.deepEqual(JSON.parse(restoredRow.config), {
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
  });
  assert.equal(restoredRow.revision, fixture.revisionBefore + 1);
  const newVersion = ctx.db
    .prepare(
      'SELECT version_no, source, restored_from_version_no FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC LIMIT 1',
    )
    .get(fixture.aggId) as {
    version_no: number;
    source: string;
    restored_from_version_no: number;
  };
  assert.equal(newVersion.version_no, 3);
  assert.equal(newVersion.source, 'restore');
  assert.equal(newVersion.restored_from_version_no, 1);
  assert.deepEqual(
    ctx.db
      .prepare(
        'SELECT id, key_cipher, key_digest, enabled FROM aggregate_access_keys WHERE aggregate_id = ? ORDER BY id',
      )
      .all(fixture.aggId),
    fixture.keysBefore,
    '访问密钥保持不变',
  );
  assertAggregateCachesCleared(ctx, fixture.aggId);
}

function assertAggregateCachesCleared(
  ctx: Awaited<ReturnType<typeof setupApp>>,
  aggId: number,
): void {
  for (const table of ['subscription_content_cache', 'aggregate_tvbox_cache']) {
    const row = ctx.db
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE aggregate_id = ?`)
      .get(aggId) as { n: number };
    assert.equal(Number(row.n), 0, `${table} 清空`);
  }
}

function assertAggregateRestoreAudit(
  ctx: Awaited<ReturnType<typeof setupApp>>,
  proposalNumber: string,
): void {
  const audits = auditRows(ctx.db, 'aggregate.version_restore');
  assert.equal(audits.length, 1);
  const detail = JSON.parse(String(audits[0].detail)) as Record<string, unknown>;
  assert.equal(detail.kind, 'rules');
  assert.equal(detail.versionNo, 3);
  assert.equal(detail.restoredFromVersionNo, 1);
  assert.equal(detail.contentCacheCleared, 1);
  assert.equal(detail.tvboxCacheCleared, 1);
  assert.equal(detail.profileRelink, 'skipped');
  assert.equal(detail.subscriptionReconcile, 'skipped');
  assert.equal(detail.substoreSync, 'skipped');
  assert.equal(detail.via, 'ai_proposal');
  assert.equal(detail.proposal, proposalNumber);
}

test('restore_aggregate_version：dryRun 零副作用、审批执行、访问密钥保留、缓存清理与审计', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_aggregate_version');
  const fixture = await seedAggregateRollbackFixture(ctx);
  const proposal = await createProposal(ctx, 'restore_aggregate_version', {
    aggregateId: fixture.aggId,
    versionNo: 1,
  });
  assert.equal(proposal.kind, 'config');
  assert.equal(proposal.elevated, true);
  assert.equal(proposal.title, `提案 ${proposal.number} · 回滚 ${PREFIX}规则聚合`);
  assertAggregateRollbackDryRun(ctx, proposal, fixture);
  await ctx.service.approveProposal(proposal.id, { proposalRevision: 1, confirm: true }, ACTOR);
  assertAggregateRestoredState(ctx, proposal.id, fixture);
  assertAggregateRestoreAudit(ctx, proposal.number);
});

test('restore_aggregate_version：事务外缓存清理失败 → 执行完成 + 警告 + 审计照写（R-18）', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_aggregate_version');
  const ruleId = seedResource(ctx.db, {
    name: `${PREFIX}失败规则`,
    kind: 'rules',
    content: 'DOMAIN,aggfail.example.test,PROXY\n',
  });
  const aggId = await createAggregateWithVersions(ctx, {
    name: `${PREFIX}失败聚合`,
    slug: `${PREFIX}agg-fail`,
    kind: 'rules',
    ruleIds: [ruleId],
    configs: [
      { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      { ruleType: 'proxy', behavior: 'domain', format: 'yaml' },
    ],
  });
  ctx.db
    .prepare(
      'INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(aggId, 'mihomo', 'sig', 'cached', '2026-12-29T00:00:00.000Z');
  ctx.db.exec(
    `CREATE TRIGGER "${PREFIX}cache_fail" BEFORE DELETE ON subscription_content_cache
       BEGIN SELECT RAISE(ABORT, 'cache delete boom'); END;`,
  );
  const proposal = await createProposal(ctx, 'restore_aggregate_version', {
    aggregateId: aggId,
    versionNo: 1,
  });
  await ctx.service.approveProposal(proposal.id, { proposalRevision: 1, confirm: true }, ACTOR);
  const done = proposalRow(ctx.db, proposal.id);
  assert.equal(done.status, 'completed', '提交后异常仍为执行完成');
  assert.equal(done.failure_kind, null);
  const execResult = JSON.parse(String(done.exec_result)) as Record<string, unknown>;
  assert.equal(execResult.ok, true);
  assert.ok(
    (execResult.warnings as string[]).includes('订阅缓存清理失败'),
    `warnings 应记录失败步骤：${JSON.stringify(execResult.warnings)}`,
  );
  const audits = auditRows(ctx.db, 'aggregate.version_restore');
  assert.equal(audits.length, 1, '域审计照写');
  const detail = JSON.parse(String(audits[0].detail)) as Record<string, unknown>;
  assert.equal(detail.contentCacheCleared, 0);
  assert.equal(detail.via, 'ai_proposal');
});

test('restore_aggregate_version：隐藏聚合 dryRun 拒绝；profile/substore 聚合可生成 dryRun', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_aggregate_version');
  const hiddenId = seedAggregate(ctx.db, {
    slug: `${PREFIX}hidden-agg`,
    name: `${PREFIX}隐藏聚合`,
    kind: 'rules',
    hidden: 1,
    config: JSON.stringify({ ruleType: 'proxy' }),
  });
  await assert.rejects(
    () => createProposal(ctx, 'restore_aggregate_version', { aggregateId: hiddenId, versionNo: 1 }),
    /隐藏聚合|对象或版本不存在/,
  );
  const ruleId = seedResource(ctx.db, {
    name: `${PREFIX}轮廓规则`,
    kind: 'rules',
    content: 'DOMAIN,x.example.test,PROXY\n',
  });
  const profileId = await createAggregateWithVersions(ctx, {
    name: `${PREFIX}整包`,
    slug: `${PREFIX}profile-rollback`,
    kind: 'profile',
    configs: [
      {
        subscriptions: [],
        rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
        groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
        settings: {},
        final: 'PROXY',
      },
      {
        subscriptions: [],
        rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
        groups: [
          { name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] },
          { name: 'AUTO', type: 'url-test', members: [{ type: 'builtin', name: 'DIRECT' }] },
        ],
        settings: {},
        final: 'PROXY',
      },
    ],
  });
  const profileDry = await createProposal(ctx, 'restore_aggregate_version', {
    aggregateId: profileId,
    versionNo: 1,
  });
  const profileRow = proposalRow(ctx.db, profileDry.id);
  const profileDiff = JSON.parse(String(profileRow.diff_json)) as Record<string, unknown>;
  assert.equal((profileDiff.rollback as Record<string, unknown>).objectKind, 'profile');
  assert.ok(
    (profileDiff.fields as Array<Record<string, unknown>>).some(
      (field) => field.field === 'groups',
    ),
  );
});

function aggregateDryRunState(ctx: AppCtx, aggId: number): string {
  return JSON.stringify({
    agg: ctx.db.prepare('SELECT revision, updated_at FROM aggregates WHERE id = ?').get(aggId),
    versions: ctx.db
      .prepare('SELECT COUNT(*) AS n FROM aggregate_versions WHERE aggregate_id = ?')
      .get(aggId),
  });
}

async function assertAggregateDryRun(ctx: AppCtx, kind: string, aggId: number): Promise<void> {
  const before = aggregateDryRunState(ctx, aggId);
  const proposal = await createProposal(ctx, 'restore_aggregate_version', {
    aggregateId: aggId,
    versionNo: 1,
  });
  assert.equal(proposal.kind, 'config', `${kind}: 提案类型`);
  assert.equal(proposal.elevated, true, `${kind}: elevated`);
  const row = proposalRow(ctx.db, proposal.id);
  const diff = JSON.parse(String(row.diff_json)) as Record<string, unknown>;
  const rollback = diff.rollback as Record<string, unknown>;
  assert.equal(rollback.objectKind, kind, `${kind}: objectKind`);
  assert.equal(rollback.toVersionNo, 1, `${kind}: 目标版本`);
  const counts = diff.counts as Record<string, unknown>;
  assert.ok(Number(counts.changedFields) >= 1, `${kind}: 字段类别差异`);
  assert.ok((diff.fields as unknown[]).length >= 1, `${kind}: fields`);
  assert.equal(aggregateDryRunState(ctx, aggId), before, `${kind}: dryRun 零副作用`);
  assert.equal(auditRows(ctx.db, 'aggregate.version_restore').length, 0, `${kind}: 零审计`);
}

function seedSubstoreVersions(ctx: AppCtx): number {
  const substoreId = seedAggregate(ctx.db, {
    slug: `${PREFIX}substore-agg`,
    name: `${PREFIX}substore聚合`,
    kind: 'substore',
    config: JSON.stringify({ subscriptions: ['sub-b'] }),
  });
  const insertVersion = (versionNo: number, subscriptions: string[], hash: string) => {
    const text = JSON.stringify({
      config: { subscriptions },
      ruleIds: [],
      options: { mixedPort: 7890, allowLan: false, ipv6: true, dns: 'fake-ip' },
      rulePolicies: {},
    });
    ctx.db
      .prepare(
        `INSERT INTO aggregate_versions
          (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash,
           summary, config_json, restored_from_version_no)
         VALUES (?, ?, ?, 'admin', 'manual', ?, ?, '{}', ?, NULL)`,
      )
      .run(
        substoreId,
        versionNo,
        '2026-12-29T00:00:00.000Z',
        Buffer.byteLength(text, 'utf8'),
        hash,
        text,
      );
  };
  insertVersion(1, ['sub-a'], 'hash-substore-v1');
  insertVersion(2, ['sub-b'], 'hash-substore-v2');
  return substoreId;
}

function aggregateDryRunCases(
  rawA: number,
  rawB: number,
  aiRes: number,
): Array<{
  kind: string;
  configs: Array<Record<string, unknown>>;
}> {
  const aiTargets = [
    {
      resourceId: aiRes,
      model: 'fixture-model',
      type: 'chat',
      mapping: 'fixture-model',
      priority: 10,
      weight: 10,
    },
  ];
  return [
    {
      kind: 'tvbox',
      configs: [
        {
          sources: [{ name: 'Remote', url: 'https://tvbox-a.example.test/index.json' }],
          options: { cacheTtl: 600 },
        },
        {
          sources: [{ name: 'Remote', url: 'https://tvbox-a.example.test/index.json' }],
          options: { cacheTtl: 1200 },
        },
      ],
    },
    {
      kind: 'ai',
      configs: [
        { mode: 'primary_backup', targets: aiTargets },
        { mode: 'regular', targets: aiTargets },
      ],
    },
    {
      kind: 'book_source',
      configs: [
        { mode: 'all', healthFilter: 'all' },
        { mode: 'all', healthFilter: 'reachable' },
      ],
    },
    {
      kind: 'file',
      configs: [
        { format: 'raw', resourceIds: [rawA] },
        { format: 'raw', resourceIds: [rawA, rawB] },
      ],
    },
  ];
}

test('AC-12：其余聚合类型 dryRun 参数化（substore/tvbox/ai/book_source/file）', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_aggregate_version');
  const rawA = seedResource(ctx.db, { name: `${PREFIX}raw-a`, kind: 'raw', content: 'raw-a\n' });
  const rawB = seedResource(ctx.db, { name: `${PREFIX}raw-b`, kind: 'raw', content: 'raw-b\n' });
  const aiRes = seedAiResource(ctx.db, { name: `${PREFIX}ai-model` });
  for (const item of aggregateDryRunCases(rawA, rawB, aiRes)) {
    const aggId = await createAggregateWithVersions(ctx, {
      name: `${PREFIX}${item.kind}聚合`,
      slug: `${PREFIX}${item.kind.replace(/_/g, '-')}-agg`,
      kind: item.kind,
      configs: item.configs,
    });
    await assertAggregateDryRun(ctx, item.kind, aggId);
  }
  await assertAggregateDryRun(ctx, 'substore', seedSubstoreVersions(ctx));
});

test('R-04：versionNo 与版本行主键错位时仍恢复正确版本（同对象 + version_no 精确解析）', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_resource_version');
  // 先用另一个资源占位多个版本行，确保目标对象的 version_no 2 对应行 id ≠ 2。
  await createResourceWithVersions(ctx, `${PREFIX}占位资源`, [
    'DOMAIN,p1.example.test,PROXY\n',
    'DOMAIN,p2.example.test,PROXY\n',
    'DOMAIN,p3.example.test,PROXY\n',
  ]);
  const targetId = await createResourceWithVersions(ctx, `${PREFIX}错位资源`, [
    'DOMAIN,t1.example.test,PROXY\n',
    'DOMAIN,t2.example.test,PROXY\n',
    'DOMAIN,t3.example.test,PROXY\n',
  ]);
  const targetRow = ctx.db
    .prepare(
      'SELECT id, version_no FROM resource_versions WHERE resource_id = ? AND version_no = 2',
    )
    .get(targetId) as { id: number; version_no: number };
  assert.notEqual(targetRow.id, targetRow.version_no, '夹具确保行 id ≠ version_no');
  const proposal = await createProposal(ctx, 'restore_resource_version', {
    resourceId: targetId,
    versionNo: 2,
  });
  await ctx.service.approveProposal(proposal.id, { proposalRevision: 1, confirm: true }, ACTOR);
  const row = ctx.db.prepare('SELECT content FROM resources WHERE id = ?').get(targetId) as {
    content: string;
  };
  assert.equal(row.content, 'DOMAIN,t2.example.test,PROXY\n');
  const versions = ctx.db
    .prepare(
      'SELECT version_no, source, restored_from_version_no FROM resource_versions WHERE resource_id = ? ORDER BY version_no DESC LIMIT 1',
    )
    .get(targetId) as { version_no: number; source: string; restored_from_version_no: number };
  assert.equal(versions.source, 'restore');
  assert.equal(versions.restored_from_version_no, 2);
});

test('R-12：回滚 diff 含裸 sk- 凭据样式 → 复扫失败关闭，拒绝生成提案（只读对比同样关闭）', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_resource_version');
  const secret = `sk-${'A'.repeat(48)}`;
  const resourceId = await createResourceWithVersions(ctx, `${PREFIX}敏感资源`, [
    'DOMAIN,clean.example.test,PROXY\n',
    `DOMAIN,${secret},PROXY\n`,
  ]);
  // 只读对比：行文本含裸 sk- → finishForensicsResult 抛 closed（失败关闭）。
  assert.throws(
    () =>
      ctx.service.runForensicsTool('diff_config_version', {
        objectType: 'resource',
        id: resourceId,
        fromVersionNo: 1,
        toVersionNo: 2,
      }),
    (error: unknown) => error instanceof ToolDispatchError && error.code === 'closed',
    '只读对比命中凭据复扫失败关闭',
  );
  // 回滚 dryRun（当前 v2 → v1）：移除行含 sk- → 拒绝生成提案。
  await assert.rejects(
    () => createProposal(ctx, 'restore_resource_version', { resourceId, versionNo: 1 }),
    /安全复扫|无法生成提案/,
  );
  assert.equal(
    Number(
      (ctx.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as { n: number }).n,
    ),
    0,
  );
});

test('restore_resource_version：当前内容未留版本记录 → 摘要提示且不阻断回滚', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_resource_version');
  const resourceId = await createResourceWithVersions(ctx, `${PREFIX}无记录资源`, [
    'DOMAIN,u1.example.test,PROXY\n',
    'DOMAIN,u2.example.test,PROXY\n',
  ]);
  // 删除当前版本行（模拟当前内容未留版本记录；资源内容仍为 u2）。
  ctx.db
    .prepare('DELETE FROM resource_versions WHERE resource_id = ? AND version_no = 2')
    .run(resourceId);
  const proposal = await createProposal(ctx, 'restore_resource_version', {
    resourceId,
    versionNo: 1,
  });
  const row = proposalRow(ctx.db, proposal.id);
  assert.match(String(row.summary), /回滚前内容未留版本记录/);
  const diff = JSON.parse(String(row.diff_json)) as Record<string, unknown>;
  assert.equal((diff.rollback as Record<string, unknown>).currentRecorded, false);
  assert.equal((diff.rollback as Record<string, unknown>).fromVersionNo, 1);
  await ctx.service.approveProposal(proposal.id, { proposalRevision: 1, confirm: true }, ACTOR);
  const done = proposalRow(ctx.db, proposal.id);
  assert.equal(done.status, 'completed');
  const restored = ctx.db.prepare('SELECT content FROM resources WHERE id = ?').get(resourceId) as {
    content: string;
  };
  assert.equal(restored.content, 'DOMAIN,u1.example.test,PROXY\n');
});

test('restore_aggregate_version：目标与当前一致 dryRun 拒绝，不生成提案与审计', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_aggregate_version');
  const ruleId = seedResource(ctx.db, {
    name: `${PREFIX}同内容规则`,
    kind: 'rules',
    content: 'DOMAIN,same.example.test,PROXY\n',
  });
  const aggId = await createAggregateWithVersions(ctx, {
    name: `${PREFIX}同内容聚合`,
    slug: `${PREFIX}agg-same`,
    kind: 'rules',
    ruleIds: [ruleId],
    configs: [
      { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      { ruleType: 'proxy', behavior: 'domain', format: 'yaml' },
    ],
  });
  await assert.rejects(
    () => createProposal(ctx, 'restore_aggregate_version', { aggregateId: aggId, versionNo: 2 }),
    /该版本与当前内容一致，无需回滚/,
  );
  assert.equal(
    Number(
      (ctx.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as { n: number }).n,
    ),
    0,
  );
});

test('R-25：批准前引用关系变化 → 执行完成并提示影响面与生成时不一致', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_resource_version');
  const resourceId = await createResourceWithVersions(ctx, `${PREFIX}漂移资源`, [
    'DOMAIN,d1.example.test,PROXY\n',
    'DOMAIN,d2.example.test,PROXY\n',
  ]);
  const proposal = await createProposal(ctx, 'restore_resource_version', {
    resourceId,
    versionNo: 1,
  });
  seedAggregate(ctx.db, {
    slug: `${PREFIX}drift-profile`,
    name: `${PREFIX}漂移引用`,
    kind: 'profile',
    config: JSON.stringify({
      subscriptions: [],
      rules: [{ type: 'resource', id: resourceId, interval: 86400 }],
      groups: [],
      settings: {},
      final: 'DIRECT',
    }),
  });
  await ctx.service.approveProposal(proposal.id, { proposalRevision: 1, confirm: true }, ACTOR);
  const done = proposalRow(ctx.db, proposal.id);
  assert.equal(done.status, 'completed');
  const exec = JSON.parse(String(done.exec_result)) as Record<string, unknown>;
  assert.ok((exec.warnings as string[]).includes('影响面与提案生成时不一致'));
  const detail = JSON.parse(String(auditRows(ctx.db, 'resource.restore')[0].detail)) as Record<
    string,
    unknown
  >;
  assert.equal(detail.affectedAggregates, 1);
});

test('F5 P2-1：聚合总数超过扫描上限（>500）→ 回滚摘要不显示 0 计数，改用未统计固定文案', async (t) => {
  const ctx = await setupApp(t);
  enableRollbackTool(ctx.db, 'restore_resource_version');
  const resourceId = await createResourceWithVersions(ctx, `${PREFIX}超限资源`, [
    'DOMAIN,l1.example.test,PROXY\n',
    'DOMAIN,l2.example.test,PROXY\n',
  ]);
  ctx.db.exec('BEGIN IMMEDIATE');
  for (let index = 0; index < 501; index += 1) {
    seedAggregate(ctx.db, {
      slug: `${PREFIX}limit-${index}`,
      name: `${PREFIX}超限聚合${index}`,
      kind: 'rules',
    });
  }
  ctx.db.exec('COMMIT');
  const proposal = await createProposal(ctx, 'restore_resource_version', {
    resourceId,
    versionNo: 1,
  });
  const row = proposalRow(ctx.db, proposal.id);
  const summary = String(row.summary);
  assert.equal(summary.includes('影响 0 个聚合'), false, '超限摘要不得显示 0 计数');
  assert.equal(summary.includes('公开链接 0 条'), false);
  assert.equal(summary.includes('缓存 0 条'), false);
  assert.match(summary, /回滚到版本 1 · 影响面未统计（聚合数量超过扫描上限）/);
  const diff = JSON.parse(String(row.diff_json)) as Record<string, unknown>;
  const impactCounts = diff.impactCounts as Record<string, unknown>;
  assert.equal(impactCounts.truncated, true);
  assert.equal(impactCounts.aggregates, 0);
  assert.deepEqual(diff.impactAggregates, []);
  assert.ok(
    (diff.notes as string[]).includes('聚合数量超过扫描上限，未执行全量引用扫描'),
    'notes 保留超限说明',
  );
});

test('F8 m-7：配置回滚 dryRun 使用注入组合根时钟（now 回调被调用）', async (t) => {
  const ctx = await setupApp(t);
  const id = await createResourceWithVersions(ctx, `${PREFIX}时钟资源`, [
    'DOMAIN,clock1.example.test,PROXY\n',
    'DOMAIN,clock2.example.test,PROXY\n',
  ]);
  const resources = (
    ctx.app as unknown as {
      services: {
        b3b: {
          resources: {
            listVersions(
              id: number,
              query: unknown,
            ): {
              currentVersionId?: unknown;
              currentVersionNo?: unknown;
              items?: Array<Record<string, unknown>>;
            };
            diffVersions(id: number, from: number, to: number): unknown;
          };
        };
      };
    }
  ).services.b3b.resources;
  const port = {
    listResourceVersions: (rid: number) => {
      const res = resources.listVersions(rid, { page: 1, pageSize: 1 });
      return {
        currentVersionId: typeof res.currentVersionId === 'number' ? res.currentVersionId : null,
        currentVersionNo: typeof res.currentVersionNo === 'number' ? res.currentVersionNo : null,
        items: (res.items ?? []).map((item) => ({
          id: Number(item.id) || 0,
          versionNo: Number(item.versionNo) || 0,
          ...(typeof item.contentHash === 'string' ? { contentHash: item.contentHash } : {}),
          contentBytes: Number(item.contentBytes) || 0,
        })),
      };
    },
    diffResourceVersions: (rid: number, from: number, to: number) =>
      resources.diffVersions(rid, from, to),
    restoreResourceVersion: () => {
      throw new Error('not used in dryRun');
    },
  };
  const FIXED = Date.UTC(2020, 0, 15, 12, 0, 0);
  let calls = 0;
  const domains = createConfigRollbackDomains({ configHistory: port } as never, ctx.db, () => {
    calls += 1;
    return FIXED;
  });
  const result = domains.restore_resource_version.dryRun({ resourceId: id, versionNo: 1 });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(calls >= 1, '注入 now 被调用');
});
