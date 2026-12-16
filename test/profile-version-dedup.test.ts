// R11：整包配置同内容保存不新增版本；恢复/CAS/保留与写失败告警回归。
// 全部使用临时 DATA_DIR 与本地注入；不访问真实外网。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { seedResource } from './helpers/b3b-seed.ts';

type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = { body?: unknown; headers?: Record<string, string>; ifMatch?: string };
type InjectOptions = {
  method: string;
  url: string;
  payload?: unknown;
  headers?: Record<string, string>;
};
type Context = Omit<Awaited<ReturnType<typeof createB3bApp>>, 'request' | 'app'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
  app: Awaited<ReturnType<typeof createB3bApp>>['app'] & {
    inject: (options: InjectOptions) => Promise<HttpResult>;
  };
};
type VersionRow = {
  id: number;
  version_no: number;
  source: string;
  content_hash: string;
  restored_from_version_no: number | null;
};
type VersionItem = {
  id: number;
  versionNo: number;
  isCurrent: boolean;
  source: string;
  contentHash: string;
  restoredFromVersionNo: number | null;
};
type VersionList = {
  data: VersionItem[];
  pagination: { total: number };
  meta: {
    currentVersionId: number | null;
    currentVersionNo: number | null;
    retention: { count: number; days: number };
  };
};

function profileConfig(ruleId: number, interval = 86400) {
  return {
    subscriptions: [],
    rules: [{ type: 'resource', id: ruleId, interval }],
    groups: [{ name: 'Proxy', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
    settings: {},
    final: 'Proxy',
  };
}

async function createApp(t: TestContext): Promise<Context> {
  const context = await createB3bApp();
  t.after(() => closeB3b(context));
  return context as unknown as Context;
}

async function createProfile(context: Context) {
  const ruleId = seedResource(context.db, { kind: 'rules' });
  const response = await context.request('POST', '/api/v1/aggregates', {
    body: {
      name: '版本去重',
      slug: 'version-dedup',
      kind: 'profile',
      config: profileConfig(ruleId),
    },
  });
  assert.equal(response.statusCode, 201, response.payload);
  const aggregate = json(response).data.aggregate;
  return { id: Number(aggregate.id), ruleId };
}

async function saveProfile(context: Context, id: number, config: unknown) {
  const current = await context.request('GET', `/api/v1/aggregates/${id}`);
  assert.equal(current.statusCode, 200, current.payload);
  const revision = json(current).data.revision as number;
  return context.request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${revision}"`,
    body: { name: '版本去重', config },
  });
}

async function restoreVersion(
  context: Context,
  id: number,
  versionId: number,
  staleRevision?: number,
) {
  let revision = staleRevision;
  if (revision === undefined) {
    const current = await context.request('GET', `/api/v1/aggregates/${id}`);
    revision = json(current).data.revision as number;
  }
  return context.request(
    'POST',
    `/api/v1/aggregates/${id}/profile/versions/${versionId}/actions/restore`,
    { ifMatch: `"rev-${revision}"`, body: {} },
  );
}

async function versionsOf(context: Context, id: number): Promise<VersionList> {
  const response = await context.request('GET', `/api/v1/aggregates/${id}/profile/versions`);
  assert.equal(response.statusCode, 200, response.payload);
  return json(response) as VersionList;
}

function versionRows(context: Context, id: number): VersionRow[] {
  return context.db
    .prepare(
      `SELECT id, version_no, source, content_hash, restored_from_version_no
         FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no ASC`,
    )
    .all(id) as unknown as VersionRow[];
}

function setRetention(context: Context, count: number, days: number) {
  const statement = context.db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );
  statement.run('version_retention_count', String(count));
  statement.run('version_retention_days', String(days));
}

test('R11-01 首次创建生成 v1；同内容保存返回原形状且不新增版本/不清理', async (t) => {
  const context = await createApp(t);
  const { id, ruleId } = await createProfile(context);
  const first = await versionsOf(context, id);
  assert.equal(first.pagination.total, 1);
  assert.equal(first.meta.currentVersionNo, 1);
  assert.equal(first.data[0].versionNo, 1);
  const rowsBefore = versionRows(context, id);
  const saved = await saveProfile(context, id, profileConfig(ruleId));
  assert.equal(saved.statusCode, 200, saved.payload);
  const body = json(saved);
  assert.deepEqual(Object.keys(body.data).sort(), ['aggregate', 'warnings']);
  assert.equal(Array.isArray(body.data.warnings), true);
  assert.equal(body.data.warnings.includes('本次保存未生成版本'), false);
  assert.equal(body.data.aggregate.config.rules[0].interval, 86400);
  const after = await versionsOf(context, id);
  assert.equal(after.pagination.total, 1);
  assert.equal(after.meta.currentVersionNo, 1);
  assert.equal(after.meta.currentVersionId, first.meta.currentVersionId);
  assert.equal(after.data.length, 1);
  assert.equal(after.data[0].isCurrent, true);
  assert.deepEqual(versionRows(context, id), rowsBefore);
});

test('R11-02 实际变更新增下一版本并带摘要；再次同内容不新增', async (t) => {
  const context = await createApp(t);
  const { id, ruleId } = await createProfile(context);
  const changed = await saveProfile(context, id, profileConfig(ruleId, 7200));
  assert.equal(changed.statusCode, 200, changed.payload);
  const list = await versionsOf(context, id);
  assert.equal(list.pagination.total, 2);
  assert.equal(list.meta.currentVersionNo, 2);
  assert.equal(list.data[0].versionNo, 2);
  assert.equal(list.data[0].isCurrent, true);
  assert.equal(list.data[1].isCurrent, false);
  const rows = versionRows(context, id);
  assert.equal(rows.length, 2);
  assert.notEqual(rows[1].content_hash, rows[0].content_hash);
  const savedSame = await saveProfile(context, id, profileConfig(ruleId, 7200));
  assert.equal(savedSame.statusCode, 200, savedSame.payload);
  assert.equal((await versionsOf(context, id)).pagination.total, 2);
  assert.deepEqual(versionRows(context, id), rows);
  const changedAgain = await saveProfile(context, id, profileConfig(ruleId, 14400));
  assert.equal(changedAgain.statusCode, 200, changedAgain.payload);
  const finalList = await versionsOf(context, id);
  assert.equal(finalList.pagination.total, 3);
  assert.equal(finalList.meta.currentVersionNo, 3);
  assert.equal(finalList.data[0].isCurrent, true);
});

test('R11-03 恢复不同内容生成 restore 新版本，重复恢复同内容 409 no_change', async (t) => {
  const context = await createApp(t);
  const { id, ruleId } = await createProfile(context);
  const v1 = (await versionsOf(context, id)).data[0];
  assert.equal((await saveProfile(context, id, profileConfig(ruleId, 7200))).statusCode, 200);
  const v2 = (await versionsOf(context, id)).data.find((item) => item.versionNo === 2);
  assert.ok(v2);
  const restored = await restoreVersion(context, id, v1.id);
  assert.equal(restored.statusCode, 200, restored.payload);
  const restoreData = json(restored).data;
  assert.equal(restoreData.version.source, 'restore');
  assert.equal(restoreData.version.versionNo, 3);
  assert.equal(restoreData.version.restoredFromVersionNo, 1);
  assert.equal(restoreData.version.isCurrent, true);
  assert.equal(restoreData.restoredFromVersionNo, 1);
  assert.equal(restoreData.aggregate.config.rules[0].interval, 86400);
  const same = await restoreVersion(context, id, v1.id);
  assert.equal(same.statusCode, 409, same.payload);
  assert.equal(json(same).error.code, 'no_change');
  const v2Again = await restoreVersion(context, id, v2.id);
  assert.equal(v2Again.statusCode, 200, v2Again.payload);
  assert.equal(json(v2Again).data.version.source, 'restore');
  assert.equal(json(v2Again).data.version.versionNo, 4);
  assert.equal(json(v2Again).data.restoredFromVersionNo, 2);
  const rows = versionRows(context, id);
  assert.equal(rows.length, 4);
  assert.deepEqual(
    rows.map((row) => row.source),
    ['manual', 'manual', 'restore', 'restore'],
  );
});

test('R11-03b CAS 过期 revision 返回 412 且不产生版本', async (t) => {
  const context = await createApp(t);
  const { id, ruleId } = await createProfile(context);
  const v1 = (await versionsOf(context, id)).data[0];
  const detail = await context.request('GET', `/api/v1/aggregates/${id}`);
  const staleRevision = json(detail).data.revision as number;
  assert.equal((await saveProfile(context, id, profileConfig(ruleId, 7200))).statusCode, 200);
  const rowsBefore = versionRows(context, id);
  const staleRestore = await restoreVersion(context, id, v1.id, staleRevision);
  assert.equal(staleRestore.statusCode, 412, staleRestore.payload);
  const staleSave = await context.request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${staleRevision}"`,
    body: { name: '版本去重', config: profileConfig(ruleId, 14400) },
  });
  assert.equal(staleSave.statusCode, 412, staleSave.payload);
  assert.deepEqual(versionRows(context, id), rowsBefore);
  const current = await context.request('GET', `/api/v1/aggregates/${id}`);
  assert.equal(json(current).data.config.rules[0].interval, 7200);
});

test('R11-04 保留策略：同内容保存不触发清理，实际变更清理且保留最新 1 个', async (t) => {
  const context = await createApp(t);
  const { id, ruleId } = await createProfile(context);
  assert.equal((await saveProfile(context, id, profileConfig(ruleId, 7200))).statusCode, 200);
  assert.equal(versionRows(context, id).length, 2);
  setRetention(context, 1, 180);
  const unchanged = await saveProfile(context, id, profileConfig(ruleId, 7200));
  assert.equal(unchanged.statusCode, 200, unchanged.payload);
  assert.equal(versionRows(context, id).length, 2, '未变化保存不得触发清理');
  const changed = await saveProfile(context, id, profileConfig(ruleId, 14400));
  assert.equal(changed.statusCode, 200, changed.payload);
  const rows = versionRows(context, id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].version_no, 3);
  context.db
    .prepare('UPDATE aggregate_versions SET created_at = ? WHERE id = ?')
    .run('2020-01-01T00:00:00.000Z', rows[0].id);
  setRetention(context, 50, 1);
  const changedAgain = await saveProfile(context, id, profileConfig(ruleId, 21600));
  assert.equal(changedAgain.statusCode, 200, changedAgain.payload);
  const afterDays = versionRows(context, id);
  assert.equal(afterDays.length, 1, '超过保留天数的旧版本被清理');
  assert.equal(afterDays[0].version_no, 4);
});

test('R11-05 版本写入失败仅告警不阻断保存，失败不产生半条记录', async (t) => {
  const context = await createApp(t);
  const { id, ruleId } = await createProfile(context);
  context.db.exec(
    `CREATE TRIGGER r11_fail_version_insert BEFORE INSERT ON aggregate_versions
     BEGIN SELECT RAISE(ABORT, 'injected version failure'); END`,
  );
  const saved = await saveProfile(context, id, profileConfig(ruleId, 7200));
  assert.equal(saved.statusCode, 200, saved.payload);
  const body = json(saved);
  assert.equal(body.data.warnings.includes('本次保存未生成版本'), true, saved.payload);
  assert.equal(body.data.aggregate.config.rules[0].interval, 7200);
  assert.equal(versionRows(context, id).length, 1, '写入失败不留下版本行');
  context.db.exec('DROP TRIGGER r11_fail_version_insert');
  const savedAgain = await saveProfile(context, id, profileConfig(ruleId, 14400));
  assert.equal(savedAgain.statusCode, 200, savedAgain.payload);
  const rows = versionRows(context, id);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].version_no, 2);
});

test('R11-06 并发同 revision 保存仅一个成功，版本只增一个', async (t) => {
  const context = await createApp(t);
  const { id, ruleId } = await createProfile(context);
  const detail = await context.request('GET', `/api/v1/aggregates/${id}`);
  const revision = json(detail).data.revision as number;
  const ifMatch = `"rev-${revision}"`;
  const [left, right] = await Promise.all([
    context.request('PUT', `/api/v1/aggregates/${id}`, {
      ifMatch,
      body: { name: '版本去重', config: profileConfig(ruleId, 7200) },
    }),
    context.request('PUT', `/api/v1/aggregates/${id}`, {
      ifMatch,
      body: { name: '版本去重', config: profileConfig(ruleId, 14400) },
    }),
  ]);
  const statuses = [left.statusCode, right.statusCode].sort();
  assert.deepEqual(statuses, [200, 412], `${left.payload} / ${right.payload}`);
  const winner = left.statusCode === 200 ? left : right;
  const winnerInterval = json(winner).data.aggregate.config.rules[0].interval;
  const current = await context.request('GET', `/api/v1/aggregates/${id}`);
  assert.equal(json(current).data.config.rules[0].interval, winnerInterval);
  const rows = versionRows(context, id);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].version_no, 2);
});

test('R11-07 历史重复行保留不批量删除', async (t) => {
  const context = await createApp(t);
  const { id, ruleId } = await createProfile(context);
  context.db
    .prepare(
      `INSERT INTO aggregate_versions
        (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, config_json, restored_from_version_no)
       SELECT aggregate_id, 2, created_at, actor, source, content_bytes, content_hash,
              summary, config_json, restored_from_version_no
         FROM aggregate_versions WHERE aggregate_id = ? AND version_no = 1`,
    )
    .run(id);
  const duplicates = versionRows(context, id);
  assert.equal(duplicates.length, 2);
  assert.equal(duplicates[0].content_hash, duplicates[1].content_hash);
  const savedSame = await saveProfile(context, id, profileConfig(ruleId));
  assert.equal(savedSame.statusCode, 200, savedSame.payload);
  assert.deepEqual(versionRows(context, id), duplicates, '同内容保存不动历史重复行');
  const savedNew = await saveProfile(context, id, profileConfig(ruleId, 7200));
  assert.equal(savedNew.statusCode, 200, savedNew.payload);
  const rows = versionRows(context, id);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].content_hash, rows[1].content_hash, '历史重复行原样保留');
  assert.notEqual(rows[2].content_hash, rows[0].content_hash);
  assert.equal(rows[2].version_no, 3);
});
