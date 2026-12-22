// R25 普通 7 类聚合版本历史：AC-01~AC-04（临时 DATA_DIR / 本地 stub，无真实外联）。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createBackup } from '../src/platform/backup.js';
import {
  hasSensitiveResidue,
  REDACTION_MARKER,
  sanitizeVersionValue,
} from '../src/shared/version-redaction.js';
import { mergeRedactedText, mergeRedactedValue } from '../src/shared/version-redaction-merge.js';
import { auditRows, closeB3b, createB3bApp, etagOf, json } from './helpers/b3b-app.ts';
import { seedAggregate, seedAiResource, seedResource } from './helpers/b3b-seed.ts';
import { startSubstoreStub } from './helpers/b3b-stubs.ts';

type B3b = Awaited<ReturnType<typeof createB3bApp>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type ReqOptions = { body?: unknown; ifMatch?: string; headers?: Record<string, string> };
type Request = (method: string, url: string, options?: ReqOptions) => Promise<HttpResult>;

interface CreatedKinds {
  ids: Record<string, number>;
  ruleId: number;
  aiRes: number;
}

function req(context: B3b, method: string, url: string, options: ReqOptions = {}) {
  return context.request(method, url, options) as Promise<HttpResult>;
}

async function setupApp(t: TestContext) {
  const stub = await startSubstoreStub({
    subscriptions: [{ name: 'Sub One', source: 'remote', url: 'https://sub.example.test/a' }],
  });
  const context = await createB3bApp({ substoreBaseUrl: stub.url });
  t.after(async () => {
    await closeB3b(context);
    await stub.close();
  });
  return { context, request: ((m, u, o) => req(context, m, u, o)) as Request };
}

function errorCode(result: HttpResult): string {
  return String((json(result).error || {}).code || '');
}

async function createOne(request: Request, body: Record<string, unknown>): Promise<number> {
  const response = await request('POST', '/api/v1/aggregates', { body });
  assert.equal(response.statusCode, 201, response.payload);
  return Number(json(response).data.aggregate.id);
}

async function createHeadKindAggs(
  request: Request,
  ruleId: number,
  aiRes: number,
): Promise<Record<string, number>> {
  const ids: Record<string, number> = {};
  ids.substore = await createOne(request, {
    name: 'Sub Agg',
    slug: 'sub-agg',
    kind: 'substore',
    config: { subscriptions: ['Sub One'] },
  });
  ids.rules = await createOne(request, {
    name: 'Rules Agg',
    slug: 'rules-agg',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [ruleId],
  });
  ids.tvbox = await createOne(request, {
    name: 'Tvbox Agg',
    slug: 'tvbox-agg',
    kind: 'tvbox',
    config: { sources: [{ name: 'Remote', url: 'https://tvbox.example.test/index.json' }] },
  });
  ids.ai = await createOne(request, {
    name: 'Ai Agg',
    slug: 'ai-agg',
    kind: 'ai',
    config: {
      mode: 'primary_backup',
      targets: [
        { resourceId: aiRes, model: 'fixture-model', type: 'chat', mapping: 'fixture-model' },
      ],
    },
  });
  return ids;
}

async function createTailKindAggs(
  request: Request,
  ruleId: number,
  rawId: number,
  ids: Record<string, number>,
) {
  ids.book_source = await createOne(request, {
    name: 'Book Agg',
    slug: 'book-agg',
    kind: 'book_source',
    config: { mode: 'all' },
  });
  ids.profile = await createOne(request, {
    name: 'Profile Agg',
    slug: 'profile-agg',
    kind: 'profile',
    config: {
      subscriptions: [],
      rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
      groups: [{ name: 'Proxy', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
      settings: {},
      final: 'Proxy',
    },
  });
  ids.file = await createOne(request, {
    name: 'File Agg',
    slug: 'file-agg',
    kind: 'file',
    config: { format: 'raw', resourceIds: [rawId] },
  });
  return ids;
}

async function createAllKinds(context: B3b, request: Request): Promise<CreatedKinds> {
  const ruleId = seedResource(context.db, { kind: 'rules' });
  const rawId = seedResource(context.db, { kind: 'raw', content: 'raw-content\n' });
  const aiRes = seedAiResource(context.db);
  const ids = await createHeadKindAggs(request, ruleId, aiRes);
  await createTailKindAggs(request, ruleId, rawId, ids);
  return { ids, ruleId, aiRes };
}

async function listVersions(request: Request, id: number, query = '') {
  const response = await request('GET', `/api/v1/aggregates/${id}/versions${query}`);
  assert.equal(response.statusCode, 200, response.payload);
  return json(response);
}

async function detailOf(request: Request, id: number) {
  const response = await request('GET', `/api/v1/aggregates/${id}`);
  assert.equal(response.statusCode, 200, response.payload);
  return json(response).data as {
    revision: number;
    ruleIds: unknown[];
    [key: string]: unknown;
  };
}

async function assertSevenKindsCreated(request: Request, ids: Record<string, number>) {
  for (const kind of Object.keys(ids)) {
    const list = await listVersions(request, ids[kind]);
    assert.equal(list.pagination.total, 1, kind);
    assert.equal(list.pagination.pageSize, 20, kind);
    assert.equal(list.meta.currentVersionNo, 1, kind);
    assert.equal(list.meta.retention.count, 50, kind);
    assert.equal(list.meta.retention.days, 180, kind);
    assert.match(list.meta.note, /仅保存配置快照/, kind);
    const item = list.data[0];
    assert.equal(item.versionNo, 1, kind);
    assert.equal(item.source, 'manual', kind);
    assert.equal(item.actor, 'admin', kind);
    assert.equal(item.isCurrent, true, kind);
  }
}

async function bumpRulesVersions(request: Request, id: number, ruleId: number, count: number) {
  for (let index = 0; index < count; index += 1) {
    const detail = await detailOf(request, id);
    const behavior = index % 2 === 0 ? 'domain' : 'classical';
    const saved = await request('PUT', `/api/v1/aggregates/${id}`, {
      ifMatch: `"rev-${detail.revision}"`,
      body: {
        name: 'Rules Paging',
        config: { ruleType: 'proxy', behavior, format: 'text' },
        ruleIds: [ruleId],
      },
    });
    assert.equal(saved.statusCode, 200, saved.payload);
  }
}

async function assertRulesDedupActions(request: Request, ids: Record<string, number>) {
  const rulesId = ids.rules;
  let detail = await detailOf(request, rulesId);
  const changed = await request('PUT', `/api/v1/aggregates/${rulesId}`, {
    ifMatch: `"rev-${detail.revision}"`,
    body: {
      name: 'Rules Agg',
      config: { ruleType: 'proxy', behavior: 'domain', format: 'text' },
      ruleIds: detail.ruleIds,
    },
  });
  assert.equal(changed.statusCode, 200, changed.payload);
  let versions = await listVersions(request, rulesId);
  assert.equal(versions.pagination.total, 2);
  assert.equal(versions.data[0].summary.changed.includes('config'), true);
  assert.equal(versions.data[0].isCurrent, true);
  detail = await detailOf(request, rulesId);
  const same = await request('PUT', `/api/v1/aggregates/${rulesId}`, {
    ifMatch: `"rev-${detail.revision}"`,
    body: {
      name: 'Rules Agg Renamed',
      config: { ruleType: 'proxy', behavior: 'domain', format: 'text' },
      ruleIds: detail.ruleIds,
    },
  });
  assert.equal(same.statusCode, 200, same.payload);
  assert.equal(json(same).data.warnings.includes('本次保存未生成版本'), false);
  versions = await listVersions(request, rulesId);
  assert.equal(versions.pagination.total, 2);
  detail = await detailOf(request, rulesId);
  const disabled = await request('PUT', `/api/v1/aggregates/${rulesId}/enabled`, {
    ifMatch: `"rev-${detail.revision}"`,
    body: { enabled: false },
  });
  assert.equal(disabled.statusCode, 200, disabled.payload);
  assert.equal((await listVersions(request, rulesId)).pagination.total, 2);
}

async function assertAiBudgetIgnored(context: B3b, request: Request, aiId: number) {
  const budget = await request('PUT', `/api/v1/aggregates/${aiId}/ai-budget`, {
    body: { budget: { enabled: true, dailyCost: 5 } },
  });
  assert.equal(budget.statusCode, 200, budget.payload);
  assert.equal((await listVersions(request, aiId)).pagination.total, 1);
  const aiDetail = await detailOf(request, aiId);
  const aiRes = Number(
    (
      context.db.prepare("SELECT id FROM resources WHERE kind = 'ai_model' LIMIT 1").get() as {
        id: number;
      }
    ).id,
  );
  const aiSame = await request('PUT', `/api/v1/aggregates/${aiId}`, {
    ifMatch: `"rev-${aiDetail.revision}"`,
    body: {
      name: 'Ai Agg',
      config: {
        mode: 'primary_backup',
        targets: [
          { resourceId: aiRes, model: 'fixture-model', type: 'chat', mapping: 'fixture-model' },
        ],
      },
    },
  });
  assert.equal(aiSame.statusCode, 200, aiSame.payload);
  assert.equal((await listVersions(request, aiId)).pagination.total, 1);
}

test('AC-01 七类普通聚合创建生成 v1', async (t) => {
  const { context, request } = await setupApp(t);
  const { ids } = await createAllKinds(context, request);
  await assertSevenKindsCreated(request, ids);
});

test('AC-01 内容变化递增，同内容/改名/启停/AI 预算不新增', async (t) => {
  const { context, request } = await setupApp(t);
  const { ids } = await createAllKinds(context, request);
  await assertRulesDedupActions(request, ids);
  await assertAiBudgetIgnored(context, request, ids.ai);
});

async function createTvCredVersion(request: Request) {
  const tvId = await createOne(request, {
    name: 'Tv Cred',
    slug: 'tv-cred',
    kind: 'tvbox',
    config: {
      sources: [{ name: 'Remote', url: 'https://tvbox.example.test/index.json' }],
      custom: {
        sites: [
          {
            key: 's1',
            name: 'Site',
            api: 'https://u1:p1@tv.example.test/api?token=t1&x=1',
          },
        ],
      },
    },
  });
  assert.equal((await listVersions(request, tvId)).pagination.total, 1);
  const detail = await detailOf(request, tvId);
  const saved = await request('PUT', `/api/v1/aggregates/${tvId}`, {
    ifMatch: `"rev-${detail.revision}"`,
    body: {
      name: 'Tv Cred',
      config: {
        sources: [{ name: 'Remote', url: 'https://tvbox.example.test/index.json' }],
        custom: {
          sites: [
            {
              key: 's1',
              name: 'Site',
              api: 'https://u2:p2@tv.example.test/api?token=t2&x=1',
            },
          ],
        },
      },
    },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  return tvId;
}

test('AC-01 仅凭据变化不产生版本', async (t) => {
  const { context, request } = await setupApp(t);
  const tvId = await createTvCredVersion(request);
  assert.equal((await listVersions(request, tvId)).pagination.total, 1);
  const rows = context.db
    .prepare('SELECT config_json, content_hash FROM aggregate_versions WHERE aggregate_id = ?')
    .all(tvId) as Array<{ config_json: string; content_hash: string }>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].config_json.includes('p1'), false);
  assert.equal(rows[0].config_json.includes('t1'), false);
  assert.equal(rows[0].config_json.includes('••••'), true);
});

test('AC-01 无版本存量聚合首次保存从 v1 开始且不补造历史', async (t) => {
  const { context, request } = await setupApp(t);
  const ruleId = seedResource(context.db, { kind: 'rules' });
  const legacyId = seedAggregate(context.db, {
    slug: 'legacy-rules',
    name: 'Legacy Rules',
    kind: 'rules',
    config: JSON.stringify({ ruleType: 'proxy', behavior: 'classical', format: 'text' }),
    rule_ids: JSON.stringify([ruleId]),
  });
  const before = await listVersions(request, legacyId);
  assert.equal(before.pagination.total, 0);
  assert.equal(before.meta.currentVersionId, null);
  assert.equal(before.meta.currentVersionNo, null);
  const legacyDetail = await detailOf(request, legacyId);
  const firstSave = await request('PUT', `/api/v1/aggregates/${legacyId}`, {
    ifMatch: `"rev-${legacyDetail.revision}"`,
    body: {
      name: 'Legacy Rules',
      config: { ruleType: 'proxy', behavior: 'domain', format: 'text' },
      ruleIds: [ruleId],
    },
  });
  assert.equal(firstSave.statusCode, 200, firstSave.payload);
  const after = await listVersions(request, legacyId);
  assert.equal(after.pagination.total, 1);
  assert.equal(after.data[0].versionNo, 1);
  assert.equal(after.data[0].isCurrent, true);
});

async function insertHugeVersion(context: B3b, id: number, ruleId: number) {
  const hugeConfig = {
    config: {
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      blob: 'x'.repeat(21_000),
    },
    ruleIds: [ruleId],
    options: {},
    rulePolicies: {},
  };
  const result = context.db
    .prepare(
      `INSERT INTO aggregate_versions
        (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, config_json)
       VALUES (?, 23, '2026-01-02T03:04:05.000Z', 'admin', 'manual', 0, '', '{}', ?)`,
    )
    .run(id, JSON.stringify(hugeConfig));
  return Number(result.lastInsertRowid);
}

test('AC-02 列表默认 20/页、currentVersion 同源与分页', async (t) => {
  const { context, request } = await setupApp(t);
  const ruleId = seedResource(context.db, { kind: 'rules' });
  const id = await createOne(request, {
    name: 'Rules Paging',
    slug: 'rules-paging',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [ruleId],
  });
  await bumpRulesVersions(request, id, ruleId, 21);
  const page1 = await listVersions(request, id);
  assert.equal(page1.pagination.total, 22);
  assert.equal(page1.pagination.pageSize, 20);
  assert.equal(page1.data.length, 20);
  assert.equal(page1.data[0].versionNo, 22);
  assert.equal(page1.meta.currentVersionNo, 22);
  assert.equal(page1.meta.currentVersionId, page1.data[0].id);
  assert.equal(page1.data.filter((item: { isCurrent: boolean }) => item.isCurrent).length, 1);
  const page2 = await listVersions(request, id, '?page=2');
  assert.equal(page2.data.length, 2);
  assert.equal(page2.data[0].versionNo, 2);
  const firstVersion = page2.data[1];
  const detailResp = await request('GET', `/api/v1/aggregates/${id}/versions/${firstVersion.id}`);
  assert.equal(detailResp.statusCode, 200, detailResp.payload);
  const detail = json(detailResp).data;
  assert.equal(detail.contentFormat, 'json');
  assert.equal(detail.truncated, false);
  assert.equal(detail.redaction, true);
  assert.equal(detail.note, page1.meta.note);
  assert.equal(detail.contentBytes, firstVersion.contentBytes);
  assert.equal(detail.contentHash, firstVersion.contentHash);
  assert.match(detail.content, /"config"/);
});

test('AC-02 详情截断与 diff 截断标记', async (t) => {
  const { context, request } = await setupApp(t);
  const ruleId = seedResource(context.db, { kind: 'rules' });
  const id = await createOne(request, {
    name: 'Rules Huge',
    slug: 'rules-huge',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [ruleId],
  });
  await bumpRulesVersions(request, id, ruleId, 21);
  const hugeId = await insertHugeVersion(context, id, ruleId);
  const hugeDetail = json(await request('GET', `/api/v1/aggregates/${id}/versions/${hugeId}`)).data;
  assert.equal(hugeDetail.truncated, true);
  assert.equal(hugeDetail.content.length <= 20_000, true);
  assert.equal(hugeDetail.contentBytes > 20_000, true);
  const diff = await request('GET', `/api/v1/aggregates/${id}/versions/diff`);
  assert.equal(diff.statusCode, 200, diff.payload);
  const data = json(diff).data;
  assert.equal(data.identical, false);
  assert.equal(data.from.versionNo, 22);
  assert.equal(data.to.versionNo, 23);
  assert.equal(data.truncated, true);
  assert.equal(data.toText.length <= 20_000, true);
  assert.equal(data.redaction, true);
  assert.equal(data.fromText.length > 0, true);
});

async function createTwoVersionRules(t: TestContext) {
  const { context, request } = await setupApp(t);
  const ruleId = seedResource(context.db, { kind: 'rules' });
  const id = await createOne(request, {
    name: 'Rules Diff',
    slug: 'rules-diff',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [ruleId],
  });
  const detail = await detailOf(request, id);
  const saved = await request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${detail.revision}"`,
    body: {
      name: 'Rules Diff',
      config: { ruleType: 'proxy', behavior: 'domain', format: 'text' },
      ruleIds: [ruleId],
    },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  return { context, request, id, ruleId };
}

test('AC-02 旧 profile 路径 404 与分页参数校验', async (t) => {
  const { request, id } = await createTwoVersionRules(t);
  const v1 = (await listVersions(request, id)).data[1];
  assert.equal((await request('GET', `/api/v1/aggregates/${id}/profile/versions`)).statusCode, 404);
  const oldDiff = await request('GET', `/api/v1/aggregates/${id}/profile/versions/diff`);
  assert.equal(oldDiff.statusCode, 404);
  const oldRestore = await request(
    'POST',
    `/api/v1/aggregates/${id}/profile/versions/${v1.id}/actions/restore`,
    { body: {} },
  );
  assert.equal(oldRestore.statusCode, 404);
  assert.equal(
    (await request('GET', `/api/v1/aggregates/${id}/versions?pageSize=201`)).statusCode,
    422,
  );
  assert.equal((await request('GET', `/api/v1/aggregates/${id}/versions?page=0`)).statusCode, 422);
});

test('AC-02 diff 非法范围/缺失/跨聚合 404 与 no-store', async (t) => {
  const { context, request, id } = await createTwoVersionRules(t);
  const versions = await listVersions(request, id);
  const v1 = versions.data[1];
  const v2 = versions.data[0];
  const same = await request(
    'GET',
    `/api/v1/aggregates/${id}/versions/diff?from=${v1.id}&to=${v1.id}`,
  );
  assert.equal(same.statusCode, 422);
  assert.equal(errorCode(same), 'invalid_range');
  const reversed = await request(
    'GET',
    `/api/v1/aggregates/${id}/versions/diff?from=${v2.id}&to=${v1.id}`,
  );
  assert.equal(reversed.statusCode, 422);
  assert.equal(errorCode(reversed), 'invalid_range');
  const missing = await request(
    'GET',
    `/api/v1/aggregates/${id}/versions/diff?from=999999&to=${v2.id}`,
  );
  assert.equal(missing.statusCode, 404);
  const valid = await request(
    'GET',
    `/api/v1/aggregates/${id}/versions/diff?from=${v1.id}&to=${v2.id}`,
  );
  assert.equal(valid.statusCode, 200, valid.payload);
  assert.equal(valid.headers['cache-control'], 'no-store');
  assert.equal(json(valid).data.from.versionNo, 1);
  assert.equal(json(valid).data.to.versionNo, 2);
  assert.deepEqual(json(valid).data.summary.changed, ['config']);
  assert.equal(
    (await request('GET', `/api/v1/aggregates/${id}/versions`)).headers['cache-control'],
    'no-store',
  );
  const detailResp = await request('GET', `/api/v1/aggregates/${id}/versions/${v1.id}`);
  assert.equal(detailResp.headers['cache-control'], 'no-store');
  const otherRule = seedResource(context.db, { kind: 'rules' });
  const otherId = await createOne(request, {
    name: 'Other Rules',
    slug: 'other-rules',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [otherRule],
  });
  const cross = await request('GET', `/api/v1/aggregates/${otherId}/versions/${v1.id}`);
  assert.equal(cross.statusCode, 404);
  const crossDiff = await request(
    'GET',
    `/api/v1/aggregates/${otherId}/versions/diff?from=${v1.id}`,
  );
  assert.equal(crossDiff.statusCode, 404);
});

test('AC-02 diff 相同内容 identical=true 且文本一致', async (t) => {
  const { request, id, ruleId } = await createTwoVersionRules(t);
  const detail = await detailOf(request, id);
  const back = await request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${detail.revision}"`,
    body: {
      name: 'Rules Diff',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [ruleId],
    },
  });
  assert.equal(back.statusCode, 200, back.payload);
  const versions = await listVersions(request, id);
  assert.equal(versions.pagination.total, 3);
  const v1 = versions.data.find((item: { versionNo: number }) => item.versionNo === 1);
  const v3 = versions.data.find((item: { versionNo: number }) => item.versionNo === 3);
  const diff = await request(
    'GET',
    `/api/v1/aggregates/${id}/versions/diff?from=${v1.id}&to=${v3.id}`,
  );
  assert.equal(diff.statusCode, 200, diff.payload);
  const data = json(diff).data;
  assert.equal(data.identical, true);
  assert.equal(data.fromText, data.toText);
  assert.deepEqual(data.summary.changed, []);
  assert.equal(data.truncated, false);
});

async function createCredentialTvbox(request: Request) {
  const created = await request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Tv Restore',
      slug: 'tv-restore',
      kind: 'tvbox',
      enabled: true,
      expiresAt: '2099-01-01T00:00:00.000Z',
      accessToken: 'restore-access-token',
      config: {
        sources: [{ name: 'Remote', url: 'https://tvbox.example.test/index.json' }],
        custom: {
          sites: [
            {
              key: 's1',
              name: 'Site',
              api: 'https://u1:p1@tv.example.test/api?token=t1&x=1',
              apiKey: 'old-secret-key',
            },
          ],
        },
      },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.aggregate.id);
  const v1 = (await listVersions(request, id)).data[0];
  const detail = await detailOf(request, id);
  const saved = await request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${detail.revision}"`,
    body: {
      name: 'Tv Restore',
      config: {
        sources: [{ name: 'Remote', url: 'https://tvbox.example.test/index.json' }],
        custom: {
          sites: [
            {
              key: 's1',
              name: 'Site',
              api: 'https://u2:p2@tv.example.test/api?token=t2&x=2',
              apiKey: 'new-current-key',
            },
          ],
        },
      },
    },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  return { id, v1 };
}

async function assertRestoredTvbox(context: B3b, request: Request, id: number, v1: { id: number }) {
  const currentResp = await request('GET', `/api/v1/aggregates/${id}`);
  const currentEtag = etagOf(currentResp);
  const keysBefore = context.db
    .prepare(
      'SELECT id, key_cipher, key_hint FROM aggregate_access_keys WHERE aggregate_id = ? ORDER BY id',
    )
    .all(id);
  const restored = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${v1.id}/actions/restore`,
    { ifMatch: currentEtag, body: {} },
  );
  assert.equal(restored.statusCode, 200, restored.payload);
  const data = json(restored).data;
  const site = data.aggregate.config.custom.sites[0];
  assert.equal(site.api, 'https://u2:p2@tv.example.test/api?token=t2&x=1');
  assert.equal(site.apiKey, 'new-current-key');
  assert.equal(data.aggregate.name, 'Tv Restore');
  assert.equal(data.aggregate.slug, 'tv-restore');
  assert.equal(data.aggregate.enabled, true);
  assert.equal(data.aggregate.expiresAt, '2099-01-01T00:00:00.000Z');
  assert.equal(data.version.source, 'restore');
  assert.equal(data.version.versionNo, 3);
  assert.equal(data.version.restoredFromVersionNo, 1);
  assert.equal(data.version.isCurrent, true);
  assert.equal(data.restoredFromVersionNo, 1);
  assert.equal(etagOf(restored) !== currentEtag, true);
  const keysAfter = context.db
    .prepare(
      'SELECT id, key_cipher, key_hint FROM aggregate_access_keys WHERE aggregate_id = ? ORDER BY id',
    )
    .all(id);
  assert.deepEqual(keysAfter, keysBefore);
  const audits = auditRows(context.db, 'aggregate.version_restore');
  assert.equal(audits.length, 1);
  assert.deepEqual(JSON.parse(audits[0].detail), {
    kind: 'tvbox',
    versionNo: 3,
    restoredFromVersionNo: 1,
  });
  const row = context.db.prepare('SELECT config FROM aggregates WHERE id = ?').get(id) as {
    config: string;
  };
  assert.equal(row.config.includes('u2:p2'), true);
  assert.equal(row.config.includes('••••'), false);
  const v3Row = context.db
    .prepare('SELECT config_json FROM aggregate_versions WHERE aggregate_id = ? AND version_no = 3')
    .get(id) as { config_json: string };
  assert.equal(v3Row.config_json.includes('u2'), false);
  assert.equal(v3Row.config_json.includes('new-current-key'), false);
  assert.equal(v3Row.config_json.includes('••••'), true);
  return { newEtag: etagOf(restored) };
}

test('AC-03 恢复保留当前字段/密钥/凭据，不写回占位符并写审计与新版本', async (t) => {
  const { context, request } = await setupApp(t);
  const { id, v1 } = await createCredentialTvbox(request);
  const rows = context.db
    .prepare(
      'SELECT config_json FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no',
    )
    .all(id) as Array<{ config_json: string }>;
  assert.equal(rows[0].config_json.includes('u1'), false);
  assert.equal(rows[0].config_json.includes('old-secret-key'), false);
  assert.equal(rows[0].config_json.includes('••••'), true);
  const restored = await assertRestoredTvbox(context, request, id, v1);
  const list = await listVersions(request, id);
  assert.equal(list.pagination.total, 3);
  assert.equal(list.meta.currentVersionNo, 3);
  assert.equal(list.data[0].versionNo, 3);
  const versions = list.data as Array<{ id: number; versionNo: number }>;
  const v2 = versions.find((item) => item.versionNo === 2);
  const stale = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${v2?.id}/actions/restore`,
    { ifMatch: '"rev-1"', body: {} },
  );
  assert.equal(stale.statusCode, 412);
  const missingHeader = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${v2?.id}/actions/restore`,
    { body: {} },
  );
  assert.equal(missingHeader.statusCode, 412);
  const noChange = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${v1.id}/actions/restore`,
    { ifMatch: restored.newEtag, body: {} },
  );
  assert.equal(noChange.statusCode, 409);
  assert.equal(errorCode(noChange), 'no_change');
  const missingVersion = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/999999/actions/restore`,
    { ifMatch: restored.newEtag, body: {} },
  );
  assert.equal(missingVersion.statusCode, 404);
  assert.equal((await listVersions(request, id)).pagination.total, 3);
  assert.equal(auditRows(context.db, 'aggregate.version_restore').length, 1);
});

test('AC-03 恢复事务：版本写入失败回滚配置且不报成功', async (t) => {
  const { context, request, id } = await createTwoVersionRules(t);
  const versions = await listVersions(request, id);
  const v1 = versions.data[1];
  const raw = await request('GET', `/api/v1/aggregates/${id}`);
  const etag = etagOf(raw);
  const before = await detailOf(request, id);
  const auditsBefore = auditRows(context.db, 'aggregate.version_restore').length;
  context.db.exec(
    `CREATE TRIGGER r25_fail_restore_version BEFORE INSERT ON aggregate_versions
     BEGIN SELECT RAISE(ABORT, 'injected restore failure'); END`,
  );
  const failed = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${v1.id}/actions/restore`,
    { ifMatch: etag, body: {} },
  );
  assert.equal(failed.statusCode, 500, failed.payload);
  const after = await detailOf(request, id);
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.config, before.config);
  assert.equal((await listVersions(request, id)).pagination.total, 2);
  assert.equal(auditRows(context.db, 'aggregate.version_restore').length, auditsBefore);
  context.db.exec('DROP TRIGGER r25_fail_restore_version');
  const retried = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${v1.id}/actions/restore`,
    { ifMatch: etag, body: {} },
  );
  assert.equal(retried.statusCode, 200, retried.payload);
  assert.equal(json(retried).data.version.versionNo, 3);
  assert.equal(json(retried).data.version.restoredFromVersionNo, 1);
});

async function createAiBudgetAggregate(context: B3b, request: Request) {
  const aiRes = seedAiResource(context.db);
  const created = await request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Ai Budget',
      slug: 'ai-budget-agg',
      kind: 'ai',
      config: {
        mode: 'primary_backup',
        targets: [
          { resourceId: aiRes, model: 'fixture-model', type: 'chat', mapping: 'fixture-model' },
        ],
        budget: { enabled: true, dailyCost: 5 },
      },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.aggregate.id);
  const v1 = (await listVersions(request, id)).data[0];
  const detail = await detailOf(request, id);
  const saved = await request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${detail.revision}"`,
    body: {
      name: 'Ai Budget',
      config: {
        mode: 'regular',
        targets: [
          {
            resourceId: aiRes,
            model: 'fixture-model',
            type: 'chat',
            mapping: 'fixture-model',
            priority: 20,
            weight: 30,
          },
        ],
      },
    },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  assert.equal((await listVersions(request, id)).pagination.total, 2);
  return { id, v1 };
}

test('AC-03 AI 恢复保留当前预算，预算不进入版本快照与哈希', async (t) => {
  const { context, request } = await setupApp(t);
  const { id, v1 } = await createAiBudgetAggregate(context, request);
  const budget = await request('PUT', `/api/v1/aggregates/${id}/ai-budget`, {
    body: { budget: { enabled: true, dailyCost: 9 } },
  });
  assert.equal(budget.statusCode, 200, budget.payload);
  assert.equal((await listVersions(request, id)).pagination.total, 2);
  const raw = await request('GET', `/api/v1/aggregates/${id}`);
  const restored = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${v1.id}/actions/restore`,
    { ifMatch: etagOf(raw), body: {} },
  );
  assert.equal(restored.statusCode, 200, restored.payload);
  const config = json(restored).data.aggregate.config as {
    mode: string;
    targets: Array<{ weight: number }>;
    budget?: { dailyCost: number };
  };
  assert.equal(config.mode, 'primary_backup');
  assert.equal(config.targets[0].weight, 10);
  assert.equal(config.budget?.dailyCost, 9);
  assert.equal(json(restored).data.version.versionNo, 3);
  const snapshot = context.db
    .prepare('SELECT config_json FROM aggregate_versions WHERE aggregate_id = ? AND version_no = 3')
    .get(id) as { config_json: string };
  assert.equal(snapshot.config_json.includes('"budget"'), false);
});

async function createLegacyProfile(context: B3b, request: Request) {
  const ruleId = seedResource(context.db, { kind: 'rules' });
  const created = await request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Legacy Profile',
      slug: 'legacy-profile',
      kind: 'profile',
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
        groups: [
          {
            name: 'Proxy',
            type: 'select',
            members: [{ type: 'builtin', name: 'DIRECT' }],
            testUrl: 'https://test.example/204',
            interval: 300,
          },
        ],
        settings: {},
        final: 'Proxy',
      },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.aggregate.id);
  const legacyConfig = {
    subscriptions: [],
    rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
    groups: [
      {
        name: 'Proxy',
        type: 'select',
        builtin: false,
        members: [{ type: 'builtin', name: 'DIRECT' }],
        testUrl: 'https://legacy-user:legacy-pass@test.example/204?token=legacy-token',
        interval: 300,
      },
    ],
    settings: {},
    final: 'Proxy',
  };
  context.db
    .prepare(
      `INSERT INTO aggregate_versions
        (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, config_json)
       VALUES (?, 2, '2020-01-01T00:00:00.000Z', 'admin', 'manual', 0, 'legacy-json-hash',
               ?, ?)`,
    )
    .run(
      id,
      JSON.stringify({ subscriptions: 0, rules: 0, groups: 1, changed: ['groups'] }),
      JSON.stringify(legacyConfig),
    );
  return id;
}

test('AC-04 旧格式 profile 版本脱敏读取/diff/恢复，不写回占位符', async (t) => {
  const { context, request } = await setupApp(t);
  const id = await createLegacyProfile(context, request);
  const list = await listVersions(request, id);
  assert.equal(list.pagination.total, 2);
  const legacy = list.data.find((item: { versionNo: number }) => item.versionNo === 2);
  assert.notEqual(legacy.contentHash, 'legacy-json-hash');
  assert.equal(legacy.isCurrent, false);
  assert.equal(JSON.stringify(list).includes('legacy-pass'), false);
  const detail = json(await request('GET', `/api/v1/aggregates/${id}/versions/${legacy.id}`)).data;
  assert.equal(detail.contentFormat, 'yaml');
  assert.equal(detail.content.includes('••••'), true);
  assert.equal(detail.content.includes('legacy-user'), false);
  assert.equal(detail.content.includes('legacy-token'), false);
  const diff = json(
    await request(
      'GET',
      `/api/v1/aggregates/${id}/versions/diff?from=${list.data[1].id}&to=${legacy.id}`,
    ),
  ).data;
  assert.equal(JSON.stringify(diff).includes('legacy-token'), false);
  assert.equal(diff.toText.includes('••••'), true);
  const raw = await request('GET', `/api/v1/aggregates/${id}`);
  const restored = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${legacy.id}/actions/restore`,
    { ifMatch: etagOf(raw), body: {} },
  );
  assert.equal(restored.statusCode, 200, restored.payload);
  const restoredText = JSON.stringify(json(restored).data);
  assert.equal(restoredText.includes('legacy-pass'), false);
  assert.equal(restoredText.includes('••••'), false);
  const config = json(restored).data.aggregate.config as {
    groups: Array<{ testUrl: string }>;
  };
  assert.equal(config.groups[0].testUrl, 'https://test.example/204');
  assert.equal(json(restored).data.version.restoredFromVersionNo, 2);
});

const REDACTION_SENTINELS = [
  'SENTINEL_MULTI_URL_TOKEN',
  'SENTINEL_FRAG',
  'SENTINEL_REL_PASS',
  'SENTINEL_REL_KEY',
  'SENTINEL_REL_FRAG',
  'SENTINEL_COOKIE',
  'SENTINEL_PASSWORD',
  'SENTINEL_BEARER',
  'SENTINEL_COOKIE2',
  'SENTINEL_COOKIE3',
  'SENTINEL_ACCESS_KEY',
  'SENTINEL_PRIVATE_KEY',
  'SENTINEL_AUTH_KEY',
  'SENTINEL_SIGNING_KEY',
  'SENTINEL_EMB_COOKIE',
  'SENTINEL_EMB_PASSWORD',
  'SENTINEL_SEMI_COOKIE',
  'SENTINEL_SEMI_PASSWORD',
  'SENTINEL_SQ_COOKIE',
  'SENTINEL_SQ_PASSWORD',
  'SENTINEL_ESC_COOKIE',
  'SENTINEL_TRUNC_TOKEN',
  'SENTINEL_NS_USER',
  'SENTINEL_NS_SIG',
  'SENTINEL_NS_AUTH',
  'SENTINEL_NS_KEY',
  'SENTINEL_NS_CODE',
  'SENTINEL_DIR_USER',
  'SENTINEL_DIR_SIG',
  'SENTINEL_DIR_AUTH',
  'SENTINEL_DIR_KEY',
  'SENTINEL_DIR_CODE',
  'SENTINEL_PIPE_USER',
  'SENTINEL_PIPE_TOKEN',
  'SENTINEL_KEY_USER',
  'SENTINEL_KEY_TOKEN',
  'SENTINEL_KEY_VALUE',
  'SENTINEL_KEY_HDR',
  'SENTINEL_KEY_HDR_VAL',
  'SENTINEL_KEYJSON_KEY',
  'SENTINEL_KEYJSON_CODE',
  'SENTINEL_LEGACY_KEYJSON_KEY',
  'SENTINEL_LEGACY_KEYJSON_CODE',
  'SENTINEL_LEGACY_FRAG',
  'SENTINEL_LEGACY_COOKIE',
  'SENTINEL_LEGACY_PASSWORD',
  'SENTINEL_LEGACY_EMB_COOKIE',
  'SENTINEL_LEGACY_EMB_PASSWORD',
  'SENTINEL_LEGACY_NS_USER',
  'SENTINEL_LEGACY_NS_SIG',
  'SENTINEL_LEGACY_NS_AUTH',
  'SENTINEL_LEGACY_NS_KEY',
  'SENTINEL_LEGACY_NS_CODE',
  'SENTINEL_LEGACY_SQ_COOKIE',
  'SENTINEL_LEGACY_KEY_USER',
  'SENTINEL_LEGACY_KEY_TOKEN',
];

function sha1Hex(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex');
}

function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function assertNoSentinels(text: string, label: string) {
  for (const sentinel of REDACTION_SENTINELS) {
    assert.equal(text.includes(sentinel), false, `${label} 不得包含 ${sentinel}`);
  }
}

function assertNoRedactionMarkers(text: string, label: string) {
  assert.equal(text.includes('⟦••••⟧'), false, `${label} 不得写回内部脱敏标记`);
}

function sentinelSiteConfig(overrides: Record<string, unknown> = {}) {
  return {
    sources: [{ name: 'Remote', url: 'https://tvbox.example.test/index.json' }],
    custom: {
      sites: [
        {
          key: 's1',
          name: 'Site',
          api: 'https://u1:p1@tv.example.test/api?token=old-token&x=1',
          apiKey: 'old-api-key',
          ext: 'https://a.example.test/p?x=1 https://b.example.test/y?token=SENTINEL_MULTI_URL_TOKEN',
          frag: 'https://c.example.test/#token=SENTINEL_FRAG',
          rel: '//rel-user:SENTINEL_REL_PASS@rel.example.test/path?api_key=SENTINEL_REL_KEY#access_token=SENTINEL_REL_FRAG',
          extJson:
            '{"cookie":"SENTINEL_COOKIE","password":"SENTINEL_PASSWORD","note":"literal •••• keep"}',
          headerNote:
            'Authorization: Bearer SENTINEL_BEARER\nCookie: session=SENTINEL_COOKIE2; other=SENTINEL_COOKIE3',
          accessKey: 'SENTINEL_ACCESS_KEY',
          privateKey: 'SENTINEL_PRIVATE_KEY',
          authKey: 'SENTINEL_AUTH_KEY',
          signingKey: 'SENTINEL_SIGNING_KEY',
          embJson: 'prefix {"cookie":"SENTINEL_EMB_COOKIE","password":"SENTINEL_EMB_PASSWORD"}',
          semiJson: '{"cookie":"SENTINEL_SEMI_COOKIE","password":"SENTINEL_SEMI_PASSWORD"};',
          singleJson: "{'cookie':'SENTINEL_SQ_COOKIE','password':'SENTINEL_SQ_PASSWORD'}",
          escapedJson: '{\\"cookie\\":\\"SENTINEL_ESC_COOKIE\\"}',
          truncJson: 'x {"access_token":"SENTINEL_TRUNC_TOKEN',
          multiNoSpace:
            'https://a.example.test/p?x=1,https://u2:SENTINEL_NS_USER@b.example.test/y?signature=SENTINEL_NS_SIG&auth=SENTINEL_NS_AUTH&key=SENTINEL_NS_KEY&code=SENTINEL_NS_CODE',
          multiDirect:
            'https://a.example.test/p?x=1https://u3:SENTINEL_DIR_USER@c.example.test/y?signature=SENTINEL_DIR_SIG&auth=SENTINEL_DIR_AUTH&key=SENTINEL_DIR_KEY&code=SENTINEL_DIR_CODE',
          multiPipe:
            'https://a.example.test/p?x=1|https://v:SENTINEL_PIPE_USER@d.example.test/z?token=SENTINEL_PIPE_TOKEN',
          keyMap: {
            'https://u4:SENTINEL_KEY_USER@keyhost.example.test/?token=SENTINEL_KEY_TOKEN':
              'SENTINEL_KEY_VALUE',
            'Authorization: Bearer SENTINEL_KEY_HDR': 'SENTINEL_KEY_HDR_VAL',
          },
          keyJson: '{"key":"SENTINEL_KEYJSON_KEY","code":"SENTINEL_KEYJSON_CODE"}',
          ...overrides,
        },
      ],
    },
  };
}

function currentSiteConfig() {
  return {
    sources: [{ name: 'Remote', url: 'https://tvbox.example.test/index.json' }],
    custom: {
      sites: [
        {
          key: 's1',
          name: 'Site',
          api: 'https://u2:p2@tv.example.test/api?token=new-token&x=2',
          apiKey: 'new-api-key',
          ext: 'https://a.example.test/p?x=1 https://b.example.test/y?token=new-multi-token',
          frag: 'https://c.example.test/#token=new-frag',
          rel: '//rel-new:new-rel-pass@rel.example.test/path?api_key=new-rel-key#access_token=new-rel-frag',
          extJson: '{"cookie":"new-cookie","password":"new-password","note":"literal •••• keep"}',
          headerNote:
            'Authorization: Bearer new-bearer\nCookie: session=new-cookie2; other=new-cookie3',
          accessKey: 'new-access-key',
          privateKey: 'new-private-key',
          authKey: 'new-auth-key',
          signingKey: 'new-signing-key',
          embJson: 'prefix {"cookie":"new-emb-cookie","password":"new-emb-password"}',
          semiJson: '{"cookie":"new-semi-cookie","password":"new-semi-password"};',
          singleJson: "{'cookie':'new-sq-cookie','password':'new-sq-password'}",
          escapedJson: '{\\"cookie\\":\\"new-esc-cookie\\"}',
          truncJson: 'x {"access_token":"new-trunc-token',
          multiNoSpace:
            'https://a.example.test/p?x=2,https://u2:new-ns-user@b.example.test/y?signature=new-ns-sig&auth=new-ns-auth&key=new-ns-key&code=new-ns-code',
          multiDirect:
            'https://a.example.test/p?x=2https://u3:new-dir-user@c.example.test/y?signature=new-dir-sig&auth=new-dir-auth&key=new-dir-key&code=new-dir-code',
          multiPipe:
            'https://a.example.test/p?x=2|https://v:new-pipe-user@d.example.test/z?token=new-pipe-token',
          keyMap: {
            'https://u4:new-key-user@keyhost.example.test/?token=new-key-token': 'new-key-value',
            'Authorization: Bearer new-key-hdr': 'new-key-hdr-val',
          },
          keyJson: '{"key":"new-keyjson-key","code":"new-keyjson-code"}',
        },
      ],
    },
  };
}

async function createSentinelAggregate(request: Request) {
  const created = await request('POST', '/api/v1/aggregates', {
    body: { name: 'Sentinel TV', slug: 'sentinel-tv', kind: 'tvbox', config: sentinelSiteConfig() },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.aggregate.id);
  const v1 = (await listVersions(request, id)).data[0];
  return { id, v1 };
}

async function saveCurrentSentinel(request: Request, id: number, v1Id: number) {
  const saved = await request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${(await detailOf(request, id)).revision}"`,
    body: { name: 'Sentinel TV', config: currentSiteConfig() },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  const versions = await listVersions(request, id);
  const v2 = versions.data.find((item: { versionNo: number }) => item.versionNo === 2);
  const diff = await request(
    'GET',
    `/api/v1/aggregates/${id}/versions/diff?from=${v1Id}&to=${v2.id}`,
  );
  assert.equal(diff.statusCode, 200, diff.payload);
  return { versions, v2, diff };
}

test('AC-04 哨兵矩阵：详情/列表/diff/hash/DB 无哨兵', async (t) => {
  const { context, request } = await setupApp(t);
  const { id, v1 } = await createSentinelAggregate(request);
  const detail = await request('GET', `/api/v1/aggregates/${id}/versions/${v1.id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  const detailData = json(detail).data as {
    content: string;
    contentHash: string;
    contentBytes: number;
    truncated: boolean;
  };
  assert.equal(detailData.truncated, false);
  assert.equal(detailData.content.includes('••••'), true);
  assert.equal(detailData.content.includes('literal •••• keep'), true);
  assert.equal(detailData.contentHash, sha1Hex(detailData.content));
  assertNoSentinels(detailData.content, '版本详情');
  assertNoRedactionMarkers(detailData.content, '版本详情');
  assertNoSentinels(JSON.stringify(json(detail)), '版本详情响应');
  assertNoRedactionMarkers(JSON.stringify(json(detail)), '版本详情响应');
  assertNoSentinels(JSON.stringify(await listVersions(request, id)), '版本列表');
  const { versions, diff } = await saveCurrentSentinel(request, id, v1.id);
  assert.equal(versions.pagination.total, 2);
  assertNoSentinels(JSON.stringify(json(diff)), '版本 diff 响应');
  assertNoRedactionMarkers(JSON.stringify(json(diff)), '版本 diff 响应');
  assert.equal(json(diff).data.toText.includes('••••'), true);
  const rows = context.db
    .prepare(
      'SELECT config_json, content_hash, summary FROM aggregate_versions WHERE aggregate_id = ?',
    )
    .all(id) as Array<{ config_json: string; content_hash: string; summary: string }>;
  assert.equal(rows.length, 2);
  assertNoSentinels(rows.map((row) => row.config_json).join('\n'), '版本表 config_json');
  assertNoSentinels(rows.map((row) => row.summary).join('\n'), '版本表 summary');
  assert.equal(rows[0].content_hash.length, 40);
});

function assertRestoredSentinelSite(site: Record<string, unknown>) {
  assert.equal(site.api, 'https://u2:p2@tv.example.test/api?token=new-token&x=1');
  assert.equal(site.apiKey, 'new-api-key');
  assert.match(String(site.ext), /new-multi-token/);
  assert.match(String(site.frag), /new-frag/);
  assert.match(String(site.rel), /rel-new:new-rel-pass@rel\.example\.test/);
  assert.match(String(site.rel), /new-rel-key/);
  assert.equal(site.accessKey, 'new-access-key');
  assert.equal(site.privateKey, 'new-private-key');
  assert.equal(site.authKey, 'new-auth-key');
  assert.equal(site.signingKey, 'new-signing-key');
  assert.equal(site.embJson, 'prefix {"cookie":"new-emb-cookie","password":"new-emb-password"}');
  for (const value of [
    'new-semi-cookie',
    'new-sq-cookie',
    'new-esc-cookie',
    'new-trunc-token',
    'new-ns-user',
    'new-ns-sig',
    'new-ns-code',
    'new-dir-user',
    'new-dir-sig',
    'new-pipe-token',
    'new-keyjson-key',
    'new-keyjson-code',
  ]) {
    assert.ok(JSON.stringify(site).includes(value), `缺少恢复值 ${value}`);
  }
  const keyMap = site.keyMap as Record<string, string>;
  assert.equal(
    keyMap['https://u4:new-key-user@keyhost.example.test/?token=new-key-token'],
    'new-key-value',
  );
  assert.equal(keyMap['Authorization: Bearer new-key-hdr'], 'new-key-hdr-val');
  assert.match(String(site.extJson), /"cookie":"new-cookie"/);
  assert.match(String(site.extJson), /literal •••• keep/);
  assert.match(String(site.headerNote), /Authorization: Bearer new-bearer/);
  assert.equal(String(site.headerNote).includes('new-cookie2'), true);
}

test('AC-04 哨兵矩阵：恢复回填当前凭据、审计与备份无哨兵', async (t) => {
  const { context, request } = await setupApp(t);
  const { id, v1 } = await createSentinelAggregate(request);
  await saveCurrentSentinel(request, id, v1.id);
  const current = await detailOf(request, id);
  const restored = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${v1.id}/actions/restore`,
    { ifMatch: `"rev-${current.revision}"`, body: {} },
  );
  assert.equal(restored.statusCode, 200, restored.payload);
  const raw = context.db.prepare('SELECT config FROM aggregates WHERE id = ?').get(id) as {
    config: string;
  };
  assertNoSentinels(raw.config, '恢复后的聚合配置');
  assertNoRedactionMarkers(raw.config, '恢复后的聚合配置');
  const site = (JSON.parse(raw.config) as { custom: { sites: Array<Record<string, unknown>> } })
    .custom.sites[0];
  assertRestoredSentinelSite(site);
  assertNoSentinels(JSON.stringify(restored), '恢复响应');
  assertNoRedactionMarkers(JSON.stringify(restored), '恢复响应');
  const audits = context.db.prepare('SELECT detail FROM audit_logs').all() as Array<{
    detail: string;
  }>;
  assertNoSentinels(audits.map((row) => row.detail).join('\n'), '审计记录');
  assertNoRedactionMarkers(audits.map((row) => row.detail).join('\n'), '审计记录');
  const backupDir = path.join(os.tmpdir(), `subdeck-ver-backup-${process.pid}-${Date.now()}`);
  t.after(() => fs.rmSync(backupDir, { recursive: true, force: true }));
  createBackup({ dataDir: context.dir, backupDir, appVersion: 'test' });
  const backupText = listFilesRecursive(backupDir)
    .map((file) => fs.readFileSync(file).toString('latin1'))
    .join('\n');
  assertNoSentinels(backupText, '备份产物');
});

function legacySentinelConfig(ruleId: number) {
  return {
    subscriptions: [],
    rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
    groups: [
      {
        name: 'Proxy',
        type: 'select',
        builtin: false,
        members: [{ type: 'builtin', name: 'DIRECT' }],
        testUrl: 'https://legacy:pw@test.example/204?token=legacy#token=SENTINEL_LEGACY_FRAG',
        extraJson: '{"cookie":"SENTINEL_LEGACY_COOKIE","password":"SENTINEL_LEGACY_PASSWORD"}',
        embJson:
          'prefix {"cookie":"SENTINEL_LEGACY_EMB_COOKIE","password":"SENTINEL_LEGACY_EMB_PASSWORD"}',
        singleJson: "{'cookie':'SENTINEL_LEGACY_SQ_COOKIE'}",
        multiNoSpace:
          'https://a.example.test/p?x=1,https://u:SENTINEL_LEGACY_NS_USER@b.example.test/y?signature=SENTINEL_LEGACY_NS_SIG&auth=SENTINEL_LEGACY_NS_AUTH&key=SENTINEL_LEGACY_NS_KEY&code=SENTINEL_LEGACY_NS_CODE',
        keyMap: {
          'https://u:SENTINEL_LEGACY_KEY_USER@h.example.test/?token=SENTINEL_LEGACY_KEY_TOKEN': 'x',
        },
        keyJson: '{"key":"SENTINEL_LEGACY_KEYJSON_KEY","code":"SENTINEL_LEGACY_KEYJSON_CODE"}',
        interval: 300,
      },
    ],
    settings: {},
    final: 'Proxy',
  };
}

async function createLegacySentinelProfile(context: B3b, request: Request) {
  const ruleId = seedResource(context.db, { kind: 'rules' });
  const created = await request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Legacy Sentinel Profile',
      slug: 'legacy-sentinel-profile',
      kind: 'profile',
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
        groups: [
          {
            name: 'Proxy',
            type: 'select',
            members: [{ type: 'builtin', name: 'DIRECT' }],
            testUrl: 'https://test.example/204',
          },
        ],
        settings: {},
        final: 'Proxy',
      },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.aggregate.id);
  const legacyConfig = legacySentinelConfig(ruleId);
  context.db
    .prepare(
      `INSERT INTO aggregate_versions
        (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, config_json)
       VALUES (?, 2, '2020-01-01T00:00:00.000Z', 'admin', 'manual', 0, 'legacy-hash',
               ?, ?)`,
    )
    .run(id, JSON.stringify({ changed: ['groups'] }), JSON.stringify(legacyConfig));
  return { id };
}

test('AC-04 旧 profile 版本行脱敏读取/diff/恢复不写回哨兵', async (t) => {
  const { context, request } = await setupApp(t);
  const { id } = await createLegacySentinelProfile(context, request);
  const versions = await listVersions(request, id);
  const legacy = versions.data.find((item: { versionNo: number }) => item.versionNo === 2);
  assert.equal(JSON.stringify(versions).includes('SENTINEL'), false);
  const detail = await request('GET', `/api/v1/aggregates/${id}/versions/${legacy.id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  assertNoSentinels(json(detail).data.content, '旧 profile 行详情');
  assertNoRedactionMarkers(json(detail).data.content, '旧 profile 行详情');
  assert.equal(json(detail).data.content.includes('••••'), true);
  const diff = await request(
    'GET',
    `/api/v1/aggregates/${id}/versions/diff?from=${versions.data[1].id}&to=${legacy.id}`,
  );
  assert.equal(diff.statusCode, 200, diff.payload);
  assertNoSentinels(JSON.stringify(json(diff)), '旧 profile 行 diff');
  assertNoRedactionMarkers(JSON.stringify(json(diff)), '旧 profile 行 diff');
  const raw = await request('GET', `/api/v1/aggregates/${id}`);
  const restored = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${legacy.id}/actions/restore`,
    { ifMatch: etagOf(raw), body: {} },
  );
  assert.equal(restored.statusCode, 200, restored.payload);
  assertNoSentinels(JSON.stringify(json(restored)), '旧 profile 行恢复响应');
  assertNoRedactionMarkers(JSON.stringify(json(restored)), '旧 profile 行恢复响应');
  const config = json(restored).data.aggregate.config as { groups: Array<{ testUrl: string }> };
  assert.equal(config.groups[0].testUrl, 'https://test.example/204');
});

function encodeAllChars(value: string, lower = false): string {
  let out = '';
  for (const byte of Buffer.from(value, 'utf8')) {
    const hex = byte.toString(16).padStart(2, '0');
    out += `%${lower ? hex : hex.toUpperCase()}`;
  }
  return out;
}

function decodeAllPercentText(value: string): string {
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

const C4_SUFFIXES = [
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
  'OK',
  'OT',
  'J1',
  'JU',
  'JK',
  'RP',
  'RC',
  'RS',
  'RQ',
  'RW',
  'AP',
  'AC',
  'AS',
  'AQ',
  'AW',
  'CL',
  'CP',
  'CQ',
];

function c4SentinelList(tag: string): string[] {
  return C4_SUFFIXES.map((suffix) => `${tag}_${suffix}`);
}

function c4FieldValues(tag: string) {
  const url = `https://u:${tag}_E1@b.example.test/?token=${tag}_E2`;
  const doubleUrl = encodeAllChars(`https://u:${tag}_D1@h.example.test/?token=${tag}_D2`);
  return {
    label: `c4-${tag}`,
    protoQuery: `https://a.example.test/x?redirect=//u:${tag}_PQ@b.example.test/y`,
    protoAmp: `https://a.example.test/x?x=1&//u:${tag}_PA@b.example.test`,
    protoPath: `https://a.example.test/x//u:${tag}_PP@b.example.test/y?token=ok`,
    protoFrag: `https://a.example.test/x#//u:${tag}_PF@b.example.test/y?signature=${tag}_PFS`,
    encNested: `https://a.example.test/?redirect=${encodeAllChars(url)}`,
    encDouble: `https://a.example.test/?url=${encodeAllChars(doubleUrl)}`,
    encQuery: `https://a.example.test/?x=1%26token%3D${encodeAllChars(`${tag}_EQ`)}`,
    encLower: `https://a.example.test/?redirect=${encodeAllChars(
      `https://u:${tag}_L1@h.example.test/?token=${tag}_L2`,
      true,
    )}`,
    encText: `prefix ${encodeAllChars(`https://u:${tag}_ET@h.example.test`)} suffix`,
    multiJson: `{\n  "password":\n  "${tag}_MP"\n`,
    keyNewline: `prefix {"access_token"\n: "${tag}_NK"}`,
    truncQuoted: `line1 {"access_token":"${tag}_TQ1\ncookie: "${tag}_TQ2"`,
    truncSingle: `x {'cookie':'${tag}_TS1\npassword: '${tag}_TS2'`,
    singleNested: `{'secret': {'value': '${tag}_SN'}}`,
    singleArray: `{'secret': ['${tag}_SA']}`,
    whitespaceQuote: `password :\n\t"${tag}_WQ"`,
    headerNewline: `Authorization:\n Bearer ${tag}_HN`,
    escapedMulti: `{\\"password\\":\\n\\"${tag}_EM\\"`,
    objKeyEnc: JSON.stringify({
      [encodeAllChars(`https://u:${tag}_OK@h.example.test?token=${tag}_OT`)]: 'val',
    }),
    encJsonVal: JSON.stringify({
      note: `url=${encodeAllChars(`https://u:${tag}_J1@h.example.test`)}`,
    }),
    truncEscUrl: `{"url":"https:\\/\\/u:${tag}_JU@h.example.test"`,
    truncEscKey: `{"pass\\u0077ord":"${tag}_JK"`,
    urlParen: `https://u:${tag}_RP)word@h.example.test/x`,
    urlComma: `https://u:${tag}_RC,word@h.example.test/x`,
    urlSemi: `https://u:${tag}_RS;word@h.example.test/x`,
    urlQuote: `https://u:${tag}_RQ'word@h.example.test/x`,
    urlSpace: `https://u:${tag}_RW word@h.example.test/x`,
    queryParen: `https://h.example.test/?token=${tag}_AP)abc`,
    queryComma: `https://h.example.test/?token=${tag}_AC,abc`,
    querySemi: `https://h.example.test/?token=${tag}_AS;abc`,
    queryQuote: `https://h.example.test/?token=${tag}_AQ'abc`,
    querySpace: `https://h.example.test/?token=${tag}_AW abc`,
    cliLong: `--password ${tag}_CL`,
    cliShort: `-p ${tag}_CP`,
    cliQuoted: `--api-key "${tag}_CQ"`,
  };
}

function c4SiteConfig(tag: string) {
  return {
    sources: [{ name: 'Remote', url: 'https://tvbox.example.test/index.json' }],
    custom: { sites: [{ key: 's1', name: 'C4 Site', ...c4FieldValues(tag) }] },
  };
}

function assertC4TextClean(text: string, label: string, tag: string) {
  const decoded = decodeAllPercentText(text);
  for (const sentinel of c4SentinelList(tag)) {
    const encoded = [encodeAllChars(sentinel), encodeAllChars(sentinel, true)];
    assert.equal(text.includes(sentinel), false, `${label} 不得包含 ${sentinel}`);
    assert.equal(decoded.includes(sentinel), false, `${label} 解码变体不得包含 ${sentinel}`);
    for (const form of encoded) {
      assert.equal(text.includes(form), false, `${label} 不得包含编码形式 ${sentinel}`);
    }
  }
}

function assertC4ResponseClean(value: unknown, label: string, tag: string) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  assertC4TextClean(text, label, tag);
  assert.equal(text.includes('⟦••••⟧'), false, `${label} 不得包含内部脱敏标记`);
}

function assertC4RestoredNewValues(raw: string, oldTag: string, newTag: string) {
  const decoded = decodeAllPercentText(raw);
  assertC4TextClean(raw, 'C4 恢复后配置', oldTag);
  for (const sentinel of c4SentinelList(newTag)) {
    assert.equal(decoded.includes(sentinel), true, `恢复后应回填当前值 ${sentinel}`);
  }
}

function assertC4StorageAndBackup(context: B3b, id: number, oldTag: string, t: TestContext) {
  const rows = context.db
    .prepare(
      'SELECT config_json, content_hash, summary FROM aggregate_versions WHERE aggregate_id = ?',
    )
    .all(id) as Array<{ config_json: string; content_hash: string; summary: string }>;
  assert.equal(rows.length, 2);
  assertC4TextClean(
    rows.map((row) => `${row.config_json}\n${row.content_hash}\n${row.summary}`).join('\n'),
    'C4 版本表',
    oldTag,
  );
  const backupDir = path.join(os.tmpdir(), `subdeck-c4-backup-${process.pid}-${Date.now()}`);
  t.after(() => fs.rmSync(backupDir, { recursive: true, force: true }));
  createBackup({ dataDir: context.dir, backupDir, appVersion: 'test' });
  const backupText = listFilesRecursive(backupDir)
    .map((file) => fs.readFileSync(file).toString('latin1'))
    .join('\n');
  assertC4TextClean(backupText, 'C4 备份产物', oldTag);
}

test('AC-04 C4 哨兵矩阵：普通聚合嵌套/编码/多行脱敏与恢复', async (t) => {
  const { context, request } = await setupApp(t);
  const oldTag = 'RC4';
  const newTag = 'NC4';
  const created = await request('POST', '/api/v1/aggregates', {
    body: { name: 'C4 TV', slug: 'c4-tv', kind: 'tvbox', config: c4SiteConfig(oldTag) },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.aggregate.id);
  const v1 = (await listVersions(request, id)).data[0];
  const detail = await request('GET', `/api/v1/aggregates/${id}/versions/${v1.id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  assertC4ResponseClean(json(detail), 'C4 详情', oldTag);
  assert.equal(json(detail).data.contentHash, sha1Hex(json(detail).data.content));
  assertC4ResponseClean(await listVersions(request, id), 'C4 列表', oldTag);
  const saved = await request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${(await detailOf(request, id)).revision}"`,
    body: { name: 'C4 TV', config: c4SiteConfig(newTag) },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  const versions = await listVersions(request, id);
  assert.equal(versions.pagination.total, 2);
  const v2 = versions.data.find((item: { versionNo: number }) => item.versionNo === 2);
  const diff = await request(
    'GET',
    `/api/v1/aggregates/${id}/versions/diff?from=${v1.id}&to=${v2.id}`,
  );
  assert.equal(diff.statusCode, 200, diff.payload);
  assertC4ResponseClean(json(diff), 'C4 diff', oldTag);
  assertC4StorageAndBackup(context, id, oldTag, t);
  const restored = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${v1.id}/actions/restore`,
    { ifMatch: `"rev-${(await detailOf(request, id)).revision}"`, body: {} },
  );
  assert.equal(restored.statusCode, 200, restored.payload);
  assertC4ResponseClean(json(restored), 'C4 恢复响应', oldTag);
  const raw = context.db.prepare('SELECT config FROM aggregates WHERE id = ?').get(id) as {
    config: string;
  };
  assertC4ResponseClean(raw.config, 'C4 恢复后现网配置', oldTag);
  assertC4RestoredNewValues(raw.config, oldTag, newTag);
});

function legacyC4RowConfig(ruleId: number, tag: string) {
  return {
    subscriptions: [],
    rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
    groups: [
      {
        name: 'Proxy',
        type: 'select',
        builtin: false,
        members: [{ type: 'builtin', name: 'DIRECT' }],
        testUrl: `https://a.example.test/x?redirect=//u:${tag}_PQ@b.example.test/y`,
        c4: c4FieldValues(tag),
        interval: 300,
      },
    ],
    settings: {},
    final: 'Proxy',
  };
}

async function createLegacyC4Profile(context: B3b, request: Request, oldTag: string) {
  const ruleId = seedResource(context.db, { kind: 'rules' });
  const created = await request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Legacy C4 Profile',
      slug: 'legacy-c4-profile',
      kind: 'profile',
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
        groups: [
          {
            name: 'Proxy',
            type: 'select',
            members: [{ type: 'builtin', name: 'DIRECT' }],
            testUrl: 'https://a.example.test/x?redirect=//u:NC4_OLD_PQ@b.example.test/y',
          },
        ],
        settings: {},
        final: 'Proxy',
      },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.aggregate.id);
  context.db
    .prepare(
      `INSERT INTO aggregate_versions
        (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, config_json)
       VALUES (?, 2, '2020-01-01T00:00:00.000Z', 'admin', 'manual', 0, 'legacy-c4-hash',
               ?, ?)`,
    )
    .run(
      id,
      JSON.stringify({ changed: ['groups'] }),
      JSON.stringify(legacyC4RowConfig(ruleId, oldTag)),
    );
  return { id };
}

test('AC-04 C4 旧 profile 版本行：读取/diff/恢复不泄漏嵌套编码/多行明文', async (t) => {
  const { context, request } = await setupApp(t);
  const oldTag = 'LC4';
  const { id } = await createLegacyC4Profile(context, request, oldTag);
  const versions = await listVersions(request, id);
  const legacy = versions.data.find((item: { versionNo: number }) => item.versionNo === 2);
  assertC4ResponseClean(versions, '旧 profile C4 列表', oldTag);
  const detail = await request('GET', `/api/v1/aggregates/${id}/versions/${legacy.id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  assertC4ResponseClean(json(detail).data.content, '旧 profile C4 详情', oldTag);
  const diff = await request(
    'GET',
    `/api/v1/aggregates/${id}/versions/diff?from=${versions.data[1].id}&to=${legacy.id}`,
  );
  assert.equal(diff.statusCode, 200, diff.payload);
  assertC4ResponseClean(json(diff), '旧 profile C4 diff', oldTag);
  const raw = await request('GET', `/api/v1/aggregates/${id}`);
  const restored = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${legacy.id}/actions/restore`,
    { ifMatch: etagOf(raw), body: {} },
  );
  assert.equal(restored.statusCode, 200, restored.payload);
  assertC4ResponseClean(json(restored), '旧 profile C4 恢复响应', oldTag);
  const config = json(restored).data.aggregate.config as {
    groups: Array<{ testUrl: string }>;
  };
  assert.equal(
    config.groups[0].testUrl,
    'https://a.example.test/x?redirect=//u:NC4_OLD_PQ@b.example.test/y',
  );
});

function literalBulletConfig(name: string, note: string, api: string) {
  return {
    sources: [{ name: 'Remote', url: 'https://tvbox.example.test/index.json' }],
    custom: { sites: [{ key: 's1', name, note, api }] },
  };
}

test('AC-03/AC-04 字面文本 •••• 原样保留，仅真实脱敏占位参与回填', async (t) => {
  const { request } = await setupApp(t);
  const created = await request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Literal Bullet TV',
      slug: 'literal-bullet-tv',
      kind: 'tvbox',
      config: literalBulletConfig(
        'literal •••• member',
        'literal •••• bullet',
        'https://old:old@tv.example.test/api?token=old-token',
      ),
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.aggregate.id);
  const v1 = (await listVersions(request, id)).data[0];
  const detail = await request('GET', `/api/v1/aggregates/${id}/versions/${v1.id}`);
  assert.equal(json(detail).data.content.includes('literal •••• bullet'), true);
  assert.equal(json(detail).data.content.includes('literal •••• member'), true);
  const saved = await request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${(await detailOf(request, id)).revision}"`,
    body: {
      name: 'Literal Bullet TV',
      config: literalBulletConfig(
        'changed member',
        'changed note',
        'https://now:now@tv.example.test/api?token=now-token',
      ),
    },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  const current = await detailOf(request, id);
  const restored = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${v1.id}/actions/restore`,
    { ifMatch: `"rev-${current.revision}"`, body: {} },
  );
  assert.equal(restored.statusCode, 200, restored.payload);
  const site = json(restored).data.aggregate.config.custom.sites[0];
  assert.equal(site.note, 'literal •••• bullet');
  assert.equal(site.name, 'literal •••• member');
  assert.equal(site.api, 'https://now:now@tv.example.test/api?token=now-token');
  assert.equal(JSON.stringify(json(restored)).includes('⟦••••⟧'), false);
});

function tvboxSitesConfig(sites: unknown[]) {
  return {
    sources: [{ name: 'Remote', url: 'https://tvbox.example.test/index.json' }],
    custom: { sites },
  };
}

async function createTvAggregate(request: Request, name: string, slug: string, sites: unknown[]) {
  const created = await request('POST', '/api/v1/aggregates', {
    body: { name, slug, kind: 'tvbox', config: tvboxSitesConfig(sites) },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.aggregate.id);
  const v1 = (await listVersions(request, id)).data[0];
  return { id, v1 };
}

async function updateTvConfig(request: Request, id: number, name: string, sites: unknown[]) {
  const saved = await request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${(await detailOf(request, id)).revision}"`,
    body: { name, config: tvboxSitesConfig(sites) },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
}

async function restoreOldestVersion(request: Request, id: number, versionId: number) {
  const current = await detailOf(request, id);
  const restored = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${versionId}/actions/restore`,
    { ifMatch: `"rev-${current.revision}"`, body: {} },
  );
  assert.equal(restored.statusCode, 200, restored.payload);
  return json(restored).data.aggregate.config.custom.sites as Array<{
    key: string;
    name: string;
    api: string;
  }>;
}

const REORDER_BASE_SITES = [
  { key: 'a', name: 'A', api: 'https://user-a:pass-a@a.example.test/api?token=token-a' },
  { key: 'b', name: 'B', api: 'https://user-b:pass-b@b.example.test/api?token=token-b' },
];

test('AC-03 恢复按稳定身份匹配数组：重排不串凭据', async (t) => {
  const { request } = await setupApp(t);
  const { id, v1 } = await createTvAggregate(
    request,
    'Reorder TV',
    'reorder-tv',
    REORDER_BASE_SITES,
  );
  await updateTvConfig(request, id, 'Reorder TV', [
    { key: 'b', name: 'B2', api: 'https://user-b2:pass-b2@b.example.test/api?token=token-b2' },
    { key: 'a', name: 'A2', api: 'https://user-a2:pass-a2@a.example.test/api?token=token-a2' },
  ]);
  const sites = await restoreOldestVersion(request, id, v1.id);
  assert.deepEqual(
    sites.map((site) => [site.key, site.name]),
    [
      ['a', 'A'],
      ['b', 'B'],
    ],
  );
  assert.equal(sites[0].api, 'https://user-a2:pass-a2@a.example.test/api?token=token-a2');
  assert.equal(sites[1].api, 'https://user-b2:pass-b2@b.example.test/api?token=token-b2');
});

test('AC-03 恢复跨 host 不回填当前凭据且写回旧 host', async (t) => {
  const { request } = await setupApp(t);
  const { id, v1 } = await createTvAggregate(
    request,
    'Cross Host TV',
    'cross-host-tv',
    REORDER_BASE_SITES,
  );
  await updateTvConfig(request, id, 'Cross Host TV', [
    { key: 'a', name: 'A', api: 'https://other:other-pass@c.example.test/api?token=token-c' },
    { key: 'b', name: 'B', api: 'https://user-b2:pass-b2@b.example.test/api?token=token-b2' },
  ]);
  const siteA = (await restoreOldestVersion(request, id, v1.id))[0];
  assert.equal(siteA.api.includes('other'), false);
  assert.equal(siteA.api.includes('token-c'), false);
  assert.match(String(siteA.api), /^https:\/\/a\.example\.test\/api(?:\?.*)?$/);
});

async function createHugeTvAggregate(request: Request) {
  const huge = 'x'.repeat(1_100_000);
  const created = await request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Huge TV',
      slug: 'huge-tv',
      kind: 'tvbox',
      config: literalBulletConfig('Huge', huge, 'https://tvbox.example.test/none'),
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  assert.ok(
    json(created).data.warnings.some((item: string) => item.includes('1 MB')),
    JSON.stringify(json(created).data.warnings),
  );
  const id = Number(json(created).data.aggregate.id);
  const list = await listVersions(request, id);
  return { id, v1: list.data[0], list };
}

test('AC-02/AC-03 版本快照超过 1 MB 不落超大快照且不可恢复', async (t) => {
  const { context, request } = await setupApp(t);
  const { id, v1, list } = await createHugeTvAggregate(request);
  assert.equal(list.pagination.total, 1);
  assert.equal(v1.contentBytes > 1_048_576, true);
  assert.equal(v1.contentHash.length, 40);
  assert.equal(v1.summary.contentOmitted, true);
  const row = context.db
    .prepare(
      'SELECT config_json, content_bytes, content_hash FROM aggregate_versions WHERE aggregate_id = ?',
    )
    .get(id) as { config_json: string; content_bytes: number; content_hash: string };
  assert.equal(row.config_json.length < 4096, true);
  assert.equal(row.content_bytes > 1_048_576, true);
  assert.equal(row.content_hash, v1.contentHash);
  const detail = await request('GET', `/api/v1/aggregates/${id}/versions/${v1.id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  assert.equal(json(detail).data.content, '');
  assert.equal(json(detail).data.truncated, true);
  assert.match(json(detail).data.note, /1 MB/);
});

test('AC-01/AC-03 超过 1 MB 省略快照同内容重复保存不新增版本', async (t) => {
  const { context, request } = await setupApp(t);
  const { id, v1 } = await createHugeTvAggregate(request);
  const huge = 'x'.repeat(1_100_000);
  const before = await detailOf(request, id);
  const saved = await request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${before.revision}"`,
    body: {
      name: 'Huge TV',
      config: literalBulletConfig('Huge', huge, 'https://tvbox.example.test/none'),
    },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  const afterSame = await listVersions(request, id);
  assert.equal(afterSame.pagination.total, 1);
  assert.equal(afterSame.data[0].versionNo, 1);
  assert.equal(afterSame.data[0].contentHash, v1.contentHash);
  assert.equal(afterSame.data[0].summary.contentOmitted, true);
  assert.equal(
    json(saved).data.warnings.some((item: string) => item.includes('1 MB')),
    false,
  );
  const count = context.db
    .prepare('SELECT COUNT(*) AS n FROM aggregate_versions WHERE aggregate_id = ?')
    .get(id) as { n: number };
  assert.equal(count.n, 1);
  const changed = await request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${(await detailOf(request, id)).revision}"`,
    body: {
      name: 'Huge TV',
      config: literalBulletConfig('Huge2', huge, 'https://tvbox.example.test/none'),
    },
  });
  assert.equal(changed.statusCode, 200, changed.payload);
  assert.equal((await listVersions(request, id)).pagination.total, 2);
});

test('AC-02/AC-03 超过 1 MB 的省略版本 diff 有说明且恢复 422 不写入', async (t) => {
  const { context, request } = await setupApp(t);
  const { id, v1 } = await createHugeTvAggregate(request);
  await updateTvConfig(request, id, 'Huge TV', [{ key: 's1', name: 'Small', note: 'small' }]);
  const diff = await request('GET', `/api/v1/aggregates/${id}/versions/diff`);
  assert.equal(diff.statusCode, 200, diff.payload);
  assert.equal(json(diff).data.truncated, true);
  assert.match(json(diff).data.note, /1 MB/);
  assert.equal(json(diff).data.summary.contentOmitted, true);
  const beforeRestore = await detailOf(request, id);
  const auditsBefore = auditRows(context.db, 'aggregate.version_restore').length;
  const restoreHuge = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${v1.id}/actions/restore`,
    { ifMatch: `"rev-${beforeRestore.revision}"`, body: {} },
  );
  assert.equal(restoreHuge.statusCode, 422, restoreHuge.payload);
  assert.equal(errorCode(restoreHuge), 'version_omitted');
  assert.equal((await detailOf(request, id)).revision, beforeRestore.revision);
  assert.equal((await listVersions(request, id)).pagination.total, 2);
  assert.equal(auditRows(context.db, 'aggregate.version_restore').length, auditsBefore);
});

test('AC-03 版本恢复 If-Match 变体：缺失/*/弱 ETag/多值/非法一律 412 且不写入', async (t) => {
  const { context, request, id } = await createTwoVersionRules(t);
  const versions = await listVersions(request, id);
  const v1 = versions.data[1];
  const before = await detailOf(request, id);
  const auditsBefore = auditRows(context.db, 'aggregate.version_restore').length;
  for (const header of [
    undefined,
    '*',
    'W/"rev-1"',
    `"rev-${before.revision}", "rev-${before.revision + 1}"`,
    'rev-1',
    '"bad value"',
  ]) {
    const response = await request(
      'POST',
      `/api/v1/aggregates/${id}/versions/${v1.id}/actions/restore`,
      { ...(header === undefined ? {} : { headers: { 'if-match': header } }), body: {} },
    );
    assert.equal(response.statusCode, 412, `${String(header)} -> ${response.payload}`);
  }
  assert.equal((await detailOf(request, id)).revision, before.revision);
  assert.equal((await listVersions(request, id)).pagination.total, 2);
  assert.equal(auditRows(context.db, 'aggregate.version_restore').length, auditsBefore);
  const ok = await request('POST', `/api/v1/aggregates/${id}/versions/${v1.id}/actions/restore`, {
    ifMatch: `"rev-${before.revision}"`,
    body: {},
  });
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.equal(json(ok).data.aggregate.config.ruleType, 'proxy');
  assert.equal(json(ok).data.version.restoredFromVersionNo, 1);
});

test('AC-04 隐藏聚合版本接口沿用管理端按 id 行为可读', async (t) => {
  const { context, request } = await setupApp(t);
  const ruleId = seedResource(context.db, { kind: 'rules' });
  const created = await request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Hidden Rules',
      slug: 'hidden-rules',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [ruleId],
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.aggregate.id);
  context.db.prepare('UPDATE aggregates SET hidden = 1 WHERE id = ?').run(id);
  const list = await listVersions(request, id);
  assert.equal(list.pagination.total, 1);
  const detail = await request('GET', `/api/v1/aggregates/${id}/versions/${list.data[0].id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  const aggregate = await request('GET', `/api/v1/aggregates/${id}`);
  assert.equal(aggregate.statusCode, 200, aggregate.payload);
});

const HARDENING_SAMPLES = [
  '{"url":"https:\\/\\/u:SENTINEL@h.example.test"',
  '{"pass\\u0077ord":"SENTINEL"',
  'https://u:pa)SENTINEL@h.example.test/x',
  'https://h.example.test/?token=SENTINEL)abc',
  'https://h.example.test/?token=SENTINEL,abc',
  'https://h.example.test/?token=SENTINEL;abc',
  "https://h.example.test/?token=SENTINEL'abc",
  'https://h.example.test/?token=SENTINEL abc',
  'https://user SENTINEL@h.example.test/x',
  'https://u:pa ss@h.example.test/x',
  '--password SENTINEL',
  '-p SENTINEL',
  '--api-key "SENTINEL"',
];

test('AC-04 脱敏加固：JSON 转义/URL 分隔符/CLI 参数脱敏与失败关闭', () => {
  for (const raw of HARDENING_SAMPLES) {
    const report = { fallbackCount: 0 };
    const output = String(sanitizeVersionValue(raw, report));
    assert.equal(output.includes('SENTINEL'), false, `${raw} -> ${output}`);
    assert.equal(hasSensitiveResidue(output), false, `${raw} residue`);
    assert.equal(output.includes(REDACTION_MARKER) || report.fallbackCount === 0, true, raw);
  }
  const report = { fallbackCount: 0 };
  const escapedUrl = String(sanitizeVersionValue('{"url":"https:\\/\\/u:SENTINEL@h.test"', report));
  assert.equal(escapedUrl, REDACTION_MARKER);
  assert.equal(report.fallbackCount, 1);
  assert.equal(
    String(sanitizeVersionValue('--password SENTINEL')),
    `--password ${REDACTION_MARKER}`,
  );
  assert.equal(
    String(sanitizeVersionValue('https://u:pa)ss@h.test/x?token=a,b')),
    `https://${REDACTION_MARKER}@h.test/x?token=${REDACTION_MARKER}`,
  );
  assert.equal(
    sanitizeVersionValue('https://example.com/path and more'),
    'https://example.com/path and more',
  );
  assert.equal(
    sanitizeVersionValue('https://example.com:8080 and email me@h.example.test'),
    'https://example.com:8080 and email me@h.example.test',
  );
  assert.equal(sanitizeVersionValue('literal •••• keep'), 'literal •••• keep');
  let deepEncoded = '{"url":"https:\\/\\/u:SENTINEL@h.example.test"';
  for (let round = 0; round < 4; round += 1) deepEncoded = encodeURIComponent(deepEncoded);
  const deepReport = { fallbackCount: 0 };
  assert.equal(String(sanitizeVersionValue(deepEncoded, deepReport)), REDACTION_MARKER);
  assert.equal(deepReport.fallbackCount, 1);
});

test('AC-04 脱敏加固：恢复回填 CLI/含分隔符 URL 当前值', () => {
  assert.equal(
    mergeRedactedText(`--password ${REDACTION_MARKER}`, '--password NEW'),
    '--password NEW',
  );
  assert.equal(mergeRedactedText(`-p ${REDACTION_MARKER}`, '-p NEW'), '-p NEW');
  assert.equal(
    mergeRedactedText(
      `https://${REDACTION_MARKER}@h.test/?token=${REDACTION_MARKER}`,
      'https://u:NEW)w@h.test/?token=N2,3',
    ),
    'https://u:NEW)w@h.test/?token=N2,3',
  );
  assert.equal(mergeRedactedText('literal •••• keep', 'current'), 'literal •••• keep');
  assert.equal(mergeRedactedValue(REDACTION_MARKER, 'current-value').value, 'current-value');
});

test('AC-04 脱敏加固：合并嵌入 JSON 尝试/递归上限有界且不写回标记', () => {
  const started = Date.now();
  const aborted = mergeRedactedText(`${'{'.repeat(2000)}${REDACTION_MARKER}`, 'CURRENT');
  assert.equal(aborted, 'CURRENT');
  assert.equal(aborted.includes(REDACTION_MARKER), false);
  assert.ok(Date.now() - started < 10_000, 'mergeEmbeddedJson 尝试上限应防 DoS');
  let snapshot: unknown = REDACTION_MARKER;
  let current: unknown = 'leaf-current';
  for (let index = 0; index < 80; index += 1) {
    snapshot = { next: snapshot };
    current = { next: current };
  }
  const merged = mergeRedactedValue(snapshot, current);
  assert.equal(merged.keep, true);
  const text = JSON.stringify(merged.value);
  assert.equal(text.includes(REDACTION_MARKER), false, text);
});
