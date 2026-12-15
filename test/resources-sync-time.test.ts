/* 资源来源同步时间语义：内容未变化/失败也要推进检查时间，避免每分钟重拉与饿死。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { seedResource } from './helpers/b3b-seed.ts';
import { PUBLIC_TEST_URL, fetchFailing, fetchReturning } from './helpers/b3b-resources-fixtures.ts';
import { resourceSyncDueRows } from '../src/modules/b6a/tasks.js';
import type { PlatformDatabase } from '../src/types/db.js';

const CONTENT = 'DOMAIN,fixture.example.test,PROXY\n';
const NOW = Date.parse('2026-12-07T00:00:00.000Z');
const OLD = new Date(NOW - 2 * 3600_000).toISOString();

type FetchImpl = (url: string) => Promise<unknown>;
type SetupOptions = { fetchImpl?: FetchImpl; content?: string };
type ResourceRow = {
  content: string;
  revision: number;
  source_synced_at?: string | null;
  source_checked_at?: string | null;
  source_error?: string | null;
};
type BaseB3bContext = Awaited<ReturnType<typeof createB3bApp>>;
type B3bRequestOptions = {
  method?: string;
  ifMatch?: string;
  body?: unknown;
  headers?: Record<string, string>;
};
type B3bContext = Omit<BaseB3bContext, 'request'> & {
  request: (
    method: string,
    url: string,
    options?: B3bRequestOptions,
  ) => ReturnType<BaseB3bContext['request']>;
};

function rowOf(db: PlatformDatabase, id: number) {
  return db.prepare('SELECT * FROM resources WHERE id = ?').get(id) as ResourceRow;
}

async function setup(t: TestContext, { fetchImpl, content = CONTENT }: SetupOptions = {}) {
  const ctx = await createB3bApp({ fetchImpl });
  t.after(() => closeB3b(ctx));
  const id = seedResource(ctx.db, {
    content,
    source_url: PUBLIC_TEST_URL,
    source_auto_update: 1,
    source_interval: 21600,
  });
  return { ctx, id };
}

function syncRequest(ctx: B3bContext, id: number, revision: number) {
  return ctx.request('POST', `/api/v1/resources/${id}/actions/sync`, {
    ifMatch: `"rev-${revision}"`,
  });
}

test('内容未变化：推进 source_synced_at/source_checked_at，不 bump revision，不写版本', async (t) => {
  const { ctx, id } = await setup(t, { fetchImpl: fetchReturning(CONTENT) });
  const before = rowOf(ctx.db, id);
  assert.equal(before.source_synced_at, null);

  const res = await syncRequest(ctx, id, before.revision);
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(json(res).data.changed, false);

  const after = rowOf(ctx.db, id);
  assert.ok(after.source_synced_at, '内容未变化也要记录本次成功同步时间');
  assert.ok(after.source_checked_at, '内容未变化也要记录检查时间');
  assert.equal(after.source_error, '');
  assert.equal(after.revision, before.revision, '内容未变化不得 bump revision');
  const unchangedVersions = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
    .get(id);
  assert.ok(unchangedVersions);
  assert.equal(unchangedVersions.n, 0, '内容未变化不得写版本历史');
});

test('内容变化：更新内容、revision+1 并写版本历史', async (t) => {
  const { ctx, id } = await setup(t, {
    fetchImpl: fetchReturning(`${CONTENT}DOMAIN,changed.example.test,PROXY\n`),
  });
  const before = rowOf(ctx.db, id);

  const res = await syncRequest(ctx, id, before.revision);
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(json(res).data.changed, true);

  const after = rowOf(ctx.db, id);
  assert.match(after.content, /changed\.example\.test/);
  assert.equal(after.revision, before.revision + 1);
  assert.ok(after.source_synced_at);
  assert.ok(after.source_checked_at);
  const changedVersions = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
    .get(id);
  assert.ok(changedVersions);
  assert.equal(changedVersions.n, 1);
});

test('拉取失败：记录检查时间与脱敏错误，不推进成功同步时间', async (t) => {
  const { ctx, id } = await setup(t, { fetchImpl: fetchFailing() });
  const before = rowOf(ctx.db, id);

  const res = await syncRequest(ctx, id, before.revision);
  assert.equal(res.statusCode, 502, res.payload);

  const after = rowOf(ctx.db, id);
  assert.equal(after.source_synced_at, null, '失败不得推进 source_synced_at');
  assert.ok(after.source_checked_at, '失败也要记录检查时间用于退避');
  assert.ok(after.source_error, '失败要记录错误摘要供界面展示');
  assert.match(after.source_error, /源请求失败|网络|超时/);
  assert.equal(after.revision, before.revision);
});

test('失败重试按 source_interval（默认 6 小时）退避，不再固定 5 分钟', async () => {
  const ctx = await createB3bApp();
  try {
    const checkedAt = new Date(NOW - 60_000).toISOString();
    // 上次成功同步已是 7 小时前（间隔 6 小时），主到期条件已满足；失败后只按 checked_at + 间隔。
    const syncedAt = new Date(NOW - 7 * 3600_000).toISOString();
    seedResource(ctx.db, {
      source_url: PUBLIC_TEST_URL,
      source_auto_update: 1,
      source_interval: 21600,
      source_synced_at: syncedAt,
      source_checked_at: checkedAt,
      source_error: '源请求失败：网络或上游异常',
    });
    assert.deepEqual(resourceSyncDueRows(ctx.db, NOW), [], '失败后未到 6 小时间隔不应到期');
    assert.equal(resourceSyncDueRows(ctx.db, NOW + 5 * 60_000).length, 0, '5 分钟后仍不到期');
    const checkedMs = Date.parse(checkedAt);
    assert.equal(
      resourceSyncDueRows(ctx.db, checkedMs + 21600 * 1000 - 1).length,
      0,
      '间隔边界前 1 秒不到期',
    );
    assert.equal(
      resourceSyncDueRows(ctx.db, checkedMs + 21600 * 1000).length,
      1,
      '到点按设置间隔重试',
    );
  } finally {
    await closeB3b(ctx);
  }
});

test('25 个稳定资源：每轮推进时间后，下一轮能轮到 id 21-25', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  const ids = [];
  for (let index = 0; index < 25; index += 1) {
    ids.push(
      seedResource(ctx.db, {
        source_url: PUBLIC_TEST_URL,
        source_auto_update: 1,
        source_interval: 3600,
        source_synced_at: OLD,
      }),
    );
  }
  const first = resourceSyncDueRows(ctx.db, NOW).map((row) => row.id);
  assert.deepEqual(first, ids.slice(0, 20), '第一轮取 id 最小的 20 个到期资源');

  const nowIso = new Date(NOW).toISOString();
  const touch = ctx.db.prepare(
    'UPDATE resources SET source_synced_at = ?, source_checked_at = ? WHERE id = ?',
  );
  for (const id of first) touch.run(nowIso, nowIso, id);

  const second = resourceSyncDueRows(ctx.db, NOW + 60_000).map((row) => row.id);
  assert.deepEqual(second, ids.slice(20), '第二轮轮到 id 21-25，不得被前 20 个稳定资源挡住');
});
