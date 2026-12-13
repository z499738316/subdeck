/* B3b-AC-05 resources TVBox 模板校验/更新/预览（缓存 + 抓取 + 截断/掩码）。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { assertNoStore, auditRows, closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { seedResource } from './helpers/b3b-seed.ts';
import { fetchFailing, fetchReturning, textResponse } from './helpers/b3b-resources-fixtures.ts';

type B3bContext = Awaited<ReturnType<typeof createB3bApp>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string | string[];
  contentType?: string;
};
type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type Context = Omit<B3bContext, 'request' | 'app'> & {
  request: Request;
  app: B3bContext['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
};

const NOW = new Date().toISOString();

function seedChannels(context: Context, resourceId: number, count: number) {
  const insert = context.db.prepare(
    `INSERT INTO tvbox_live_channels
      (resource_id, target_hash, run_id, channel_index, channel_name, group_name, tvg_id, host, reachable, checked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'untested', ?, ?)`,
  );
  for (let index = 0; index < count; index += 1) {
    insert.run(
      resourceId,
      'fixture-hash',
      'run',
      index,
      `Channel ${index}`,
      'Group',
      `tvg-${index}`,
      '1.1.1.1',
      NOW,
      NOW,
    );
  }
}

function tvboxResource(context: Context, overrides: Record<string, unknown> = {}) {
  return seedResource(context.db, {
    name: 'TVBox Fixture',
    slug: 'tvbox-fixture',
    kind: 'tvbox_json',
    content: JSON.stringify({
      sites: [],
      lives: [{ name: 'Live 1', url: 'http://1.1.1.1/live.m3u' }],
    }),
    ...overrides,
  });
}

test('详情 tvbox 形状与非 TVBox 资源', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = tvboxResource(context, {
    tvbox_epg_template: 'http://epg.example.test/{name}.xml',
    tvbox_logo_template: '',
  });
  const detail = await context.request('GET', `/api/v1/resources/${id}`);
  assert.equal(detail.statusCode, 200);
  assert.deepEqual(json(detail).data.tvbox, {
    epgTemplate: 'http://epg.example.test/{name}.xml',
    logoTemplate: '',
  });
  const rulesId = seedResource(context.db, { name: 'Rules', slug: 'rules-tvbox' });
  const rules = await context.request('GET', `/api/v1/resources/${rulesId}`);
  assert.equal(json(rules).data.tvbox, null);
});

test('PUT 模板：校验/If-Match/ETag/非 TVBox', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = tvboxResource(context);
  const detail = await context.request('GET', `/api/v1/resources/${id}`);
  const etag = detail.headers.etag;

  const missing = await context.request('PUT', `/api/v1/resources/${id}/tvbox-templates`, {
    body: { epgTemplate: 'http://epg.example.test/{name}.xml' },
  });
  assert.equal(missing.statusCode, 412);
  assert.equal(missing.headers.etag, etag);

  const cases = [
    [{ epgTemplate: `http://epg.example.test/${'x'.repeat(500)}` }, 422],
    [{ epgTemplate: 'http://epg.example.test/{foo}.xml' }, 422],
    [{ epgTemplate: 'http://epg.example.test/static.xml' }, 422],
    [{ logoTemplate: 'ftp://epg.example.test/{name}.png' }, 422],
  ];
  for (const [body, status] of cases) {
    const res = await context.request('PUT', `/api/v1/resources/${id}/tvbox-templates`, {
      body,
      ifMatch: etag,
    });
    assert.equal(res.statusCode, status, JSON.stringify(body));
  }

  const ok = await context.request('PUT', `/api/v1/resources/${id}/tvbox-templates`, {
    body: { epgTemplate: '', logoTemplate: 'http://logo.example.test/{id}.png' },
    ifMatch: etag,
  });
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.deepEqual(json(ok).data.resource.tvbox, {
    epgTemplate: '',
    logoTemplate: 'http://logo.example.test/{id}.png',
  });
  assert.notEqual(ok.headers.etag, etag);
  assert.equal(auditRows(context.db, 'tvbox.template_update').length, 1);

  const rulesId = seedResource(context.db, { name: 'Rules Only', slug: 'rules-only' });
  const rulesDetail = await context.request('GET', `/api/v1/resources/${rulesId}`);
  const nonTvbox = await context.request('PUT', `/api/v1/resources/${rulesId}/tvbox-templates`, {
    body: { epgTemplate: '' },
    ifMatch: rulesDetail.headers.etag,
  });
  assert.equal(nonTvbox.statusCode, 400);
});

test('预览缓存命中：最多 20 条、truncated、query 掩码、审计只记计数', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = tvboxResource(context);
  seedChannels(context, id, 25);
  const res = await context.request('POST', `/api/v1/resources/${id}/tvbox-templates/preview`, {
    body: {
      epgTemplate: 'http://epg.example.test/{name}.xml?token=fixture-secret',
      logoTemplate: 'http://logo.example.test/{id}.png',
    },
  });
  assert.equal(res.statusCode, 200, res.payload);
  const data = json(res).data;
  assert.equal(data.source, 'cache');
  assert.equal(data.channelCount, 25);
  assert.equal(data.channels.length, 20);
  assert.equal(data.truncated, true);
  assert.equal(data.multiRepo, false);
  assert.ok(data.channels[0].epg);
  assert.ok(!JSON.stringify(data.channels).includes('fixture-secret'));
  assertNoStore(assert, res);
  const audits = auditRows(context.db, 'tvbox.template_preview');
  assert.equal(audits.length, 1);
  assert.match(audits[0].detail, /"source":"cache"/);
  assert.ok(!audits[0].detail.includes('epg.example.test'));
});

test('预览抓取成功/失败：单目标失败进 warnings，整体 200', async (t) => {
  const m3u =
    '#EXTM3U\n#EXTINF:-1 tvg-id="c1" group-title="G",Channel One\nhttp://1.1.1.1/stream1\n#EXTINF:-1 tvg-id="c2" group-title="G",Channel Two\nhttp://1.1.1.1/stream2\n';
  const success = (await createB3bApp({ fetchImpl: fetchReturning(m3u) })) as Context;
  t.after(() => closeB3b(success));
  const id = tvboxResource(success, { slug: 'tvbox-fetch' });
  const fetched = await success.request('POST', `/api/v1/resources/${id}/tvbox-templates/preview`, {
    body: { epgTemplate: 'http://epg.example.test/{name}.xml' },
  });
  assert.equal(fetched.statusCode, 200, fetched.payload);
  const fetchedData = json(fetched).data;
  assert.equal(fetchedData.source, 'fetched');
  assert.equal(fetchedData.channels.length, 2);
  assert.equal(fetchedData.channels[0].name, 'Channel One');
  assert.equal(fetchedData.warnings.length, 0);

  const failing = (await createB3bApp({ fetchImpl: fetchFailing() })) as Context;
  t.after(() => closeB3b(failing));
  const failId = tvboxResource(failing, { slug: 'tvbox-fetch-fail' });
  const failed = await failing.request(
    'POST',
    `/api/v1/resources/${failId}/tvbox-templates/preview`,
    { body: {} },
  );
  assert.equal(failed.statusCode, 200, failed.payload);
  const failedData = json(failed).data;
  assert.equal(failedData.source, 'none');
  assert.equal(failedData.channels.length, 0);
  assert.ok(failedData.warnings.length >= 1);
  assert.ok(!failedData.warnings.join('').includes('1.1.1.1'));
});

test('预览抓取上限：最多 20 个直播源 + 总 deadline，不拖死请求', async (t) => {
  const lives = Array.from({ length: 25 }, (_, index) => ({
    name: `Live ${index}`,
    url: `http://1.1.1.1/live-${index}.m3u`,
  }));
  const limitedFetch = fetchReturning('#EXTM3U\n');
  const limited = (await createB3bApp({ fetchImpl: limitedFetch })) as Context;
  t.after(() => closeB3b(limited));
  const limitedId = seedResource(limited.db, {
    name: 'TVBox Many Lives',
    slug: 'tvbox-many-lives',
    kind: 'tvbox_json',
    content: JSON.stringify({ sites: [], lives }),
  });
  const limitedRes = await limited.request(
    'POST',
    `/api/v1/resources/${limitedId}/tvbox-templates/preview`,
    { body: {} },
  );
  assert.equal(limitedRes.statusCode, 200, limitedRes.payload);
  assert.ok(limitedFetch.calls);
  assert.equal(limitedFetch.calls.length, 20);
  assert.ok(
    json(limitedRes).data.warnings.some((item: string) => item.includes('仅预览前 20 个')),
    limitedRes.payload,
  );

  let now = 1_000_000;
  const slowFetch = async () => {
    now += 25_000;
    return textResponse('#EXTM3U\n');
  };
  const slow = (await createB3bApp({ fetchImpl: slowFetch, b3bClock: () => now })) as Context;
  t.after(() => closeB3b(slow));
  const slowId = seedResource(slow.db, {
    name: 'TVBox Slow Lives',
    slug: 'tvbox-slow-lives',
    kind: 'tvbox_json',
    content: JSON.stringify({ sites: [], lives }),
  });
  const slowRes = await slow.request(
    'POST',
    `/api/v1/resources/${slowId}/tvbox-templates/preview`,
    { body: {} },
  );
  assert.equal(slowRes.statusCode, 200, slowRes.payload);
  assert.ok(json(slowRes).data.warnings.some((item: string) => item.includes('预览超时')));
});

test('多仓索引与非法模板/非 TVBox 错误', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const multi = seedResource(context.db, {
    name: 'Multi Repo',
    slug: 'multi-repo',
    kind: 'tvbox_json',
    content: JSON.stringify({ urls: [{ name: 'A', url: 'http://1.1.1.1/a.json' }] }),
  });
  const preview = await context.request(
    'POST',
    `/api/v1/resources/${multi}/tvbox-templates/preview`,
    { body: {} },
  );
  assert.equal(preview.statusCode, 200);
  assert.equal(json(preview).data.multiRepo, true);
  assert.ok(json(preview).data.warnings.length >= 1);

  const bad = await context.request('POST', `/api/v1/resources/${multi}/tvbox-templates/preview`, {
    body: { epgTemplate: 'http://epg.example.test/{unknown}.xml' },
  });
  assert.equal(bad.statusCode, 422);
  assert.equal(json(bad).error.code, 'validation_failed');
  const rulesId = seedResource(context.db, { name: 'Rules Preview', slug: 'rules-preview-tvbox' });
  assert.equal(
    (
      await context.request('POST', `/api/v1/resources/${rulesId}/tvbox-templates/preview`, {
        body: {},
      })
    ).statusCode,
    400,
  );
});
