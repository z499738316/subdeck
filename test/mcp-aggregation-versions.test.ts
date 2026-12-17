// R25 MCP 聚合独立版本历史/修订 CAS/恢复（AC-01 MCP、AC-05；临时 DATA_DIR + 回环 stub）。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createBackup } from '../src/platform/backup.js';
import { createMcpRepository } from '../src/modules/b5b/mcp/repository.js';
import { recordMcpAggregationVersion } from '../src/modules/b5b/mcp/aggregation-version-store.js';
import { closeB5b, createB5bApp, startMcpStub } from './helpers/b5b-app.ts';

type B5b = Awaited<ReturnType<typeof createB5bApp>>;
type Stub = Awaited<ReturnType<typeof startMcpStub>>;
type Response = Awaited<ReturnType<B5b['request']>>;
type Aggregation = { id: number; slug: string; name: string; revision: number };
type Member = { id: number; slug: string; name: string; enabled: boolean };

async function setup(t: TestContext) {
  const stub = await startMcpStub({ toolCount: 2 });
  const ctx = (await createB5bApp({ withAdmin: true })) as B5b;
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  return { ctx, stub };
}

async function createAgg(ctx: B5b, body: Record<string, unknown> = {}): Promise<Aggregation> {
  const response = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: 'MCP Agg', slug: 'mcp-agg', ...body },
  });
  assert.equal(response.status, 201, response.text);
  return response.json.data.aggregation as Aggregation;
}

function memberBody(stub: Stub, overrides: Record<string, unknown> = {}) {
  return {
    name: 'Member A',
    slug: 'member-a',
    transport: 'http',
    url: stub.url,
    allowPrivate: true,
    ...overrides,
  };
}

async function createMember(
  ctx: B5b,
  aggregationId: number,
  body: Record<string, unknown>,
): Promise<Member> {
  const response = await ctx.request('POST', `/api/v1/mcp/aggregations/${aggregationId}/servers`, {
    body,
  });
  assert.equal(response.status, 201, response.text);
  return response.json.data.server as Member;
}

async function enableTools(ctx: B5b, aggregationId: number): Promise<string[]> {
  const config = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${aggregationId}/tools?refresh=true`,
  );
  assert.equal(config.status, 200, config.text);
  const names = config.json.data.tools.map((tool: { name: string }) => tool.name) as string[];
  assert.ok(names.length > 0);
  const saved = await ctx.request('PUT', `/api/v1/mcp/aggregations/${aggregationId}/tools`, {
    body: { tools: Object.fromEntries(names.map((name) => [name, true])) },
  });
  assert.equal(saved.status, 200, saved.text);
  return names;
}

async function versionList(ctx: B5b, id: number, query = '') {
  const response = await ctx.request('GET', `/api/v1/mcp/aggregations/${id}/versions${query}`);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.headers['cache-control'], 'no-store');
  return response.json;
}

async function aggDetail(ctx: B5b, id: number) {
  const response = await ctx.request('GET', `/api/v1/mcp/aggregations/${id}`);
  assert.equal(response.status, 200, response.text);
  return response.json.data.aggregation as Aggregation & Record<string, unknown>;
}

async function restore(
  ctx: B5b,
  id: number,
  versionId: number,
  revision?: number,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (revision !== undefined) headers['if-match'] = `"rev-${revision}"`;
  return ctx.request(
    'POST',
    `/api/v1/mcp/aggregations/${id}/versions/${versionId}/actions/restore`,
    { body: {}, headers },
  );
}

function versionByNo(list: { data: Array<{ id: number; versionNo: number }> }, no: number) {
  const found = list.data.find((item) => item.versionNo === no);
  assert.ok(found, `缺少版本 v${no}`);
  return found;
}

test('AC-05 创建/描述/仅改名：revision 与版本号按配置变化递增', async (t) => {
  const { ctx } = await setup(t);
  const agg = await createAgg(ctx, { description: 'first' });
  assert.equal(agg.revision, 1);
  let list = await versionList(ctx, agg.id);
  assert.equal(list.pagination.total, 1);
  assert.equal(list.pagination.pageSize, 20);
  assert.equal(list.meta.currentVersionNo, 1);
  assert.equal(list.meta.retention.count, 50);
  assert.match(list.meta.note, /仅保存配置快照/);
  assert.equal(list.data[0].source, 'manual');
  assert.equal(list.data[0].isCurrent, true);
  const detail = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${agg.id}/versions/${list.data[0].id}`,
  );
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.json.data.contentFormat, 'json');
  assert.equal(detail.json.data.truncated, false);
  assert.equal(detail.json.data.redaction, true);
  assert.match(detail.json.data.content, /first/);
  const renamed = await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}`, {
    body: { name: 'Renamed Agg' },
  });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.json.data.aggregation.revision, 1);
  assert.equal((await versionList(ctx, agg.id)).pagination.total, 1);
  const described = await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}`, {
    body: { description: 'second' },
  });
  assert.equal(described.status, 200, described.text);
  assert.equal(described.json.data.aggregation.revision, 2);
  list = await versionList(ctx, agg.id);
  assert.equal(list.pagination.total, 2);
  assert.equal(list.meta.currentVersionNo, 2);
  assert.equal(list.data[0].versionNo, 2);
  assert.deepEqual(list.data[0].summary.changed, ['description']);
  const v2 = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${agg.id}/versions/${list.data[0].id}`,
  );
  assert.match(v2.json.data.content, /second/);
});

async function setupMemberTools(ctx: B5b, stub: Stub) {
  const agg = await createAgg(ctx, { slug: 'member-agg', name: 'Member Agg' });
  const member = await createMember(
    ctx,
    agg.id,
    memberBody(stub, { headers: [{ key: 'X-Api-Key', value: 'mcp-secret-sentinel' }] }),
  );
  const list = await versionList(ctx, agg.id);
  assert.equal(list.pagination.total, 2);
  const detailSnapshot = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${agg.id}/versions/${list.data[0].id}`,
  );
  assert.equal(detailSnapshot.json.data.content.includes('mcp-secret-sentinel'), false);
  assert.equal(detailSnapshot.json.data.content.includes(stub.url), false);
  assert.match(detailSnapshot.json.data.content, /member-a/);
  const toolNames = await enableTools(ctx, agg.id);
  return { agg, member, toolNames };
}

test('AC-05 成员/工具变化生成版本；重复工具保存与仅凭据变化不产生版本', async (t) => {
  const { ctx, stub } = await setup(t);
  const { agg, member, toolNames } = await setupMemberTools(ctx, stub);
  assert.equal((await aggDetail(ctx, agg.id)).revision, 3);
  const list = await versionList(ctx, agg.id);
  assert.equal(list.pagination.total, 3);
  assert.deepEqual(list.data[0].summary.changed, ['tools']);
  const sameTools = await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}/tools`, {
    body: { tools: Object.fromEntries(toolNames.map((name) => [name, true])) },
  });
  assert.equal(sameTools.status, 200, sameTools.text);
  assert.equal((await aggDetail(ctx, agg.id)).revision, 3);
  assert.equal((await versionList(ctx, agg.id)).pagination.total, 3);
  const rotated = await ctx.request(
    'PUT',
    `/api/v1/mcp/aggregations/${agg.id}/servers/${member.id}`,
    {
      body: memberBody(stub, {
        headers: [{ key: 'X-Api-Key', value: 'mcp-secret-rotated' }],
      }),
    },
  );
  assert.equal(rotated.status, 200, rotated.text);
  assert.equal((await aggDetail(ctx, agg.id)).revision, 4);
  assert.equal((await versionList(ctx, agg.id)).pagination.total, 3);
});

test('AC-05 成员改名/启停/删除均递增 revision 并生成版本', async (t) => {
  const { ctx, stub } = await setup(t);
  const { agg, member } = await setupMemberTools(ctx, stub);
  const renamed = await ctx.request(
    'PUT',
    `/api/v1/mcp/aggregations/${agg.id}/servers/${member.id}`,
    { body: memberBody(stub, { name: 'Member A Renamed' }) },
  );
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal((await aggDetail(ctx, agg.id)).revision, 4);
  let list = await versionList(ctx, agg.id);
  assert.equal(list.pagination.total, 4);
  assert.deepEqual(list.data[0].summary.changed, ['members']);
  const disabled = await ctx.request(
    'PUT',
    `/api/v1/mcp/aggregations/${agg.id}/servers/${member.id}`,
    { body: { enabled: false } },
  );
  assert.equal(disabled.status, 200, disabled.text);
  assert.equal((await aggDetail(ctx, agg.id)).revision, 5);
  assert.equal((await versionList(ctx, agg.id)).pagination.total, 5);
  const removed = await ctx.request(
    'DELETE',
    `/api/v1/mcp/aggregations/${agg.id}/servers/${member.id}`,
  );
  assert.equal(removed.status, 204);
  assert.equal((await aggDetail(ctx, agg.id)).revision, 6);
  list = await versionList(ctx, agg.id);
  assert.equal(list.pagination.total, 6);
});

async function bumpDescriptions(ctx: B5b, id: number, count: number) {
  for (let index = 0; index < count; index += 1) {
    const saved = await ctx.request('PUT', `/api/v1/mcp/aggregations/${id}`, {
      body: { description: `desc-${index}` },
    });
    assert.equal(saved.status, 200, saved.text);
  }
}

test('AC-05 列表分页/详情内容与截断/diff 截断', async (t) => {
  const { ctx } = await setup(t);
  const agg = await createAgg(ctx, { slug: 'paging-agg', description: 'v1' });
  await bumpDescriptions(ctx, agg.id, 21);
  const list = await versionList(ctx, agg.id);
  assert.equal(list.pagination.total, 22);
  assert.equal(list.data.length, 20);
  assert.equal(list.meta.currentVersionNo, 22);
  const page2 = await versionList(ctx, agg.id, '?page=2');
  assert.equal(page2.data.length, 2);
  const first = page2.data[1];
  const detail = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${agg.id}/versions/${first.id}`,
  );
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.json.data.contentFormat, 'json');
  assert.equal(detail.json.data.isCurrent, false);
  assert.equal(detail.json.data.note, list.meta.note);
  contextInsertHuge(ctx, agg.id);
  const latest = (await versionList(ctx, agg.id)).data[0];
  const latestDetail = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${agg.id}/versions/${latest.id}`,
  );
  assert.equal(latestDetail.json.data.truncated, true);
  assert.equal(latestDetail.json.data.content.length <= 20_000, true);
  const diff = await ctx.request('GET', `/api/v1/mcp/aggregations/${agg.id}/versions/diff`);
  assert.equal(diff.status, 200, diff.text);
  assert.equal(diff.json.data.identical, false);
  assert.equal(diff.json.data.truncated, true);
});

test('AC-05 非法范围 422/缺失 404/跨聚合 404/旧聚合空态', async (t) => {
  const { ctx } = await setup(t);
  const agg = await createAgg(ctx, { slug: 'diff-agg', description: 'v1' });
  await bumpDescriptions(ctx, agg.id, 1);
  const list = await versionList(ctx, agg.id);
  const v2 = versionByNo(list, 2);
  const badRange = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${agg.id}/versions/diff?from=${v2.id}&to=${v2.id}`,
  );
  assert.equal(badRange.status, 422);
  assert.equal(badRange.json.error.code, 'invalid_range');
  assert.equal(
    (await ctx.request('GET', `/api/v1/mcp/aggregations/${agg.id}/versions/999999`)).status,
    404,
  );
  const other = await createAgg(ctx, { slug: 'other-agg', name: 'Other' });
  assert.equal(
    (await ctx.request('GET', `/api/v1/mcp/aggregations/${other.id}/versions/${v2.id}`)).status,
    404,
  );
  const legacyId = 9001;
  ctx.db
    .prepare(
      `INSERT INTO mcp_aggregations (id, name, slug, description, enabled, created_at, updated_at)
       VALUES (?, 'Legacy MCP', 'legacy-mcp', '', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run(legacyId);
  const empty = await versionList(ctx, legacyId);
  assert.equal(empty.pagination.total, 0);
  assert.equal(empty.meta.currentVersionId, null);
  assert.equal(empty.meta.currentVersionNo, null);
  const legacySaved = await ctx.request('PUT', `/api/v1/mcp/aggregations/${legacyId}`, {
    body: { description: 'legacy first' },
  });
  assert.equal(legacySaved.status, 200, legacySaved.text);
  const legacyList = await versionList(ctx, legacyId);
  assert.equal(legacyList.pagination.total, 1);
  assert.equal(legacyList.data[0].versionNo, 1);
});

function contextInsertHuge(ctx: B5b, aggregationId: number) {
  const snapshot = {
    description: 'x'.repeat(21_000),
    members: [],
    tools: [],
  };
  const result = ctx.db
    .prepare(
      `INSERT INTO mcp_aggregation_versions
        (aggregation_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, config_json)
       VALUES (?, 23, '2026-01-02T03:04:05.000Z', 'admin', 'manual', 0, 'huge', '{}', ?)`,
    )
    .run(aggregationId, JSON.stringify(snapshot));
  return Number(result.lastInsertRowid);
}

async function prepareRestoreState(ctx: B5b, stub: Stub) {
  const agg = await createAgg(ctx, {
    slug: 'restore-agg',
    name: 'Restore Agg',
    description: 'v1 desc',
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
  const memberA = await createMember(
    ctx,
    agg.id,
    memberBody(stub, {
      slug: 'member-a',
      name: 'Member A',
      headers: [{ key: 'X-Api-Key', value: 'secret-1' }],
    }),
  );
  const toolNames = await enableTools(ctx, agg.id);
  const target = (await versionList(ctx, agg.id)).data[0];
  await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}/tools`, {
    body: { tools: { [toolNames[0]]: false } },
  });
  await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}/servers/${memberA.id}`, {
    body: memberBody(stub, {
      slug: 'member-a',
      name: 'Member A Renamed',
      headers: [{ key: 'X-Api-Key', value: 'secret-current' }],
    }),
  });
  const memberB = await createMember(
    ctx,
    agg.id,
    memberBody(stub, { slug: 'member-b', name: 'Member B' }),
  );
  ctx.db
    .prepare(
      "UPDATE mcp_aggregation_servers SET last_check_status = 'on', last_error = 'kept' WHERE id = ?",
    )
    .run(memberA.id);
  return { agg, memberA, memberB, target, toolNames };
}

async function assertRestoredRows(
  ctx: B5b,
  setup: Awaited<ReturnType<typeof prepareRestoreState>>,
  before: { cipherA: string; cipherB: string; tokensBefore: number },
  expectedVersionNo: number,
) {
  const { agg, memberA, memberB } = setup;
  const tokensAfter = (await ctx.request('GET', `/api/v1/mcp/aggregations/${agg.id}/tokens`)).json
    .pagination.total;
  assert.equal(tokensAfter, before.tokensBefore);
  const aRow = ctx.db
    .prepare('SELECT * FROM mcp_aggregation_servers WHERE id = ?')
    .get(memberA.id) as Record<string, unknown>;
  assert.equal(aRow.name, 'Member A');
  assert.equal(aRow.config_cipher, before.cipherA);
  assert.equal(aRow.last_check_status, 'on');
  assert.equal(aRow.last_error, 'kept');
  const bRow = ctx.db
    .prepare('SELECT config_cipher FROM mcp_aggregation_servers WHERE id = ?')
    .get(memberB.id) as { config_cipher: string };
  assert.equal(bRow.config_cipher, before.cipherB);
  const toolRows = ctx.db
    .prepare(
      'SELECT tool_name, enabled FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ?',
    )
    .all(agg.id, memberA.id) as Array<{ enabled: number }>;
  assert.ok(toolRows.length > 0);
  assert.equal(
    toolRows.every((row) => row.enabled === 1),
    true,
  );
  const audits = ctx.db
    .prepare("SELECT * FROM audit_logs WHERE action = 'mcp.aggregation_version_restore'")
    .all() as Array<{ detail: string; target_name: string }>;
  assert.equal(audits.length, 1);
  assert.deepEqual(JSON.parse(audits[0].detail), {
    kind: 'mcp_aggregation',
    versionNo: expectedVersionNo,
    restoredFromVersionNo: setup.target.versionNo,
  });
  assert.equal(audits[0].target_name, 'Restore Agg');
}

async function assertRestorePreserves(
  ctx: B5b,
  stub: Stub,
  setup: Awaited<ReturnType<typeof prepareRestoreState>>,
): Promise<Response> {
  const { agg, memberA, memberB, target } = setup;
  const beforeAgg = await aggDetail(ctx, agg.id);
  const tokenCreated = await ctx.request('POST', `/api/v1/mcp/aggregations/${agg.id}/tokens`, {
    body: { name: 'restore-token' },
  });
  assert.equal(tokenCreated.status, 201, tokenCreated.text);
  const tokensBefore = (await ctx.request('GET', `/api/v1/mcp/aggregations/${agg.id}/tokens`)).json
    .pagination.total;
  const cipherOf = (id: number) =>
    (
      ctx.db.prepare('SELECT config_cipher FROM mcp_aggregation_servers WHERE id = ?').get(id) as {
        config_cipher: string;
      }
    ).config_cipher;
  const before = { cipherA: cipherOf(memberA.id), cipherB: cipherOf(memberB.id), tokensBefore };
  const callsBefore = stub.calls.length;
  assert.equal((await restore(ctx, agg.id, target.id)).status, 412);
  assert.equal((await restore(ctx, agg.id, target.id, 1)).status, 412);
  const restored = await restore(ctx, agg.id, target.id, beforeAgg.revision);
  assert.equal(restored.status, 200, restored.text);
  assert.equal(stub.calls.length, callsBefore, '恢复不得触发上游 MCP 调用');
  const data = restored.json.data;
  assert.equal(data.aggregation.revision, beforeAgg.revision + 1);
  assert.equal(restored.headers.etag, `"rev-${beforeAgg.revision + 1}"`);
  assert.equal(data.aggregation.description, 'v1 desc');
  assert.equal(data.aggregation.name, 'Restore Agg');
  assert.equal(data.aggregation.slug, 'restore-agg');
  assert.equal(data.aggregation.expiresAt, '2099-01-01T00:00:00.000Z');
  assert.equal(data.aggregation.enabled, true);
  assert.equal(data.version.source, 'restore');
  assert.equal(data.version.restoredFromVersionNo, target.versionNo);
  assert.equal(data.version.isCurrent, true);
  assert.equal(data.restoredFromVersionNo, target.versionNo);
  await assertRestoredRows(ctx, setup, before, Number(data.version.versionNo));
  return restored;
}

test('AC-05 恢复保留 Token/当前成员凭据/多余成员，工具按快照替换且无上游外呼', async (t) => {
  const { ctx, stub } = await setup(t);
  const setupState = await prepareRestoreState(ctx, stub);
  const restored = await assertRestorePreserves(ctx, stub, setupState);
  const list = await versionList(ctx, setupState.agg.id);
  assert.equal(list.pagination.total, 7);
  assert.equal(list.meta.currentVersionNo, 7);
  assert.equal(restored.json.data.version.versionNo, 7);
});

test('AC-05 恢复缺成员 409 整次拒绝；CAS 冲突 412 不写入不建版本', async (t) => {
  const { ctx, stub } = await setup(t);
  const { agg, memberA, memberB, target } = await prepareRestoreState(ctx, stub);
  const current = await aggDetail(ctx, agg.id);
  const stale = await restore(ctx, agg.id, target.id, current.revision - 1);
  assert.equal(stale.status, 412);
  assert.equal((await versionList(ctx, agg.id)).pagination.total, 6);
  const removed = await ctx.request(
    'DELETE',
    `/api/v1/mcp/aggregations/${agg.id}/servers/${memberA.id}`,
  );
  assert.equal(removed.status, 204);
  const described = await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}`, {
    body: { description: 'after delete' },
  });
  assert.equal(described.status, 200, described.text);
  const before = await aggDetail(ctx, agg.id);
  const countBefore = (await versionList(ctx, agg.id)).pagination.total;
  const auditBefore = (
    ctx.db
      .prepare(
        "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'mcp.aggregation_version_restore'",
      )
      .get() as { n: number }
  ).n;
  const missing = await restore(ctx, agg.id, target.id, before.revision);
  assert.equal(missing.status, 409, missing.text);
  assert.equal(missing.json.error.code, 'missing_members');
  assert.match(missing.json.error.message, /版本包含当前不存在的成员：Member A；/);
  const after = await aggDetail(ctx, agg.id);
  assert.equal(after.description, 'after delete');
  assert.equal(after.revision, before.revision);
  const membersAfter = (after.members as Array<{ id: number }>).map((item) => item.id);
  assert.deepEqual(membersAfter, [memberB.id]);
  assert.equal((await versionList(ctx, agg.id)).pagination.total, countBefore);
  const auditAfter = (
    ctx.db
      .prepare(
        "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'mcp.aggregation_version_restore'",
      )
      .get() as { n: number }
  ).n;
  assert.equal(auditAfter, auditBefore);
});

test('AC-05 恢复后同内容 409 no_change，缺失版本 404', async (t) => {
  const { ctx } = await setup(t);
  const agg = await createAgg(ctx, { slug: 'no-change-agg', description: 'A' });
  let list = await versionList(ctx, agg.id);
  const v1 = versionByNo(list, 1);
  await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}`, { body: { description: 'B' } });
  let detail = await aggDetail(ctx, agg.id);
  assert.equal(detail.revision, 2);
  const first = await restore(ctx, agg.id, v1.id, detail.revision);
  assert.equal(first.status, 200, first.text);
  assert.equal((first.json.data as { version: { versionNo: number } }).version.versionNo, 3);
  detail = await aggDetail(ctx, agg.id);
  assert.equal(detail.description, 'A');
  const again = await restore(ctx, agg.id, v1.id, detail.revision);
  assert.equal(again.status, 409, again.text);
  assert.equal(again.json.error.code, 'no_change');
  const missing = await restore(ctx, agg.id, 999999, detail.revision);
  assert.equal(missing.status, 404);
  list = await versionList(ctx, agg.id);
  assert.equal(list.pagination.total, 3);
});

test('AC-05 恢复版本写入失败回滚配置并返回错误', async (t) => {
  const { ctx } = await setup(t);
  const agg = await createAgg(ctx, { slug: 'rollback-agg', description: 'one' });
  const v1 = versionByNo(await versionList(ctx, agg.id), 1);
  await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}`, {
    body: { description: 'two' },
  });
  const before = await aggDetail(ctx, agg.id);
  const versionsBefore = (await versionList(ctx, agg.id)).pagination.total;
  ctx.db.exec(
    `CREATE TRIGGER mcp_fail_restore_version BEFORE INSERT ON mcp_aggregation_versions
     BEGIN SELECT RAISE(ABORT, 'injected mcp restore failure'); END`,
  );
  const failed = await restore(ctx, agg.id, v1.id, before.revision);
  assert.equal(failed.status, 500, failed.text);
  const after = await aggDetail(ctx, agg.id);
  assert.equal(after.description, 'two');
  assert.equal(after.revision, before.revision);
  assert.equal((await versionList(ctx, agg.id)).pagination.total, versionsBefore);
  ctx.db.exec('DROP TRIGGER mcp_fail_restore_version');
  const retried = await restore(ctx, agg.id, v1.id, before.revision);
  assert.equal(retried.status, 200, retried.text);
  assert.equal((await aggDetail(ctx, agg.id)).description, 'one');
});

test('AC-05 版本保留清理覆盖 MCP，删除聚合级联删除版本', async (t) => {
  const { ctx } = await setup(t);
  const agg = await createAgg(ctx, { slug: 'retention-agg', description: 'd0' });
  for (let index = 1; index <= 11; index += 1) {
    const saved = await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}`, {
      body: { description: `d${index}` },
    });
    assert.equal(saved.status, 200, saved.text);
  }
  assert.equal((await versionList(ctx, agg.id)).pagination.total, 12);
  const settings = await ctx.request('PUT', '/api/v1/settings', {
    body: { versionRetentionCount: 10 },
  });
  assert.equal(settings.status, 200, settings.text);
  const afterCleanup = await versionList(ctx, agg.id);
  assert.equal(afterCleanup.pagination.total, 10);
  assert.equal(afterCleanup.data[0].versionNo, 12);
  const deleted = await ctx.request('DELETE', `/api/v1/mcp/aggregations/${agg.id}?confirm=true`);
  assert.equal(deleted.status, 204, deleted.text);
  const left = (
    ctx.db
      .prepare('SELECT COUNT(*) AS n FROM mcp_aggregation_versions WHERE aggregation_id = ?')
      .get(agg.id) as { n: number }
  ).n;
  assert.equal(left, 0);
});

const MCP_SENTINELS = [
  'SENTINEL_MCP_COOKIE',
  'SENTINEL_MCP_PASSWORD',
  'SENTINEL_MCP_MULTI',
  'SENTINEL_MCP_FRAG',
  'SENTINEL_MCP_REL_PASS',
  'SENTINEL_MCP_REL_KEY',
  'MEBC',
  'MEBP',
  'MSQC',
  'MSQP',
  'MESC',
  'MTRT',
  'MNSU',
  'MNSS',
  'MNSA',
  'MNSK',
  'MNSC',
  'MDU',
  'MDS',
  'MKU',
  'MKT',
  'MKJ',
  'MCD',
];

function assertMcpNoSentinels(text: string, label: string) {
  for (const sentinel of MCP_SENTINELS) {
    assert.equal(text.includes(sentinel), false, `${label} 不得包含 ${sentinel}`);
  }
}

function mcpSentinelDescription() {
  return JSON.stringify({
    cookie: 'SENTINEL_MCP_COOKIE',
    password: 'SENTINEL_MCP_PASSWORD',
    url: 'https://a.example.test/p https://b.example.test/y?token=SENTINEL_MCP_MULTI',
    frag: 'https://c.example.test/#token=SENTINEL_MCP_FRAG',
    rel: '//rel-user:SENTINEL_MCP_REL_PASS@rel.example.test/x?api_key=SENTINEL_MCP_REL_KEY',
    note: 'literal •••• mcp',
  });
}

function mcpUpdatedDescription() {
  return JSON.stringify({
    cookie: 'new-mcp-cookie',
    password: 'new-mcp-password',
    url: 'https://a.example.test/p https://b.example.test/y?token=new-mcp-multi',
    frag: 'https://c.example.test/#token=new-mcp-frag',
    rel: '//rel-new:new-mcp-pass@rel.example.test/x?api_key=new-mcp-key',
    note: 'changed note',
  });
}

async function seedMcpSentinel(ctx: B5b, stub: Stub) {
  const agg = await createAgg(ctx, { slug: 'mcp-sentinel', description: mcpSentinelDescription() });
  const member = await createMember(
    ctx,
    agg.id,
    memberBody(stub, { name: 'literal •••• member', slug: 'member-literal' }),
  );
  const list = await versionList(ctx, agg.id);
  assert.equal(list.pagination.total, 2);
  return { agg, member, v1: versionByNo(list, 1), v2: versionByNo(list, 2) };
}

function scanDirText(dir: string): string {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? scanDirText(full) : fs.readFileSync(full).toString('latin1');
    })
    .join('\n');
}

test('AC-04 MCP 哨兵脱敏矩阵：详情/diff/hash/DB 无哨兵且字面 •••• 保留', async (t) => {
  const { ctx, stub } = await setup(t);
  const { agg, v1, v2 } = await seedMcpSentinel(ctx, stub);
  const detail = await ctx.request('GET', `/api/v1/mcp/aggregations/${agg.id}/versions/${v2.id}`);
  assert.equal(detail.status, 200, detail.text);
  assertMcpNoSentinels(detail.text, 'MCP 版本详情');
  assert.equal(detail.json.data.content.includes('literal •••• member'), true);
  assert.equal(detail.json.data.content.includes('literal •••• mcp'), true);
  assert.equal(detail.json.data.content.includes('••••'), true);
  assert.equal(
    detail.json.data.contentHash,
    crypto.createHash('sha1').update(String(detail.json.data.content)).digest('hex'),
  );
  const diff = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${agg.id}/versions/diff?from=${v1.id}&to=${v2.id}`,
  );
  assert.equal(diff.status, 200, diff.text);
  assertMcpNoSentinels(diff.text, 'MCP 版本 diff');
  const rows = ctx.db
    .prepare(
      'SELECT config_json, summary, content_hash FROM mcp_aggregation_versions WHERE aggregation_id = ?',
    )
    .all(agg.id) as Array<{ config_json: string; summary: string; content_hash: string }>;
  assertMcpNoSentinels(rows.map((row) => row.config_json).join('\n'), 'MCP 版本表');
  assert.equal(rows[0].content_hash.length, 40);
});

test('AC-04 MCP 恢复回填当前凭据、保留字面 ••••，恢复响应/审计/备份无哨兵', async (t) => {
  const { ctx, stub } = await setup(t);
  const { agg, member, v2 } = await seedMcpSentinel(ctx, stub);
  assert.equal(
    (
      await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}`, {
        body: { description: mcpUpdatedDescription() },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}/servers/${member.id}`, {
        body: memberBody(stub, { name: 'changed member', slug: 'member-literal' }),
      })
    ).status,
    200,
  );
  const before = await aggDetail(ctx, agg.id);
  const restored = await restore(ctx, agg.id, v2.id, before.revision);
  assert.equal(restored.status, 200, restored.text);
  assertMcpNoSentinels(restored.text, 'MCP 恢复响应');
  const desc = String(restored.json.data.aggregation.description);
  for (const value of [
    'new-mcp-cookie',
    'new-mcp-password',
    'new-mcp-multi',
    'new-mcp-frag',
    'new-mcp-pass',
    'new-mcp-key',
  ]) {
    assert.match(desc, new RegExp(value));
  }
  assert.match(desc, /"note":"literal •••• mcp"/);
  const members = restored.json.data.aggregation.members as Array<{ id: number; name: string }>;
  assert.equal(members.find((item) => item.id === member.id)?.name, 'literal •••• member');
  assert.equal(JSON.stringify(restored.json).includes('⟦••••⟧'), false);
  const backupDir = path.join(os.tmpdir(), `subdeck-mcp-ver-backup-${process.pid}-${Date.now()}`);
  t.after(() => fs.rmSync(backupDir, { recursive: true, force: true }));
  createBackup({ dataDir: ctx.dir, backupDir, appVersion: 'test' });
  assertMcpNoSentinels(scanDirText(backupDir), 'MCP 备份产物');
});

const MCP_C1_DESCRIPTION = JSON.stringify({
  embJson: 'p {"cookie":"MEBC","password":"MEBP"}',
  singleJson: "{'cookie':'MSQC','password':'MSQP'}",
  escapedJson: '{\\"cookie\\":\\"MESC\\"}',
  truncJson: 'x {"access_token":"MTRT',
  multiNoSpace:
    'https://a.test?x=1,https://u:MNSU@b.test?signature=MNSS&auth=MNSA&key=MNSK&code=MNSC',
  multiDirect: 'https://a.test?x=1https://u:MDU@b.test?signature=MDS',
  keyObj: '{"https://u:MKU@h.test?token=MKT":1}',
  keyJson: '{"key":"MKJ","code":"MCD"}',
});

const MCP_C1_UPDATED = JSON.stringify({
  embJson: 'p {"cookie":"NE1","password":"NE2"}',
  singleJson: "{'cookie':'NE3','password':'NE4'}",
  escapedJson: '{\\"cookie\\":\\"NE5\\"}',
  truncJson: 'x {"access_token":"NE6',
  multiNoSpace: 'https://a.test?x=2,https://u:NE7@b.test?signature=NE8&auth=NE9&key=NEA&code=NEB',
  multiDirect: 'https://a.test?x=2https://u:NEC@b.test?signature=NED',
  keyObj: '{"https://u:NEG@h.test?token=NEH":1}',
  keyJson: '{"key":"NK1","code":"NK2"}',
});

function assertMcpC1Restored(restored: Response) {
  assert.equal(restored.status, 200, restored.text);
  assertMcpNoSentinels(restored.text, 'MCP C1 恢复响应');
  assert.equal(JSON.stringify(restored.json).includes('⟦••••⟧'), false);
  const desc = String(restored.json.data.aggregation.description);
  for (const value of [
    'NE1',
    'NE2',
    'NE3',
    'NE4',
    'NE5',
    'NE6',
    'NE7',
    'NE8',
    'NE9',
    'NEA',
    'NEB',
    'NEC',
    'NED',
    'NEG',
    'NEH',
    'NK1',
    'NK2',
  ]) {
    assert.match(desc, new RegExp(value));
  }
}

async function assertMcpC1VersionDetail(ctx: B5b, aggId: number, versionId: number) {
  const detail = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${aggId}/versions/${versionId}`,
  );
  assert.equal(detail.status, 200, detail.text);
  assertMcpNoSentinels(detail.text, 'MCP C1 版本详情');
  assert.equal(JSON.stringify(detail.json).includes('⟦••••⟧'), false);
  assert.equal(detail.json.data.content.includes('••••'), true);
  assert.equal(
    detail.json.data.contentHash,
    crypto.createHash('sha1').update(String(detail.json.data.content)).digest('hex'),
  );
}

async function assertMcpC1Diff(ctx: B5b, aggId: number, fromId: number, toId: number) {
  const diff = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${aggId}/versions/diff?from=${fromId}&to=${toId}`,
  );
  assert.equal(diff.status, 200, diff.text);
  assertMcpNoSentinels(diff.text, 'MCP C1 版本 diff');
  assert.equal(JSON.stringify(diff.json).includes('⟦••••⟧'), false);
}

function assertMcpC1Rows(ctx: B5b, aggId: number) {
  const rows = ctx.db
    .prepare(
      'SELECT config_json, summary, content_hash FROM mcp_aggregation_versions WHERE aggregation_id = ?',
    )
    .all(aggId) as Array<{ config_json: string; summary: string; content_hash: string }>;
  assertMcpNoSentinels(
    rows.map((row) => `${row.config_json}\n${row.summary}\n${row.content_hash}`).join('\n'),
    'MCP C1 版本表',
  );
  assert.equal(
    rows.every((row) => row.content_hash.length === 40),
    true,
  );
}

test('AC-04/AC-03 MCP 哨兵矩阵（C1 形态）：嵌入/单引号/转义/截断 JSON、非空白多 URL 与对象键', async (t) => {
  const { ctx } = await setup(t);
  const agg = await createAgg(ctx, { slug: 'mcp-c1-sentinel', description: MCP_C1_DESCRIPTION });
  const list1 = await versionList(ctx, agg.id);
  assert.equal(list1.pagination.total, 1);
  const v1 = versionByNo(list1, 1);
  await assertMcpC1VersionDetail(ctx, agg.id, v1.id);
  assert.equal(
    (
      await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}`, {
        body: { description: MCP_C1_UPDATED },
      })
    ).status,
    200,
  );
  const list2 = await versionList(ctx, agg.id);
  assert.equal(list2.pagination.total, 2);
  const v2 = versionByNo(list2, 2);
  await assertMcpC1Diff(ctx, agg.id, v1.id, v2.id);
  assertMcpC1Rows(ctx, agg.id);
  const backupDir = path.join(os.tmpdir(), `subdeck-mcp-c1-backup-${process.pid}-${Date.now()}`);
  t.after(() => fs.rmSync(backupDir, { recursive: true, force: true }));
  createBackup({ dataDir: ctx.dir, backupDir, appVersion: 'test' });
  assertMcpNoSentinels(scanDirText(backupDir), 'MCP C1 备份产物');
  const before = await aggDetail(ctx, agg.id);
  assertMcpC1Restored(await restore(ctx, agg.id, v1.id, before.revision));
});

function mcpEncodeAll(value: string, lower = false): string {
  let out = '';
  for (const byte of Buffer.from(value, 'utf8')) {
    const hex = byte.toString(16).padStart(2, '0');
    out += `%${lower ? hex : hex.toUpperCase()}`;
  }
  return out;
}

function mcpDecodePercentText(value: string): string {
  let out = value;
  for (let round = 0; round < 4; round += 1) {
    if (!out.includes('%')) break;
    const next = out.replace(/(?:%[0-9A-Fa-f]{2})+/g, (sequence) => {
      try {
        return decodeURIComponent(sequence);
      } catch {
        return sequence.replace(/%([0-9A-Fa-f]{2})/g, (_all, hex: string) =>
          String.fromCharCode(Number.parseInt(hex, 16)),
        );
      }
    });
    if (next === out) break;
    out = next;
  }
  return out;
}

const MCP_C4_URL_SUFFIXES = [
  'PQ',
  'PA',
  'PP',
  'PF',
  'PFS',
  'E1',
  'E2',
  'D1',
  'D2',
  'EQ',
  'L1',
  'L2',
  'ET',
];
const MCP_C4_TEXT_SUFFIXES = [
  'MP',
  'NK',
  'TQ1',
  'TQ2',
  'TS1',
  'TS2',
  'SN',
  'SA',
  'WQ',
  'HN',
  'EM',
  'J1',
];

function mcpC4UrlFields(tag: string) {
  return {
    l: `u-${tag}`,
    pq: `https://a.test?r=//u:${tag}_PQ@h.test`,
    pa: `https://a.test?x=1&//u:${tag}_PA@h.test`,
    pp: `https://a.test/x//u:${tag}_PP@h.test`,
    pf: `https://a.test/#//u:${tag}_PF@h.test?signature=${tag}_PFS`,
    en: `https://a.test?r=%2F%2Fu%3A${tag}_E1%40h.test%3Ft%3D${tag}_E2`,
    ed: `%252F%252Fu%253A${tag}_D1%2540h.test%253Ft%253D${tag}_D2`,
    eq: `https://a.test?x=1%26token%3D${tag}_EQ`,
    el: `https://a.test?r=%2f%2fu%3a${tag}_L1%40h.test%3ft%3d${tag}_L2`,
    et: `prefix %2F%2Fu%3A${tag}_ET%40h.test suffix`,
  };
}

function mcpC4TextFields(tag: string) {
  return {
    l: `t-${tag}`,
    mj: `{\n "password":\n "${tag}_MP"\n`,
    kn: `p {"access_token"\n: "${tag}_NK"}`,
    tq: `{"access_token":"${tag}_TQ1\ncookie:"${tag}_TQ2"`,
    ts: `{'cookie':'${tag}_TS1\npassword:'${tag}_TS2'`,
    sn: `{'secret':{'value':'${tag}_SN'}}`,
    sa: `{'secret':['${tag}_SA']}`,
    wq: `password :\n"${tag}_WQ"`,
    hn: `Authorization:\n Bearer ${tag}_HN`,
    em: `{\\"password\\":\\n\\"${tag}_EM\\"}`,
    ej: `{"note":"url=%2F%2Fu%3A${tag}_J1%40h"}`,
  };
}

function mcpC4Sentinels(tag: string, suffixes: string[]): string[] {
  return suffixes.map((suffix) => `${tag}_${suffix}`);
}

function assertMcpC4Clean(value: unknown, label: string, tag: string, suffixes: string[]) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const decoded = mcpDecodePercentText(text);
  for (const sentinel of mcpC4Sentinels(tag, suffixes)) {
    assert.equal(text.includes(sentinel), false, `${label} 不得包含 ${sentinel}`);
    assert.equal(decoded.includes(sentinel), false, `${label} 解码变体不得包含 ${sentinel}`);
    for (const form of [mcpEncodeAll(sentinel), mcpEncodeAll(sentinel, true)]) {
      assert.equal(text.includes(form), false, `${label} 不得包含编码形式 ${sentinel}`);
    }
  }
}

function assertMcpC4Response(value: unknown, label: string, tag: string, suffixes: string[]) {
  assertMcpC4Clean(value, label, tag, suffixes);
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  assert.equal(text.includes('⟦••••⟧'), false, `${label} 不得写回内部标记`);
}

function assertMcpC4Storage(ctx: B5b, aggId: number, tag: string, suffixes: string[]) {
  const rows = ctx.db
    .prepare(
      'SELECT config_json, summary, content_hash FROM mcp_aggregation_versions WHERE aggregation_id = ?',
    )
    .all(aggId) as Array<{ config_json: string; summary: string; content_hash: string }>;
  assert.equal(rows.length, 2);
  assertMcpC4Clean(
    rows.map((row) => `${row.config_json}\n${row.summary}\n${row.content_hash}`).join('\n'),
    'MCP C4 版本表',
    tag,
    suffixes,
  );
}

function assertMcpC4RestoredNew(
  response: Response,
  oldTag: string,
  newTag: string,
  suffixes: string[],
) {
  assertMcpC4Response(response.text, 'MCP C4 恢复响应', oldTag, suffixes);
  const decoded = mcpDecodePercentText(response.text);
  for (const sentinel of mcpC4Sentinels(newTag, suffixes)) {
    assert.equal(decoded.includes(sentinel), true, `MCP 恢复后应回填当前值 ${sentinel}`);
  }
}

interface McpC4Group {
  slug: string;
  oldTag: string;
  newTag: string;
  suffixes: string[];
  build: (tag: string) => Record<string, string>;
}

async function runMcpC4Group(t: TestContext, ctx: B5b, group: McpC4Group) {
  const { slug, oldTag, newTag, suffixes, build } = group;
  const agg = await createAgg(ctx, { slug, description: JSON.stringify(build(oldTag)) });
  const list1 = await versionList(ctx, agg.id);
  assert.equal(list1.pagination.total, 1);
  const v1 = versionByNo(list1, 1);
  const detail = await ctx.request('GET', `/api/v1/mcp/aggregations/${agg.id}/versions/${v1.id}`);
  assert.equal(detail.status, 200, detail.text);
  assertMcpC4Response(detail.text, 'MCP C4 详情', oldTag, suffixes);
  assert.equal(
    detail.json.data.contentHash,
    crypto.createHash('sha1').update(String(detail.json.data.content)).digest('hex'),
  );
  const put = await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}`, {
    body: { description: JSON.stringify(build(newTag)) },
  });
  assert.equal(put.status, 200, put.text);
  const list2 = await versionList(ctx, agg.id);
  assert.equal(list2.pagination.total, 2);
  const v2 = versionByNo(list2, 2);
  const diff = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${agg.id}/versions/diff?from=${v1.id}&to=${v2.id}`,
  );
  assert.equal(diff.status, 200, diff.text);
  assertMcpC4Response(diff.text, 'MCP C4 diff', oldTag, suffixes);
  assertMcpC4Storage(ctx, agg.id, oldTag, suffixes);
  const backupDir = path.join(os.tmpdir(), `subdeck-${slug}-backup-${process.pid}-${Date.now()}`);
  t.after(() => fs.rmSync(backupDir, { recursive: true, force: true }));
  createBackup({ dataDir: ctx.dir, backupDir, appVersion: 'test' });
  assertMcpC4Clean(scanDirText(backupDir), 'MCP C4 备份产物', oldTag, suffixes);
  const before = await aggDetail(ctx, agg.id);
  const restored = await restore(ctx, agg.id, v1.id, before.revision);
  assertMcpC4RestoredNew(restored, oldTag, newTag, suffixes);
}

test('AC-04 MCP C4 哨兵矩阵：嵌套/编码/多行脱敏与恢复', async (t) => {
  const { ctx } = await setup(t);
  await runMcpC4Group(t, ctx, {
    slug: 'mcp-c4-url',
    oldTag: 'MA',
    newTag: 'NA',
    suffixes: MCP_C4_URL_SUFFIXES,
    build: mcpC4UrlFields,
  });
  await runMcpC4Group(t, ctx, {
    slug: 'mcp-c4-text',
    oldTag: 'MB',
    newTag: 'NB',
    suffixes: MCP_C4_TEXT_SUFFIXES,
    build: mcpC4TextFields,
  });
});

test('AC-02/AC-03 MCP 版本快照超过 1 MB 不落超大快照且不可恢复', async (t) => {
  const { ctx } = await setup(t);
  const agg = await createAgg(ctx, { slug: 'mcp-huge', description: 'small' });
  const huge = 'x'.repeat(1_100_000);
  ctx.db.prepare('UPDATE mcp_aggregations SET description = ? WHERE id = ?').run(huge, agg.id);
  const repo = createMcpRepository(ctx.db);
  const recorded = recordMcpAggregationVersion({ repo, clock: () => Date.now() }, agg.id, {});
  assert.equal(recorded.created, true);
  const row = ctx.db
    .prepare(
      'SELECT id, config_json, content_bytes, content_hash, summary FROM mcp_aggregation_versions WHERE aggregation_id = ? ORDER BY version_no DESC LIMIT 1',
    )
    .get(agg.id) as {
    id: number;
    config_json: string;
    content_bytes: number;
    content_hash: string;
    summary: string;
  };
  assert.equal(row.config_json.length < 4096, true);
  assert.equal(row.content_bytes > 1_048_576, true);
  assert.equal(row.content_hash.length, 40);
  const list = await versionList(ctx, agg.id);
  assert.equal(list.pagination.total, 2);
  const latest = list.data[0];
  assert.equal(latest.summary.contentOmitted, true);
  assert.equal(latest.contentBytes > 1_048_576, true);
  assert.equal(latest.contentHash, row.content_hash);
  const detail = await ctx.request('GET', `/api/v1/mcp/aggregations/${agg.id}/versions/${row.id}`);
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.json.data.content, '');
  assert.equal(detail.json.data.truncated, true);
  assert.match(detail.json.data.note, /1 MB/);
  const diff = await ctx.request('GET', `/api/v1/mcp/aggregations/${agg.id}/versions/diff`);
  assert.equal(diff.status, 200, diff.text);
  assert.equal(diff.json.data.truncated, true);
  assert.match(diff.json.data.note, /1 MB/);
  assert.equal(diff.json.data.summary.contentOmitted, true);
  const before = await aggDetail(ctx, agg.id);
  const restoreHuge = await restore(ctx, agg.id, row.id, before.revision);
  assert.equal(restoreHuge.status, 422, restoreHuge.text);
  assert.equal(restoreHuge.json.error.code, 'version_omitted');
  assert.equal((await versionList(ctx, agg.id)).pagination.total, 2);
});

test('AC-03 MCP 恢复 If-Match 变体：缺失/*/弱 ETag/多值/非法一律 412', async (t) => {
  const { ctx } = await setup(t);
  const agg = await createAgg(ctx, { slug: 'mcp-match', description: 'v1' });
  const v1 = versionByNo(await versionList(ctx, agg.id), 1);
  await ctx.request('PUT', `/api/v1/mcp/aggregations/${agg.id}`, {
    body: { description: 'v2' },
  });
  const before = await aggDetail(ctx, agg.id);
  const versionsBefore = (await versionList(ctx, agg.id)).pagination.total;
  const auditsBefore = (
    ctx.db
      .prepare(
        "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'mcp.aggregation_version_restore'",
      )
      .get() as { n: number }
  ).n;
  for (const header of [undefined, '*', 'W/"rev-2"', '"rev-2", "rev-3"', 'rev-2', '"bad value"']) {
    const response = await ctx.request(
      'POST',
      `/api/v1/mcp/aggregations/${agg.id}/versions/${v1.id}/actions/restore`,
      {
        body: {},
        headers: header === undefined ? {} : { 'if-match': header },
      },
    );
    assert.equal(response.status, 412, `${String(header)} -> ${response.text}`);
  }
  assert.equal((await aggDetail(ctx, agg.id)).revision, before.revision);
  assert.equal((await versionList(ctx, agg.id)).pagination.total, versionsBefore);
  assert.equal(
    (
      ctx.db
        .prepare(
          "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'mcp.aggregation_version_restore'",
        )
        .get() as { n: number }
    ).n,
    auditsBefore,
  );
  const ok = await restore(ctx, agg.id, v1.id, before.revision);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.data.aggregation.description, 'v1');
});

function mcpC4HardeningUrlFields(tag: string) {
  return {
    l: `h-${tag}`,
    a: `{"url":"https:\\/\\/u:${tag}_JU@h.test"`,
    b: `{"pass\\u0077ord":"${tag}_JK"`,
    c: `https://u:${tag}_RP)w@h.test/x`,
    d: `https://u:${tag}_RC,w@h.test/x`,
    e: `https://u:${tag}_RS;w@h.test/x`,
    f: `https://u:${tag}_RQ'w@h.test/x`,
    g: `https://u:${tag}_RW w@h.test/x`,
  };
}

function mcpC4HardeningTextFields(tag: string) {
  return {
    l: `c-${tag}`,
    a: `https://h.test/?token=${tag}_AP)abc`,
    b: `https://h.test/?token=${tag}_AC,abc`,
    c: `https://h.test/?token=${tag}_AS;abc`,
    d: `https://h.test/?token=${tag}_AQ'abc`,
    e: `https://h.test/?token=${tag}_AW abc`,
    f: `--password ${tag}_CL`,
    g: `-p ${tag}_CP`,
    h: `--api-key "${tag}_CQ"`,
  };
}

test('AC-04 MCP C4 加固：转义截断 JSON/URL 分隔符/CLI 参数脱敏与恢复', async (t) => {
  const { ctx } = await setup(t);
  await runMcpC4Group(t, ctx, {
    slug: 'mcp-c4-hard-url',
    oldTag: 'HA',
    newTag: 'HB',
    suffixes: ['JU', 'JK', 'RP', 'RC', 'RS', 'RQ', 'RW'],
    build: mcpC4HardeningUrlFields,
  });
  await runMcpC4Group(t, ctx, {
    slug: 'mcp-c4-hard-cli',
    oldTag: 'HC',
    newTag: 'HD',
    suffixes: ['AP', 'AC', 'AS', 'AQ', 'AW', 'CL', 'CP', 'CQ'],
    build: mcpC4HardeningTextFields,
  });
});

test('AC-05 缺成员 409 文案不包含内部脱敏标记', async (t) => {
  const { ctx, stub } = await setup(t);
  const agg = await createAgg(ctx, { slug: 'missing-redacted', description: 'v1' });
  const member = await createMember(
    ctx,
    agg.id,
    memberBody(stub, { slug: 'member-secret', name: 'https://u:secret@h.test' }),
  );
  const list = await versionList(ctx, agg.id);
  const target = versionByNo(list, 2);
  const detail = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${agg.id}/versions/${target.id}`,
  );
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.json.data.content.includes('⟦'), false);
  assert.match(detail.json.data.content, /https:\/\/••••@h\.test/);
  const removed = await ctx.request(
    'DELETE',
    `/api/v1/mcp/aggregations/${agg.id}/servers/${member.id}`,
  );
  assert.equal(removed.status, 204, removed.text);
  const before = await aggDetail(ctx, agg.id);
  const missing = await restore(ctx, agg.id, target.id, before.revision);
  assert.equal(missing.status, 409, missing.text);
  assert.equal(missing.json.error.code, 'missing_members');
  assert.equal(
    missing.json.error.message,
    '版本包含当前不存在的成员；补齐成员或选择其他版本后再恢复。',
  );
  assert.equal(missing.text.includes('⟦'), false);
  assert.equal(missing.text.includes('secret'), false);
});
