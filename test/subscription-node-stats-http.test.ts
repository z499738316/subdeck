/*
 * 订阅节点统计公开链路（4.9.0，H-01～H-11/H-14/H-17）：
 * 真实 server.js + 本机桩引擎 + 临时 DATA_DIR；统计异步，用轮询读库，不用固定 sleep。
 */
import assert from 'node:assert/strict';
import { Database } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import { ageCache } from './helpers/subscription-content-cache.ts';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';

const PREFIX = 'nqs-';
const SOURCE = 'nqs-source-a';
const MIHOMO_BODY = `proxies:\n  - {name: "🇭🇰 香港 01", type: ss, server: 192.0.2.1, port: 443, cipher: aes-128-gcm, password: nqs-pass}\n  - {name: "🇭🇰 香港 01 副本", type: shadowsocks, server: 192.0.2.1, port: 443, cipher: aes-128-gcm, password: nqs-pass}\n  - {name: "US 02", type: vmess, server: 192.0.2.2, port: 443, uuid: nqs-node-uuid}\n  - {name: "重复名", type: vmess, server: 192.0.2.3, port: 443, uuid: nqs-node-uuid-2}\n  - {name: "重复名", type: vmess, server: 192.0.2.4, port: 443, uuid: nqs-node-uuid-3}\n  - {name: "日本 05", type: trojan, server: 2001:db8::1, port: 443, password: nqs-pass-2}\n  - {name: "神秘节点", type: tuic, server: 192.0.2.5, port: 443, uuid: nqs-node-uuid-4, password: nqs-pass-3}\n  - {name: "缺端口", type: ss, server: 192.0.2.6, password: nqs-pass-4}\n`;
const SINGBOX_BODY = JSON.stringify({
  outbounds: [
    { type: 'selector', tag: 'select', outbounds: [] },
    { type: 'direct', tag: 'direct' },
    { type: 'block', tag: 'block' },
    { type: 'dns', tag: 'dns' },
    {
      type: 'shadowsocks',
      tag: '香港 1',
      server: '192.0.2.1',
      server_port: 8388,
      method: 'aes-128-gcm',
      password: 'nqs-pass',
    },
    {
      type: 'trojan',
      tag: '日本 2',
      server: '2001:db8::2',
      server_port: 443,
      password: 'nqs-pass-2',
    },
  ],
});

type RequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: string | Buffer;
  headers?: Record<string, string>;
  auth?: boolean;
};

type Aggregate = { id: number; slug: string; revision: number };

type QualityFormat = {
  format: string;
  change: { kind: string };
  latest: { protocolCounts: { ss: number }; partial: boolean };
  dropped: boolean;
};

type Quality = {
  latest: { format: string; nodeCount: number };
  formats: QualityFormat[];
};

type HttpResult = {
  status: number;
  headers: Record<string, string>;
  buffer: Buffer;
  text: string;
  body: { data: { aggregate: Aggregate; quality: Quality } };
};

type Instance = Omit<Awaited<ReturnType<typeof startSyntheticInstance>>, 'request'> & {
  request: (pathname: string, options?: RequestOptions) => Promise<HttpResult>;
};

type StubState = {
  subscriptions: Array<Record<string, unknown>>;
  collections: Array<Record<string, unknown>>;
  requests: Array<{
    method: string | undefined;
    pathname: string;
    search: string;
    body: Record<string, unknown> | null;
  }>;
  behavior: { kind?: string; status?: number; body?: string; message?: string } | null;
  downloadBody?: string;
  downloadBodies?: Record<string, string>;
};

type Stub = Omit<Awaited<ReturnType<typeof startSubstoreStub>>, 'state'> & { state: StubState };

type StatsRow = Record<string, unknown>;

let stub: Stub | null = null;
let instance: Instance | null = null;
const created: Aggregate[] = [];

// 批次 10j：模块级夹具在 before/after 装配；访问器给出非空视图（未启动即失败）。
function getStub(): Stub {
  assert.ok(stub, 'stub 未启动');
  return stub;
}

function getInstance(): Instance {
  assert.ok(instance, 'instance 未启动');
  return instance;
}

// 批次 10j：downloadBodies 在 setup 中装配；缺失即失败（与直接解引用等价的显式守卫）。
function requireDownloadBodies(stubValue: Stub): Record<string, string> {
  assert.ok(stubValue.state.downloadBodies, 'downloadBodies 未设置');
  return stubValue.state.downloadBodies;
}

async function setup() {
  stub = await startSubstoreStub({ subscriptions: [{ name: SOURCE }] });
  stub.state.downloadBody = MIHOMO_BODY;
  stub.state.downloadBodies = { singbox: SINGBOX_BODY, ClashMeta: MIHOMO_BODY };
  instance = await startSyntheticInstance({
    preload: false,
    env: { SUBSTORE_API_URL: stub.origin },
  });
  await instance.login();
}

async function request(path: string, options: RequestOptions = {}) {
  return getInstance().request(path, options);
}

async function createAggregate(name: string, extra: Record<string, unknown> = {}) {
  const result = await request('/api/v1/aggregates', {
    method: 'POST',
    body: { name, kind: 'substore', subscriptions: [SOURCE], ...extra },
  });
  assert.equal(result.status, 201, result.text);
  created.push(result.body.data.aggregate);
  return result.body.data.aggregate;
}

function readRows(sql: string, params: SQLInputValue[]) {
  const db = new Database(getInstance().dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

function statsRows(aggregateId: number) {
  return readRows(
    `SELECT format, stats_at, node_count, dedupe_count, duplicate_count,
            protocol_counts, region_counts, partial, member_sequence
       FROM subscription_node_stats WHERE aggregate_id = ? ORDER BY id ASC`,
    [Number(aggregateId)],
  );
}

function failureRows(aggregateId: number) {
  return readRows(
    'SELECT format, last_failure, last_attempt_at FROM subscription_node_stats_state WHERE aggregate_id = ?',
    [Number(aggregateId)],
  );
}

async function waitForStats(
  aggregateId: number,
  predicate: (rows: StatsRow[]) => boolean = (rows) => rows.length > 0,
  timeoutMs = 5000,
) {
  const deadline = Date.now() + timeoutMs;
  let rows = statsRows(aggregateId);
  while (!predicate(rows) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    rows = statsRows(aggregateId);
  }
  return rows;
}

function publicGet(
  path: string,
  extra: { method?: string; headers?: Record<string, string> } = {},
) {
  return request(path, { auth: false, ...extra });
}

function subdeckHeaders(response: HttpResult) {
  return Object.keys(response.headers)
    .filter((name) => name.startsWith('x-subdeck-'))
    .sort();
}

const BASE_SUBDECK_HEADERS = ['x-subdeck-cache', 'x-subdeck-format', 'x-subdeck-mode'];

test.before(async () => {
  await setup();
});

test.after(async () => {
  if (instance) await instance.dispose();
  if (stub) await stub.close();
});

test.afterEach(() => {
  getStub().setBehavior(null);
  getStub().state.downloadBody = MIHOMO_BODY;
  getStub().state.downloadBodies = { singbox: SINGBOX_BODY, ClashMeta: MIHOMO_BODY };
  getStub().resetRequests();
});

test('H-01 默认 mihomo：公开正文/头不变，统计 8 节点且不新增公开头', async () => {
  const aggregate = await createAggregate(`${PREFIX}默认`);
  const response = await publicGet(`/sub/${aggregate.slug}`);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.text, MIHOMO_BODY);
  assert.equal(response.headers['x-subdeck-format'], 'mihomo');
  assert.equal(response.headers['x-subdeck-cache'], 'fresh');
  assert.equal(response.headers['access-control-allow-origin'], '*');
  assert.ok(response.headers.etag);
  assert.deepEqual(subdeckHeaders(response), BASE_SUBDECK_HEADERS);
  assert.ok(!JSON.stringify(response.headers).includes('node_count'));
  const rows = await waitForStats(aggregate.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].node_count, 8);
  assert.equal(rows[0].dedupe_count, 7);
  assert.equal(rows[0].duplicate_count, 1);
  const detail = await request(`/api/v1/aggregates/${aggregate.id}`);
  const quality = detail.body.data.quality;
  assert.equal(quality.latest.format, 'mihomo');
  assert.equal(quality.latest.nodeCount, 8);
  const mihomoFormat = quality.formats.find((item: QualityFormat) => item.format === 'mihomo');
  assert.ok(mihomoFormat, '缺少 mihomo 格式统计');
  assert.equal(mihomoFormat.change.kind, 'first');
  assert.equal(mihomoFormat.latest.protocolCounts.ss, 3);
});

test('H-02/H-03 sing-box 独立统计；clash/meta/ClashMeta 归 mihomo 不新增行', async () => {
  const aggregate = await createAggregate(`${PREFIX}多格式`);
  await publicGet(`/sub/${aggregate.slug}?target=singbox`);
  await waitForStats(aggregate.id, (rows) => rows.some((row) => row.format === 'singbox'));
  await publicGet(`/sub/${aggregate.slug}`);
  await waitForStats(aggregate.id, (rows) => rows.some((row) => row.format === 'mihomo'));
  for (const target of ['clash', 'meta', 'ClashMeta', 'mihomo']) {
    const response = await publicGet(`/sub/${aggregate.slug}?target=${target}`);
    assert.equal(response.status, 200, response.text);
    assert.equal(response.headers['x-subdeck-format'], 'mihomo');
  }
  const rows = statsRows(aggregate.id);
  assert.deepEqual(rows.map((row) => row.format).sort(), ['mihomo', 'singbox']);
  const singbox = rows.find((row) => row.format === 'singbox');
  assert.ok(singbox, '缺少 singbox 统计行');
  assert.equal(singbox.node_count, 2);
  assert.equal(singbox.protocol_counts, JSON.stringify({ ss: 1, trojan: 1 }));
});

test('H-04 不支持格式不解析、不写状态、不覆盖已有统计', async () => {
  const aggregate = await createAggregate(`${PREFIX}不支持`);
  await publicGet(`/sub/${aggregate.slug}`);
  const before = await waitForStats(aggregate.id);
  for (const target of [
    'json',
    'stash',
    'surfboard',
    'surge',
    'surgemac',
    'loon',
    'egern',
    'shadowrocket',
    'quantumultx',
    'v2ray',
    'uri',
    'default',
  ]) {
    const response = await publicGet(`/sub/${aggregate.slug}?target=${target}`);
    assert.equal(response.status, 200, `${target}: ${response.text}`);
    assert.deepEqual(subdeckHeaders(response), BASE_SUBDECK_HEADERS);
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(statsRows(aggregate.id), before);
  assert.ok(failureRows(aggregate.id).every((row) => row.last_failure === null));
});

test('H-05 未知 target/停用/过期/全停用/引擎失败不统计', async () => {
  const aggregate = await createAggregate(`${PREFIX}错误`);
  const unknown = await publicGet(`/sub/${aggregate.slug}?target=foo`);
  assert.equal(unknown.status, 400);
  assert.equal(unknown.text, 'Unsupported Format');
  await request(`/api/v1/aggregates/${aggregate.id}/enabled`, {
    method: 'PUT',
    body: { enabled: false },
    headers: { 'if-match': `"rev-${aggregate.revision}"` },
  });
  assert.equal((await publicGet(`/sub/${aggregate.slug}`)).status, 404);
  assert.equal(statsRows(aggregate.id).length, 0);
  assert.deepEqual(failureRows(aggregate.id), []);

  const disabledSource = await createAggregate(`${PREFIX}全停用`);
  await request(`/api/v1/subscriptions/${subscriptionIdForName(SOURCE)}/enabled`, {
    method: 'PUT',
    body: { enabled: false },
  });
  const allDisabled = await publicGet(`/sub/${disabledSource.slug}`);
  assert.equal(allDisabled.status, 503);
  assert.equal(allDisabled.text, 'All Subscriptions Disabled');
  await request(`/api/v1/subscriptions/${subscriptionIdForName(SOURCE)}/enabled`, {
    method: 'PUT',
    body: { enabled: true },
  });

  for (const status of [400, 401, 404, 503]) {
    getStub().setBehavior({ kind: 'http-error', status });
    const failed = await publicGet(`/sub/${disabledSource.slug}`);
    assert.ok([400, 502].includes(failed.status), `${status} -> ${failed.status}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(statsRows(disabledSource.id).length, 0);
  assert.deepEqual(failureRows(disabledSource.id), []);
});

test('H-06/H-07 stale/fresh/304/HEAD 不新增统计', async () => {
  const aggregate = await createAggregate(`${PREFIX}缓存`);
  await publicGet(`/sub/${aggregate.slug}`);
  const before = await waitForStats(aggregate.id);
  const fresh = await publicGet(`/sub/${aggregate.slug}`);
  assert.equal(fresh.headers['x-subdeck-cache'], 'fresh');
  const ifNoneMatch = await publicGet(`/sub/${aggregate.slug}`, {
    headers: { 'if-none-match': fresh.headers.etag },
  });
  assert.equal(ifNoneMatch.status, 304);
  const head = await publicGet(`/sub/${aggregate.slug}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  getStub().setBehavior({ kind: 'http-error', status: 503 });
  ageCache(getInstance(), aggregate.id, 'mihomo', 60_000);
  const stale = await publicGet(`/sub/${aggregate.slug}`);
  assert.equal(stale.headers['x-subdeck-cache'], 'stale');
  assert.ok(Number(stale.headers['x-subdeck-cache-age']) >= 60);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(statsRows(aggregate.id), before);
});

test('H-09 部分结果：标记 partial 且不触发骤降', async () => {
  const aggregate = await createAggregate(`${PREFIX}部分`);
  getStub().setBehavior({ kind: 'http-error', status: 500, skipWhenIgnoreFailedRemoteSub: true });
  const response = await publicGet(`/sub/${aggregate.slug}`);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.text, MIHOMO_BODY);
  const rows = await waitForStats(aggregate.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].partial, 1);
  const detail = await request(`/api/v1/aggregates/${aggregate.id}`);
  const view = detail.body.data.quality.formats.find(
    (item: QualityFormat) => item.format === 'mihomo',
  );
  assert.ok(view, '缺少 mihomo 格式统计');
  assert.equal(view.latest.partial, true);
  assert.equal(view.dropped, false);
});

test('H-10 非法 YAML：公开 200 原样返回，统计 parse_failed 且不写历史点', async () => {
  const aggregate = await createAggregate(`${PREFIX}非法`);
  getStub().state.downloadBody = 'proxies: [unclosed\n';
  requireDownloadBodies(getStub()).ClashMeta = 'proxies: [unclosed\n';
  const response = await publicGet(`/sub/${aggregate.slug}`);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.text, 'proxies: [unclosed\n');
  const failures = await (async () => {
    const deadline = Date.now() + 5000;
    let rows = failureRows(aggregate.id);
    while (!rows.some((row) => row.last_failure === 'parse_failed') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      rows = failureRows(aggregate.id);
    }
    return rows;
  })();
  const mihomoFailure = failures.find((row) => row.format === 'mihomo');
  assert.ok(mihomoFailure, '缺少 mihomo 失败行');
  assert.equal(mihomoFailure.last_failure, 'parse_failed');
  assert.equal(statsRows(aggregate.id).length, 0);
});

test('H-11 超过 5 MiB：too_large，不解析且公开正文不变', async () => {
  const aggregate = await createAggregate(`${PREFIX}超大`);
  const huge = `proxies: []\n# ${'x'.repeat(5 * 1024 * 1024)}\n`;
  getStub().state.downloadBody = huge;
  requireDownloadBodies(getStub()).ClashMeta = huge;
  const response = await publicGet(`/sub/${aggregate.slug}`);
  assert.equal(response.status, 200);
  assert.equal(response.text, huge);
  const deadline = Date.now() + 5000;
  let rows = failureRows(aggregate.id);
  while (!rows.some((row) => row.last_failure === 'too_large') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    rows = failureRows(aggregate.id);
  }
  const tooLarge = rows.find((row) => row.format === 'mihomo');
  assert.ok(tooLarge, '缺少 mihomo 失败行');
  assert.equal(tooLarge.last_failure, 'too_large');
  assert.equal(statsRows(aggregate.id).length, 0);
});

test('H-14 并发触发：同组合只产生一个统计点，不额外请求引擎', async () => {
  const aggregate = await createAggregate(`${PREFIX}并发`);
  const options = [
    '',
    '?prettyYaml=true',
    '?noFlow=true',
    '?includeUnsupportedProxy=true',
    '?prettyYaml=true&noFlow=true',
    '?prettyYaml=true&includeUnsupportedProxy=true',
    '?noFlow=true&includeUnsupportedProxy=true',
    '?prettyYaml=true&noFlow=true&includeUnsupportedProxy=true',
    '?prettyYaml=true&noFlow=true&includeUnsupportedProxy=true&x=1',
    '?prettyYaml=true&noFlow=false&includeUnsupportedProxy=true',
  ];
  const responses = await Promise.all(
    options.map((query) => publicGet(`/sub/${aggregate.slug}${query}`)),
  );
  for (const response of responses) assert.equal(response.status, 200, response.text);
  const rows = await waitForStats(aggregate.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].node_count, 8);
  const downloads = getStub().requestsFor('/download/collection/');
  assert.ok(downloads.length <= options.length);
});

test('H-17 统计不额外请求订阅引擎', async () => {
  const aggregate = await createAggregate(`${PREFIX}计数`);
  await publicGet(`/sub/${aggregate.slug}`);
  await waitForStats(aggregate.id);
  const initial = getStub().requestsFor('/download/collection/').length;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(getStub().requestsFor('/download/collection/').length, initial);
  assert.equal(initial, 1);
});
