/*
 * normalizeResourceInput 特征测试（S4-5）：拆分前锁定资源归一化的完整返回值
 * { errors, errorDetails, warnings, value }（含数组顺序与 value 键顺序）。
 *
 * - 只 import base（03818ae）上已有的 src/resources.js 与 Node 内置模块，保证同一文件能在
 *   拆分前后跑通；不联网（函数本身无 I/O），随机 slug 只断言格式。
 * - 期望值 test/fixtures/resource-normalize-characterization.json 由 base 实现生成，本文件
 *   不提供重新生成开关；每组同时做 deepStrictEqual 与编码字符串比较。AI 多模型 P1a
 *   扩展 ai.models 并为模型名错误补行级 errorDetails 后，期望文件随契约同步更新。
 * - 另附手写语义断言：错误顺序、kind/ruleType 不可变、访问密钥保留/清除、来源链接四项校验、
 *   TVBox 多仓私网子地址按现状保留、名称控制字符原样保留、AI 模型衔接、4 MB 上限、入参不被修改。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CONTROL_CODES,
  TOKEN,
  TOKEN_SHORT,
  USERINFO_MARK,
} from './fixtures/resource-normalize-cases-a.js';
import { FAKE_AI_KEY, MIB4 } from './fixtures/resource-normalize-cases-b.js';
import { ALL_CASES, computeAll, decode, encode } from './fixtures/resource-normalize-run.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s45char-'));
process.env.DATA_DIR = dataDir;

const { normalizeResourceInput, KINDS } = await import('../src/resources.js');

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'resource-normalize-characterization.json',
);
const EXPECTED = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const RESULTS = computeAll(normalizeResourceInput);
const CASES = new Map(ALL_CASES.map((item) => [item.id, item]));
const VALUE_KEYS = [
  'slug',
  'name',
  'kind',
  'ruleType',
  'behavior',
  'format',
  'interval',
  'description',
  'content',
  'sourceUrl',
  'sourceAutoUpdate',
  'sourceInterval',
  'accessToken',
  'enabled',
  'ai',
];
const result = (id) => RESULTS.get(id).result;
const raw = (id) => RESULTS.get(id).raw;
const idsWith = (prefix) => [...RESULTS.keys()].filter((id) => id.startsWith(prefix));

test('用例矩阵与期望文件一一对应，全部资源类型与规则子类型都有覆盖', () => {
  const ids = ALL_CASES.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, '用例 id 不得重复');
  assert.deepEqual([...ids].sort(), Object.keys(EXPECTED).sort());
  const kinds = new Set([...RESULTS.values()].map((item) => item.result.value?.kind));
  assert.deepEqual([...KINDS].sort(), [...kinds].filter((kind) => KINDS.includes(kind)).sort());
  const ruleTypes = new Set(
    [...RESULTS.values()].map((item) => item.result.value?.ruleType).filter(Boolean),
  );
  assert.deepEqual([...ruleTypes].sort(), ['proxy', 'replace', 'toc']);
});

test('全矩阵快照：errors / errorDetails / warnings / value 完整一致', () => {
  for (const [id, item] of RESULTS) {
    assert.ok(EXPECTED[id], `${id} 缺少期望值`);
    assert.deepStrictEqual(item.result, decode(EXPECTED[id]), id);
    assert.equal(encode(item.result), EXPECTED[id], `${id} 编码（含 key 顺序）`);
  }
});

test('返回结构：四键顺序固定、value 15 键顺序固定、不抛异常、入参与 existing 不被修改', () => {
  for (const [id, item] of RESULTS) {
    assert.deepEqual(Object.keys(item.raw), ['errors', 'errorDetails', 'warnings', 'value'], id);
    assert.deepEqual(Object.keys(item.raw.value), VALUE_KEYS, id);
    assert.ok(item.inputSame, `${id} input 被修改`);
    assert.ok(item.existingSame, `${id} existing 被修改`);
  }
  assert.equal(normalizeResourceInput.length, 1);
  for (const id of ALL_CASES.filter((item) => item.randomSlug).map((item) => item.id)) {
    assert.equal(result(id).value.slug, '<random>', id);
  }
});

test('错误顺序：名称 → slug → 未知类型 → 来源链接；未知类型不提前返回', () => {
  assert.deepEqual(result('R-order-name-slug-kind').errors, [
    '名称不能为空',
    '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符',
    '未知的资源类型',
  ]);
  // 资源不再有访问密钥：提交 accessToken 不产生错误、也不进入归一化结果。
  assert.deepEqual(result('R-unknown-kind-continues').errors, [
    '未知的资源类型',
    '来源链接只支持 http/https 地址',
  ]);
  assert.deepEqual(result('S-multi-errors').errors, [
    '来源链接只支持 http/https 地址',
    '来源链接不能包含账号密码',
  ]);
  assert.ok(!/访问密钥/.test(JSON.stringify(result('U-new-token-5').errors)));
  assert.deepEqual(result('R-name-81').errors, ['名称不能超过 80 个字符']);
  assert.deepEqual(result('R-name-emoji-80').errors, []);
  assert.deepEqual(result('R-name-emoji-81').errors, ['名称不能超过 80 个字符']);
});

test('existing：kind/ruleType 不可变、mihomo_rules 迁移、slug 与字段回落', () => {
  const tv = result('E-raw-kind-tvbox');
  assert.equal(tv.value.kind, 'raw');
  assert.deepEqual(tv.errors, [], '更新时传 tvbox_json 不触发 tvbox 校验');
  assert.equal(result('E-rules-replace-ruletype-proxy').value.ruleType, 'replace');
  assert.deepEqual(result('E-rules-toc-invalid-ruletype').warnings, []);
  assert.deepEqual(result('K1-proxy-unknown-ruletype').warnings, [
    '未知的规则子类型，已使用代理规则',
  ]);
  const mihomo = result('E-mihomo-rules').value;
  assert.deepEqual([mihomo.kind, mihomo.ruleType], ['rules', 'proxy']);
  assert.equal(result('E-raw-slug-kept').value.slug, 's45-old-raw');
  assert.equal(result('E-raw-all-null').value.name, 's45 old raw');
  assert.deepEqual(result('E-raw-name-empty').errors, ['名称不能为空']);
  assert.equal(result('D-desc-500').value.description.length, 500);
  assert.equal(result('D-desc-null-existing').value.description, 'old description');
  assert.equal(result('D-enabled-existing-undef').value.enabled, undefined);
  assert.equal(result('D-auto-update-existing-undef').value.sourceAutoUpdate, true);
  assert.equal(result('D-auto-update-existing-false').value.sourceAutoUpdate, false);
  const opml = result('K6-opml-cleared');
  assert.deepEqual(opml.errorDetails, [{ field: 'feeds', message: '订阅清单至少需要 1 个 feed' }]);
  assert.deepEqual(result('K6-opml-empty-new').errors, []);
});

test('访问密钥：任何输入都被忽略（含旧值回落）、ai_model 下清空', () => {
  // 资源不再直接发布：新建/更新提交的任何 accessToken（短/长/空白/数字）都不保存、
  // 不报错、不回显；existing 的旧 token 也不会被读回。
  const tokenCases = [
    'U-keep',
    'U-null-fallback',
    'U-clear-empty',
    'U-clear-spaces',
    'U-new-token',
    'U-new-token-spaced',
    'U-new-token-5',
    'U-new-token-6',
    'U-new-token-emoji',
    'U-new-token-1',
    'U-new-token-number',
    'U-replace-5',
  ];
  for (const id of tokenCases) {
    assert.equal(result(id).value.accessToken, '', id);
    assert.deepEqual(result(id).errors, [], id);
  }
  // ai_model 用例本身还有接口/模型校验错误，这里只验证 token 被清空且不产生 token 错误。
  const ai = result('U-ai-model-short');
  assert.equal(ai.value.accessToken, '');
  assert.ok(!ai.errors.some((message) => message.includes('访问密钥')));
  assert.ok(!JSON.stringify(ai.errorDetails).includes('accessToken'));
});

test('来源链接四项校验：长度、解析、协议、账号密码；原文保留；ai_model 下清空', () => {
  const only = (id) => result(id).errors;
  assert.deepEqual(only('S-2048'), []);
  assert.deepEqual(only('S-2049'), ['来源链接不能超过 2048 个字符']);
  assert.deepEqual(only('S-2049-invalid'), ['来源链接不能超过 2048 个字符']);
  assert.deepEqual(only('S-not-url'), ['来源链接不是合法的 URL']);
  for (const id of ['S-ftp', 'S-javascript', 'S-file']) {
    assert.deepEqual(only(id), ['来源链接只支持 http/https 地址'], id);
  }
  assert.deepEqual(only('S-userinfo'), ['来源链接不能包含账号密码']);
  assert.deepEqual(only('S-user-only'), ['来源链接不能包含账号密码']);
  assert.deepEqual(only('S-ftp-userinfo'), [
    '来源链接只支持 http/https 地址',
    '来源链接不能包含账号密码',
  ]);
  assert.deepEqual(only('S-private'), [], '保存时不做私网过滤（按现状）');
  assert.equal(result('S-valid').value.sourceUrl, 'https://src.example.test/conf.json');
  assert.equal(result('S-tab-inside').value.sourceUrl, 'https://src.exa\tmple.test/a');
  assert.equal(result('S-ai-model-ftp').value.sourceUrl, '');
  assert.ok(!result('S-ai-model-ftp').errors.some((msg) => msg.startsWith('来源链接')));
});

test('消息里不出现 token、账号密码与 AI key 明文', () => {
  for (const [id, item] of RESULTS) {
    const text = JSON.stringify([item.raw.errors, item.raw.errorDetails, item.raw.warnings]);
    for (const secret of [TOKEN, TOKEN_SHORT, USERINFO_MARK, FAKE_AI_KEY]) {
      assert.ok(!text.includes(secret), `${id} 消息含敏感值`);
    }
  }
});

test('TVBox 多仓：私网子地址按现状保留，非 http/非法/带账号密码被过滤，相对子地址按来源解析', () => {
  const kept = JSON.parse(raw('N-private-kept').value.content).urls.map((item) => item.url);
  assert.deepEqual(kept, [
    'http://127.0.0.1/a.json',
    'http://10.0.0.1/b.json',
    'http://169.254.169.254/c.json',
  ]);
  assert.deepEqual(result('N-all-filtered').errors, ['TVBox 多仓中没有可用的单资源地址']);
  assert.equal(result('N-all-filtered').warnings.length, 3);
  const mixed = JSON.parse(raw('N-filtered-mixed').value.content).urls.map((item) => item.url);
  assert.deepEqual(mixed, ['https://a.example.test/z.json', 'https://b.example.test/ok.json']);
  const relative = JSON.parse(raw('N-relative').value.content).urls.map((item) => item.url);
  assert.deepEqual(relative, [
    'https://src.example.test/d.json',
    'https://src.example.test/e.json',
  ]);
  assert.deepEqual(result('N-relative-no-source').errors, ['TVBox 多仓中没有可用的单资源地址']);
  assert.match(result('N-relative-no-source').warnings[0], /URL 不合法，已跳过$/);
  assert.deepEqual(result('T-relative').warnings, [
    '已将 4 个相对资源路径按来源地址转换为绝对地址',
  ]);
  assert.equal(raw('T-strict-kept').value.content, CASES.get('T-strict-kept').input.content);
  assert.equal(raw('T-loose-comment').value.content, '{\n  "sites": []\n}\n');
  assert.match(result('T-bad-json').errors[0], /^JSON 解析失败：/);
});

test('名称控制字符：只去首尾空白类字符，中间控制字符原样保留且不报错', () => {
  for (const code of CONTROL_CODES) {
    const ch = String.fromCodePoint(code);
    const hex = code.toString(16).padStart(4, '0');
    const middle = result(`C-name-${hex}-middle`);
    assert.equal(middle.value.name, `a${ch}b`, hex);
    assert.deepEqual(middle.errors, [], hex);
    const trimmed = ch.trim() === '';
    assert.equal(result(`C-name-${hex}-start`).value.name, trimmed ? 'ab' : `${ch}ab`, hex);
    assert.equal(result(`C-name-${hex}-end`).value.name, trimmed ? 'ab' : `ab${ch}`, hex);
  }
  assert.deepEqual(result('C-only-tab').errors, ['名称不能为空']);
  assert.deepEqual(result('C-only-0000').errors, []);
});

test('ai_model 衔接：requireKey 取 !existing.ai.hasKey，ai-config 结果透传，内容类字段被重置', () => {
  assert.deepEqual(result('A-existing-has-key').errors, []);
  assert.deepEqual(result('A-existing-no-key').errors, result('A-new-no-key').errors);
  assert.ok(result('A-new-no-key').errors.length > 0);
  // AI 上游 allowPrivate 恒 true（2026-11-26 用户口径）：私网 baseUrl 不再告警。
  assert.deepEqual(result('A-new-private-warn').warnings, []);
  assert.equal(result('A-new-private-warn').value.ai.allowPrivate, true);
  const reset = result('A-new-reset-fields');
  assert.deepEqual(reset.errors, []);
  const { content, sourceUrl, accessToken, behavior, format, interval } = reset.value;
  assert.deepEqual(
    [content, sourceUrl, accessToken, behavior, format, interval],
    ['', '', '', 'classical', 'text', 86400],
  );
  assert.equal(reset.value.sourceAutoUpdate, false);
  assert.equal(reset.value.sourceInterval, 21600);
  assert.ok(reset.value.ai && typeof reset.value.ai === 'object');
  const order = result('A-order-name-slug-ai').errors;
  assert.equal(order[0], '名称不能为空');
  assert.equal(order[1], '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符');
  assert.deepEqual(result('L-ai-model-big').errors, []);
  for (const id of idsWith('A-')) {
    const { value } = result(id);
    assert.deepEqual([value.kind, value.content, value.accessToken], ['ai_model', '', ''], id);
  }
});

test('4 MB 上限：按归一化后 UTF-8 字节计算；YAML 转换后变小即通过；ai_model 不检查', () => {
  const limit = '内容不能超过 4 MB';
  assert.deepEqual(result('L-raw-exact').errors, []);
  assert.deepEqual(result('L-raw-plus-1').errors, [limit]);
  assert.deepEqual(result('L-raw-2byte').errors, [limit]);
  assert.deepEqual(result('L-raw-2byte-chars-under').errors, []);
  const yamlInput = CASES.get('L-yaml-shrinks').input.content;
  assert.ok(Buffer.byteLength(yamlInput, 'utf8') > MIB4);
  assert.ok(Buffer.byteLength(raw('L-yaml-shrinks').value.content, 'utf8') <= MIB4);
  assert.ok(!result('L-yaml-shrinks').errors.includes(limit));
});
