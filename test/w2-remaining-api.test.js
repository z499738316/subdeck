import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { sendJson, startFakeServer } from './helpers/fake-http-server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-w2-remaining-test-'));
let child = null;
let base = '';
let cookie = '';
let serverLog = '';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(pathname, { method = 'GET', body, auth = true, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  if (auth && cookie) requestHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

async function publicGet(pathname, headers = {}) {
  const response = await fetch(`${base}${pathname}`, { headers });
  const text = await response.text();
  return { response, text };
}

async function createResource(body) {
  const result = await api('/api/resources', { method: 'POST', body });
  assert.equal(result.response.status, 201, result.text);
  return result.json.resource;
}

test.before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      PROXY_SECRET: '',
      TRUST_PROXY: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();
  const setup = await api('/api/auth/setup', {
    method: 'POST',
    auth: false,
    body: { username: 'w2test', password: 'w2-remaining-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ---------------------------- D12 规则格式 ---------------------------- */

const RULE_CONTENT = [
  'DOMAIN,exact.example,REJECT',
  'DOMAIN-SUFFIX,suffix.example,REJECT',
  'DOMAIN-KEYWORD,ads,REJECT',
  'DOMAIN-REGEX,^re.*$,REJECT',
  'IP-CIDR,10.0.0.0/8,REJECT',
  'IP-CIDR6,2001:db8::/32,REJECT',
  'SRC-IP-CIDR,192.168.0.0/16,REJECT',
  'DST-PORT,8080,REJECT',
  'GEOIP,CN,REJECT',
  'MATCH,REJECT',
].join('\n');

async function createRulesAggregate(
  slug,
  resourceIds,
  { accessToken, format = 'text', behavior = 'classical' } = {},
) {
  const result = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: `D12 聚合 ${slug}`,
      slug,
      kind: 'rules',
      config: { ruleType: 'proxy', behavior, format },
      ruleIds: resourceIds,
      ...(accessToken ? { accessToken } : {}),
    },
  });
  assert.equal(result.response.status, 201, result.text);
  return result.json.aggregate;
}

async function assertConvertedRuleFormats() {
  const resource = await createResource({
    name: 'D12 规则',
    slug: 'd12-rules',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: RULE_CONTENT,
  });
  // 资源不再直接发布：转换格式的公开出口是规则聚合。
  assert.equal(Object.hasOwn(resource, 'publicPath'), false);
  const aggregate = await createRulesAggregate('d12-rules-agg', [resource.id]);
  const aggregatePath = '/rules/proxy/d12-rules-agg';

  const sing = await publicGet(`${aggregatePath}.sing-box.json`);
  assert.equal(sing.response.status, 200);
  assert.match(sing.response.headers.get('content-type'), /application\/json/);
  assert.equal(sing.response.headers.get('cache-control'), 'no-cache');
  assert.equal(sing.response.headers.get('access-control-allow-origin'), '*');
  const parsed = JSON.parse(sing.text);
  assert.equal(parsed.version, 1);
  assert.deepEqual(parsed.rules.slice(0, 3), [
    { domain: ['exact.example'] },
    { domain_suffix: ['suffix.example'] },
    { domain_keyword: ['ads'] },
  ]);
  assert.equal(sing.response.headers.get('x-subdeck-converted'), String(parsed.rules.length));
  assert.equal(sing.response.headers.get('x-subdeck-skipped'), '2');

  const etag = sing.response.headers.get('etag');
  assert.ok(etag);
  const notModified = await publicGet(`${aggregatePath}.sing-box.json`, {
    'if-none-match': etag,
  });
  assert.equal(notModified.response.status, 304);

  const head = await fetch(`${base}${aggregatePath}.sing-box.json`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const adg = await publicGet(`${aggregatePath}.adguard.txt?strategy=REJECT`);
  assert.equal(adg.response.status, 200);
  assert.match(adg.response.headers.get('content-type'), /text\/plain/);
  assert.match(adg.text, /^\|exact\.example\^$/m);
  assert.match(adg.text, /^\|\|suffix\.example\^$/m);
  assert.ok(!adg.text.includes('ads'));
  assert.ok(!adg.text.includes('10.0.0.0/8'));
  assert.match(adg.text, /策略：REJECT/);

  const directOnly = await publicGet(`${aggregatePath}.adguard.txt?strategy=DIRECT`);
  assert.equal(directOnly.response.status, 200);
  assert.match(directOnly.text, /合法的空过滤器/);
  return { resource, aggregate };
}

async function assertLegacyListFormats() {
  // 旧 .list text / yaml 输出保持聚合内容级合并契约（格式由聚合自身 config 决定）。
  const text = await publicGet('/rules/proxy/d12-rules-agg.list');
  assert.equal(text.response.status, 200);
  assert.ok(text.text.startsWith('# Sub-Deck 代理规则聚合\n'));
  const bodyLines = text.text.split('\n').filter((line) => line && !line.startsWith('#'));
  assert.deepEqual(bodyLines, RULE_CONTENT.split('\n'));
  const yamlResource = await createResource({
    name: 'D12 规则 YAML',
    slug: 'd12-rules-yaml',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'yaml',
    content: RULE_CONTENT,
  });
  await createRulesAggregate('d12-rules-yaml-agg', [yamlResource.id], {
    format: 'yaml',
  });
  const yaml = await publicGet('/rules/proxy/d12-rules-yaml-agg.list');
  assert.equal(yaml.response.status, 200);
  assert.ok(yaml.text.includes('payload:\n'));
  for (const line of RULE_CONTENT.split('\n')) {
    assert.ok(yaml.text.includes(`  - ${JSON.stringify(line)}`), line);
  }
  assert.equal(yamlResource.format, 'yaml');
  return yaml;
}

async function assertRuleFormatPreview(resource, yaml) {
  // 预览 API：统计与跳过行号/原因，旧格式也可预览。
  const preview = await api(
    `/api/rule-formats/preview?resourceId=${resource.id}&format=adguard&strategy=REJECT`,
  );
  assert.equal(preview.response.status, 200, preview.text);
  assert.equal(preview.json.stats.format, 'adguard');
  assert.ok(preview.json.skipped.some((item) => item.type === 'DOMAIN-KEYWORD' && item.line === 3));
  assert.match(preview.json.skipped.map((item) => item.reason).join(' '), /GEOIP/);

  const oldPreview = await api(
    `/api/rule-formats/preview?resourceId=${resource.id}&format=mihomo-yaml`,
  );
  assert.equal(oldPreview.response.status, 200, oldPreview.text);
  // 资源预览只含 payload 转换结果；聚合公开输出还带来源/数量注释。
  const previewLines = oldPreview.json.content
    .split('\n')
    .filter((line) => line.startsWith('  - '));
  assert.deepEqual(
    previewLines,
    RULE_CONTENT.split('\n').map((line) => `  - ${JSON.stringify(line)}`),
  );
  assert.ok(yaml.text.includes(oldPreview.json.content), '聚合输出包含同源 payload');
}

test('D12 公开新格式：sing-box / AdGuard、ETag/304、HEAD 与旧 .list 不变', async () => {
  const { resource } = await assertConvertedRuleFormats();
  const yaml = await assertLegacyListFormats();
  await assertRuleFormatPreview(resource, yaml);
});

async function assertProtectedRuleAccess() {
  const protectedRule = await createResource({
    name: 'D12 密钥规则',
    slug: 'd12-token',
    kind: 'rules',
    ruleType: 'proxy',
    content: 'DOMAIN,token.example,REJECT\n',
    accessToken: 'd12-secret-token',
  });
  // 资源提交的 accessToken 被忽略：旧资源直链始终 404（带 token 也一样）。
  for (const query of ['', '?token=d12-secret-token', '?token=wrong']) {
    assert.equal(
      (await publicGet(`/rules/proxy/d12-token.sing-box.json${query}`)).response.status,
      404,
      query,
    );
  }
  await createRulesAggregate('d12-token-agg', [protectedRule.id], {
    accessToken: 'd12-secret-token',
  });
  const base = '/rules/proxy/d12-token-agg';
  assert.equal((await publicGet(`${base}.sing-box.json`)).response.status, 404);
  assert.equal((await publicGet(`${base}.sing-box.json?token=wrong`)).response.status, 404);
  const withToken = await publicGet(`${base}.sing-box.json?token=d12-secret-token`);
  assert.equal(withToken.response.status, 200);
  const withHeader = await publicGet(`${base}.adguard.txt`, {
    'x-access-token': 'd12-secret-token',
  });
  assert.equal(withHeader.response.status, 200);
  return protectedRule;
}

async function assertEmptyRuleSet() {
  const empty = await createResource({
    name: 'D12 空规则',
    slug: 'd12-empty',
    kind: 'rules',
    ruleType: 'proxy',
    content: '# empty\n',
  });
  // 旧资源直链 404；空成员聚合没有可用规则 → 502（不是 404，暴露聚合存在）。
  assert.equal((await publicGet('/rules/proxy/d12-empty.sing-box.json')).response.status, 404);
  await createRulesAggregate('d12-empty-agg', [empty.id]);
  // 格式转换对空规则集返回合法空输出（与既有公开契约一致）；.list 内容级合并没有
  // 任何可用规则时按 502 处理，避免客户端把空聚合误当有效规则。
  const emptySing = await publicGet('/rules/proxy/d12-empty-agg.sing-box.json');
  assert.equal(emptySing.response.status, 200);
  assert.deepEqual(JSON.parse(emptySing.text), { version: 1, rules: [] });
  const emptyAdg = await publicGet('/rules/proxy/d12-empty-agg.adguard.txt');
  assert.equal(emptyAdg.response.status, 200);
  assert.match(emptyAdg.text, /合法的空过滤器/);
  const emptyList = await publicGet('/rules/proxy/d12-empty-agg.list');
  assert.equal(emptyList.response.status, 502, emptyList.text);
  assert.equal(emptyList.response.headers.get('cache-control'), 'no-store');
  // 空规则的格式转换仍可按资源预览（200，空规则集），这是编辑期能力不是发布出口。
  const preview = await api(`/api/rule-formats/preview?resourceId=${empty.id}&format=sing-box`);
  assert.equal(preview.response.status, 200, preview.text);
  assert.deepEqual(JSON.parse(preview.json.content), { version: 1, rules: [] });
  return empty;
}

async function assertRuleAggregate(protectedRule, empty) {
  const aggregateResponse = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: 'D12 聚合',
      slug: 'd12-agg',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [protectedRule.id, empty.id],
      accessToken: 'd12-secret-token',
      enabled: true,
    },
  });
  assert.equal(aggregateResponse.response.status, 201, aggregateResponse.text);
  const aggSing = await publicGet('/rules/proxy/d12-agg.sing-box.json?token=d12-secret-token');
  assert.equal(aggSing.response.status, 200, aggSing.text);
  assert.deepEqual(JSON.parse(aggSing.text).rules, [{ domain: ['token.example'] }]);
  assert.equal((await publicGet('/rules/proxy/d12-agg.sing-box.json')).response.status, 404);
  const aggPreview = await api(
    `/api/rule-formats/preview?aggregateId=${aggregateResponse.json.aggregate.id}&format=sing-box`,
  );
  assert.equal(aggPreview.response.status, 200, aggPreview.text);
  assert.equal(aggPreview.json.stats.converted, 1);
}

async function assertDisabledRuleAccess(protectedRule) {
  const disabled = await api(`/api/resources/${protectedRule.id}`, {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  // 资源停用后聚合成员被跳过：格式转换返回合法空输出，.list 内容级合并 502；
  // 旧资源路径（带旧 token）仍 404。
  const aggSing = await publicGet(
    '/rules/proxy/d12-token-agg.sing-box.json?token=d12-secret-token',
  );
  assert.equal(aggSing.response.status, 200);
  assert.deepEqual(JSON.parse(aggSing.text), { version: 1, rules: [] });
  const aggList = await publicGet('/rules/proxy/d12-token-agg.list?token=d12-secret-token');
  assert.equal(aggList.response.status, 502);
  assert.equal(aggList.response.headers.get('cache-control'), 'no-store');
  for (const suffix of ['.sing-box.json', '.list']) {
    assert.equal(
      (await publicGet(`/rules/proxy/d12-token${suffix}?token=d12-secret-token`)).response.status,
      404,
      suffix,
    );
  }
}

test('D12 访问密钥、停用 404、空规则集 200 与聚合来源', async () => {
  const protectedRule = await assertProtectedRuleAccess();
  const empty = await assertEmptyRuleSet();
  await assertRuleAggregate(protectedRule, empty);
  await assertDisabledRuleAccess(protectedRule);
});

/* ------------------------------ D10 OPML ------------------------------ */

const OPML_CONTENT = {
  version: 1,
  title: `家庭订阅 & <测试>`,
  feeds: [
    {
      title: '少数派',
      xmlUrl: 'https://sspai.com/feed',
      htmlUrl: 'https://sspai.com',
      category: '科技',
    },
    { title: '阮一峰', xmlUrl: 'https://ruanyifeng.example/atom.xml', category: '科技' },
    { title: '新闻', xmlUrl: 'https://news.example/rss?a=1&b=2', category: '资讯' },
    { title: '无分类', xmlUrl: 'https://none.example/feed' },
  ],
};

async function createOpmlResource() {
  const resource = await createResource({
    name: '家庭订阅',
    slug: 'home-opml',
    kind: 'opml',
    content: JSON.stringify({
      ...OPML_CONTENT,
      feeds: OPML_CONTENT.feeds.slice(0, 3),
    }),
  });
  assert.equal(Object.hasOwn(resource, 'publicPath'), false);
  assert.equal(resource.stats.feeds, 3);
  assert.equal(resource.stats.categories, 2);
  assert.match(resource.content, /^\{/);
  const aggregate = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: '家庭订阅发布',
      slug: 'home-opml-file',
      kind: 'file',
      config: { format: 'opml', resourceIds: [resource.id] },
      accessToken: 'opml-secret-token',
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  return { resource, aggregate: aggregate.json.aggregate };
}

async function assertOpmlPublicXml() {
  const pub = await publicGet('/opml/home-opml-file.xml?token=opml-secret-token');
  assert.equal(pub.response.status, 200, pub.text);
  assert.match(pub.response.headers.get('content-type'), /application\/xml/);
  assert.equal(pub.response.headers.get('cache-control'), 'no-cache');
  assert.match(pub.text, /<opml version="2\.0">/);
  // 文件聚合输出使用聚合名作为 <title>；feed 标题仍保留源值。
  assert.match(pub.text, /<title>家庭订阅发布<\/title>/);
  assert.match(pub.text, /xmlUrl="https:\/\/sspai\.com\/feed"/);
  assert.match(pub.text, /<outline text="科技" title="科技">/);
  assert.match(pub.text, /type="rss"/);
  assert.ok(!pub.text.includes('重复'));
  // 旧资源直链（带旧 token）一律 404，不回落。
  for (const path of ['/opml/home-opml.xml', '/opml/home-opml.xml?token=opml-secret-token']) {
    const denied = await publicGet(path);
    assert.equal(denied.response.status, 404, path);
    assert.equal(denied.response.headers.get('cache-control'), 'no-store', path);
  }

  const etag = pub.response.headers.get('etag');
  const notModified = await publicGet('/opml/home-opml-file.xml?token=opml-secret-token', {
    'if-none-match': etag,
  });
  assert.equal(notModified.response.status, 304);
}

async function assertOpmlValidationWarnings(resource) {
  const warnings = [];
  const duplicateSave = await api(`/api/resources/${resource.id}`, {
    method: 'PUT',
    body: {
      content: JSON.stringify({
        ...OPML_CONTENT,
        feeds: [...OPML_CONTENT.feeds, { title: '重复', xmlUrl: 'https://sspai.com/feed' }],
      }),
    },
  });
  assert.equal(duplicateSave.response.status, 200, duplicateSave.text);
  warnings.push(...(duplicateSave.json.warnings || []));
  assert.match(warnings.join(' '), /去重 1 条/);

  const invalid = await api(`/api/resources/${resource.id}`, {
    method: 'PUT',
    body: { content: JSON.stringify({ version: 1, title: '空', feeds: [] }) },
  });
  assert.equal(invalid.response.status, 400, invalid.text);
  assert.match(invalid.json.error.message, /至少需要 1 个/);

  const badUrl = await api(`/api/resources/${resource.id}`, {
    method: 'PUT',
    body: {
      content: JSON.stringify({
        version: 1,
        title: '坏',
        feeds: [{ title: '坏', xmlUrl: 'ftp://example.com/feed' }],
      }),
    },
  });
  assert.equal(badUrl.response.status, 400, badUrl.text);
}

async function assertOpmlTokenAndVersions(resource) {
  // 资源提交 accessToken 被忽略：响应无该字段，公开行为只由聚合 token 决定。
  const tokenUpdated = await api(`/api/resources/${resource.id}`, {
    method: 'PUT',
    body: { accessToken: 'opml-secret-token' },
  });
  assert.equal(tokenUpdated.response.status, 200, tokenUpdated.text);
  assert.equal(Object.hasOwn(tokenUpdated.json.resource, 'accessToken'), false);
  assert.equal((await publicGet('/opml/home-opml-file.xml')).response.status, 404);
  assert.equal(
    (await publicGet('/opml/home-opml-file.xml?token=opml-secret-token')).response.status,
    200,
  );

  const versions = await api(`/api/resources/${resource.id}/versions?page=1&pageSize=50`);
  assert.equal(versions.response.status, 200, versions.text);
  assert.ok(versions.json.total >= 2);
  assert.ok(!versions.text.includes('opml-secret-token'));

  const current = tokenUpdated.json.resource;
  const firstVersion = versions.json.items.find((item) => item.versionNo === 1);
  assert.ok(firstVersion);
  const restored = await api(`/api/resources/${resource.id}/versions/${firstVersion.id}/restore`, {
    method: 'POST',
    body: { revision: current.revision },
  });
  assert.equal(restored.response.status, 200, restored.text);
  const afterRestore = await api(`/api/resources/${resource.id}`);
  assert.equal(afterRestore.response.status, 200);
  assert.equal(afterRestore.json.resource.slug, 'home-opml');
  assert.equal(Object.hasOwn(afterRestore.json.resource, 'accessToken'), false);
  assert.equal(afterRestore.json.resource.kind, 'opml');
  assert.equal(afterRestore.json.resource.stats.feeds, 3);
  const restoredPublic = await publicGet('/opml/home-opml-file.xml?token=opml-secret-token');
  assert.equal(restoredPublic.response.status, 200);
  assert.ok(!restoredPublic.text.includes('无分类'));
}

async function assertOpmlDisabled(resource) {
  const disabled = await api(`/api/resources/${resource.id}`, {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(disabled.response.status, 200);
  // 停用资源被聚合跳过；全部成员不可用 → 502，旧资源直链仍 404。
  const aggregate = await publicGet('/opml/home-opml-file.xml?token=opml-secret-token');
  assert.equal(aggregate.response.status, 502);
  assert.equal(aggregate.response.headers.get('cache-control'), 'no-store');
  assert.equal(
    (await publicGet('/opml/home-opml.xml?token=opml-secret-token')).response.status,
    404,
  );
}

test('D10 创建、去重、公开 XML、ETag/304、访问密钥与停用', async () => {
  const { resource } = await createOpmlResource();
  await assertOpmlPublicXml();
  await assertOpmlValidationWarnings(resource);
  await assertOpmlTokenAndVersions(resource);
  await assertOpmlDisabled(resource);
});

test('D10 非法清单在创建时返回 400，空内容允许进入编辑器', async () => {
  for (const content of [
    JSON.stringify({ version: 1, title: '', feeds: [] }),
    JSON.stringify({
      version: 1,
      title: 'x',
      feeds: [{ title: 'a', xmlUrl: 'https://user:pass@example.com/feed' }],
    }),
    JSON.stringify({
      version: 1,
      title: 'x'.repeat(101),
      feeds: [{ title: 'a', xmlUrl: 'https://example.com/feed' }],
    }),
  ]) {
    const result = await api('/api/resources', {
      method: 'POST',
      body: {
        name: '非法清单',
        slug: `bad-opml-${Math.random().toString(36).slice(2, 8)}`,
        kind: 'opml',
        content,
      },
    });
    assert.equal(result.response.status, 400, result.text);
  }
  const emptyCreate = await createResource({
    name: '空清单',
    slug: 'empty-opml',
    kind: 'opml',
    content: '',
  });
  assert.equal(Object.hasOwn(emptyCreate, 'publicPath'), false);
  // 空内容在编辑期允许保存，但不构成有效 OPML；文件聚合全部成员不可用 → 502。
  const aggregate = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: '空清单发布',
      slug: 'empty-opml-file',
      kind: 'file',
      config: { format: 'opml', resourceIds: [emptyCreate.id] },
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  const pub = await publicGet('/opml/empty-opml-file.xml');
  assert.equal(pub.response.status, 502);
  assert.equal(pub.response.headers.get('cache-control'), 'no-store');
  assert.equal((await publicGet('/opml/empty-opml.xml')).response.status, 404);
});

/* ------------------------------- D9 MCP ------------------------------- */

async function createMcpStdioServer() {
  const stdio = await api('/api/mcp/servers', {
    method: 'POST',
    body: {
      name: 'family-files',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/data'],
      env: { FS_TOKEN: 'stdio-secret-value', EMPTY_KEEP: 'keep-me' },
    },
  });
  assert.equal(stdio.response.status, 201, stdio.text);
  assert.equal(stdio.json.server.transport, 'stdio');
  assert.equal(stdio.json.server.host, '');
  assert.deepEqual(stdio.json.server.envKeys, ['FS_TOKEN', 'EMPTY_KEEP']);
  assert.equal(stdio.json.server.envCount, 2);
  assert.ok(!stdio.text.includes('stdio-secret-value'));
  assert.ok(!stdio.text.includes('npx'));
  return stdio;
}

async function assertMcpValidationErrors(stdio) {
  const missingCommand = await api('/api/mcp/servers', {
    method: 'POST',
    body: { name: 'bad-stdio', transport: 'stdio' },
  });
  assert.equal(missingCommand.response.status, 400, missingCommand.text);
  assert.equal(missingCommand.json.error.field, 'command');

  const missingUrl = await api('/api/mcp/servers', {
    method: 'POST',
    body: { name: 'bad-http', transport: 'http' },
  });
  assert.equal(missingUrl.response.status, 400);
  assert.equal(missingUrl.json.error.field, 'url');

  const duplicate = await api('/api/mcp/servers', {
    method: 'POST',
    body: { name: 'FAMILY-FILES', transport: 'stdio', command: 'echo' },
  });
  // 1.32.0：名称允许重名，slug 自动去重。
  assert.equal(duplicate.response.status, 201, duplicate.text);
  assert.equal(duplicate.json.server.name, 'FAMILY-FILES');
  assert.notEqual(duplicate.json.server.slug, stdio.json.server.slug);
  assert.equal(duplicate.json.server.directEnabled, false);
  const duplicateDeleted = await api(`/api/mcp/servers/${duplicate.json.server.id}`, {
    method: 'DELETE',
  });
  assert.equal(duplicateDeleted.response.status, 200, duplicateDeleted.text);
}

async function createMcpRemoteServers() {
  const remote = await api('/api/mcp/servers', {
    method: 'POST',
    body: {
      name: 'search',
      transport: 'http',
      url: 'https://search.example/mcp',
      env: [
        { key: 'API_TOKEN', value: 'remote-secret-value' },
        { key: 'REGION', value: 'cn' },
      ],
      headers: [{ key: 'Authorization', value: 'Bearer header-secret-value' }],
    },
  });
  assert.equal(remote.response.status, 201, remote.text);
  assert.equal(remote.json.server.host, 'search.example');

  const sse = await api('/api/mcp/servers', {
    method: 'POST',
    body: { name: 'sse-server', transport: 'sse', url: 'https://sse.example/sse' },
  });
  assert.equal(sse.response.status, 201, sse.text);
  const ws = await api('/api/mcp/servers', {
    method: 'POST',
    body: { name: 'ws-server', transport: 'ws', url: 'wss://ws.example/mcp' },
  });
  assert.equal(ws.response.status, 201, ws.text);
  return ws;
}

async function assertMcpListAndClaudeExport() {
  const list = await api('/api/mcp/servers');
  assert.equal(list.response.status, 200, list.text);
  // 1.31.0：内置虚拟服务 id=0 置顶，外部 4 个紧随其后。
  assert.equal(list.json.items.length, 5);
  assert.equal(list.json.items[0].id, 0);
  assert.equal(list.json.items[0].builtin, true);
  assert.equal(list.json.items[0].name, 'subdeck');
  assert.equal(list.json.builtinCount, 1);
  assert.equal(list.json.items.filter((item) => item.id > 0).length, 4);
  assert.ok(!list.text.includes('secret'));
  assert.ok(!list.text.includes('npx'));

  const claude = await api('/api/mcp/export?format=claude');
  assert.equal(claude.response.status, 200, claude.text);
  const claudeConfig = claude.json.config.mcpServers;
  assert.equal(claudeConfig['family-files'].command, 'npx');
  assert.deepEqual(claudeConfig['family-files'].args, [
    '-y',
    '@modelcontextprotocol/server-filesystem',
    '/data',
  ]);
  assert.equal(claudeConfig['family-files'].type, undefined);
  assert.match(
    claudeConfig['family-files'].env.FS_TOKEN,
    /^\$\{SUB_DECK_MCP_FAMILY_FILES_FS_TOKEN\}$/,
  );
  assert.equal(claudeConfig.search.type, 'http');
  assert.equal(claudeConfig.search.url, 'https://search.example/mcp');
  assert.match(
    claudeConfig.search.headers.Authorization,
    /^\$\{SUB_DECK_MCP_SEARCH_AUTHORIZATION\}$/,
  );
  assert.equal(claude.json.variables.length, 6);
  assert.ok(!claude.text.includes('stdio-secret-value'));
  assert.ok(!claude.text.includes('header-secret-value'));
}

async function assertMcpPlaintextExportAndAudit() {
  const ccswitch = await api('/api/mcp/export?format=ccswitch');
  assert.equal(ccswitch.response.status, 200, ccswitch.text);
  assert.equal(ccswitch.json.config.mcpServers['family-files'].type, 'stdio');
  assert.equal(ccswitch.json.config.mcpServers.search.type, 'http');

  const plainDenied = await api('/api/mcp/export?format=claude&plaintext=1');
  assert.equal(plainDenied.response.status, 400, plainDenied.text);
  assert.match(plainDenied.json.error.message, /二次确认/);

  const plain = await api('/api/mcp/export?format=claude&plaintext=1&confirm=1');
  assert.equal(plain.response.status, 200, plain.text);
  assert.equal(plain.response.headers.get('cache-control'), 'no-store');
  assert.equal(plain.json.config.mcpServers['family-files'].env.FS_TOKEN, 'stdio-secret-value');
  assert.equal(
    plain.json.config.mcpServers.search.headers.Authorization,
    'Bearer header-secret-value',
  );

  const audit = await api('/api/logs/audit?range=30d&pageSize=100');
  assert.equal(audit.response.status, 200, audit.text);
  assert.ok(audit.text.includes('mcp.export'));
  assert.ok(!audit.text.includes('stdio-secret-value'));
  assert.ok(!audit.text.includes('header-secret-value'));
}

async function assertMcpEnvKeepAndRemove(stdio) {
  // 已有值留空保持不变，显式 remove 才删除。
  const keep = await api(`/api/mcp/servers/${stdio.json.server.id}`, {
    method: 'PUT',
    body: {
      env: [
        { key: 'FS_TOKEN', value: '' },
        { key: 'EMPTY_KEEP', value: '' },
      ],
    },
  });
  assert.equal(keep.response.status, 200, keep.text);
  const keepPlain = await api('/api/mcp/export?format=claude&plaintext=1&confirm=1');
  assert.equal(keepPlain.json.config.mcpServers['family-files'].env.FS_TOKEN, 'stdio-secret-value');
  assert.equal(keepPlain.json.config.mcpServers['family-files'].env.EMPTY_KEEP, 'keep-me');
  const removed = await api(`/api/mcp/servers/${stdio.json.server.id}`, {
    method: 'PUT',
    body: { env: [{ key: 'FS_TOKEN', remove: true }] },
  });
  assert.equal(removed.response.status, 200, removed.text);
  assert.deepEqual(removed.json.server.envKeys, []);
  const afterRemove = await api('/api/mcp/export?format=claude');
  assert.equal(afterRemove.json.config.mcpServers['family-files'].env, undefined);
}

async function deleteMcpServer(ws) {
  assert.equal((await api('/api/mcp/export', { auth: false })).response.status, 401);

  const deleted = await api(`/api/mcp/servers/${ws.json.server.id}`, { method: 'DELETE' });
  assert.equal(deleted.response.status, 200, deleted.text);
  assert.equal((await api(`/api/mcp/servers/${ws.json.server.id}`)).response.status, 404);
}

test('D9 MCP CRUD、掩码、占位符导出、明文二次确认与审计脱敏', async () => {
  const stdio = await createMcpStdioServer();
  await assertMcpValidationErrors(stdio);
  const ws = await createMcpRemoteServers();
  await assertMcpListAndClaudeExport();
  await assertMcpPlaintextExportAndAudit();
  await assertMcpEnvKeepAndRemove(stdio);
  await deleteMcpServer(ws);
});

async function createMcpHealthServer(fake) {
  // 1.32.0：保存私网地址必须显式 allowPrivate，默认直接 400 且不发起请求。
  const blockedCreate = await api('/api/mcp/servers', {
    method: 'POST',
    body: {
      name: 'local-http',
      transport: 'http',
      url: `${fake.url}/ok`,
      headers: [{ key: 'Authorization', value: 'Bearer should-not-be-sent' }],
      env: [{ key: 'SECRET', value: 'should-not-be-sent' }],
    },
  });
  assert.equal(blockedCreate.response.status, 400, blockedCreate.text);
  assert.equal(blockedCreate.json.error.code, 'invalid_config');
  assert.equal(blockedCreate.json.error.field, 'url');
  assert.equal(fake.requests.length, 0);

  const created = await api('/api/mcp/servers', {
    method: 'POST',
    body: {
      name: 'local-http',
      transport: 'http',
      url: `${fake.url}/ok`,
      allowPrivate: true,
      headers: [{ key: 'Authorization', value: 'Bearer should-not-be-sent' }],
      env: [{ key: 'SECRET', value: 'should-not-be-sent' }],
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const id = created.json.server.id;
  assert.equal(created.json.server.allowPrivate, true);
  return id;
}

async function assertMcpHealthOk(fake, id) {
  const ok = await api(`/api/mcp/servers/${id}/check`, { method: 'POST' });
  assert.equal(ok.response.status, 200, ok.text);
  assert.equal(ok.json.result.status, 'on');
  assert.equal(ok.json.result.error, '');
  assert.equal(ok.json.server.lastCheckStatus, 'on');
  assert.ok(ok.json.server.lastCheckAt);
  const hit = fake.requests.at(-1);
  assert.equal(hit.method, 'POST');
  assert.equal(hit.url, '/ok');
  // 管理员配置的上游 header 会用于健康检查；env 不会转成请求 header。
  assert.equal(hit.headers.authorization, 'Bearer should-not-be-sent');
  assert.equal(hit.headers['x-secret'], undefined);
}

async function assertMcpHealthProtocolErrors(fake, id) {
  const big = await api(`/api/mcp/servers/${id}`, {
    method: 'PUT',
    body: { url: `${fake.url}/big` },
  });
  assert.equal(big.response.status, 200, big.text);
  const bigCheck = await api(`/api/mcp/servers/${id}/check`, { method: 'POST' });
  assert.equal(bigCheck.response.status, 200, bigCheck.text);
  // 1.32.0 健康检查要求真实 MCP JSON-RPC；普通 JSON 响应判为协议错误。
  assert.equal(bigCheck.json.result.status, 'bad');
  assert.equal(bigCheck.json.result.errorCode, 'upstream_protocol_error');

  const loop = await api(`/api/mcp/servers/${id}`, {
    method: 'PUT',
    body: { url: `${fake.url}/redirect-loop` },
  });
  assert.equal(loop.response.status, 200, loop.text);
  const loopCheck = await api(`/api/mcp/servers/${id}/check`, { method: 'POST' });
  assert.equal(loopCheck.response.status, 200, loopCheck.text);
  assert.equal(loopCheck.json.result.status, 'bad');
  assert.equal(loopCheck.json.result.errorCode, 'upstream_protocol_error');
  assert.match(loopCheck.json.result.error, /重定向次数过多/);

  const stdio = await api('/api/mcp/servers', {
    method: 'POST',
    body: { name: 'check-stdio', transport: 'stdio', command: 'echo' },
  });
  const stdioCheck = await api(`/api/mcp/servers/${stdio.json.server.id}/check`, {
    method: 'POST',
  });
  // 1.32.0 对 stdio 也执行真实 initialize；echo 不是 MCP，返回 bad 而不是 400/崩溃。
  assert.equal(stdioCheck.response.status, 200, stdioCheck.text);
  assert.equal(stdioCheck.json.result.status, 'bad');
  assert.ok(stdioCheck.json.result.errorCode);
}

test('D9 健康检查：默认拒绝私网、显式允许后可达、非 MCP/stdio 失败不阻塞', async () => {
  const fake = await startFakeServer((req, res) => {
    if (req.url === '/redirect-loop') {
      res.writeHead(302, { location: '/redirect-loop' });
      res.end();
      return;
    }
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('x'.repeat(200 * 1024));
      return;
    }
    if (req.url === '/slow') {
      return;
    }
    sendJson(res, 200, { ok: true, ua: req.headers['user-agent'] || '' });
  });
  try {
    const id = await createMcpHealthServer(fake);
    await assertMcpHealthOk(fake, id);
    await assertMcpHealthProtocolErrors(fake, id);
  } finally {
    await fake.close();
  }
});
