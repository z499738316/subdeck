/*
 * P0-4：书源 healthFilter=reachable 公开输出与预览共用健康过滤纯函数。
 * 临时 DATA_DIR + buildApp 真实回环端口 + 种子资源/体检行；不触碰仓库 data/。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB3b, createB3bApp, etagOf, json } from './helpers/b3b-app.ts';
import { seedAggregate, seedResource } from './helpers/b3b-seed.ts';
import { rawRequest } from './helpers/b4-raw-http.ts';
import { insertCheckRow } from '../src/modules/b3c/book-source/rows.js';
import { hashOf } from '../src/modules/b3c/book-source/universe.js';
import { mergeBookSources } from '../src/modules/legado/core/index.js';

const DAY_MS = 24 * 3600 * 1000;
const NOW = Date.now();
const SUSPECT_URL = 'https://bs.example.test/suspect';
const UNKNOWN_URL = 'https://bs.example.test/unknown';
const UNCHECKED_URL = 'https://bs.example.test/unchecked';
const EXPIRED_URL = 'https://bs.example.test/expired';
const DISABLED_URL = 'https://bs.example.test/disabled';
const SECOND_URL = 'https://bs.example.test/second';
const PREVIEW_URL = '/api/v1/book-source-checks/aggregate-preview?mode=all&healthFilter=reachable';

type Context = Awaited<ReturnType<typeof createB3bApp>>;

async function makeApp(t: TestContext) {
  const context = await createB3bApp();
  t.after(() => closeB3b(context));
  const base = await context.listen();
  const port = Number(new URL(base).port);
  const get = (pathname: string, headers: Record<string, string> = {}) =>
    rawRequest(port, { path: pathname, headers });
  return { context, get };
}

function insertHealth(db: Context['db'], url: string, status: string, days: number, name: string) {
  insertCheckRow(
    db,
    { runId: 'p04', hash: hashOf(url), name, host: 'bs.example.test', status },
    { now: NOW - days * DAY_MS },
  );
}

function seedHealthFixture(db: Context['db']) {
  const id1 = seedResource(db, {
    name: '健康合集一',
    kind: 'legado_book_source',
    content: JSON.stringify([
      { bookSourceName: '可疑书源', bookSourceUrl: SUSPECT_URL },
      { bookSourceName: '未知书源', bookSourceUrl: UNKNOWN_URL },
      { bookSourceName: '未检书源', bookSourceUrl: UNCHECKED_URL },
    ]),
  });
  const id2 = seedResource(db, {
    name: '健康合集二',
    kind: 'legado_book_source',
    content: JSON.stringify([
      { bookSourceName: '重复可疑书源', bookSourceUrl: SUSPECT_URL },
      { bookSourceName: '过期书源', bookSourceUrl: EXPIRED_URL },
      { bookSourceName: '停用书源', bookSourceUrl: DISABLED_URL, enabled: false },
      { bookSourceName: '第二书源', bookSourceUrl: SECOND_URL },
    ]),
  });
  insertHealth(db, SUSPECT_URL, 'suspect', 10, '可疑书源');
  insertHealth(db, UNKNOWN_URL, 'unknown', 10, '未知书源');
  insertHealth(db, EXPIRED_URL, 'suspect', 40, '过期书源');
  insertHealth(db, DISABLED_URL, 'suspect', 10, '停用书源');
  insertHealth(db, SECOND_URL, 'suspect', 20, '第二书源');
  insertHealth(db, SECOND_URL, 'pass', 10, '第二书源');
  return { id1, id2 };
}

async function createBookAggregate(context: Context, body: Record<string, unknown>) {
  const res = await context.request('POST', '/api/v1/aggregates', {
    body: { kind: 'book_source', ...body },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return json(res).data.aggregate;
}

function bookSourceNames(res: { text: string }) {
  const items = JSON.parse(res.text) as Array<{ bookSourceName: string }>;
  return items.map((item) => item.bookSourceName);
}

test('P0-4 书源 reachable 公开输出：去重/排除/保留、响应头与预览一致', async (t) => {
  const { context, get } = await makeApp(t);
  seedHealthFixture(context.db);
  await createBookAggregate(context, {
    name: '健康过滤聚合',
    slug: 'bs-health-reachable',
    config: { mode: 'all', healthFilter: 'reachable' },
  });
  const res = await get('/booksource/bs-health-reachable');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-cache');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.equal(res.headers['x-subdeck-mode'], 'book-source-aggregate');
  assert.equal(res.headers['x-subdeck-book-sources'], '5');
  assert.match(String(res.headers.etag), /^"[0-9a-f]{40}"$/);
  const names = bookSourceNames(res);
  assert.deepEqual(names, ['未知书源', '未检书源', '过期书源', '停用书源', '第二书源']);
  assert.equal(res.headers['x-subdeck-book-sources'], String(names.length));
  assert.ok(res.text.endsWith('\n'));
  assert.ok(!res.text.includes('可疑书源'));
  assert.ok(!res.text.includes('suspect'));
  assert.equal(
    Object.keys(res.headers).some((key) => key.includes('health')),
    false,
  );

  const preview = await context.request('GET', PREVIEW_URL);
  assert.equal(preview.statusCode, 200, preview.payload);
  const stats = json(preview).data.stats;
  assert.deepEqual(stats, {
    merged: 6,
    excluded: 1,
    retained: 5,
    unknown: 2,
    unchecked: 1,
    expired: 1,
    resources: 2,
  });
  assert.equal(Number(res.headers['x-subdeck-book-sources']), stats.retained);
});

test('P0-4 reachable 公开 ETag/304 与健康结果变化后更新', async (t) => {
  const { context, get } = await makeApp(t);
  const { db } = context;
  seedHealthFixture(db);
  await createBookAggregate(context, {
    name: '健康过滤聚合',
    slug: 'bs-health-reachable',
    config: { mode: 'all', healthFilter: 'reachable' },
  });
  const first = await get('/booksource/bs-health-reachable');
  assert.equal(first.status, 200, first.text);
  const etag = String(first.headers.etag);
  const cached = await get('/booksource/bs-health-reachable', { 'if-none-match': etag });
  assert.equal(cached.status, 304);
  assert.equal(cached.text, '');
  assert.equal(cached.headers.etag, etag);

  insertHealth(db, UNKNOWN_URL, 'suspect', 5, '未知书源');
  const changed = await get('/booksource/bs-health-reachable');
  assert.equal(changed.status, 200, changed.text);
  assert.notEqual(changed.headers.etag, etag);
  assert.deepEqual(bookSourceNames(changed), ['未检书源', '过期书源', '停用书源', '第二书源']);
  assert.equal(changed.headers['x-subdeck-book-sources'], '4');
  assert.ok(!changed.text.includes('未知书源'));
  const oldEtag = await get('/booksource/bs-health-reachable', { 'if-none-match': etag });
  assert.equal(oldEtag.status, 200);
  assert.equal(oldEtag.text, changed.text);
  const preview = await context.request('GET', PREVIEW_URL);
  assert.equal(json(preview).data.stats.excluded, 2);
  assert.equal(json(preview).data.stats.retained, 4);
});

test('P0-4 all 与旧无字段聚合保持原合并输出（含 suspect 条目）', async (t) => {
  const { context, get } = await makeApp(t);
  const { db } = context;
  seedHealthFixture(db);
  await createBookAggregate(context, {
    name: '全部书源聚合',
    slug: 'bs-health-all',
    config: { mode: 'all', healthFilter: 'all' },
  });
  seedAggregate(db, {
    slug: 'bs-health-legacy',
    name: '旧书源聚合',
    kind: 'book_source',
    config: JSON.stringify({ mode: 'all' }),
  });
  const resources = db
    .prepare(
      "SELECT * FROM resources WHERE kind = 'legado_book_source' AND merged_into IS NULL ORDER BY id ASC",
    )
    .all();
  const expected = mergeBookSources(resources, { label: '书源订阅' }).content;
  const all = await get('/booksource/bs-health-all');
  const legacy = await get('/booksource/bs-health-legacy');
  assert.equal(all.status, 200, all.text);
  assert.equal(legacy.status, 200, legacy.text);
  assert.equal(all.text, expected);
  assert.equal(legacy.text, expected);
  assert.ok(expected.includes('可疑书源'));
  assert.ok(expected.includes(SUSPECT_URL));
  assert.equal(all.headers['x-subdeck-book-sources'], '6');
  assert.equal(legacy.headers['x-subdeck-book-sources'], '6');
});

test('P0-4 过滤后 0 条：公开 502 固定文本无 ETag，切回 all 恢复 200', async (t) => {
  const { context, get } = await makeApp(t);
  const { db } = context;
  const suspectUrl = 'https://bs.example.test/only-suspect';
  const resourceId = seedResource(db, {
    name: '仅可疑合集',
    kind: 'legado_book_source',
    content: JSON.stringify([{ bookSourceName: '唯一可疑书源', bookSourceUrl: suspectUrl }]),
  });
  insertHealth(db, suspectUrl, 'suspect', 10, '唯一可疑书源');
  const created = await createBookAggregate(context, {
    name: '零保留聚合',
    slug: 'bs-health-zero',
    config: { mode: 'selected', resourceIds: [resourceId], healthFilter: 'reachable' },
  });
  assert.equal(created.config.healthFilter, 'reachable');
  const zero = await get('/booksource/bs-health-zero');
  assert.equal(zero.status, 502);
  assert.equal(zero.text, 'Book Source Aggregate Unavailable');
  assert.equal(zero.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(zero.headers['cache-control'], 'no-store');
  assert.equal(zero.headers['x-content-type-options'], 'nosniff');
  assert.equal(zero.headers.etag, undefined);
  assert.equal(zero.headers['last-modified'], undefined);
  assert.equal((await get('/booksource/bs-health-missing')).status, 404);

  const detail = await context.request('GET', `/api/v1/aggregates/${created.id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  const updated = await context.request('PUT', `/api/v1/aggregates/${created.id}`, {
    body: {
      name: '零保留聚合',
      config: { mode: 'selected', resourceIds: [resourceId], healthFilter: 'all' },
    },
    ifMatch: etagOf(detail),
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.equal(json(updated).data.aggregate.config.healthFilter, 'all');
  const restored = await get('/booksource/bs-health-zero');
  assert.equal(restored.status, 200, restored.text);
  assert.deepEqual(bookSourceNames(restored), ['唯一可疑书源']);
  assert.equal(restored.headers['x-subdeck-book-sources'], '1');
});

test('P0-4 访问密钥鉴权先于健康过滤：无/错 token 404，正确 token 才 502', async (t) => {
  const { context, get } = await makeApp(t);
  const { db } = context;
  const suspectUrl = 'https://bs.example.test/private-suspect';
  const resourceId = seedResource(db, {
    name: '私密仅可疑合集',
    kind: 'legado_book_source',
    content: JSON.stringify([{ bookSourceName: '私密可疑书源', bookSourceUrl: suspectUrl }]),
  });
  insertHealth(db, suspectUrl, 'suspect', 10, '私密可疑书源');
  const token = 'health-token-private-0001';
  await createBookAggregate(context, {
    name: '私密零保留聚合',
    slug: 'bs-health-private',
    accessToken: token,
    config: { mode: 'selected', resourceIds: [resourceId], healthFilter: 'reachable' },
  });
  const noToken = await get('/booksource/bs-health-private');
  assert.equal(noToken.status, 404);
  assert.equal(noToken.text, 'Not Found');
  const wrong = await get('/booksource/bs-health-private?token=wrong');
  assert.equal(wrong.status, 404);
  const withToken = await get(`/booksource/bs-health-private?token=${encodeURIComponent(token)}`);
  assert.equal(withToken.status, 502);
  assert.equal(withToken.text, 'Book Source Aggregate Unavailable');
  assert.equal(withToken.headers.etag, undefined);
});
