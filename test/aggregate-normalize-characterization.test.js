/*
 * normalizeAggregateInput 特征测试（S4-3）：拆分前锁定六类聚合（substore / rules / tvbox /
 * ai / book_source / profile）新建与更新时的校验归一化结果。
 *
 * - 只 import base 上已有的 src/db.js、src/aggregates.js 与 Node 内置模块，保证同一文件能在
 *   拆分前（57edaed）与拆分后跑通；不联网、不依赖进程 TZ。
 * - 期望值 test/fixtures/aggregate-normalize-characterization.json 由 base 实现生成，本文件
 *   不提供重新生成开关；每组同时做 deepStrictEqual 与 JSON 字符串比较（锁住 key 顺序）。
 * - 随机 slug / 自动生成的访问密钥先校验形状再替换为占位；另附手写语义断言（错误顺序、
 *   访问密钥矩阵、existing 不被修改、AI 结果不带出上游/资源敏感字段等）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  FAKE_BASE_URL,
  FAKE_CIPHER,
  RES_TOKEN,
  TOKENS,
  classifyToken,
} from './fixtures/aggregate-normalize-characterization.js';
import { ALL_CASES, computeAll } from './fixtures/aggregate-normalize-characterization-run.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s43char-'));
process.env.DATA_DIR = dataDir;

const { normalizeAggregateInput } = await import('../src/aggregates.js');
const { db, insertResource } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'aggregate-normalize-characterization.json',
);
const EXPECTED = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const RESULTS = computeAll({ normalize: normalizeAggregateInput, insertResource });
const VALUE_KEYS = [
  'slug',
  'name',
  'kind',
  'collection',
  'config',
  'ruleIds',
  'rulePolicies',
  'options',
  'accessToken',
  'enabled',
  'hidden',
  'expiresAt',
];

const result = (id) => RESULTS.get(id).result;

test('用例矩阵与期望文件一一对应', () => {
  const ids = ALL_CASES.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, '用例 id 不得重复');
  assert.deepEqual([...ids].sort(), Object.keys(EXPECTED).sort());
  assert.deepEqual([...RESULTS.keys()].sort(), [...ids].sort());
});

test('全矩阵快照：errors / warnings / fieldErrors / value 完整一致', () => {
  for (const [id, item] of RESULTS) {
    assert.ok(EXPECTED[id], `${id} 缺少期望值`);
    assert.deepStrictEqual(item.result, EXPECTED[id], id);
    assert.equal(JSON.stringify(item.result), JSON.stringify(EXPECTED[id]), `${id} 字段顺序`);
  }
});

test('归一化不修改 existing，返回结构与 value 键顺序固定', () => {
  for (const [id, item] of RESULTS) {
    assert.equal(item.existingMutated, false, `${id} 修改了 existing`);
    assert.deepEqual(Object.keys(item.rawResult), ['errors', 'warnings', 'fieldErrors', 'value']);
    assert.deepEqual(Object.keys(item.rawResult.value), VALUE_KEYS, id);
  }
});

test('公共校验：错误顺序与文案（C 系列）', () => {
  assert.deepEqual(result('C6-error-order').errors, [
    '代理订阅列表格式不正确',
    '名称不能为空',
    '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符',
    '未知的聚合类型',
    '访问密钥至少需要 6 个字符',
  ]);
  assert.deepEqual(result('C2-kind-bogus').errors.slice(-1), ['未知的聚合类型']);
  assert.equal(result('C2-kind-bogus').value.slug, '');
  assert.deepEqual(result('C1-name-81').errors, ['名称不能超过 80 个字符']);
  assert.deepEqual(result('C1-name-80').errors, []);
  assert.deepEqual(result('C1-name-emoji-82').errors, ['名称不能超过 80 个字符']);
  assert.equal(result('C2-update-kind-ai').value.kind, 'substore');
  assert.equal(result('C2-update-kind-profile').value.kind, 'rules');
  assert.equal(result('C3-update-keep').value.slug, 's43c-ex-substore');
  assert.equal(result('C3-rules-legado-random-prefix').value.slug, '<slug:rules-replace>');
  assert.equal(result('C3-tvbox-random-prefix').value.slug, '<slug:tvbox-agg>');
  assert.equal(result('S4-link-shape').value.slug, '<slug:sub>');
  assert.equal(result('S4-link-shape').value.accessToken, TOKENS.link);
  assert.equal(result('S4-link-shape').value.hidden, true);
});

test('existing 合并语义：rules 不回落 config，ai 升级为 targets 并保留旧键', () => {
  assert.deepEqual(result('R1-update-no-config').value.config, {
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
  });
  const partial = result('A7-update-partial-config').value.config;
  assert.equal(partial.mode, 'regular');
  assert.ok(Array.isArray(partial.targets));
  assert.equal(partial.strategy, 'first');
  assert.equal(partial.failover, false);
  assert.deepEqual(partial.budget, { enabled: true, dailyTokens: 1000 });
  assert.equal(result('A7-update-no-config').value.config.strategy, 'first');
  const unknown = result('C2-existing-unknown').value;
  assert.equal(unknown.collection, 'oldc');
  assert.deepEqual(unknown.config, { keep: true });
  assert.deepEqual(unknown.ruleIds, [7, 8]);
});

test('ai / profile 传 5 字符访问密钥报错且不被自动生成值覆盖', () => {
  for (const id of ['A8-token-five', 'P3-token-five']) {
    assert.ok(result(id).errors.includes('访问密钥至少需要 6 个字符'), id);
    assert.equal(result(id).value.accessToken, TOKENS.five, id);
  }
});

const KEY_ID = /^K-(\w+)-(absent|null|empty|blank|explicit)-(new|has-token|no-token)$/;
const GENERATES = new Set(['ai', 'profile']);

function expectedKeyClass(kind, token, state) {
  if (token === 'explicit') return 'explicit';
  const blank = token === 'empty' || token === 'blank';
  if (state === 'has-token') {
    if (!blank || kind === 'profile') return 'kept';
    return kind === 'ai' ? 'generated' : 'cleared';
  }
  return GENERATES.has(kind) ? 'generated' : 'cleared';
}

const KEY_WARNINGS = {
  ai: 'AI 聚合必须启用访问密钥，已自动生成',
  profile: '整包配置必须启用访问密钥，已自动生成',
};

test('访问密钥矩阵：6 类 × 输入 × existing（K 系列）', () => {
  let count = 0;
  for (const [id, item] of RESULTS) {
    const match = KEY_ID.exec(id);
    if (!match) continue;
    count += 1;
    const [, kind, token, state] = match;
    const actual = classifyToken(item.result.value.accessToken, item.testCase);
    assert.equal(actual, expectedKeyClass(kind, token, state), id);
    const warned = item.result.warnings.includes(KEY_WARNINGS[kind]);
    assert.equal(warned, actual === 'generated', `${id} 自动生成警告`);
  }
  assert.equal(count, 6 * 5 * 3);
});

test('自动生成的访问密钥为 sk-+48 位 base62 形状且互不相同', () => {
  const tokens = [];
  for (const item of RESULTS.values()) {
    if (item.result.value.accessToken === '<token>') tokens.push(item.rawResult.value.accessToken);
  }
  assert.ok(tokens.length >= 20);
  assert.equal(new Set(tokens).size, tokens.length);
  for (const token of tokens) assert.match(token, /^sk-[A-Za-z0-9]{48}$/);
});

test('AI 结果只含约定字段，不带出上游 key / baseUrl / 资源 token', () => {
  for (const [id, item] of RESULTS) {
    const text = JSON.stringify(item.rawResult);
    // 上游模型名是 targets.model 的合法内容（不是密钥）；其余敏感字段不得出现。
    for (const secret of [FAKE_CIPHER, FAKE_BASE_URL, RES_TOKEN]) {
      assert.equal(text.includes(secret), false, `${id} 带出了资源敏感字段`);
    }
    if (item.result.value.kind !== 'ai' || !id.startsWith('A')) continue;
    const keys = Object.keys(item.result.value.config);
    assert.deepEqual(keys.slice(0, 2), ['mode', 'targets'], id);
    assert.equal(keys.includes('scene'), false, `${id} 不应写旧 scene`);
    for (const extra of keys.slice(2)) {
      assert.ok(
        ['budget', 'modelIds', 'strategy', 'failover', 'modelWeights'].includes(extra),
        `${id} 额外键只允许 budget/旧键：${extra}`,
      );
    }
    for (const target of item.result.value.config.targets || []) {
      assert.deepEqual(Object.keys(target), ['resourceId', 'model', 'type', 'priority', 'weight']);
    }
  }
  assert.equal(
    Object.hasOwn(result('A8-extra-config-keys').value.config, 'modelIds'),
    false,
    '新写入不保存旧键',
  );
  assert.deepEqual(Object.keys(result('B5-extra-config-keys').value.config), [
    'mode',
    'resourceIds',
    'healthFilter',
  ]);
  assert.deepEqual(Object.keys(result('R6-extra-config-keys').value.config), [
    'ruleType',
    'behavior',
    'format',
  ]);
});

test('分支警告文案：策略升级、书源空合集、profile 非对象配置', () => {
  // 旧策略名不再告警：first→主备、normal/weighted/random/round_robin→常规按 §4 静默派生。
  assert.deepEqual(result('A3-strategy-random').warnings, []);
  assert.deepEqual(result('A3-strategy-round-robin').warnings, []);
  assert.deepEqual(result('A3-strategy-bogus').warnings, []);
  assert.deepEqual(result('A5-weights-normal-silent').warnings, []);
  assert.deepEqual(result('B0-all-no-sources').warnings, [
    '当前还没有书源合集，添加后会自动加入订阅',
  ]);
  assert.deepEqual(result('B1-mode-all').warnings, []);
  assert.deepEqual(result('P1-config-string').fieldErrors, [
    { field: 'config', message: '整包配置格式不正确' },
  ]);
  assert.ok(result('T1-bad-json').errors[0].startsWith('TVBox 聚合配置不是合法 JSON：'));
});
