/*
 * B3 来源同步可靠性（AC-02 / AC-15）：
 * - 同步复用与手动保存相同的按类型归一化/校验；
 * - 非法来源 422 且保留旧内容/版本，失败元数据脱敏；
 * - 不支持类型（ai_model）在出站前拒绝；
 * - 自动同步失败重试按 source_interval（默认 6 小时）。
 * 临时 DATA_DIR + 注入 fetch 桩，0 真实外网。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { seedAiResource, seedResource } from './helpers/b3b-seed.ts';
import { textResponse } from './helpers/b3b-resources-fixtures.ts';
import { resourceSyncDueRows } from '../src/modules/b6a/tasks.js';

type BaseContext = Awaited<ReturnType<typeof createB3bApp>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string | string[];
};
type Context = Omit<BaseContext, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type FetchCall = { url: string };
type RouterFetch = ((url: unknown) => Promise<unknown>) & { calls: FetchCall[] };

const OLD_RULES = 'DOMAIN-SUFFIX,old.example.test,PROXY\n';
const RULES = 'DOMAIN-SUFFIX,synced.example.test,PROXY\n';
const OLD_BOOK = JSON.stringify([
  { bookSourceName: 'Old', bookSourceUrl: 'https://old-book.example.test' },
]);
const BOOK = JSON.stringify([
  { bookSourceName: 'Fixture', bookSourceUrl: 'https://book.example.test' },
]);
const OLD_OPML = JSON.stringify({
  version: 1,
  title: 'Old List',
  feeds: [{ title: 'Old', xmlUrl: 'https://old.example.test/rss' }],
});
const OPML = JSON.stringify({
  version: 1,
  title: 'Synced List',
  feeds: [{ title: 'Feed', xmlUrl: 'https://feed.example.test/rss' }],
});
const OLD_TVBOX = JSON.stringify({
  sites: [{ key: 'old', name: 'Old', api: 'https://old-tv.example.test/api' }],
});
const TVBOX = JSON.stringify({
  sites: [{ key: 'new', name: 'New', api: 'https://new-tv.example.test/api' }],
});

function routerFetch(routes: Record<string, unknown>): RouterFetch {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (url: unknown) => {
    const key = String(url);
    calls.push({ url: key });
    const route = routes[key];
    if (route && typeof route === 'object' && 'status' in (route as Record<string, unknown>)) {
      const entry = route as { status?: number; body?: string; headers?: Record<string, string> };
      return textResponse(entry.body ?? '', {
        status: entry.status ?? 200,
        headers: entry.headers ?? {},
      });
    }
    return textResponse(String(route ?? ''));
  }) as RouterFetch;
  fetchImpl.calls = calls;
  return fetchImpl;
}

async function addResource(ctx: Context, body: Record<string, unknown>) {
  const res = await ctx.request('POST', '/api/v1/resources', { body });
  assert.equal(res.statusCode, 201, res.payload);
  return json(res).data.resource as Record<string, unknown>;
}

function row(ctx: Context, id: number) {
  return ctx.db.prepare('SELECT * FROM resources WHERE id = ?').get(id) as Record<string, unknown>;
}

async function assertSyncEquivalentByKind(
  ctx: Context,
  urlByKind: Record<string, string>,
  sourceByKind: Record<string, string>,
  oldByKind: Record<string, string>,
): Promise<void> {
  for (const kind of Object.keys(sourceByKind)) {
    const manual = await addResource(ctx, {
      name: `Manual ${kind}`,
      kind,
      content: sourceByKind[kind],
      sourceUrl: urlByKind[kind],
    });
    const seedId = seedResource(ctx.db, {
      name: `Sync ${kind}`,
      slug: `sync-${kind}`,
      kind,
      content: oldByKind[kind],
      source_url: urlByKind[kind],
      source_auto_update: 1,
      source_interval: 3600,
      description: 'keep me',
      enabled: 1,
    });
    const before = row(ctx, seedId);
    const res = await ctx.request('POST', `/api/v1/resources/${seedId}/actions/sync`, {
      ifMatch: `"rev-${before.revision}"`,
    });
    assert.equal(res.statusCode, 200, `${kind}: ${res.payload}`);
    const after = row(ctx, seedId);
    assert.equal(after.content, manual.content, `${kind} 同步结果必须与手动保存等价`);
    assert.equal(after.name, before.name);
    assert.equal(after.description, 'keep me');
    assert.equal(after.enabled, before.enabled);
    assert.equal(after.behavior, before.behavior);
    assert.equal(after.format, before.format);
    assert.equal(after.source_interval, before.source_interval);
    assert.equal(after.revision, Number(before.revision) + 1);
    assert.ok(after.source_synced_at);
    assert.ok(after.source_checked_at);
    assert.equal(after.source_error, '');
    const versions = ctx.db
      .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
      .get(seedId) as { n: number };
    assert.equal(Number(versions.n), 1, `${kind} 同步变化写一个版本`);
  }
}

test('AC-02 合法来源同步与手动保存同套归一化，且只改内容与同步元数据', async (t) => {
  const urlByKind: Record<string, string> = {
    rules: 'http://1.1.1.1/sync-rules',
    legado_book_source: 'http://1.1.1.1/sync-book',
    opml: 'http://1.1.1.1/sync-opml',
    tvbox_json: 'http://1.1.1.1/sync-tvbox',
    raw: 'http://1.1.1.1/sync-raw',
  };
  const sourceByKind: Record<string, string> = {
    rules: RULES,
    legado_book_source: BOOK,
    opml: OPML,
    tvbox_json: TVBOX,
    raw: 'hello raw\n',
  };
  const oldByKind: Record<string, string> = {
    rules: OLD_RULES,
    legado_book_source: OLD_BOOK,
    opml: OLD_OPML,
    tvbox_json: OLD_TVBOX,
    raw: 'old raw\n',
  };
  const fetchImpl = routerFetch(
    Object.fromEntries(Object.entries(urlByKind).map(([kind, url]) => [url, sourceByKind[kind]])),
  );
  const ctx = (await createB3bApp({ fetchImpl })) as Context;
  t.after(() => closeB3b(ctx));

  await assertSyncEquivalentByKind(ctx, urlByKind, sourceByKind, oldByKind);
});

const BAD_SOURCE_CASES: Array<{
  kind: string;
  old: string;
  source: string;
  url: string;
  ruleType?: string;
}> = [
  {
    kind: 'opml',
    old: OLD_OPML,
    source: JSON.stringify({ version: 1, title: 'Empty', feeds: [] }),
    url: 'http://1.1.1.1/bad-opml',
  },
  {
    kind: 'legado_book_source',
    old: OLD_BOOK,
    source: '[]',
    url: 'http://1.1.1.1/bad-book',
  },
  {
    kind: 'rules',
    old: OLD_RULES,
    source: '# only a comment\n',
    url: 'http://1.1.1.1/bad-rules',
    ruleType: 'proxy',
  },
  {
    kind: 'tvbox_json',
    old: OLD_TVBOX,
    source: '{not valid json',
    url: 'http://1.1.1.1/bad-tvbox',
  },
  {
    kind: 'raw',
    old: 'old raw\n',
    source: '<!doctype html><html><body>upstream-secret-body</body></html>',
    url: 'http://1.1.1.1/bad-html',
  },
  {
    kind: 'raw',
    old: 'old raw\n',
    source: '   \n',
    url: 'http://1.1.1.1/bad-empty',
  },
];
test('AC-02 非法来源内容 422 且不写库/不 bump revision/不建版本，失败元数据脱敏', async (t) => {
  const fetchImpl = routerFetch(
    Object.fromEntries(BAD_SOURCE_CASES.map((item) => [item.url, item.source])),
  );
  const ctx = (await createB3bApp({ fetchImpl })) as Context;
  t.after(() => closeB3b(ctx));
  for (const [index, item] of BAD_SOURCE_CASES.entries()) {
    const id = seedResource(ctx.db, {
      name: `Bad ${index}`,
      slug: `bad-source-${index}`,
      kind: item.kind,
      rule_type: item.ruleType || 'proxy',
      content: item.old,
      source_url: item.url,
      source_auto_update: 1,
      source_interval: 3600,
    });
    const before = row(ctx, id);
    const res = await ctx.request('POST', `/api/v1/resources/${id}/actions/sync`, {
      ifMatch: `"rev-${before.revision}"`,
    });
    assert.equal(res.statusCode, 422, `${item.kind} ${item.url}: ${res.payload}`);
    assert.equal(json(res).error.code, 'validation_failed');
    assert.ok(Array.isArray(json(res).error.fieldErrors));
    assert.ok(!res.payload.includes('upstream-secret-body'));
    const after = row(ctx, id);
    assert.equal(after.content, item.old);
    assert.equal(after.revision, before.revision);
    assert.equal(after.source_synced_at, null);
    assert.ok(after.source_checked_at);
    const errorText = String(after.source_error || '');
    assert.ok(errorText);
    assert.ok(!errorText.includes('upstream-secret-body'));
    assert.ok(!errorText.includes('http://'));
    assert.ok(!/[\u0000-\u001f\u007f]/.test(errorText)); // eslint-disable-line no-control-regex -- 拒绝控制字符
    const versions = ctx.db
      .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
      .get(id) as { n: number };
    assert.equal(Number(versions.n), 0);
  }
});

test('AC-02 上游 500 失败仍保留旧内容并写脱敏 source_error', async (t) => {
  const healthyFetch = routerFetch({
    'http://1.1.1.1/upstream-fail': {
      status: 500,
      body: 'upstream-secret-body',
    },
  });
  const ctx = (await createB3bApp({ fetchImpl: healthyFetch })) as Context;
  t.after(() => closeB3b(ctx));
  const id = seedResource(ctx.db, {
    name: 'Fetch Fail',
    slug: 'fetch-fail',
    kind: 'rules',
    content: OLD_RULES,
    source_url: 'http://1.1.1.1/upstream-fail',
  });
  const before = row(ctx, id);
  const failed = await ctx.request('POST', `/api/v1/resources/${id}/actions/sync`, {
    ifMatch: `"rev-${before.revision}"`,
  });
  assert.equal(failed.statusCode, 502, failed.payload);
  const after = row(ctx, id);
  assert.equal(after.content, OLD_RULES);
  assert.ok(!String(after.source_error).includes('upstream-secret-body'));
  assert.ok(!String(after.source_error).includes('http://'));
});
test('AC-02 不支持类型（ai_model）同步在出站前拒绝，来源链接保存时保持清空', async (t) => {
  const calls: string[] = [];
  type FetchRouter = ((url: unknown) => Promise<unknown>) & { calls?: number };
  const fetchImpl = (async (url: unknown) => {
    calls.push(String(url));
    return textResponse('[]');
  }) as FetchRouter;
  const ctx = (await createB3bApp({ fetchImpl })) as Context;
  t.after(() => closeB3b(ctx));
  const created = await ctx.request('POST', '/api/v1/resources', {
    body: {
      name: 'AI 带来源',
      kind: 'ai_model',
      sourceUrl: 'https://feed.example.test/ai',
      ai: { baseUrl: 'https://api.example.test/v1', auth: 'none', models: [] },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  assert.equal(json(created).data.resource.sourceUrl, '');
  const id = seedAiResource(ctx.db, {
    name: 'AI 后端来源',
    slug: 'ai-backed-source',
    source_url: 'http://1.1.1.1/ai-source',
  });
  const before = row(ctx, id);
  const versionsBefore = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
    .get(id) as { n: number };
  const res = await ctx.request('POST', `/api/v1/resources/${id}/actions/sync`, {
    ifMatch: `"rev-${before.revision}"`,
  });
  assert.equal(res.statusCode, 422, res.payload);
  assert.equal(json(res).error.code, 'validation_failed');
  assert.deepEqual(calls, [], '不支持类型不得出站拉取');
  const versionsAfter = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
    .get(id) as { n: number };
  assert.equal(Number(versionsAfter.n), Number(versionsBefore.n), '同步拒绝不得新建版本');
  const after = row(ctx, id);
  assert.equal(after.revision, before.revision);
  assert.equal(after.content, before.content);
});

test('AC-15 失败重试按有效 source_interval 计算，覆盖多间隔/NULL 回退/改间隔/成功恢复', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  const checkedMs = Date.parse('2026-12-07T00:00:00.000Z');
  const checkedAt = new Date(checkedMs).toISOString();
  const syncedAt = new Date(checkedMs - 20 * 3600_000).toISOString();

  const cases: Array<{ label: string; interval: unknown; effective: number }> = [
    { label: 'hour', interval: 3600, effective: 3600 },
    { label: 'min', interval: 300, effective: 300 },
    { label: 'invalid', interval: 'abc', effective: 21600 },
    { label: 'zero', interval: 0, effective: 21600 },
    { label: 'max', interval: 99_999_999, effective: 2_592_000 },
  ];
  const ids = new Map<string, number>();
  for (const item of cases) {
    const id = seedResource(ctx.db, {
      name: `Due ${item.label}`,
      slug: `due-${item.label}`,
      source_url: `http://1.1.1.1/due-${item.label}`,
      source_auto_update: 1,
      source_interval: item.interval as number,
      source_synced_at: syncedAt,
      source_checked_at: checkedAt,
      source_error: '源请求失败：网络或上游异常',
    });
    ids.set(item.label, id);
    for (const item2 of [item]) {
      const ms = checkedMs + item2.effective * 1000;
      const before = resourceSyncDueRows(ctx.db, ms - 1).map((row) => row.id);
      assert.equal(before.includes(id), false, `${item.label} 边界前 1 秒不应到期`);
      const at = resourceSyncDueRows(ctx.db, ms).map((row) => row.id);
      assert.equal(at.includes(id), true, `${item.label} 到点应到期`);
    }
  }

  const changeId = ids.get('invalid');
  assert.ok(changeId);
  ctx.db.prepare('UPDATE resources SET source_interval = ? WHERE id = ?').run(600, changeId);
  assert.equal(
    resourceSyncDueRows(ctx.db, checkedMs + 600 * 1000).some((row) => row.id === changeId),
    true,
    '修改间隔后立即按新值计算',
  );
  assert.equal(
    resourceSyncDueRows(ctx.db, checkedMs + 600 * 1000 - 1).some((row) => row.id === changeId),
    false,
  );
});

test('AC-15 成功资源按 source_synced_at + source_interval 到期', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  const checkedMs = Date.parse('2026-12-07T00:00:00.000Z');
  const checkedAt = new Date(checkedMs).toISOString();
  const successId = seedResource(ctx.db, {
    name: 'Due success',
    slug: 'due-success',
    source_url: 'http://1.1.1.1/due-success',
    source_auto_update: 1,
    source_interval: 3600,
    source_synced_at: checkedAt,
    source_checked_at: checkedAt,
    source_error: '',
  });
  assert.equal(
    resourceSyncDueRows(ctx.db, checkedMs + 3600 * 1000 - 1).some((row) => row.id === successId),
    false,
  );
  assert.equal(
    resourceSyncDueRows(ctx.db, checkedMs + 3600 * 1000).some((row) => row.id === successId),
    true,
  );
});

test('AC-02/SEC-B3-14 同步网络错误响应固定文案，不回显底层主机/查询/原消息', async (t) => {
  const fetchImpl = (async () => {
    throw new Error('connect ECONNREFUSED upstream.example.test:443?token=secret');
  }) as unknown as RouterFetch;
  fetchImpl.calls = [];
  const ctx = (await createB3bApp({ fetchImpl })) as Context;
  t.after(() => closeB3b(ctx));
  const id = seedResource(ctx.db, {
    name: 'Fetch Leak',
    slug: 'fetch-leak-b3',
    kind: 'rules',
    content: OLD_RULES,
    source_url: 'http://1.1.1.1/fetch-leak-b3',
  });
  const before = row(ctx, id);
  const res = await ctx.request('POST', `/api/v1/resources/${id}/actions/sync`, {
    ifMatch: `"rev-${Number(before.revision)}"`,
  });
  assert.equal(res.statusCode, 502, res.payload);
  assert.ok(['上游服务错误', '源请求失败'].includes(String(json(res).error.message)));
  assert.ok(!res.payload.includes('ECONNREFUSED'));
  assert.ok(!res.payload.includes('upstream.example.test'));
  assert.ok(!res.payload.includes('token=secret'));
  const after = row(ctx, id);
  assert.equal(after.source_error, '源请求失败：网络或上游异常');
  assert.equal(after.content, OLD_RULES);
  assert.equal(after.revision, before.revision);
});
