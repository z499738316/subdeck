/*
 * TVBox 归一化/合并域特征测试（S4-11）：拆分前锁定 normalizeTvboxSpec、
 * collectTvboxWarnings、normalizeTvboxMultiRepoUrls（多仓子项归一化的导出包装）、
 * resolveRelativeTvboxUrls 与 prepareSource/mergeSites/mergeTopLevel（经
 * buildTvboxConfig 的本机源注入路径）的完整输出，以及 tvbox 导出面。
 *
 * - 只 import base（49468ae）上已有的 src/tvbox.js 与 Node 内置模块，保证同一
 *   文件能在拆分前后跑通；无网络：merge 场景全部经 resolveResource 注入本机源
 *   驱动，不触碰 fetch/dns。
 * - 期望值 test/fixtures/tvbox-normalize-merge-characterization.json 由 base 实现
 *   生成（每个用例一行编码字符串，undefined 用 {"$undef":true} 占位，锁 key
 *   顺序）；本文件不提供重新生成开关，快照缺失时只把草稿写到系统临时目录并
 *   让测试失败。
 * - normalizeMultiRepoChildren 是私有函数：经导出包装 normalizeTvboxMultiRepoUrls
 *   直达除 headers 继承外的全部分支；headers 同源继承分支由聚合构建测试覆盖，
 *   本文件不重复。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

type MultiRepoOptions = { baseUrl?: string; label?: string; warnings?: string[] };
type MultiRepoUrl = { name: string; url: string };
type MultiRepoNormalizer = (rawUrls: unknown, options?: MultiRepoOptions) => MultiRepoUrl[];

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s411tv-'));
process.env.DATA_DIR = dataDir;

const {
  buildTvboxConfig,
  collectTvboxWarnings,
  normalizeTvboxMultiRepoUrls,
  normalizeTvboxSpec,
  resolveRelativeTvboxUrls,
} = await import('../src/modules/tvbox/core/index.js');

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'tvbox-normalize-merge-characterization.json',
);
const EXPECTED = fs.existsSync(fixturePath)
  ? JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
  : null;
const DRAFT: Record<string, string> = {};
const USED = new Set();

test.after(() => {
  if (!EXPECTED) {
    const draft = path.join(os.tmpdir(), 'tvbox-normalize-merge-characterization.draft.json');
    fs.writeFileSync(draft, `${JSON.stringify(DRAFT, null, 2)}\n`);
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function encode(value: unknown) {
  return JSON.stringify(value, (_key, item) => (item === undefined ? { $undef: true } : item));
}

function expectSnapshot(id: string, value: unknown) {
  assert.equal(USED.has(id), false, `${id} 重复使用`);
  USED.add(id);
  const text = encode(value);
  if (!EXPECTED) {
    DRAFT[id] = text;
    return;
  }
  assert.equal(text, EXPECTED[id], `${id} 与 base 快照不一致`);
}

async function outcome(fn: () => unknown) {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    // 边界：catch 变量是 unknown，只读取异常对象既有字段。
    const view = err as { name?: unknown; status?: unknown; message?: unknown } | null;
    return { ok: false, name: view?.name, status: view?.status, message: view?.message };
  }
}

function resource(id: number, config: unknown, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `S411 本机源 ${id}`,
    kind: 'tvbox_json',
    enabled: true,
    slug: `s411-r${id}`,
    sourceUrl: '',
    accessToken: '',
    tvbox: {},
    content: typeof config === 'string' ? config : JSON.stringify(config),
    ...overrides,
  };
}

const resolverOf =
  (...list: Array<{ id: number }>) =>
  (id: unknown) =>
    list.find((item) => item.id === id) ?? null;

/* ------------------------------------------------------------------ */
/* T1 normalizeTvboxSpec                                               */
/* ------------------------------------------------------------------ */

test('T1 合法 spec：源归一化、headers 过滤、去重与默认值', () => {
  const result = normalizeTvboxSpec({
    sources: [
      {
        name: 'S411 主源',
        url: 'https://s411-a.example.test/tvbox.json#frag',
        headers: {
          'X-S411': 'ok',
          host: 'evil',
          '': '空键',
          'Content-Length': '9',
          num: 123,
          ok2: 'v',
        },
      },
      { url: 'https://s411-b.example.test/cfg.json' },
      { name: 'S411 重复', url: 'https://s411-a.example.test/tvbox.json' },
    ],
    customResourceIds: [5, '6', 6, 0, 'x'],
    custom: { sites: [{ key: 't1-c1', name: 'T1 内联', api: 'csp_T1' }] },
    options: { cacheTtl: 600, dedupe: 'keep', tagNames: true },
  });
  expectSnapshot('t1/full-valid', result);
});

test('T1 字符串输入：空串、非法 JSON 与合法 JSON 字符串', () => {
  const empty = normalizeTvboxSpec('   ');
  const badJson = normalizeTvboxSpec('not-json');
  const validJson = normalizeTvboxSpec(
    '{"sources":[{"name":"S411 字符串源","url":"https://s411-c.example.test/a.json"}]}',
  );
  expectSnapshot('t1/string-inputs', { empty, badJson, validJson });
});

test('T1 顶层形状与 sources 非法', () => {
  const array = normalizeTvboxSpec([]);
  const badSources = normalizeTvboxSpec({ sources: 'x' });
  expectSnapshot('t1/bad-shapes', { array, badSources });
});

test('T1 逐源错误：enabled 与 disabled 的 errors/warnings 分流', () => {
  const result = normalizeTvboxSpec({
    sources: [
      { name: '缺 URL 源' },
      { name: '坏 URL 源', url: 'not a url' },
      { name: 'FTP 源', url: 'ftp://s411.example.test/a.json' },
      { name: '带凭据源', url: 'https://u:p@s411.example.test/a.json' },
      { name: '停用坏源', url: 'ftp://s411.example.test/b.json', enabled: false },
      { name: '停用缺 URL 源', enabled: false },
    ],
  });
  expectSnapshot('t1/source-errors', result);
});

test('T1 超 20 个远程源报错', () => {
  const sources = Array.from({ length: 21 }, (_, i) => ({
    name: `T1 源 ${i + 1}`,
    url: `https://s411-max.example.test/c${i}.json`,
  }));
  const result = normalizeTvboxSpec({ sources });
  expectSnapshot('t1/max-sources', result);
});

test('T1 customResourceIds 非数组', () => {
  const result = normalizeTvboxSpec({ customResourceIds: 'x', sources: [] });
  expectSnapshot('t1/custom-ids-bad', result);
});

test('T1 custom 各形态', () => {
  const cases: Array<Record<string, unknown>> = [
    { custom: 'str' },
    { custom: { urls: ['./a.json'] } },
    { custom: { sites: 'x' } },
    { custom: { spider: 'x' } },
    { custom: { sites: [] } },
  ];
  const results = cases.map((input) => normalizeTvboxSpec(input));
  expectSnapshot('t1/custom-shapes', results);
});

test('T1 options 各形态', () => {
  const cases = [
    { options: 'x' },
    { options: { cacheTtl: 10, dedupe: 'bad', tagNames: 1 } },
    { options: { cacheTtl: 90_000 } },
  ];
  const results = cases.map((input) => normalizeTvboxSpec(input));
  expectSnapshot('t1/options', results);
});

test('T1 无可用源报错', () => {
  const result = normalizeTvboxSpec({ sources: [] });
  expectSnapshot('t1/empty', result);
});

/* ------------------------------------------------------------------ */
/* T2 collectTvboxWarnings                                             */
/* ------------------------------------------------------------------ */

test('T2 sites 缺陷全谱', () => {
  const warnings = collectTvboxWarnings({
    sites: [
      'not-an-object',
      { name: '无 key 站点', api: 'x' },
      { key: 't2-k1' },
      { key: 't2-k2', name: 'N2', api: 123 },
      {
        key: 't2-k2',
        name: 'N2b',
        api: 'ok',
        type: 'x',
        ext: 5,
        jar: 6,
        searchable: 'x',
        quickSearch: {},
        filterable: 'y',
        changeable: [],
      },
      { key: 't2-k2', name: 'N2c', api: 'ok2' },
    ],
  });
  expectSnapshot('t2/sites', warnings);
});

test('T2 lives 与 parses 缺陷', () => {
  const warnings = collectTvboxWarnings({
    lives: [
      'bad',
      { url: 'https://l-s411.example.test/a' },
      { name: 'L1' },
      { name: 'L2', url: 5 },
      { name: 'L3', urls: 'x' },
      { name: 'L4', urls: ['ok', 5, 'ok', { url: 6 }, 'x'] },
      { name: 'L5', url: 'ok', channels: 'x' },
    ],
    parses: ['bad', { name: 'P1' }, { url: 'u' }, { name: 'P2', url: 'u2', type: {} }],
  });
  expectSnapshot('t2/lives-parses', warnings);
});

test('T2 sites 与 lives 都为空数组、标量字段非字符串', () => {
  const warnings = collectTvboxWarnings({
    sites: [],
    lives: [],
    spider: 1,
    jar: [],
    logo: {},
    wallpaper: true,
  });
  expectSnapshot('t2/empty-and-scalars', warnings);
});

test('T2 warnings 透传追加；非对象 config 原样返回', () => {
  const passed: string[] = [];
  const returned = collectTvboxWarnings({ spider: 1 }, 'T2 标签', passed);
  assert.equal(returned === passed, true, '传入数组应原样返回');
  assert.deepEqual(returned, ['T2 标签 的 spider 应为字符串']);
  for (const config of [null, 'str', 5, [] as unknown[]]) {
    const warnings = ['已有'];
    assert.equal(collectTvboxWarnings(config, 'T2 标签', warnings) === warnings, true);
    assert.deepEqual(warnings, ['已有']);
  }
});

/* ------------------------------------------------------------------ */
/* T3 normalizeTvboxMultiRepoUrls（normalizeMultiRepoChildren 导出包装） */
/* ------------------------------------------------------------------ */

test('T3 子项格式：字符串 / {name,url} / {title,url}', () => {
  const warnings: string[] = [];
  const result = (normalizeTvboxMultiRepoUrls as MultiRepoNormalizer)(
    [
      'https://a-s411.example.test/str.json',
      { name: '对象名', url: 'https://b-s411.example.test/obj.json' },
      { title: '标题名', url: 'https://c-s411.example.test/title.json' },
      { title: '双键并存', name: '名称优先', url: 'https://d-s411.example.test/both.json' },
    ],
    { label: 'T3 多仓', warnings },
  );
  expectSnapshot('t3/formats', { result, warnings });
});

test('T3 非法子项：非对象 / 缺 URL / 坏 URL / ftp / 凭据 / 重复', () => {
  const warnings: string[] = [];
  const result = (normalizeTvboxMultiRepoUrls as MultiRepoNormalizer)(
    [
      42,
      null,
      { name: '缺 URL' },
      { name: '坏 URL', url: 'not a url' },
      'ftp://s411.example.test/a.json',
      'https://u:p@s411.example.test/a.json',
      'https://e-s411.example.test/dup.json#frag',
      'https://e-s411.example.test/dup.json',
    ],
    { label: 'T3 多仓', warnings },
  );
  expectSnapshot('t3/invalid', { result, warnings });
});

test('T3 相对子地址按 baseUrl 解析；名称按文件名 / hostname 兜底', () => {
  const warnings: string[] = [];
  const result = (normalizeTvboxMultiRepoUrls as MultiRepoNormalizer)(
    [
      './x.json',
      'https://f-s411.example.test/path/my-config.json',
      'https://g-s411.example.test',
      'https://h-s411.example.test/dir.with.dots/under_score-file.YAML',
    ],
    { baseUrl: 'https://base-s411.example.test/multi/index.json', label: 'T3 多仓', warnings },
  );
  expectSnapshot('t3/relative-and-names', { result, warnings });
});

/* ------------------------------------------------------------------ */
/* T4 resolveRelativeTvboxUrls                                         */
/* ------------------------------------------------------------------ */

test('T4 URL/PATH 字段、数组值、scheme 前缀与守卫', () => {
  const longInline = `data:application/json;base64,${'A'.repeat(3000)}`;
  const config = {
    spider: './jar/x.jar',
    jar: './jar/y.jar',
    urls: ['./a.json', 'https://abs-s411.example.test/b.json'],
    api: 'csp_X',
    js: './js/a.js',
    ext: './ext.json',
    extLong: longInline,
    extSpaced: '  ./spaced.json  ',
    nested: { spider: './n.jar', api: './js/n.js', keep: 'data:application/json,{}' },
  };
  const resolved = resolveRelativeTvboxUrls(config, 'https://t4-s411.example.test/cfg/index.json');
  expectSnapshot('t4/fields', { resolved, config });
  assert.equal(config.api, 'csp_X');
  assert.equal(config.extLong, longInline);
  assert.equal(config.extSpaced, '  ./spaced.json  ');
  assert.equal(config.nested.keep, 'data:application/json,{}');
});

test('T4 非法 baseUrl：返回 0 且对象不变', () => {
  const config = { spider: './jar/x.jar', nested: { api: './js/a.js' } };
  const before = encode(config);
  const resolved = resolveRelativeTvboxUrls(config, 'https://bad host-s411.example.test');
  assert.equal(resolved, 0);
  assert.equal(encode(config), before);
});

/* ------------------------------------------------------------------ */
/* T5 prepareSource / mergeSites / mergeTopLevel（经 buildTvboxConfig） */
/* ------------------------------------------------------------------ */

test('T5 M1 prepareSource：源带 sourceUrl 时相对地址解析 + 站点预处理全谱', async () => {
  const m1 = resource(
    1,
    {
      spider: './jar/m1.jar',
      sites: [
        { key: 'm1-ok', name: 'M1 正常', api: './api/m1.json', ext: './ext/m1.json' },
        'not-an-object',
        { name: 'M1 无 key', api: './api/x.json' },
        { key: 'm1-noapi', name: 'M1 无 api' },
        { key: 'm1-noname', api: './api/noname.json' },
        { key: 'm1-type3', name: 'M1 类型三', type: 3, api: './api/t3.json' },
        { key: 'm1-csp', name: 'M1 CSP', api: 'csp_M1' },
      ],
      lives: [{ name: 'M1 直播', type: 0, url: './live/m1.txt' }],
    },
    { sourceUrl: 'https://m1-s411.example.test/cfg/index.json' },
  );
  const result = await outcome(() =>
    buildTvboxConfig({ customResourceIds: [1] }, { resolveResource: resolverOf(m1) }),
  );
  expectSnapshot('t5/m1-prepare', result);
});

test('T5 M1 无 spider：needsJar 站点计 missingJar 与 sitesWithoutJar 警告', async () => {
  const mj = resource(11, {
    sites: [
      { key: 'mj-1', name: 'MJ 类型三', type: 3, api: './api/mj.json' },
      { key: 'mj-2', name: 'MJ CSP', api: 'csp_MJ' },
      { key: 'mj-3', name: 'MJ 普通', api: './api/plain.json' },
    ],
  });
  const result = await outcome(() =>
    buildTvboxConfig({ customResourceIds: [11] }, { resolveResource: resolverOf(mj) }),
  );
  expectSnapshot('t5/m1-missing-jar', result);
});

test('T5 M2 dedupe=smart：同 identity 站点的 jar 交互与字段补齐', async () => {
  const m2a = resource(21, {
    spider: './spider-m2.jar',
    sites: [
      { key: 'm2-a1', name: 'A1', api: './a1.json' },
      { key: 'm2-a2', name: 'A2', api: 'csp_A2', jar: './j1.jar' },
      { key: 'm2-a3', name: 'A3', api: 'csp_A3' },
      { key: 'm2-a4', name: 'A4', api: './a4.json', ext: 'm2ext' },
    ],
  });
  const m2b = resource(22, {
    sites: [
      { key: 'm2-a1', name: 'B1', api: './a1.json', jar: './j2.jar' },
      { key: 'm2-a2', name: 'B2', api: 'csp_A2', jar: './j3.jar' },
      { key: 'm2-a3', name: 'B3', api: 'csp_A3', jar: './j4.jar' },
      { key: 'm2-a4', name: 'B4', api: './a4.json', ext: 'm2ext', searchable: 1 },
    ],
  });
  const result = await outcome(() =>
    buildTvboxConfig(
      { customResourceIds: [21, 22], options: { dedupe: 'smart' } },
      { resolveResource: resolverOf(m2a, m2b) },
    ),
  );
  expectSnapshot('t5/m2-dedupe-smart', result);
});

test('T5 M3 dedupe=keep + key 冲突改名与 tagNames 后缀', async () => {
  const m3a = resource(31, { sites: [{ key: 'm3-k', name: 'M3 甲', api: './one.json' }] });
  const m3b = resource(32, { sites: [{ key: 'm3-k', name: 'M3 乙', api: './two.json' }] });
  const m3c = resource(
    33,
    { sites: [{ key: 'm3-k__s411-r32', name: 'M3 丙', api: './three.json' }] },
    { slug: 's411-r33' },
  );
  const m3d = resource(34, { sites: [{ key: 'm3-k', name: 'M3 丁', api: './four.json' }] });
  const result = await outcome(() =>
    buildTvboxConfig(
      { customResourceIds: [31, 32, 33, 34], options: { dedupe: 'keep', tagNames: true } },
      { resolveResource: resolverOf(m3a, m3b, m3c, m3d) },
    ),
  );
  expectSnapshot('t5/m3-keep-keyconflict', result);
});

test('T5 M4 mergeTopLevel：各字段去重 / 冲突 / 非数组 / 回填与 spider 兜底', async () => {
  const m4a = resource(41, {
    sites: [{ key: 'm4-site', name: 'M4 站点', api: './m4.json' }],
    lives: [{ name: 'L1', type: 0, url: './l1.txt' }],
    parses: [{ name: 'P1', type: 0, url: './p1.json' }],
    rules: [{ name: 'R1', host: 'a-s411.example.test' }],
    doh: [{ name: 'D1', url: 'https://doh-s411.example.test/d1' }],
    ads: ['ad-1'],
    proxy: ['px-1'],
    flags: ['f-1'],
    wallpaper: '',
  });
  const m4b = resource(42, {
    sites: [{ key: 'm4-site2', name: 'M4 站点二', api: './m4b.json' }],
    lives: [
      { name: 'L1', type: 0, url: './l1.txt' },
      { name: 'L2', type: 0, url: './l2.txt' },
    ],
    parses: [{ name: 'P1 改', type: 0, url: './p1.json' }],
    rules: 'not-an-array',
    doh: [{ name: 'D2', url: 'https://doh-s411.example.test/d2' }],
    ads: ['ad-1', 'ad-2'],
    proxy: 'bad-proxy',
    flags: ['f-1'],
    wallpaper: 'https://wall-s411.example.test/w.png',
    logo: 'https://logo-s411.example.test/l.png',
    spider: './spider-m4.jar',
  });
  const result = await outcome(() =>
    buildTvboxConfig({ customResourceIds: [41, 42] }, { resolveResource: resolverOf(m4a, m4b) }),
  );
  expectSnapshot('t5/m4-top-level', result);
});

/* ------------------------------------------------------------------ */
/* T6 导出面                                                           */
/* ------------------------------------------------------------------ */

test('T6 tvbox 导出面', async () => {
  expectSnapshot(
    't6/export-names',
    Object.keys(await import('../src/modules/tvbox/core/index.js')).sort(),
  );
});

test('快照文件存在，且与本文件用到的用例一一对应', () => {
  assert.ok(EXPECTED, `缺少 ${fixturePath}（草稿已写入系统临时目录）`);
  assert.deepEqual([...USED].sort(), Object.keys(EXPECTED).sort());
});
