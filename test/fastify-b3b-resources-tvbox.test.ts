/* B3b-AC-05 resources TVBox 模板校验/更新/预览（缓存 + 抓取 + 截断/掩码）。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertNoStore,
  auditRows,
  closeB3b,
  createB3bApp,
  findForbiddenKeys,
  json,
  tableCount,
} from './helpers/b3b-app.ts';
import { seedAiResource, seedResource, seedUpstreamKey } from './helpers/b3b-seed.ts';
import { fetchFailing, fetchReturning, textResponse } from './helpers/b3b-resources-fixtures.ts';
import { decryptCiphertext } from '../src/platform/crypto.js';
import { allocateResourceSlugV3 } from '../src/modules/b3b/resources/repository.js';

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

const FORBIDDEN = [
  'accessToken',
  'accessTokenMask',
  'apiKey',
  'keyCipher',
  'key_cipher',
  'mergedInto',
  'merged_into',
];
const IDENTITY_KEYS = new Set(['id', 'slug', 'name', 'revision', 'createdAt', 'updatedAt']);

function requireKey(context: Context): Buffer {
  const key = context.key;
  if (key === null) throw new Error('B3b 临时实例缺少 secret.key');
  return key;
}

function comparableView(view: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(view).filter(([key]) => !IDENTITY_KEYS.has(key)));
}

async function viewOfResource(context: Context, id: number) {
  const res = await context.request('GET', `/api/v1/resources/${id}`);
  assert.equal(res.statusCode, 200, res.payload);
  return json(res).data as Record<string, unknown>;
}

async function duplicateSeeded(context: Context, slug: string, name: string) {
  const sourceId = seedResource(context.db, { slug, name, kind: 'raw', content: 'fixture-body' });
  const res = await context.request('POST', `/api/v1/resources/${sourceId}/duplicate`);
  assert.equal(res.statusCode, 201, res.payload);
  return json(res).data.resource as { id: number; slug: string; name: string };
}

function hasControlChar(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function keyRows(db: Context['db'], resourceId: number) {
  return db
    .prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ? ORDER BY sort ASC, id ASC')
    .all(resourceId) as Array<Record<string, unknown>>;
}

function assertCopiedKeys(
  db: Context['db'],
  key: Buffer,
  sourceId: number,
  copyId: number,
  plaintexts: string[],
) {
  const sourceKeys = keyRows(db, sourceId);
  const copiedKeys = keyRows(db, copyId);
  assert.equal(sourceKeys.length, plaintexts.length);
  assert.equal(copiedKeys.length, plaintexts.length);
  copiedKeys.forEach((row, index) => {
    const from = sourceKeys[index];
    assert.notEqual(row.id, from.id);
    assert.equal(row.resource_id, copyId);
    for (const field of ['name', 'key_prefix', 'enabled', 'weight', 'sort']) {
      assert.equal(row[field], from[field], field);
    }
    assert.equal(typeof row.key_cipher, 'string');
    assert.ok(String(row.key_cipher).length > 0);
    assert.notEqual(row.key_cipher, from.key_cipher, '副本密钥应为独立重新加密的密文');
    const decrypted = decryptCiphertext(key, row.key_cipher as string);
    assert.equal(decrypted, plaintexts[index]);
    assert.equal(decrypted, decryptCiphertext(key, from.key_cipher as string));
  });
  return copiedKeys;
}

function dbSnapshot(db: Context['db'], sourceId: number) {
  return {
    resources: tableCount(db, 'resources'),
    keys: tableCount(db, 'ai_upstream_keys'),
    versions: tableCount(db, 'resource_versions'),
    audits: tableCount(db, 'audit_logs'),
    source: db.prepare('SELECT * FROM resources WHERE id = ?').get(sourceId),
  };
}

function assertNoOpenTransaction(db: Context['db']) {
  db.exec('BEGIN IMMEDIATE');
  db.exec('ROLLBACK');
}

function assertDuplicateAudit(
  db: Context['db'],
  sourceId: number,
  copy: { id: number; name: string },
) {
  const audits = auditRows(db, 'resource.duplicate');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].target_id, copy.id);
  assert.equal(audits[0].target_name, copy.name);
  assert.deepEqual(JSON.parse(audits[0].detail), { sourceId, version: 1 });
  return audits[0];
}

function assertVersionRecord(db: Context['db'], copyId: number) {
  const version = db
    .prepare(
      'SELECT version_no, source, actor, payload_encrypted FROM resource_versions WHERE resource_id = ?',
    )
    .get(copyId) as {
    version_no: number;
    source: string;
    actor: string;
    payload_encrypted: string;
  };
  assert.equal(version.version_no, 1);
  assert.equal(version.source, 'manual');
  assert.equal(version.actor, 'admin');
  return version;
}

test('复制 TVBox 资源：保留 EPG/台标模板与全部配置', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const epg = 'http://epg.example.test/{name}.xml';
  const logo = 'http://logo.example.test/{id}.png';
  const content = JSON.stringify({
    sites: [{ key: 'site-1', name: 'Site 1', type: 3, api: 'http://1.1.1.1/api' }],
    lives: [],
  });
  const sourceId = tvboxResource(context, {
    name: 'TVBox Copy Source',
    slug: 'tvbox-copy-source',
    revision: 5,
    content,
    description: 'copy fixture',
    enabled: 0,
    interval: 1800,
    source_url: 'https://upstream.example.test/tvbox.json',
    source_auto_update: 0,
    source_interval: 3600,
    tvbox_epg_template: epg,
    tvbox_logo_template: logo,
  });
  const source = await viewOfResource(context, sourceId);
  const res = await context.request('POST', `/api/v1/resources/${sourceId}/duplicate`);
  assert.equal(res.statusCode, 201, res.payload);
  const body = json(res);
  const copy = body.data.resource;
  assert.equal(res.headers.location, `/api/v1/resources/${copy.id}`);
  assert.equal(copy.revision, 1);
  assert.deepEqual(copy.tvbox, { epgTemplate: epg, logoTemplate: logo });
  assert.deepEqual(copy.tvbox, source.tvbox);
  assert.deepEqual(comparableView(copy), comparableView(source));
  assert.deepEqual(findForbiddenKeys(body, FORBIDDEN), []);
  const row = context.db
    .prepare(
      'SELECT tvbox_epg_template, tvbox_logo_template, merged_into FROM resources WHERE id = ?',
    )
    .get(copy.id) as {
    tvbox_epg_template: string;
    tvbox_logo_template: string;
    merged_into: null;
  };
  assert.equal(row.tvbox_epg_template, epg);
  assert.equal(row.tvbox_logo_template, logo);
  assert.equal(row.merged_into, null);
  const audits = auditRows(context.db, 'resource.duplicate');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].target_id, copy.id);
  assert.equal(audits[0].target_name, copy.name);
  assert.deepEqual(JSON.parse(audits[0].detail), { sourceId, version: 1 });
  assert.equal(audits[0].detail.includes('epg.example.test'), false);
  assert.equal(audits[0].detail.includes('logo.example.test'), false);
  const version = context.db
    .prepare('SELECT version_no, source, actor FROM resource_versions WHERE resource_id = ?')
    .get(copy.id) as { version_no: number; source: string; actor: string };
  assert.deepEqual({ ...version }, { version_no: 1, source: 'manual', actor: 'admin' });
});

test('复制 TVBox 空模板：保留空串且重复复制均成功', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const sourceId = tvboxResource(context, { name: 'TVBox Empty Copy', slug: 'tvbox-empty-copy' });
  const source = await viewOfResource(context, sourceId);
  assert.deepEqual(source.tvbox, { epgTemplate: '', logoTemplate: '' });
  const first = await context.request('POST', `/api/v1/resources/${sourceId}/duplicate`);
  const second = await context.request('POST', `/api/v1/resources/${sourceId}/duplicate`);
  const copies = [first, second].map((res) => {
    assert.equal(res.statusCode, 201, res.payload);
    return json(res).data.resource;
  });
  assert.notEqual(copies[0].id, copies[1].id);
  assert.notEqual(copies[0].slug, copies[1].slug);
  for (const copy of copies) {
    assert.notEqual(copy.id, sourceId);
    assert.equal(copy.name, 'TVBox Empty Copy 副本');
    assert.deepEqual(copy.tvbox, { epgTemplate: '', logoTemplate: '' });
    assert.deepEqual(comparableView(copy), comparableView(source));
    const row = context.db
      .prepare('SELECT tvbox_epg_template, tvbox_logo_template FROM resources WHERE id = ?')
      .get(copy.id) as { tvbox_epg_template: string; tvbox_logo_template: string };
    assert.equal(row.tvbox_epg_template, '');
    assert.equal(row.tvbox_logo_template, '');
  }
  const audits = auditRows(context.db, 'resource.duplicate');
  assert.equal(audits.length, 2);
  for (const audit of audits) {
    assert.deepEqual(JSON.parse(audit.detail), { sourceId, version: 1 });
  }
});

test('复制名称归一：80/79/10 字符截断并保留副本后缀', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const cases = [
    { name: 'A'.repeat(80), expected: `${'A'.repeat(77)} 副本`, slug: 'name-80' },
    { name: 'B'.repeat(79), expected: `${'B'.repeat(77)} 副本`, slug: 'name-79' },
    { name: 'C'.repeat(10), expected: `${'C'.repeat(10)} 副本`, slug: 'name-10' },
  ];
  for (const item of cases) {
    const copy = await duplicateSeeded(context, item.slug, item.name);
    assert.ok(copy.name.length <= 80, copy.name);
    assert.ok(copy.name.endsWith(' 副本'));
    assert.equal(copy.name, item.expected);
  }
  const copy = await duplicateSeeded(context, 'name-repeat', '重复名称');
  assert.equal(copy.name, '重复名称 副本');
  const created = await context.request('POST', '/api/v1/resources', {
    body: {
      name: copy.name,
      slug: 'same-name-create',
      kind: 'rules',
      content: 'DOMAIN,fixture.example.test,PROXY',
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  assert.equal(json(created).data.resource.name, copy.name);
});

test('复制名称归一：空/空白/控制字符/超长旧名称产出合法名称', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const cases = [
    { name: '', expected: '未命名资源 副本', slug: 'legacy-empty' },
    { name: '   \t\n  ', expected: '未命名资源 副本', slug: 'legacy-space' },
    { name: '\u0000Bad\u0001 Name\u007f', expected: 'Bad Name 副本', slug: 'legacy-control' },
    { name: '  padded name  ', expected: 'padded name 副本', slug: 'legacy-padded' },
    { name: 'D'.repeat(120), expected: `${'D'.repeat(77)} 副本`, slug: 'legacy-overlong' },
  ];
  for (const item of cases) {
    const copy = await duplicateSeeded(context, item.slug, item.name);
    assert.equal(copy.name, item.expected);
    assert.ok(copy.name.length > 0 && copy.name.length <= 80);
    assert.equal(hasControlChar(copy.name), false);
    assert.ok(copy.name.endsWith(' 副本'));
    const stored = context.db.prepare('SELECT name FROM resources WHERE id = ?').get(copy.id) as {
      name: string;
    };
    assert.equal(stored.name, item.expected);
  }
  const source = context.db
    .prepare("SELECT name FROM resources WHERE slug = 'legacy-empty'")
    .get() as { name: string };
  assert.equal(source.name, '');
});

test('复制 AI 资源：密钥独立可解密、响应/审计/日志无密文与明文', async (t) => {
  const logs: unknown[] = [];
  const context = (await createB3bApp({
    internalErrorSink: (record: unknown) => logs.push(record),
  })) as Context;
  t.after(() => closeB3b(context));
  const key = requireKey(context);
  const sourceId = seedAiResource(context.db, {
    name: 'AI Copy Source',
    slug: 'ai-copy-source',
    revision: 3,
  });
  const plainA = 'fixture-duplicate-key-alpha-sentinel';
  const plainB = 'fixture-duplicate-key-beta-sentinel';
  const keyA = seedUpstreamKey(context.db, key, sourceId, plainA, {
    name: 'Primary',
    weight: 7,
    sort: 2,
  });
  const keyB = seedUpstreamKey(context.db, key, sourceId, plainB, {
    name: 'Backup',
    enabled: 0,
    weight: 20,
    sort: 5,
  });
  const source = await viewOfResource(context, sourceId);
  const res = await context.request('POST', `/api/v1/resources/${sourceId}/duplicate`);
  assert.equal(res.statusCode, 201, res.payload);
  const body = json(res);
  const copy = body.data.resource;
  assert.notEqual(copy.id, sourceId);
  assert.equal(copy.revision, 1);
  assert.equal(copy.ai.hasKey, true);
  assert.deepEqual(comparableView(copy), comparableView(source));
  assert.deepEqual(findForbiddenKeys(body, FORBIDDEN), []);
  assertCopiedKeys(context.db, key, sourceId, copy.id, [plainA, plainB]);
  const audit = assertDuplicateAudit(context.db, sourceId, copy);
  const version = assertVersionRecord(context.db, copy.id);
  const serialized = JSON.stringify({
    body,
    audit,
    logs,
    versionPayload: version.payload_encrypted,
  });
  for (const secret of [plainA, plainB, keyA.cipher, keyB.cipher]) {
    assert.equal(serialized.includes(secret), false);
  }
  assert.equal(logs.length, 0);
  assert.equal(res.payload.includes('key_cipher'), false);
});

test('复制事务回滚：AI 密钥写入失败无半写且恢复后可复制', async (t) => {
  const logs: unknown[] = [];
  const context = (await createB3bApp({
    internalErrorSink: (record: unknown) => logs.push(record),
  })) as Context;
  t.after(() => closeB3b(context));
  const key = requireKey(context);
  const plain = 'fixture-rollback-key-sentinel';
  const sourceId = seedAiResource(context.db, { name: 'AI Rollback', slug: 'ai-rollback' });
  const keyInfo = seedUpstreamKey(context.db, key, sourceId, plain, { name: 'Rollback Key' });
  const before = dbSnapshot(context.db, sourceId);
  context.db.exec(
    'CREATE TEMP TRIGGER fail_dup_upstream_keys BEFORE INSERT ON ai_upstream_keys ' +
      "BEGIN SELECT RAISE(ABORT, 'boom'); END;",
  );
  let res: HttpResult | undefined;
  try {
    res = await context.request('POST', `/api/v1/resources/${sourceId}/duplicate`);
    assertNoOpenTransaction(context.db);
  } finally {
    context.db.exec('DROP TRIGGER IF EXISTS fail_dup_upstream_keys');
  }
  assert.ok(res);
  assert.equal(res.statusCode, 500, res.payload);
  assert.equal(json(res).error.code, 'internal_error');
  assert.equal(json(res).error.message, '服务器内部错误');
  assert.equal(res.payload.includes('boom'), false);
  assert.equal(res.payload.includes('SQLITE'), false);
  assert.deepEqual(dbSnapshot(context.db, sourceId), before);
  const serialized = JSON.stringify({ payload: res.payload, logs });
  assert.equal(serialized.includes(plain), false);
  assert.equal(serialized.includes(keyInfo.cipher), false);
  const retry = await context.request('POST', `/api/v1/resources/${sourceId}/duplicate`);
  assert.equal(retry.statusCode, 201, retry.payload);
  const copy = json(retry).data.resource;
  assert.equal(copy.ai.hasKey, true);
  const copied = keyRows(context.db, copy.id);
  assert.equal(copied.length, 1);
  assert.equal(decryptCiphertext(key, copied[0].key_cipher as string), plain);
});

test('复制事务回滚：TVBox 模板行插入失败无半写且恢复后可复制', async (t) => {
  const logs: unknown[] = [];
  const context = (await createB3bApp({
    internalErrorSink: (record: unknown) => logs.push(record),
  })) as Context;
  t.after(() => closeB3b(context));
  const epg = 'http://epg.example.test/{name}.xml';
  const logo = 'http://logo.example.test/{id}.png';
  const sourceId = tvboxResource(context, {
    name: 'TVBox Rollback',
    slug: 'tvbox-rollback',
    tvbox_epg_template: epg,
    tvbox_logo_template: logo,
  });
  const before = dbSnapshot(context.db, sourceId);
  context.db.exec(
    'CREATE TEMP TRIGGER fail_dup_resource_insert BEFORE INSERT ON resources ' +
      "BEGIN SELECT RAISE(ABORT, 'boom'); END;",
  );
  let res: HttpResult | undefined;
  try {
    res = await context.request('POST', `/api/v1/resources/${sourceId}/duplicate`);
    assertNoOpenTransaction(context.db);
  } finally {
    context.db.exec('DROP TRIGGER IF EXISTS fail_dup_resource_insert');
  }
  assert.ok(res);
  assert.equal(res.statusCode, 500, res.payload);
  assert.equal(json(res).error.code, 'internal_error');
  assert.equal(res.payload.includes('boom'), false);
  assert.equal(res.payload.includes('epg.example.test'), false);
  assert.deepEqual(dbSnapshot(context.db, sourceId), before);
  assert.equal(JSON.stringify({ payload: res.payload, logs }).includes(epg), false);
  const retry = await context.request('POST', `/api/v1/resources/${sourceId}/duplicate`);
  assert.equal(retry.statusCode, 201, retry.payload);
  const copy = json(retry).data.resource;
  assert.deepEqual(copy.tvbox, { epgTemplate: epg, logoTemplate: logo });
  const row = context.db
    .prepare('SELECT tvbox_epg_template, tvbox_logo_template FROM resources WHERE id = ?')
    .get(copy.id) as { tvbox_epg_template: string; tvbox_logo_template: string };
  assert.equal(row.tvbox_epg_template, epg);
  assert.equal(row.tvbox_logo_template, logo);
});

test('复制 slug：分配耗尽 409 与显式 slug 冲突 409', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  assert.throws(
    () =>
      allocateResourceSlugV3(context.db, {
        kind: 'rules',
        ruleType: 'proxy',
        exists: () => true,
      }),
    (err: unknown) => {
      const error = err as { status?: number; message?: string; extra?: { code?: string } };
      assert.equal(error.status, 409);
      assert.equal(error.extra?.code, 'conflict');
      assert.equal(error.message, '公开链接生成冲突过多，请稍后重试');
      return true;
    },
  );
  const body = {
    name: 'Slug Conflict Source',
    slug: 'duplicate-slug-conflict',
    kind: 'rules',
    content: 'DOMAIN,fixture.example.test,PROXY',
  };
  const created = await context.request('POST', '/api/v1/resources', { body });
  assert.equal(created.statusCode, 201, created.payload);
  const conflict = await context.request('POST', '/api/v1/resources', {
    body: { ...body, name: 'Slug Conflict Copy' },
  });
  assert.equal(conflict.statusCode, 409, conflict.payload);
  assert.equal(json(conflict).error.code, 'conflict');
  assert.equal(json(conflict).error.message, '该公开链接已被使用');
  assert.equal(tableCount(context.db, 'resources'), 1);
});

test('复制非 TVBox 资源：规则/OPML/raw 等价与缺失 404', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const opmlContent = JSON.stringify({
    version: '2.0',
    title: 'Dup OPML',
    feeds: [{ title: 'Feed', xmlUrl: 'https://feeds.example.test/rss.xml' }],
  });
  const cases = [
    {
      slug: 'dup-rules',
      name: 'Duplicate Rules',
      kind: 'rules',
      rule_type: 'replace',
      behavior: 'classical',
      format: 'yaml',
      content: 'rules:\n  - DOMAIN-SUFFIX,dup.example.test,PROXY\n',
      description: 'rules fixture',
      enabled: 0,
    },
    {
      slug: 'dup-opml',
      name: 'Duplicate OPML',
      kind: 'opml',
      behavior: 'classical',
      format: 'json',
      content: opmlContent,
    },
    {
      slug: 'dup-raw',
      name: 'Duplicate Raw',
      kind: 'raw',
      behavior: 'classical',
      format: 'text',
      content: 'raw fixture body\n',
      source_url: 'https://upstream.example.test/raw.txt',
      source_auto_update: 0,
      source_interval: 7200,
    },
  ];
  for (const item of cases) {
    const sourceId = seedResource(context.db, item);
    const source = await viewOfResource(context, sourceId);
    const res = await context.request('POST', `/api/v1/resources/${sourceId}/duplicate`);
    assert.equal(res.statusCode, 201, res.payload);
    const body = json(res);
    const copy = body.data.resource;
    assert.notEqual(copy.id, sourceId);
    assert.deepEqual(comparableView(copy), comparableView(source));
    assert.deepEqual(findForbiddenKeys(body, FORBIDDEN), []);
  }
  const missing = await context.request('POST', '/api/v1/resources/999999/duplicate');
  assert.equal(missing.statusCode, 404, missing.payload);
  assert.equal(json(missing).error.code, 'not_found');
});
