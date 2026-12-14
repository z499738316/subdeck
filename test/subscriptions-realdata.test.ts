// P3 订阅域真库只读副本测试：真实 master 复制到临时 DATA_DIR 后启动隔离实例。
// 红线：不写 master、不读/输出 secret.key 内容、不触网（仅放行本机 Sub-Store 桩引擎）；
// 真实 slug/name/url/token/key/host/content 只比较 SHA256，失败消息只给字段路径与计数。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import {
  REALTEST_DIR_ENV,
  assertExpectedMaster,
  realtestDirFromEnv,
  startRealCopyInstance,
} from './helpers/realtest-instance.ts';

type RealCopy = NonNullable<Awaited<ReturnType<typeof startRealCopyInstance>>>;
type Instance = RealCopy['instance'];
type StubState = {
  subscriptions: Array<Record<string, unknown>>;
  requests: Array<{ method: string | undefined; pathname: string; search: string }>;
  downloadBody?: string;
  downloadBodies?: Record<string, string>;
};
type Stub = Omit<Awaited<ReturnType<typeof startSubstoreStub>>, 'state'> & { state: StubState };
type Counts = Record<string, number>;
type Fingerprint = { resources: string[]; aggregates: string[] };
type PublicResult = {
  status: number;
  headers: Record<string, string | undefined>;
  buffer?: { length: number };
  text: string;
};
type PublicGetOptions = { method?: string; headers?: Record<string, string> };
type TokenRow = { name: string; secret_encrypted: string };
type SubscriptionListItem = {
  name?: string;
  url?: string;
  hasAccessToken?: boolean;
  accessTokenMask?: string;
  link?: { hidden?: boolean; publicPath?: string };
};
type DecryptSecret = (payload: string) => string | null;

const masterDir = realtestDirFromEnv();
const skip = masterDir ? false : `${REALTEST_DIR_ENV} 未设置（测试阶段必须设置并 0 skip）`;
const prefix = `p3-${crypto.randomBytes(4).toString('hex')}-`;
const TOKEN = `${prefix}token-0123456789`;

const SUB_FORMATS = [
  ['json', 'JSON'],
  ['stash', 'Stash'],
  ['mihomo', 'ClashMeta'],
  ['surfboard', 'Surfboard'],
  ['surge', 'Surge'],
  ['surgemac', 'SurgeMac'],
  ['loon', 'Loon'],
  ['egern', 'Egern'],
  ['shadowrocket', 'V2Ray'],
  ['quantumultx', 'QuantumultX'],
  ['singbox', 'singbox'],
  ['v2ray', 'V2Ray'],
  ['uri', 'URI'],
  ['default', ''],
];
const SUB_FORMAT_ALIASES = [
  ['meta', 'mihomo', 'ClashMeta'],
  ['clash', 'mihomo', 'ClashMeta'],
  ['base64', 'default', ''],
  ['通用', 'default', ''],
];

const createdSubscriptions = new Set<string>();
const createdLinkPaths = new Set<string>();

let stub: Stub | null = null;
let real: RealCopy | null = null;
let instance: Instance | null = null;
let initial: Counts = {};
let baselineRows: Fingerprint = { resources: [], aggregates: [] };
let tempDataDir = '';

// 批次 10j：模块级夹具在 before 装配；访问器给出非空视图（未启动即失败）。
function getStub(): Stub {
  assert.ok(stub, 'stub 未启动');
  return stub;
}

function getReal(): RealCopy {
  assert.ok(real, 'real 未启动');
  return real;
}

function getInstance(): Instance {
  assert.ok(instance, 'instance 未启动');
  return instance;
}

// 批次 10j：downloadBodies 在 before 装配；缺失即失败（与直接解引用等价的显式守卫）。
function requireDownloadBodies(stubValue: Stub): Record<string, string> {
  assert.ok(stubValue.state.downloadBodies, 'downloadBodies 未设置');
  return stubValue.state.downloadBodies;
}

function digest(value: unknown) {
  return crypto
    .createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value ?? null))
    .digest('hex');
}

/** 真实值只比较摘要；失败消息固定为字段路径，不包含实际值。 */
function expectSameRealValue(actual: unknown, expected: unknown, label: string) {
  assert.equal(digest(actual), digest(expected), label);
}

function dbCounts() {
  const count = (table: string, where = '') =>
    Number(getInstance().query.get(`SELECT COUNT(*) AS n FROM ${table} ${where}`).n);
  return {
    resources: count('resources'),
    aggregates: count('aggregates'),
    hiddenAggregates: count('aggregates', 'WHERE hidden = 1'),
    visibleAggregates: count('aggregates', 'WHERE hidden = 0'),
    resourceVersions: count('resource_versions'),
    aggregateVersions: count('aggregate_versions'),
    settings: count('settings'),
    subscriptionTokens: count('subscription_access_tokens'),
    subscriptionStates: count('subscription_states'),
  };
}

function expectBaseline(counts: Counts, label = '基线') {
  for (const [key, value] of Object.entries(initial)) {
    assert.equal(counts[key], value, `${label} ${key}`);
  }
}

function tableFingerprint() {
  const pick = (table: string) =>
    getInstance()
      .query.all(`SELECT * FROM ${table} ORDER BY id`)
      .map((row: Record<string, unknown>) => `${row.id}:${digest(row)}`);
  return {
    resources: pick('resources'),
    aggregates: pick('aggregates'),
  };
}

function prefixLeftovers() {
  return {
    resources: Number(
      getInstance().query.get('SELECT COUNT(*) AS n FROM resources WHERE slug LIKE ?', [
        `${prefix}%`,
      ]).n,
    ),
    aggregates: Number(
      getInstance().query.get('SELECT COUNT(*) AS n FROM aggregates WHERE slug LIKE ?', [
        `${prefix}%`,
      ]).n,
    ),
    subscriptions: Number(
      getInstance().query.get(
        'SELECT COUNT(*) AS n FROM subscription_access_tokens WHERE name LIKE ?',
        [`${prefix}%`],
      ).n,
    ),
  };
}

async function publicGet(pathname: string, options: PublicGetOptions = {}) {
  return getInstance().request(pathname, { auth: false, ...options });
}

function expectPublicOk(result: PublicResult, label: string) {
  assert.equal(result.status, 200, label);
  assert.match(
    String(result.headers['content-type'] || ''),
    /^[a-z0-9.+-]+\//i,
    `${label} content-type`,
  );
  assert.equal(result.headers['cache-control'], 'no-cache', `${label} cache-control`);
  assert.equal(result.headers['access-control-allow-origin'], '*', `${label} CORS`);
  assert.equal(result.headers['x-content-type-options'], 'nosniff', `${label} nosniff`);
  assert.ok(result.headers.etag, `${label} etag`);
  assert.ok(result.buffer, `${label} 缺少响应正文`);
  assert.equal(Number(result.headers['content-length']), result.buffer.length, `${label} length`);
}

function expectNotFound(result: PublicResult, label: string) {
  assert.equal(result.status, 404, label);
  assert.ok(result.text === 'Not Found', `${label} 文案`);
  assert.equal(result.headers['cache-control'], 'no-store', `${label} cache-control`);
  assert.equal(result.headers.location, undefined, `${label} 无 Location`);
  assert.equal(result.headers.etag, undefined, `${label} 无 ETag`);
}

/** 只比较布尔结果：失败消息不得拼接真实 publicPath/slug。 */
function expectPublicPathMatches(publicPath: string, slug: string) {
  assert.ok(publicPath === `/sub/${slug}`, '真实隐藏链接 publicPath 与预期不一致');
}

async function deleteCreatedSubscriptions() {
  for (const name of [...createdSubscriptions]) {
    const exists = getStub().state.subscriptions.some((item) => item.name === name);
    if (exists) {
      await getInstance().request(`/api/substore/subscriptions/${encodeURIComponent(name)}`, {
        method: 'DELETE',
      });
    }
    createdSubscriptions.delete(name);
  }
}

function pathOf(url: string) {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

/** 仅在测试内解密真实密钥，用于正确 token 成功路径；值不进入断言消息与日志。 */
async function withRealCrypto<T>(fn: (decryptSecret: DecryptSecret) => T): Promise<T> {
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = tempDataDir;
  try {
    const { decryptCiphertext, inspectSecretKeyFile } = await import('../src/platform/crypto.js');
    const inspected = inspectSecretKeyFile(path.join(tempDataDir, 'secret.key')) as {
      key: Buffer;
      valid: boolean;
    };
    if (!inspected.valid) throw new Error('临时 DATA_DIR 的 secret.key 不可用');
    return fn((payload) => decryptCiphertext(inspected.key, payload));
  } finally {
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
  }
}

function decryptRealTokens(rows: TokenRow[]) {
  return withRealCrypto(
    (decryptSecret) =>
      new Map(
        rows.map((row): [string, string | null] => [row.name, decryptSecret(row.secret_encrypted)]),
      ),
  );
}

function decryptRealValue(cipher: string) {
  return withRealCrypto((decryptSecret) => decryptSecret(cipher));
}

function expectTextError(result: PublicResult, status: number, text: string, label: string) {
  // 只比较状态码与固定文案：响应正文可能是真实订阅内容，不得进入失败消息。
  assert.equal(result.status, status, label);
  assert.ok(result.text === text, `${label} 文案`);
  assert.equal(result.headers['cache-control'], 'no-store', `${label} cache-control`);
}

async function expectFormatMatrix(base: string, token: string) {
  const headers = { 'x-access-token': token };
  for (const [id, target] of SUB_FORMATS) {
    getStub().resetRequests();
    const result = await publicGet(`${base}?target=${encodeURIComponent(id)}`, { headers });
    assert.equal(result.status, 200, `格式 ${id}`);
    assert.equal(result.headers['x-subdeck-format'], id, `格式 ${id} 响应头`);
    const request = getStub().requestsFor('/download/collection/').at(-1);
    assert.ok(request, `格式 ${id} 必须调用本机桩引擎`);
    assert.equal(
      new URLSearchParams(request.search).get('target') || '',
      target,
      `格式 ${id} 引擎 target`,
    );
  }
  for (const [alias, id, target] of SUB_FORMAT_ALIASES) {
    getStub().resetRequests();
    const result = await publicGet(`${base}?target=${encodeURIComponent(alias)}`, { headers });
    assert.equal(result.status, 200, `别名 ${alias}`);
    assert.equal(result.headers['x-subdeck-format'], id, `别名 ${alias} 归一化`);
    const request = getStub().requestsFor('/download/collection/').at(-1);
    assert.ok(request, `别名 ${alias} 必须调用本机桩引擎`);
    assert.equal(
      new URLSearchParams(request.search).get('target') || '',
      target,
      `别名 ${alias} 引擎 target`,
    );
  }
  expectTextError(
    await publicGet(`${base}?target=not-a-format`, { headers }),
    400,
    'Unsupported Format',
    '未知订阅格式',
  );
}

test.before(async () => {
  if (!masterDir) return;
  stub = await startSubstoreStub();
  real = await startRealCopyInstance({
    env: {
      SUBSTORE_API_URL: stub.origin,
      SUBDECK_REALTEST_ALLOW_ORIGIN: stub.origin,
    },
  });
  assert.ok(real, '设置环境变量后必须能启动真库副本');
  instance = real.instance;
  initial = { ...real.initialCounts };
  tempDataDir = instance.dataDir;
  baselineRows = tableFingerprint();
  // 2.6.0 启动迁移会为未被启用聚合覆盖的可发布资源自动创建单资源聚合，并写入
  // publish_conversion_v1 设置；清理/链路恢复的基线必须取迁移后的实库计数，
  // 否则会把迁移结果误判为测试残留（迁移前的母本形状由 real.initialCounts 断言）。
  Object.assign(initial, {
    resources: dbCounts().resources,
    aggregates: dbCounts().aggregates,
    visibleAggregates: dbCounts().visibleAggregates,
    settings: dbCounts().settings,
    hiddenAggregates: dbCounts().hiddenAggregates,
    subscriptionTokens: dbCounts().subscriptionTokens,
    subscriptionStates: dbCounts().subscriptionStates,
  });
  // 让管理列表能匹配真实隐藏链接：只把真实订阅名放进本机桩，URL 用合成值。
  stub.state.subscriptions = instance.query
    .all('SELECT name, secret_encrypted FROM subscription_access_tokens ORDER BY name')
    .map((row: TokenRow, index: number) => ({
      name: row.name,
      source: 'remote',
      url: `https://upstream.example/${prefix}real-${index}`,
    }));
  stub.state.downloadBody = `proxies:\n  - {"name":"node-a","type":"ss","server":"1.2.3.4","port":443,"cipher":"aes-128-gcm","password":"synthetic"}\n`;
  // V2Ray target 的 base64 正文只用于 shadowrocket/v2ray 解码一致性断言（合成节点）。
  requireDownloadBodies(stub).V2Ray = Buffer.from(
    [
      'vless://11111111-2222-3333-4444-555555555555@example.test:443?security=reality&sni=example.test#node-vless',
      'hysteria2://synthetic-pass@example.test:8443?sni=example.test#node-hy2',
    ].join('\n'),
    'utf8',
  ).toString('base64');
});

test.after(async () => {
  if (!real) return;
  try {
    await deleteCreatedSubscriptions();
    assert.deepEqual(
      prefixLeftovers(),
      { resources: 0, aggregates: 0, subscriptions: 0 },
      '前缀对象零残留',
    );
    if (createdLinkPaths.size) {
      for (const linkPath of createdLinkPaths)
        expectNotFound(await publicGet(linkPath), '清理后公开链接');
    }
    expectBaseline(dbCounts(), '清理后');
    const rows = tableFingerprint();
    assert.deepEqual(rows.resources, baselineRows.resources, '真实资源行哈希必须不变');
    assert.deepEqual(rows.aggregates, baselineRows.aggregates, '真实聚合行哈希必须不变');
  } finally {
    const evidence = await getReal().dispose();
    assert.equal(evidence.netAttempts, 0, '真库副本不得出现被阻断的网络尝试');
    assert.equal(fs.existsSync(tempDataDir), false, '临时 DATA_DIR 必须删除');
    // 只比较一致性布尔值：失败时不打印 DB/key 的 SHA256 或 mtime。
    assert.ok(
      JSON.stringify(getReal().snapshotMaster()) === JSON.stringify(getReal().masterBefore),
      'master DB/key SHA256、bytes、mtime 必须不变',
    );
    if (stub) await getStub().close();
  }
});

test('真库基线约束：master 只读、副本隔离、隐藏链接与订阅密钥计数', { skip }, () => {
  assert.equal(getReal().masterDir, masterDir);
  assertExpectedMaster(getReal().masterBefore);
  assert.ok(/^[0-9a-f]{64}$/.test(getReal().masterBefore.keySha256), 'master key 摘要格式');
  assert.equal(getReal().masterBefore.keyBytes, 32);
  assert.equal(initial.resources, 21);
  assert.equal(getReal().initialCounts.aggregates, 8, '母本预迁移聚合数（fixture p0-2026-11-09）');
  // 2.6.0 发布口径转换：本 fixture（20 资源 / 8 旧聚合）中迁移创建 9 个单资源聚合，
  // 迁移后聚合数 = 8 + 9 = 17（与生产只读快照 11→24 同一转换路径，非测试新增）。
  const autoSingle = Number(
    getInstance().query.get("SELECT COUNT(*) AS n FROM aggregates WHERE name LIKE '% · 单资源'").n,
  );
  assert.equal(autoSingle, 9, '迁移自动创建的单资源聚合数（fixture 来源）');
  assert.equal(initial.aggregates, getReal().initialCounts.aggregates + autoSingle);
  assert.equal(initial.hiddenAggregates, 2);
  const isolationResources = getReal().isolation.resources;
  assert.ok(isolationResources, '缺少资源隔离统计');
  assert.equal(isolationResources.autoUpdateEnabledAfter, 0, '副本资源自动同步必须全部关闭');
  const isolationChannels = getReal().isolation.notificationChannels;
  assert.ok(isolationChannels, '缺少通知渠道隔离统计');
  assert.equal(isolationChannels.enabledAfter, 0, '副本通知渠道必须全部关闭');
  assert.equal(dbCounts().subscriptionTokens, 2, '真实订阅密钥行数');
  assert.equal(dbCounts().subscriptionStates, 1, '真实订阅启停状态行数');
});

test('真实资源/聚合公开端点只读矩阵：聚合按原口径、资源直链一律 404', { skip }, async (t) => {
  const aggregates = getInstance().query.all(
    'SELECT id, slug, kind, hidden, enabled, access_token, config FROM aggregates ORDER BY id',
  );
  let publicAggregates = 0;
  for (const row of aggregates) {
    const hasToken = Boolean(row.access_token);
    const enabled = Number(row.enabled) === 1;
    let pathname;
    if (row.kind === 'substore') {
      pathname = `/sub/${row.slug}`;
    } else if (row.kind === 'tvbox') {
      pathname = `/tvbox/${row.slug}`;
    } else if (row.kind === 'book_source') {
      pathname = `/booksource/${row.slug}`;
    } else if (row.kind === 'rules') {
      const config = JSON.parse(row.config || '{}');
      pathname = `/rules/${config.ruleType || 'proxy'}/${row.slug}`;
    } else {
      continue;
    }
    publicAggregates += 1;
    const label = `真实聚合公开矩阵（${row.kind}${row.hidden ? ' hidden' : ''}）`;
    const anonymous = await publicGet(pathname);
    if (hasToken || !enabled) expectNotFound(anonymous, label);
    else expectPublicOk(anonymous, label);
    if (hasToken) {
      expectNotFound(await publicGet(`${pathname}?token=wrong-real-token`), `${label} 错 token`);
    }
    const wrong = await publicGet(`${pathname}?token=wrong-real-token`, { method: 'POST' });
    assert.equal(wrong.status, 404, `${label} POST 必须 404`);
  }
  assert.ok(publicAggregates >= 6, '至少 6 个真实聚合可做公开矩阵');

  const resources = getInstance().query.all(
    'SELECT id, slug, kind, rule_type, enabled, access_token FROM resources ORDER BY id',
  );
  let publicResources = 0;
  for (const row of resources) {
    let pathname;
    if (row.kind === 'rules') pathname = `/rules/${row.rule_type || 'proxy'}/${row.slug}.list`;
    else if (row.kind === 'tvbox_json') pathname = `/tvbox/${row.slug}.json`;
    else if (row.kind === 'legado_book_source') pathname = `/booksource/${row.slug}.json`;
    else continue;
    publicResources += 1;
    const label = `真实资源公开矩阵（${row.kind}）`;
    // 2.6.0 资源直链停用：启用/停用、有无 token 一律 404 no-store，无 301/401/403/ETag。
    expectNotFound(await publicGet(pathname), label);
    if (row.access_token) {
      expectNotFound(await publicGet(`${pathname}?token=wrong-real-token`), `${label} 错 token`);
    }
  }
  assert.ok(publicResources >= 6, '至少 6 个真实资源可做公开矩阵');
  t.diagnostic(`真实公开矩阵：聚合 ${publicAggregates} 个、资源 ${publicResources} 个`);
});

test('真实隐藏链接与订阅密钥：管理列表掩码、公开路径匿名/错 token 404', { skip }, async (t) => {
  const tokenRows = getInstance().query.all(
    'SELECT name, secret_encrypted FROM subscription_access_tokens ORDER BY name',
  );
  const hiddenRows = getInstance().query.all(
    "SELECT id, slug, name, config, access_token FROM aggregates WHERE kind = 'substore' AND hidden = 1 ORDER BY id",
  );
  assert.equal(hiddenRows.length, 2);
  const byName = new Map();
  for (const row of hiddenRows) {
    const config = JSON.parse(row.config || '{}');
    if (Array.isArray(config.subscriptions) && config.subscriptions.length === 1) {
      byName.set(config.subscriptions[0], row);
    }
  }
  assert.equal(byName.size, 2, '真实隐藏链接必须能按订阅名归属');

  const list = await getInstance().request('/api/substore/subscriptions');
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body.items));
  assert.ok(!list.text.includes('secret_encrypted'));
  for (const row of tokenRows) {
    const item = list.body.items.find((entry: SubscriptionListItem) => entry.name === row.name);
    assert.ok(item, '真实订阅必须出现在管理列表（名称已脱敏比较）');
    assert.ok(item.url === undefined, '列表不得回传订阅地址');
    assert.equal(item.hasAccessToken, true, '真实订阅必须显示已设置访问密钥');
    assert.ok(item.accessTokenMask);
    assert.ok(!list.text.includes(row.secret_encrypted), '列表不得回传密钥密文');
    const link = byName.get(row.name);
    assert.ok(item.link, '真实隐藏链接必须出现在列表');
    assert.equal(item.link.hidden, true);
    expectPublicPathMatches(item.link.publicPath, link.slug);
    assert.ok(!JSON.stringify(item.link).includes('token='), '隐藏链接不得带明文 token');
  }
  assert.ok(getStub().requestsFor('/api/subs').length >= 1, '列表必须调用本机桩引擎');

  for (const row of hiddenRows) {
    const label = '真实隐藏链接公开路径';
    expectNotFound(await publicGet(`/sub/${row.slug}`), `${label} 匿名`);
    expectNotFound(await publicGet(`/sub/${row.slug}?token=wrong-real-token`), `${label} 错 token`);
    // 旧 .yaml 路径即使带正确密钥也必须 404（正确密钥由下方成功路径覆盖）。
    expectNotFound(
      await publicGet(`/sub/${row.slug}.yaml?token=wrong-real-token`),
      `${label} 旧 .yaml`,
    );
    expectNotFound(await publicGet(`/sub/${row.slug}.yml`), `${label} 旧 .yml`);
  }
  t.diagnostic('真实隐藏链接 2 条：公开匿名/错 token 404，旧 .yaml/.yml 404，管理列表只返回掩码');
});

test('真实订阅详情/预览：名称只比较摘要、密钥密文不回传', { skip }, async () => {
  const tokenRows = getInstance().query.all(
    'SELECT name, secret_encrypted FROM subscription_access_tokens ORDER BY name',
  );
  const detailRow = tokenRows[0];
  const detail = await getInstance().request(
    `/api/substore/subscriptions/${encodeURIComponent(detailRow.name)}`,
  );
  assert.equal(detail.status, 200);
  expectSameRealValue(
    detail.body.subscription.name,
    detailRow.name,
    '订阅详情名称不一致：/subscription/name',
  );
  assert.equal(detail.body.subscription.hasAccessToken, true);
  assert.ok(!detail.text.includes(detailRow.secret_encrypted));
  const preview = await getInstance().request('/api/substore/subscriptions/preview', {
    method: 'POST',
    body: { name: detailRow.name, url: `https://upstream.example/${prefix}preview` },
  });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body, { originalCount: 2, processedCount: 1 });
});

test(
  '真实 profile 0 行与状态页鉴权：匿名/错 token 404，正确 token 200 + CSP',
  { skip },
  async (t) => {
    const profileCount = Number(
      getInstance().query.get("SELECT COUNT(*) AS n FROM aggregates WHERE kind = 'profile'").n,
    );
    assert.equal(profileCount, 0, '真实 profile 聚合行数');
    expectNotFound(await publicGet('/profile/real-missing-profile.yaml'), '真实未知 profile 匿名');
    expectNotFound(
      await publicGet('/profile/real-missing-profile.yaml?token=wrong'),
      '真实未知 profile 错 token',
    );

    const setting = (key: string) =>
      getInstance().query.get('SELECT value FROM settings WHERE key = ?', [key])?.value || '';
    const enabled = setting('family_status_page_enabled') === '1';
    const slug = setting('family_status_page_slug');
    if (!enabled || !slug) {
      t.diagnostic('真实状态页未启用或无 slug：匿名/错 token 由合成夹具覆盖');
      return;
    }
    expectNotFound(await publicGet(`/status/${slug}`), '真实状态页匿名');
    expectNotFound(await publicGet(`/status/${slug}?token=wrong`), '真实状态页错 token');
    expectNotFound(await publicGet('/status/real-missing-status?token=wrong'), '真实未知状态页');
    const token = await decryptRealValue(setting('family_status_page_token_cipher'));
    if (!token) {
      t.diagnostic('真实状态页 token 解密失败：只验证匿名/错 token，正确 token 由合成夹具覆盖');
      return;
    }
    const ok = await publicGet(`/status/${slug}`, {
      headers: { 'x-access-token': token },
    });
    expectPublicOk(ok, '真实状态页正确 token');
    assert.match(String(ok.headers['content-security-policy']), /default-src 'none'/);
    assert.equal(ok.headers['referrer-policy'], 'no-referrer');
    assert.equal(ok.headers['x-robots-tag'], 'noindex, nofollow');
    assert.ok(ok.text.startsWith('<!doctype html>'));
    assert.ok(!ok.text.includes(token), '状态页不得回显访问密钥');
    t.diagnostic('真实状态页：匿名/错 token 404、正确 token 200、CSP/noindex 生效');
  },
);

test(
  '真实隐藏链接正确 token 与 14 种格式：stub 200、格式头与 target 精确转发',
  { skip },
  async (t) => {
    const hiddenRows = getInstance().query.all(
      "SELECT id, slug, config FROM aggregates WHERE kind = 'substore' AND hidden = 1 ORDER BY id",
    );
    const tokenRows = getInstance().query.all(
      'SELECT name, secret_encrypted FROM subscription_access_tokens ORDER BY name',
    );
    const tokens = await decryptRealTokens(tokenRows);
    let checked = 0;
    for (const row of hiddenRows) {
      const config = JSON.parse(row.config || '{}');
      const name = Array.isArray(config.subscriptions) ? config.subscriptions[0] : '';
      const token = tokens.get(name);
      if (!token) continue;
      const base = `/sub/${row.slug}`;
      getStub().resetRequests();
      const yaml = await publicGet(base, { headers: { 'x-access-token': token } });
      expectPublicOk(yaml, '真实隐藏链接正确 token');
      assert.equal(yaml.headers['x-subdeck-format'], 'mihomo');
      assert.equal(yaml.headers['x-subdeck-mode'], 'passthrough');
      const first = getStub().requestsFor('/download/collection/').at(-1);
      assert.ok(first, '正确 token 必须调用本机桩引擎');
      assert.equal(new URLSearchParams(first.search).get('target'), 'ClashMeta');
      assert.ok(
        first.pathname.endsWith(`/download/collection/__subdeck_agg_${row.id}`),
        '公开链接必须使用隐藏聚合对应的 collection',
      );
      // 旧 .yaml 路径即使带正确密钥也必须 404，且不触发引擎转换。
      getStub().resetRequests();
      expectNotFound(
        await publicGet(`${base}.yaml?token=${encodeURIComponent(token)}`),
        '真实隐藏链接正确 token 旧 .yaml',
      );
      assert.equal(getStub().requestsFor('/download/collection/').length, 0, '旧 .yaml 不触发引擎');
      await expectFormatMatrix(base, token);
      const shadow = await publicGet(`${base}?target=shadowrocket`, {
        headers: { 'x-access-token': token },
      });
      const v2 = await publicGet(`${base}?target=v2ray`, {
        headers: { 'x-access-token': token },
      });
      expectPublicOk(shadow, '真实隐藏链接 shadowrocket');
      const shadowLines = Buffer.from(shadow.text, 'base64')
        .toString('utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .sort();
      const v2Lines = Buffer.from(v2.text, 'base64')
        .toString('utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .sort();
      assert.deepEqual(shadowLines, v2Lines, 'shadowrocket 与 v2ray 节点集合一致');
      checked += 1;
    }
    assert.ok(checked >= 1, '至少一条真实隐藏链接可用正确 token 验证成功路径');
    t.diagnostic(`真实隐藏链接成功路径：${checked} 条 × 14 种格式 + 别名`);
  },
);

async function createAndLink(name: string, baseline: Counts) {
  const create = await getInstance().request('/api/substore/subscriptions', {
    method: 'POST',
    body: { name, url: `https://upstream.example/${prefix}sub`, accessToken: TOKEN },
  });
  assert.equal(create.status, 201, '创建临时订阅失败');
  createdSubscriptions.add(name);
  assert.equal(create.body.subscription.hasAccessToken, true);
  assert.ok(!create.text.includes(TOKEN));
  assert.equal(dbCounts().subscriptionTokens, baseline.subscriptionTokens + 1);

  const duplicate = await getInstance().request('/api/substore/subscriptions', {
    method: 'POST',
    body: { name, url: `https://upstream.example/${prefix}dup` },
  });
  assert.equal(duplicate.status, 409);

  const link = await getInstance().request(
    `/api/substore/subscriptions/${encodeURIComponent(name)}/link`,
    { method: 'POST', body: {} },
  );
  assert.equal(link.status, 200, '创建临时订阅公开链接失败');
  assert.equal(link.body.hasAccessToken, true);
  assert.ok(/^\/sub\/[^/]+$/.test(new URL(link.body.url).pathname), '链接路径格式不符');
  assert.equal(link.body.link.publicPath, new URL(link.body.url).pathname, 'publicPath 与链接同形');
  const linkPath = pathOf(link.body.url);
  createdLinkPaths.add(linkPath);
  assert.equal(dbCounts().hiddenAggregates, baseline.hiddenAggregates + 1);
  assert.equal(dbCounts().aggregates, baseline.aggregates + 1);

  const ok = await publicGet(linkPath);
  expectPublicOk(ok, '临时订阅公开链接');
  assert.equal(ok.headers['x-subdeck-format'], 'mihomo');
  assert.equal(ok.headers['x-subdeck-mode'], 'passthrough');
  const anonymousPath = linkPath.split('?')[0];
  expectNotFound(await publicGet(anonymousPath), '临时订阅匿名');
  expectNotFound(
    await publicGet(`${anonymousPath}?token=wrong-token-0123456789`),
    '临时订阅错 token',
  );
  // 旧 .yaml 带正确 token 也必须 404，不回落默认 mihomo。
  expectNotFound(await publicGet(`${anonymousPath}.yaml`), '临时订阅旧 .yaml 匿名');
  expectNotFound(
    await publicGet(`${anonymousPath}.yaml?token=${encodeURIComponent(TOKEN)}`),
    '临时订阅旧 .yaml 正确 token',
  );
  return { linkPath, subPath: anonymousPath };
}

async function toggleSubscription(name: string, linkPath: string) {
  const disabled = await getInstance().request(
    `/api/substore/subscriptions/${encodeURIComponent(name)}/enabled`,
    { method: 'PATCH', body: { enabled: false } },
  );
  assert.equal(disabled.status, 200);
  const disabledPublic = await publicGet(linkPath);
  assert.equal(disabledPublic.status, 503, '临时订阅停用后公开链接');
  assert.ok(disabledPublic.text === 'All Subscriptions Disabled', '临时订阅停用文案');
  const enabled = await getInstance().request(
    `/api/substore/subscriptions/${encodeURIComponent(name)}/enabled`,
    { method: 'PATCH', body: { enabled: true } },
  );
  assert.equal(enabled.status, 200);
  expectPublicOk(await publicGet(linkPath), '临时订阅重新启用');
}

async function renameAndDelete(name: string, renamed: string, linkPath: string, baseline: Counts) {
  const rename = await getInstance().request(
    `/api/substore/subscriptions/${encodeURIComponent(name)}`,
    {
      method: 'PUT',
      body: { name: renamed },
    },
  );
  assert.equal(rename.status, 200, '订阅改名失败');
  createdSubscriptions.delete(name);
  createdSubscriptions.add(renamed);
  assert.ok(rename.body.subscription.name === renamed, '订阅改名后名称不一致');
  assert.equal(rename.body.subscription.hasAccessToken, true);
  assert.equal(dbCounts().hiddenAggregates, baseline.hiddenAggregates + 1);
  expectPublicOk(await publicGet(linkPath), '临时订阅改名后公开链接');

  const remove = await getInstance().request(
    `/api/substore/subscriptions/${encodeURIComponent(renamed)}`,
    { method: 'DELETE' },
  );
  assert.equal(remove.status, 200);
  createdSubscriptions.delete(renamed);
  assert.equal(dbCounts().hiddenAggregates, baseline.hiddenAggregates);
  expectNotFound(await publicGet(linkPath), '临时订阅删除后公开链接');
}

function expectAuditTrail() {
  const audits = getInstance().query.all(
    'SELECT action, target_name, detail FROM audit_logs WHERE target_name LIKE ? ORDER BY id',
    [`${prefix}%`],
  );
  const actions = new Set(audits.map((row: { action: string }) => row.action));
  for (const action of [
    'subscription.create',
    'subscription.link',
    'subscription.update',
    'subscription.delete',
  ]) {
    assert.ok(actions.has(action), `缺审计动作 ${action}`);
  }
  for (const row of audits) assert.ok(!String(row.detail).includes(TOKEN), '审计不得含明文密钥');
}

test('临时前缀订阅全链路：创建/链接/公开访问/停用/改名/删除后基线恢复', { skip }, async () => {
  const baseline = dbCounts();
  expectBaseline(baseline, '链路前');
  const name = `${prefix}sub`;
  const renamed = `${prefix}sub-renamed`;
  const { linkPath, subPath } = await createAndLink(name, baseline);
  await expectFormatMatrix(subPath, TOKEN);
  await toggleSubscription(name, linkPath);
  await renameAndDelete(name, renamed, linkPath, baseline);
  expectAuditTrail();
  expectBaseline(dbCounts(), '链路后');
});

test('真实列只比较摘要（哨兵）', () => {
  const sentinel = `${prefix}sentinel-do-not-print`;
  assert.throws(
    () => expectSameRealValue(`${sentinel}-a`, `${sentinel}-b`, '真实字段不一致：/field'),
    (err: { message: string }) => {
      assert.equal(String(err.message).includes(sentinel), false, '失败消息不得包含真实值');
      return true;
    },
  );
});

test('失败断言只给固定文案与字段路径（哨兵）', () => {
  const sentinel = `${prefix}sentinel-response-body`;
  const runs = [
    () =>
      expectTextError({ status: 200, text: sentinel, headers: {} }, 404, 'Not Found', '状态不符'),
    () => expectNotFound({ status: 404, text: sentinel, headers: {} }, '未知 slug'),
    () => expectPublicPathMatches(`/sub/${sentinel}`, `${sentinel}-expected`),
  ];
  for (const run of runs) {
    assert.throws(run, (err: { message: string }) => {
      assert.equal(String(err.message).includes(sentinel), false, '失败消息不得包含真实值');
      return true;
    });
  }
});
