/*
 * buildTvboxConfig / buildTvboxIndex 特征测试（S4-7）：拆分前锁定两函数的完整返回值、
 * HttpError（status/message/payload）、外部请求的发起顺序与参数。
 *
 * - 只 import base（06363cf）上已有的 src/tvbox.js、src/tvbox-aggregates.js、src/db.js
 *   与 Node 内置模块，保证同一文件能在拆分前后跑通。
 * - 不联网：每个用例替换 globalThis.fetch，只放行登记过的公网 IP 字面量 URL，未登记 URL
 *   直接抛错并记录；dns.lookup 只对 IP 字面量原样返回，任何域名都失败。不改生产安全逻辑。
 * - 期望值 test/fixtures/tvbox-build-characterization.json 由 base 实现生成（每个用例一行
 *   编码字符串，undefined 用 {"$undef":true} 占位，锁住 key 顺序）；本文件不提供重新生成
 *   开关，快照缺失时只把草稿写到系统临时目录并让测试失败。
 * - 并发口径（01 C-16）：同一批远程 sources 的发起顺序、同一父多仓内子源的相对顺序、
 *   并发上限与本机源串行结构用显式断言锁定；快照里的请求日志按 URL 排序，只锁多重集合。
 */
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s47char-'));
process.env.DATA_DIR = dataDir;

const { buildTvboxConfig } = await import('../src/tvbox.js');
const { buildTvboxIndex } = await import('../src/tvbox-aggregates.js');
const { db } = await import('../src/db.js');

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'tvbox-build-characterization.json',
);
const EXPECTED = fs.existsSync(fixturePath)
  ? JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
  : null;
const DRAFT = {};
const USED = new Set();

const A = 'https://1.1.1.1/s47';
const B = 'https://8.8.8.8/s47';
const UA = 'Sub-Deck TVBoxAggregate';
const ACCEPT = 'application/json,text/plain,*/*';

const originalFetch = globalThis.fetch;
const originalLookup = dns.lookup;
const calls = [];
const unknown = [];
let routes = {};

async function stubFetch(input, init = {}) {
  const url = String(input);
  calls.push({ url, method: init.method, redirect: init.redirect, headers: { ...init.headers } });
  const route = routes[url];
  if (!route) {
    unknown.push(url);
    throw new Error(`未登记的测试 URL：${url}`);
  }
  return route();
}

async function stubLookup(host) {
  const family = net.isIP(host);
  if (!family) throw new Error(`测试禁止解析域名：${host}`);
  return [{ address: host, family }];
}

function restoreNetwork() {
  globalThis.fetch = originalFetch;
  dns.lookup = originalLookup;
}

function useRoutes(t, map = {}) {
  calls.length = 0;
  unknown.length = 0;
  routes = map;
  globalThis.fetch = stubFetch;
  dns.lookup = stubLookup;
  t.after(restoreNetwork);
}

test.after(() => {
  restoreNetwork();
  if (!EXPECTED) {
    const draft = path.join(os.tmpdir(), 'tvbox-build-characterization.draft.json');
    fs.writeFileSync(draft, `${JSON.stringify(DRAFT, null, 2)}\n`);
  }
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const json = (value) => () =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
const raw =
  (text, status = 200) =>
  () =>
    new Response(text, { status });
const moved = (location) => () => new Response(null, { status: 302, headers: { location } });
const later = (route, ms) => () => new Promise((resolve) => setTimeout(() => resolve(route()), ms));

function encode(value) {
  return JSON.stringify(value, (_key, item) => (item === undefined ? { $undef: true } : item));
}

function sortedCalls() {
  return [...calls].sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
}

function expectSnapshot(id, value) {
  assert.deepEqual(unknown, [], `${id} 出现未登记的外部 URL`);
  assert.equal(USED.has(id), false, `${id} 重复使用`);
  USED.add(id);
  const text = encode(value);
  if (!EXPECTED) {
    DRAFT[id] = text;
    return;
  }
  assert.equal(text, EXPECTED[id], `${id} 与 base 快照不一致`);
}

async function outcome(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return {
      ok: false,
      name: err?.name,
      status: err?.status,
      message: err?.message,
      extra: err?.extra,
    };
  }
}

function single(tag, extra = {}) {
  return {
    spider: `./jar/${tag}.jar`,
    sites: [
      {
        key: `${tag}-site`,
        name: `${tag} 站点`,
        type: 3,
        api: 'csp_S47',
        ext: `./ext/${tag}.json`,
      },
    ],
    lives: [{ name: `${tag} 直播`, type: 0, url: `./live/${tag}.txt` }],
    parses: [{ name: `${tag} 解析`, type: 0, url: `https://parse-${tag}.example.test/?url=` }],
    ...extra,
  };
}

function resource(id, config, overrides = {}) {
  return {
    id,
    name: `S47 本机源 ${id}`,
    kind: 'tvbox_json',
    enabled: true,
    slug: `s47c-r${id}`,
    sourceUrl: '',
    accessToken: '',
    tvbox: {},
    content: typeof config === 'string' ? config : JSON.stringify(config),
    ...overrides,
  };
}

const resolverOf =
  (...list) =>
  (id) =>
    list.find((item) => item.id === id) ?? null;

const settle = async (rounds = 30) => {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/* ------------------------------------------------------------------ */
/* buildTvboxConfig                                                    */
/* ------------------------------------------------------------------ */

test('导出形态：签名长度、Config 返回 Promise、Index 保持同步', () => {
  assert.equal(buildTvboxConfig.length, 1);
  assert.equal(buildTvboxIndex.length, 1);
  assert.equal(buildTvboxConfig.constructor.name, 'AsyncFunction');
  assert.notEqual(buildTvboxIndex.constructor.name, 'AsyncFunction');
});

test('C-1 spec 非法：400，payload 为 {errors, warnings}', async (t) => {
  useRoutes(t);
  const specs = [{ sources: [], customResourceIds: [] }, 'not-json', [], { sources: 'x' }];
  const results = [];
  for (const spec of specs) {
    const result = await outcome(() => buildTvboxConfig(spec));
    assert.equal(result.status, 400);
    assert.equal(result.message, result.extra.errors[0]);
    assert.deepEqual(Object.keys(result.extra), ['errors', 'warnings']);
    results.push(result);
  }
  assert.equal(calls.length, 0);
  expectSnapshot('C-1', results);
});

test('C-2 单仓远程源：合并输出、stats、sources 与请求参数', async (t) => {
  useRoutes(t, { [`${A}/single.json`]: json(single('c2')) });
  const spec = {
    sources: [{ name: 'C2 远程', url: `${A}/single.json`, headers: { 'X-S47': 'c2' } }],
  };
  const result = await outcome(() => buildTvboxConfig(spec));
  assert.equal(result.ok, true);
  assert.equal(result.value.sources[0].origin, 'https://1.1.1.1');
  assert.deepEqual(result.value.criticalErrors, []);
  assert.deepEqual(calls, [
    {
      url: `${A}/single.json`,
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': UA, accept: ACCEPT, 'X-S47': 'c2' },
    },
  ]);
  expectSnapshot('C-2', { result, calls: sortedCalls() });
});

test('C-3 多仓远程源：子源展开，同源继承父请求头、跨源不继承', async (t) => {
  useRoutes(t, {
    [`${A}/m/index.json`]: json({
      urls: ['./a.json', `${B}/b.json`, { name: 'C3 对象子源', url: './c.json' }],
    }),
    [`${A}/m/a.json`]: json(single('c3a')),
    [`${B}/b.json`]: json(single('c3b')),
    [`${A}/m/c.json`]: json(single('c3c')),
  });
  const spec = {
    sources: [{ name: 'C3 多仓', url: `${A}/m/index.json`, headers: { 'X-S47': 'c3' } }],
  };
  const result = await outcome(() => buildTvboxConfig(spec));
  const headersOf = (url) => calls.find((call) => call.url === url).headers;
  assert.equal(headersOf(`${A}/m/a.json`)['X-S47'], 'c3');
  assert.equal(headersOf(`${A}/m/c.json`)['X-S47'], 'c3');
  assert.deepEqual(headersOf(`${B}/b.json`), { 'user-agent': UA, accept: ACCEPT });
  assert.deepEqual(
    result.value.sources.map((item) => [item.name, item.multiRepo, item.parentName]),
    [
      ['a', true, 'C3 多仓'],
      ['b', true, 'C3 多仓'],
      ['C3 对象子源', true, 'C3 多仓'],
    ],
  );
  expectSnapshot('C-3', { result, calls: sortedCalls() });
});

test('C-4 多个远程 sources：后面的先返回，结果仍按 source 顺序合并', async (t) => {
  useRoutes(t, {
    [`${A}/c4-1.json`]: later(json(single('c4a')), 40),
    [`${A}/c4-2.json`]: later(json(single('c4b')), 15),
    [`${B}/c4-3.json`]: json(single('c4c')),
  });
  const spec = {
    sources: [
      { name: 'C4 一', url: `${A}/c4-1.json` },
      { name: 'C4 二', url: `${A}/c4-2.json` },
      { name: 'C4 三', url: `${B}/c4-3.json` },
    ],
  };
  const result = await outcome(() => buildTvboxConfig(spec));
  assert.deepEqual(
    result.value.sources.map((item) => item.name),
    ['C4 一', 'C4 二', 'C4 三'],
  );
  expectSnapshot('C-4', { result, calls: sortedCalls() });
});

test('C-5 本机源·单仓：应用资源模板，kind=resource，不发外部请求', async (t) => {
  useRoutes(t);
  const res = resource(
    5,
    single('c5', {
      lives: [{ name: 'C5 频道', type: 0, url: 'https://live-c5.example.test/a.txt' }],
    }),
    {
      tvbox: {
        epgTemplate: 'https://epg-s47.example.test/{name}',
        logoTemplate: 'https://logo-s47.example.test/{name}.png',
      },
    },
  );
  const result = await outcome(() =>
    buildTvboxConfig({ customResourceIds: [5] }, { resolveResource: resolverOf(res) }),
  );
  assert.equal(result.ok, true);
  assert.equal(calls.length, 0);
  assert.equal(result.value.sources[0].kind, 'resource');
  assert.equal(result.value.sources[0].resourceId, 5);
  assert.match(JSON.stringify(result.value.config), /epg-s47\.example\.test/);
  expectSnapshot('C-5', { result, calls: sortedCalls() });
});

test('C-6 本机源·多仓：子地址按 sourceUrl 解析；sourceUrl 为空时相对子地址不可用', async (t) => {
  useRoutes(t, { [`${A}/r/x.json`]: json(single('c6')) });
  const withBase = resource(61, { urls: ['./x.json'] }, { sourceUrl: `${A}/r/index.json` });
  const withoutBase = resource(62, { urls: ['./y.json'] });
  const result = await outcome(() =>
    buildTvboxConfig(
      { customResourceIds: [61, 62] },
      { resolveResource: resolverOf(withBase, withoutBase) },
    ),
  );
  assert.deepEqual(
    calls.map((call) => call.url),
    [`${A}/r/x.json`],
  );
  assert.deepEqual(result.value.criticalErrors, [
    { name: withoutBase.name, message: `多仓「${withoutBase.name}」中没有可用的 TVBox 单资源` },
  ]);
  expectSnapshot('C-6', { result, calls: sortedCalls() });
});

test('C-7 本机源异常路径：无 resolveResource / 抛错 / 不存在 / 非 tvbox_json', async (t) => {
  useRoutes(t);
  const spec = { customResourceIds: [7] };
  const resolvers = [
    undefined,
    () => {
      throw new Error('S47 读取失败');
    },
    () => null,
    resolverOf(resource(7, single('c7'), { kind: 'raw' })),
  ];
  const results = [];
  for (const resolveResource of resolvers) {
    results.push(await outcome(() => buildTvboxConfig(spec, { resolveResource })));
  }
  assert.deepEqual(
    results.map((item) => [item.status, item.message, item.extra.sourceErrors[0]]),
    [
      [
        502,
        '所有 TVBox 源都加载失败',
        { name: '自定义资源 #7', message: '当前环境无法读取本地资源' },
      ],
      [502, '所有 TVBox 源都加载失败', { name: '自定义资源 #7', message: 'S47 读取失败' }],
      [502, '所有 TVBox 源都加载失败', { name: '自定义资源 #7', message: '资源不存在' }],
      [
        502,
        '所有 TVBox 源都加载失败',
        { name: 'S47 本机源 7', message: '引用的资源不是 TVBox 源' },
      ],
    ],
  );
  expectSnapshot('C-7', results);
});

test('C-8 停用：本机源计入关键错误；远程 enabled=false 不发请求、不出警告', async (t) => {
  useRoutes(t, { [`${A}/on.json`]: json(single('c8')) });
  const off = resource(8, single('c8r'), { enabled: false });
  const spec = {
    customResourceIds: [8],
    sources: [
      { name: 'C8 停用', url: `${A}/off.json`, enabled: false },
      { name: 'C8 启用', url: `${A}/on.json` },
    ],
  };
  const result = await outcome(() => buildTvboxConfig(spec, { resolveResource: resolverOf(off) }));
  assert.deepEqual(result.value.criticalErrors, [{ name: off.name, message: '引用的资源已停用' }]);
  assert.equal(
    calls.some((call) => call.url === `${A}/off.json`),
    false,
  );
  assert.equal(
    result.value.warnings.some((item) => item.includes('C8 停用')),
    false,
  );
  expectSnapshot('C-8', { result, calls: sortedCalls() });
});

test('C-9 内联 custom：合法时 kind=inline 并入，非法时计入关键错误', async (t) => {
  useRoutes(t, { [`${A}/c9.json`]: json(single('c9')) });
  const valid = await outcome(() =>
    buildTvboxConfig({
      custom: { sites: [{ key: 'c9-inline', name: 'C9 内联', api: 'csp_S47' }] },
    }),
  );
  assert.equal(valid.value.sources[0].kind, 'inline');
  const invalid = await outcome(() =>
    buildTvboxConfig({
      custom: { parses: [] },
      sources: [{ name: 'C9 远程', url: `${A}/c9.json` }],
    }),
  );
  assert.equal(invalid.value.criticalErrors[0].name, '自定义配置');
  expectSnapshot('C-9', { valid, invalid, calls: sortedCalls() });
});

test('C-10 子源部分失败：只进 sourceErrors/warnings，私网子源被拦截且不发请求', async (t) => {
  useRoutes(t, {
    [`${A}/p/index.json`]: json({
      urls: ['./ok.json', './missing.json', './broken.json', 'http://10.0.0.1/s47/p.json'],
    }),
    [`${A}/p/ok.json`]: json(single('c10')),
    [`${A}/p/missing.json`]: raw('', 404),
    [`${A}/p/broken.json`]: raw('{not json'),
  });
  const spec = { sources: [{ name: 'C10 多仓', url: `${A}/p/index.json` }] };
  const result = await outcome(() => buildTvboxConfig(spec));
  assert.deepEqual(result.value.criticalErrors, []);
  assert.equal(result.value.sourceErrors.length, 3);
  assert.equal(result.value.sourceErrors[2].message, '源地址 10.0.0.1 指向内网，已阻止');
  assert.equal(
    calls.some((call) => call.url.includes('10.0.0.1')),
    false,
  );
  expectSnapshot('C-10', { result, calls: sortedCalls() });
});

test('C-11 远程源整体失败：文案进 criticalErrors，其他源照常输出', async (t) => {
  useRoutes(t, {
    [`${A}/c11-bad.json`]: raw('', 404),
    [`${A}/c11-ok.json`]: json(single('c11')),
  });
  const spec = {
    sources: [
      { name: 'C11 坏', url: `${A}/c11-bad.json` },
      { name: 'C11 好', url: `${A}/c11-ok.json` },
    ],
  };
  const result = await outcome(() => buildTvboxConfig(spec));
  assert.deepEqual(result.value.criticalErrors, [
    { name: 'C11 坏', message: '源「C11 坏」加载失败：源返回 HTTP 404' },
  ]);
  assert.deepEqual(
    result.value.sources.map((item) => item.name),
    ['C11 好'],
  );
  expectSnapshot('C-11', { result, calls: sortedCalls() });
});

test('C-11/S9 安全链仍在调用路径上：私网源与跳转私网都不发起对应请求', async (t) => {
  useRoutes(t, {
    [`${A}/to-private.json`]: moved('http://10.0.0.1/s47/next.json'),
    [`${A}/s9-ok.json`]: json(single('s9')),
  });
  const spec = {
    sources: [
      { name: 'S9 私网', url: 'http://10.0.0.1/s47/src.json' },
      { name: 'S9 跳私网', url: `${A}/to-private.json` },
      { name: 'S9 正常', url: `${A}/s9-ok.json` },
    ],
  };
  const result = await outcome(() => buildTvboxConfig(spec));
  assert.deepEqual(calls.map((call) => call.url).sort(), [
    `${A}/s9-ok.json`,
    `${A}/to-private.json`,
  ]);
  assert.deepEqual(result.value.criticalErrors, [
    { name: 'S9 私网', message: '源「S9 私网」加载失败：源地址 10.0.0.1 指向内网，已阻止' },
    { name: 'S9 跳私网', message: '源「S9 跳私网」加载失败：源地址 10.0.0.1 指向内网，已阻止' },
  ]);
  expectSnapshot('C-11-S9', { result, calls: sortedCalls() });
});

test('C-12 全部失败与无可用源：502 文案与完整 payload', async (t) => {
  useRoutes(t, {
    [`${A}/c12-bad.json`]: raw('', 404),
    [`${A}/c12-m1.json`]: json({ urls: [`${A}/c12-m2.json`] }),
    [`${A}/c12-m2.json`]: json({ urls: [`${A}/c12-m1.json`] }),
  });
  const failed = await outcome(() =>
    buildTvboxConfig({ sources: [{ name: 'C12 坏', url: `${A}/c12-bad.json` }] }),
  );
  // 两个多仓互相引用：子地址都已被对方认领，没有配置也没有错误。
  const empty = await outcome(() =>
    buildTvboxConfig({
      sources: [
        { name: 'C12 甲', url: `${A}/c12-m1.json` },
        { name: 'C12 乙', url: `${A}/c12-m2.json` },
      ],
    }),
  );
  assert.deepEqual(
    [failed.status, failed.message, empty.status, empty.message],
    [502, '所有 TVBox 源都加载失败', 502, '没有启用的 TVBox 源'],
  );
  for (const item of [failed, empty]) {
    assert.deepEqual(Object.keys(item.extra), ['errors', 'warnings', 'sourceErrors']);
    assert.deepEqual(item.extra.errors, [item.message]);
  }
  expectSnapshot('C-12', { failed, empty, calls: sortedCalls() });
});

test('C-13 相对地址按重定向后的最终地址解析（单配置与多仓子地址）', async (t) => {
  useRoutes(t, {
    [`${A}/redir.json`]: moved(`${B}/final/c.json`),
    [`${B}/final/c.json`]: json(single('c13')),
    [`${A}/mredir.json`]: moved(`${B}/mfinal/index.json`),
    [`${B}/mfinal/index.json`]: json({ urls: ['./child.json'] }),
    [`${B}/mfinal/child.json`]: json(single('c13m')),
  });
  const spec = {
    sources: [
      { name: 'C13 跳转', url: `${A}/redir.json`, headers: { 'X-S47': 'c13' } },
      { name: 'C13 多仓跳转', url: `${A}/mredir.json`, headers: { 'X-S47': 'c13m' } },
    ],
  };
  const result = await outcome(() => buildTvboxConfig(spec));
  const text = JSON.stringify(result.value.config);
  assert.ok(text.includes(`${B}/final/jar/c13.jar`));
  assert.ok(text.includes(`${B}/mfinal/jar/c13m.jar`));
  assert.ok(calls.some((call) => call.url === `${B}/mfinal/child.json`));
  assert.equal('X-S47' in calls.find((call) => call.url === `${B}/final/c.json`).headers, false);
  expectSnapshot('C-13', { result, calls: sortedCalls() });
});

test('C-14 去重：本机多仓子源先认领，远程同地址（忽略 hash）被跳过并告警', async (t) => {
  useRoutes(t, { [`${B}/dup.json`]: json(single('c14')) });
  const res = resource(14, { urls: [`${B}/dup.json#frag`] });
  const spec = { customResourceIds: [14], sources: [{ name: 'C14 远程', url: `${B}/dup.json` }] };
  const result = await outcome(() => buildTvboxConfig(spec, { resolveResource: resolverOf(res) }));
  assert.equal(calls.length, 1);
  assert.ok(result.value.warnings.includes('源「C14 远程」地址重复，已跳过'));
  assert.deepEqual(
    result.value.sources.map((item) => [item.name, item.parentName]),
    [['dup', res.name]],
  );
  expectSnapshot('C-14', { result, calls: sortedCalls() });
});

test('S5 同一 spec 连续调用两次：每次调用的状态独立，结果相同', async (t) => {
  useRoutes(t, { [`${B}/dup.json`]: json(single('s5')) });
  const res = resource(15, { urls: [`${B}/dup.json`] });
  const spec = { customResourceIds: [15], sources: [{ name: 'S5 远程', url: `${B}/dup.json` }] };
  const options = { resolveResource: resolverOf(res) };
  const first = await outcome(() => buildTvboxConfig(spec, options));
  const second = await outcome(() => buildTvboxConfig(spec, options));
  assert.equal(encode(second), encode(first));
  assert.equal(calls.length, 2);
});

test('C-15 嵌套多仓：子源又返回 urls 时只记该子源错误', async (t) => {
  useRoutes(t, {
    [`${A}/n/index.json`]: json({ urls: ['./inner.json', './fine.json'] }),
    [`${A}/n/inner.json`]: json({ urls: ['./deeper.json'] }),
    [`${A}/n/fine.json`]: json(single('c15')),
  });
  const result = await outcome(() =>
    buildTvboxConfig({ sources: [{ name: 'C15 嵌套', url: `${A}/n/index.json` }] }),
  );
  assert.deepEqual(result.value.criticalErrors, []);
  assert.deepEqual(result.value.sourceErrors, [
    {
      name: 'inner',
      message: '多仓单资源「inner」返回了 urls 多仓；多仓 urls 中的 url 必须是 TVBox 单资源地址',
    },
  ]);
  expectSnapshot('C-15-nested', { result, calls: sortedCalls() });
});

test('C-15 展开预算：超过 100 个单资源时只保留 100 个，超限错误逐条记录', async (t) => {
  const map = {};
  const parents = [`${A}/b1/index.json`, `${B}/b2/index.json`];
  for (const [p, parent] of parents.entries()) {
    const children = Array.from({ length: 51 }, (_, i) => parent.replace('index', `c${i}`));
    map[parent] = json({ urls: children });
    for (const [i, child] of children.entries()) {
      map[child] = json({ sites: [{ key: `b${p}-${i}`, name: `b${p}-${i}`, api: 'csp_S47' }] });
    }
  }
  useRoutes(t, map);
  const spec = {
    sources: parents.map((url, index) => ({ name: `C15 预算 ${index + 1}`, url })),
  };
  const result = await outcome(() => buildTvboxConfig(spec));
  const over = '多仓展开后的 TVBox 单资源超过 100 个';
  assert.equal(result.value.stats.sources, 100);
  assert.equal(result.value.stats.multiRepoChildren, 100);
  assert.equal(result.value.sourceErrors.length, 2);
  assert.ok(result.value.sourceErrors.every((item) => item.message === over));
  assert.deepEqual(result.value.criticalErrors, []);
  assert.equal(calls.length, 104);
});

test('C-16 远程 sources 发起顺序 = 启用 source 顺序，参数含默认头', async (t) => {
  const urls = [`${B}/o1.json`, `${A}/o2.json`, `${B}/o3.json`];
  useRoutes(t, Object.fromEntries(urls.map((url, i) => [url, json(single(`o${i}`))])));
  const spec = {
    sources: [
      { name: 'O1', url: urls[0], headers: { 'X-S47': 'o1' } },
      { name: 'O 停用', url: `${A}/o-off.json`, enabled: false },
      { name: 'O2', url: urls[1] },
      { name: 'O3', url: urls[2], headers: { Authorization: 'Bearer s47-fake-token-0001' } },
    ],
  };
  const result = await outcome(() => buildTvboxConfig(spec));
  const base = { method: 'GET', redirect: 'manual' };
  assert.deepEqual(calls, [
    { url: urls[0], ...base, headers: { 'user-agent': UA, accept: ACCEPT, 'X-S47': 'o1' } },
    { url: urls[1], ...base, headers: { 'user-agent': UA, accept: ACCEPT } },
    {
      url: urls[2],
      ...base,
      headers: { 'user-agent': UA, accept: ACCEPT, Authorization: 'Bearer s47-fake-token-0001' },
    },
  ]);
  expectSnapshot('C-16-order', { result, calls });
});

test('C-16 同一父多仓内子源按下标顺序发起，结果按下标合并', async (t) => {
  const children = Array.from({ length: 8 }, (_, i) =>
    i % 3 === 2 ? `${B}/x/k${i}.json` : `${A}/k/k${i}.json`,
  );
  const map = { [`${A}/k/index.json`]: json({ urls: children }) };
  for (const [i, url] of children.entries()) map[url] = json(single(`k${i}`));
  useRoutes(t, map);
  const spec = {
    sources: [{ name: 'K 多仓', url: `${A}/k/index.json`, headers: { 'X-S47': 'k' } }],
  };
  const result = await outcome(() => buildTvboxConfig(spec));
  const childCalls = calls.slice(1);
  assert.deepEqual(
    childCalls.map((call) => call.url),
    children,
  );
  for (const call of childCalls) {
    const sameOrigin = call.url.startsWith(A);
    assert.equal(call.headers['X-S47'], sameOrigin ? 'k' : undefined, call.url);
  }
  assert.deepEqual(
    result.value.sources.map((item) => item.name),
    children.map((_, i) => `k${i}`),
  );
  expectSnapshot('C-16-children', { result, calls });
});

test('C-16 多仓子源并发上限为 6：释放一个后才发起第 7 个', async (t) => {
  const held = [];
  const hold = (value) => () => new Promise((resolve) => held.push(() => resolve(json(value)())));
  const children = Array.from({ length: 8 }, (_, i) => `${A}/h/c${i}.json`);
  const map = { [`${A}/h/index.json`]: json({ urls: children }) };
  for (const [i, url] of children.entries()) map[url] = hold(single(`h${i}`));
  useRoutes(t, map);
  const pending = buildTvboxConfig({ sources: [{ name: 'H 多仓', url: `${A}/h/index.json` }] });
  await settle();
  assert.equal(calls.length, 1 + 6);
  held.shift()();
  await settle();
  assert.equal(calls.length, 1 + 7);
  for (let round = 0; round < 10 && (held.length || calls.length < 9); round += 1) {
    while (held.length) held.shift()();
    await settle();
  }
  const result = await pending;
  assert.deepEqual(
    calls.map((call) => call.url),
    [`${A}/h/index.json`, ...children],
  );
  assert.deepEqual(
    result.sources.map((item) => item.name),
    children.map((_, i) => `c${i}`),
  );
});

test('C-16 本机源串行：前一个本机源的子源全部结算后才读取下一个，远程最后发起', async (t) => {
  const events = [];
  const track = (url, value) => () => {
    events.push(`F:${url}`);
    return new Promise((resolve) =>
      setTimeout(() => {
        events.push(`D:${url}`);
        resolve(json(value)());
      }, 5),
    );
  };
  const urls = [`${A}/s/a1.json`, `${A}/s/a2.json`, `${B}/s/remote.json`];
  useRoutes(t, Object.fromEntries(urls.map((url, i) => [url, track(url, single(`s${i}`))])));
  const multi = resource(161, { urls: ['./a1.json', './a2.json'] }, { sourceUrl: `${A}/s/i.json` });
  const plain = resource(162, single('s162'));
  const lookup = resolverOf(multi, plain);
  const resolveResource = (id) => {
    events.push(`R:${id}`);
    return lookup(id);
  };
  const spec = {
    customResourceIds: [161, 162],
    custom: { sites: [{ key: 's-inline', name: 'S 内联', api: 'csp_S47' }] },
    sources: [{ name: 'S 远程', url: urls[2] }],
  };
  const result = await outcome(() => buildTvboxConfig(spec, { resolveResource }));
  const at = (event) => events.indexOf(event);
  assert.ok(at('R:162') > at(`D:${urls[0]}`) && at('R:162') > at(`D:${urls[1]}`));
  assert.ok(at(`F:${urls[2]}`) > at('R:162'));
  assert.equal(at('R:161'), 0);
  assert.deepEqual(
    result.value.sources.map((item) => item.kind),
    ['remote', 'remote', 'resource', 'inline', 'remote'],
  );
  expectSnapshot('C-16-serial', { result, calls: sortedCalls() });
});

test('C-16 不同父多仓之间只锁定子请求的多重集合', async (t) => {
  const parents = [`${A}/q1/index.json`, `${B}/q2/index.json`];
  const map = {};
  for (const [p, parent] of parents.entries()) {
    const children = [0, 1, 2].map((i) => parent.replace('index', `q${i}`));
    map[parent] = json({ urls: children });
    for (const [i, child] of children.entries()) map[child] = json(single(`q${p}${i}`));
  }
  useRoutes(t, map);
  const spec = {
    sources: [
      { name: 'Q1', url: parents[0], headers: { 'X-S47': 'q1' } },
      { name: 'Q2', url: parents[1], headers: { 'X-S47': 'q2' } },
    ],
  };
  const result = await outcome(() => buildTvboxConfig(spec));
  assert.deepEqual(
    calls.slice(0, 2).map((call) => call.url),
    parents,
  );
  assert.equal(calls.length, 8);
  expectSnapshot('C-16-cross', { result, calls: sortedCalls() });
});

/* ------------------------------------------------------------------ */
/* buildTvboxIndex                                                     */
/* ------------------------------------------------------------------ */

const PUBLIC_BASE = 'https://pub-s47.example.test/';

function indexOutcome(spec, options) {
  try {
    return { ok: true, value: buildTvboxIndex(spec, options) };
  } catch (err) {
    return {
      ok: false,
      name: err?.name,
      status: err?.status,
      message: err?.message,
      extra: err?.extra,
    };
  }
}

test('I-1 spec 非法：400，payload 为 {errors, warnings}', () => {
  const results = [{ sources: [], customResourceIds: [] }, '', { customResourceIds: 'x' }].map(
    (spec) => indexOutcome(spec),
  );
  for (const result of results) {
    assert.equal(result.status, 400);
    assert.deepEqual(Object.keys(result.extra), ['errors', 'warnings']);
  }
  expectSnapshot('I-1', results);
});

test('I-2 多仓索引：相对子地址按 sourceUrl 解析，子项警告透传；全部子项被过滤时报错', () => {
  const multi = resource(
    21,
    {
      urls: [
        './x.json',
        { name: 'I2 对象', url: 'https://cdn-s47.example.test/y.json' },
        'ftp://bad-s47.example.test/z.json',
        './x.json',
      ],
    },
    { sourceUrl: 'https://src-s47.example.test/r/index.json' },
  );
  const dead = resource(22, { urls: ['ftp://bad-s47.example.test/a.json'] });
  const result = indexOutcome(
    { customResourceIds: [21, 22] },
    { resolveResource: resolverOf(multi, dead), publicBaseUrl: PUBLIC_BASE },
  );
  assert.deepEqual(
    result.value.entries.map((entry) => entry.url),
    ['https://src-s47.example.test/r/x.json', 'https://cdn-s47.example.test/y.json'],
  );
  assert.deepEqual(result.value.sourceErrors, [
    { name: dead.name, message: '多仓中没有可用的单资源地址' },
  ]);
  expectSnapshot('I-2', result);
});

test('I-3 单配置本机源 + publicBaseUrl：聚合自有子地址、聚合 token、不泄露资源 token', () => {
  const plain = resource(31, single('i3a'), { slug: 's47c-i3 a' });
  const token = resource(32, single('i3b'), {
    slug: 's47c-i3b',
    accessToken: 's47-resource-token-0001',
  });
  const aggregate = { id: 0, slug: 's47c-agg', accessToken: 's47-agg-token&x=1' };
  const result = indexOutcome(
    { customResourceIds: [31, 32] },
    {
      resolveResource: resolverOf(plain, token),
      publicBaseUrl: `${PUBLIC_BASE}/`,
      aggregate,
    },
  );
  const urls = result.value.entries.map((entry) => entry.url);
  assert.equal(urls.length, 2);
  for (const url of urls) {
    assert.match(
      url,
      /^https:\/\/pub-s47\.example\.test\/tvbox\/s47c-agg\/source\/[0-9a-f]{16}\.json\?token=s47-agg-token%26x%3D1$/,
    );
    assert.ok(!url.includes('s47c-i3'), `子地址不得包含资源 slug: ${url}`);
  }
  assert.ok(!result.value.body.includes('s47-resource-token-0001'), '不得泄露资源 token');
  assert.ok(!result.value.warnings.some((item) => item.includes('会包含该密钥')));
  expectSnapshot('I-3', result);
});

test('I-4 publicBaseUrl 为空：单配置源计入无法生成公开地址，多仓与远程照常输出', () => {
  const plain = resource(41, single('i4'));
  const multi = resource(42, { urls: ['https://cdn-s47.example.test/i4.json'] });
  const spec = {
    customResourceIds: [41, 42],
    sources: [{ name: 'I4 远程', url: 'https://remote-s47.example.test/i4.json' }],
  };
  const result = indexOutcome(spec, {
    resolveResource: resolverOf(plain, multi),
    // 已保存聚合但未配置公开地址：子地址只能是相对路径，按无法生成公开地址处理。
    aggregate: { id: 0, slug: 's47c-agg4' },
  });
  assert.deepEqual(result.value.sourceErrors, [
    { name: plain.name, message: '无法生成公开地址，请先配置公开访问地址' },
  ]);
  assert.equal(result.value.entries.length, 2);
  expectSnapshot('I-4', result);
});

test('I-5 本机源异常与停用：各自 sourceError，停用出警告并记 enabled:false', () => {
  const remote = { name: 'I5 远程', url: 'https://remote-s47.example.test/i5.json' };
  const noResolver = indexOutcome({ customResourceIds: [50], sources: [remote] });
  const list = [
    resource(54, single('i5'), { kind: 'raw' }),
    resource(55, '{not json'),
    resource(56, { parses: [] }),
    resource(57, single('i5off'), { enabled: false }),
  ];
  const lookup = resolverOf(...list);
  const resolveResource = (id) => {
    if (id === 52) throw new Error('S47 读取失败');
    return lookup(id);
  };
  const result = indexOutcome(
    { customResourceIds: [52, 53, 54, 55, 56, 57], sources: [remote] },
    { resolveResource, publicBaseUrl: PUBLIC_BASE },
  );
  assert.deepEqual(noResolver.value.sourceErrors, [
    { name: 'TVBox 源 #50', message: '当前环境无法读取本地资源' },
  ]);
  assert.deepEqual(result.value.sourceErrors.slice(0, 3), [
    { name: 'TVBox 源 #52', message: 'S47 读取失败' },
    { name: 'TVBox 源 #53', message: '资源不存在' },
    { name: list[0].name, message: '引用的资源不是 TVBox 源' },
  ]);
  assert.ok(result.value.warnings.includes(`「${list[3].name}」已停用，已跳过`));
  assert.equal(result.value.sources[0].enabled, false);
  expectSnapshot('I-5', { noResolver, result });
});

test('I-6 旧版远程 sources 原样输出、停用静默跳过；内联 custom 只出警告', () => {
  const spec = {
    sources: [
      { name: 'I6 一', url: 'https://remote-s47.example.test/i6-1.json' },
      { name: 'I6 停用', url: 'https://remote-s47.example.test/i6-off.json', enabled: false },
      { name: 'I6 二', url: 'https://remote-s47.example.test/i6-2.json' },
    ],
    custom: { sites: [{ key: 'i6', name: 'I6 内联', api: 'csp_S47' }] },
  };
  const result = indexOutcome(spec, { publicBaseUrl: PUBLIC_BASE });
  assert.deepEqual(
    result.value.config.urls.map((item) => item.name),
    ['I6 一', 'I6 二'],
  );
  assert.ok(result.value.warnings.includes('内联自定义配置无法转换为多仓地址，已跳过'));
  expectSnapshot('I-6', result);
});

test('I-7 URL 校验、去重、名称截断与空名称兜底', () => {
  const long = resource(71, single('i7a'), { name: '长'.repeat(81), slug: 's47c-i7a' });
  const blank = resource(72, single('i7b'), { name: '', slug: 's47c-i7b' });
  const multi = resource(73, { urls: ['https://cdn-s47.example.test/i7.json'] });
  const spec = {
    customResourceIds: [71, 72, 73],
    sources: [{ name: 'I7 重复', url: 'https://cdn-s47.example.test/i7.json#x' }],
  };
  const resolveResource = resolverOf(long, blank, multi);
  const aggregate = { id: 0, slug: 's47c-agg7' };
  const named = indexOutcome(spec, { resolveResource, publicBaseUrl: PUBLIC_BASE, aggregate });
  assert.deepEqual(
    named.value.entries.map((entry) => entry.name),
    ['长'.repeat(80), 'TVBox 源', 'i7'],
  );
  assert.ok(
    named.value.warnings.includes(
      '「I7 重复」与前面的地址重复，已跳过：https://cdn-s47.example.test/i7.json',
    ),
  );
  const credential = indexOutcome(spec, {
    resolveResource,
    publicBaseUrl: 'https://u:p@pub-s47.example.test',
    aggregate,
  });
  const invalid = indexOutcome(spec, {
    resolveResource,
    publicBaseUrl: 'https://bad host-s47.example.test',
    aggregate,
  });
  assert.equal(
    credential.value.sourceErrors[0].message,
    `「${'长'.repeat(80)}」的地址不能包含账号密码`,
  );
  assert.equal(invalid.value.sourceErrors[0].message, `「${'长'.repeat(80)}」的地址不合法`);
  expectSnapshot('I-7', { named, credential, invalid });
});

test('I-8 空结果：两种 502 文案，errors = [message, ...sourceErrors]', () => {
  const off = resource(82, single('i8'), { enabled: false });
  const failed = indexOutcome({ customResourceIds: [81] }, { resolveResource: resolverOf(off) });
  const disabled = indexOutcome({ customResourceIds: [82] }, { resolveResource: resolverOf(off) });
  assert.deepEqual(
    [failed.status, failed.message, disabled.status, disabled.message],
    [502, '没有可用的 TVBox 多仓地址', 502, '没有启用中的 TVBox 源'],
  );
  assert.deepEqual(failed.extra.errors, ['没有可用的 TVBox 多仓地址', 'TVBox 源 #81：资源不存在']);
  assert.deepEqual(disabled.extra.errors, ['没有启用中的 TVBox 源']);
  for (const item of [failed, disabled]) {
    assert.deepEqual(Object.keys(item.extra), ['errors', 'warnings', 'sourceErrors']);
  }
  expectSnapshot('I-8', { failed, disabled });
});

test('I-9 同步性：返回值不是 Promise，调用期间不发任何外部请求', (t) => {
  useRoutes(t);
  const multi = resource(91, { urls: [`${A}/i9.json`] });
  const spec = { customResourceIds: [91], sources: [{ name: 'I9 远程', url: `${B}/i9.json` }] };
  const result = buildTvboxIndex(spec, { resolveResource: resolverOf(multi) });
  assert.equal(result instanceof Promise, false);
  assert.equal(typeof result.body, 'string');
  assert.equal(calls.length, 0);
  expectSnapshot('I-9', result);
});

test('快照文件存在，且与本文件用到的用例一一对应', () => {
  assert.ok(EXPECTED, `缺少 ${fixturePath}（草稿已写入系统临时目录）`);
  assert.deepEqual([...USED].sort(), Object.keys(EXPECTED).sort());
});
