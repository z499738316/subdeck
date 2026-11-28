/*
 * normalizeProfileConfig / buildProfileContent 特征测试（S4-2）：拆分前锁定整包配置的
 * 校验归一化结果与生成的 YAML 全文。
 *
 * - 只 import base 上已有的 src/db.js、src/profile.js、src/errors.js，保证同一文件能在
 *   拆分前（d73170f）与拆分后跑通；只用 Node 内置模块，不联网、不依赖进程 TZ。
 * - 期望值 test/fixtures/profile-characterization.json 由 base 实现生成，本文件不提供重新
 *   生成开关；每组同时做 deepStrictEqual 与 JSON 字符串比较（锁住 key 顺序）。
 * - 启用订阅都预建固定 slug 的隐藏链接；无隐藏链接路径的随机 slug 替换为占位后比较。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  SUB,
  TOKENS,
  runBuild,
  runNoLink,
  runNormalize,
  seedData,
} from './fixtures/profile-characterization.js';
import { NORMALIZE_CASES } from './fixtures/profile-characterization-normalize.js';
import { BUILD_CASES, PROFILE_SCOPE } from './fixtures/profile-characterization-build.js';
import { aggregateProviderKey } from '../src/shared/aggregate-provider-key.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-profile-char-'));
process.env.DATA_DIR = dataDir;

const dbModule = await import('../src/db.js');
const { normalizeProfileConfig, buildProfileContent } = await import('../src/profile.js');
const { HttpError } = await import('../src/errors.js');

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'profile-characterization.json',
);
const EXPECTED = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const SETTING_KEYS = [
  'mixed-port',
  'allow-lan',
  'mode',
  'log-level',
  'ipv6',
  'unified-delay',
  'tcp-concurrent',
];

seedData(dbModule);

test.after(() => {
  try {
    dbModule.db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function assertSame(actual, expected, label) {
  assert.ok(expected, `${label} 缺少期望值`);
  assert.deepStrictEqual(actual, expected, label);
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), `${label} 字段顺序/字面值`);
}

const normalized = new Map();
const built = new Map();
const providerName = (type, id) => `rules_${aggregateProviderKey(PROFILE_SCOPE.slug, type, id)}`;

test('用例矩阵与期望文件一一对应', () => {
  const ids = [...NORMALIZE_CASES, ...BUILD_CASES].map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, '用例 id 不得重复');
  assert.deepEqual([...ids, 'B4-no-link'].sort(), Object.keys(EXPECTED).sort());
});

test('normalizeProfileConfig 全矩阵快照（N1–N13）', () => {
  for (const testCase of NORMALIZE_CASES) {
    const actual = runNormalize(normalizeProfileConfig, testCase);
    normalized.set(testCase.id, actual);
    assertSame(actual, EXPECTED[testCase.id], testCase.id);
  }
});

test('buildProfileContent 全矩阵快照（B1–B14）', () => {
  for (const testCase of BUILD_CASES) {
    const actual = runBuild(buildProfileContent, HttpError, testCase);
    built.set(testCase.id, actual);
    assertSame(actual, EXPECTED[testCase.id], testCase.id);
  }
});

test('normalize 语义：默认值、final 回退、strict 对照', () => {
  const empty = normalized.get('N1-empty-object').result.config;
  assert.deepEqual(Object.keys(empty.settings), SETTING_KEYS);
  assert.deepEqual(
    empty.groups.map((group) => group.name),
    ['PROXY', 'AUTO', 'DIRECT', 'REJECT'],
  );
  assert.equal(empty.final, 'PROXY');
  assert.ok(empty.groups.every((group) => !('rawIndex' in group)));
  const noProxy = normalized.get('N2-final-default-0');
  assert.equal(noProxy.result.config.final, 'DIRECT');
  assert.deepEqual(noProxy.warnings, ['未找到 PROXY 策略组，最终规则已回退 DIRECT']);
  assert.deepEqual(normalized.get('N2-final-default-non-strict').warnings, []);
  assert.equal(normalized.get('N3-final-NOPE').fieldErrors[0].field, 'final');
  const strict = normalized.get('N5-strict-true');
  const loose = normalized.get('N5-strict-false');
  assert.ok(strict.errors.length > 0 && strict.warnings.length > 0);
  assert.deepEqual([loose.errors, loose.fieldErrors, loose.warnings], [[], [], []]);
  assert.deepEqual(loose.result, strict.result);
  const previous = normalized.get('N4-only-settings').result.config.settings;
  assert.equal(previous['mixed-port'], 'abc', 'previous.settings 不校验直接沿用');
});

test('normalize 语义：长度按码点、环检测与控制字符', () => {
  const entries = normalized.get('N6-entries').fieldErrors.map((item) => item.field);
  assert.ok(entries.includes('subscriptions.4.name'), '129 个 emoji 超长');
  assert.ok(!entries.includes('subscriptions.3.name'), '128 个 emoji 合法');
  const shells = normalized.get('N8-shells').fieldErrors.map((item) => item.field);
  assert.ok(shells.includes('groups.4.name') && !shells.includes('groups.6.name'));
  const loose = normalized.get('N10-cycle-non-strict');
  assert.deepEqual(loose.errors, ['策略组存在循环引用：A → B → A'], '环错误不受 strict 控制');
  assert.equal(normalized.get('N10-cycle-after-rejected').fieldErrors[1].field, 'groups.0.members');
  for (const code of [0x00, 0x1f, 0x2c, 0x7f, 0x20, 0x7e, 0x80]) {
    const hex = code.toString(16).padStart(2, '0');
    const rejected = code < 0x20 || code === 0x7f || code === 0x2c;
    for (const kind of ['sub', 'group']) {
      const { errors } = normalized.get(`N12-${kind}-${hex}`);
      assert.equal(errors.length > 0, rejected, `${kind} 0x${hex}`);
    }
  }
});

test('build 语义：token 掩码、baseUrl、链接、规则策略', () => {
  const masked = built.get('B2-mask-true').content;
  assert.match(masked, /token=\*\*\*\*/);
  for (const token of Object.values(TOKENS)) {
    assert.ok(!masked.includes(token) && !masked.includes(encodeURIComponent(token)));
  }
  const unmasked = built.get('B2-mask-false').content;
  assert.ok(unmasked.includes(`token=${encodeURIComponent(TOKENS.main)}`));
  // rule-provider 使用 profile 自身 token（不是成员资源 token），正式输出完整值。
  assert.ok(unmasked.includes(`token=${encodeURIComponent(TOKENS.ruleAgg)}`));
  assert.ok(!unmasked.includes('token=****'));
  assert.ok(!masked.includes('/rules/proxy/'), 'provider 路径不得指向资源直链');
  assert.ok(
    unmasked.includes(`/profile/${PROFILE_SCOPE.slug}/rule/`),
    'provider 使用 profile 自有路径',
  );
  assert.ok(!unmasked.includes('/rules/proxy/'), 'profile 生成内容不得出现资源直链');
  assert.ok(built.get('B3-base-0').content.includes('"{{BASE}}/sub/subchar00001.yaml'));
  assert.ok(built.get('B3-base-2').content.includes('"https://deck.example/sub/subchar00001.yaml'));
  assert.equal(
    built.get('B4-links-exist-create-true').content,
    built.get('B4-links-exist-create-false').content,
  );
  const classicProvider = providerName('resource', 9002);
  assert.match(
    built.get('B11-policy-proxy').content,
    new RegExp(`"RULE-SET,${classicProvider},PROXY"\\n {2}- "MATCH,DIRECT"`),
  );
  assert.match(
    built.get('B11-policy-final').content,
    new RegExp(`"RULE-SET,${classicProvider},G"\\n {2}- "MATCH,G"`),
  );
  assert.match(
    built.get('B11-policy-direct').content,
    new RegExp(`"RULE-SET,${classicProvider},DIRECT"\\n {2}- "MATCH,REJECT"`),
  );
  // provider 名称/路径不含资源 slug/id 明文，只有不透明 key。
  const b1 = built.get('B1-typical').content;
  assert.ok(!b1.includes('r-classic') && !b1.includes('r-domain') && !b1.includes('ragg-a'));
  assert.equal(built.get('B1-typical').stats.ruleProviders, 3);
  assert.equal(built.get('B1-typical').stats.enabledRules, 3);
  const subsOnly = built.get('B6-subscriptions-only').content;
  assert.ok(!subsOnly.includes('rule-providers:'));
  assert.ok(subsOnly.endsWith('rules:\n  - "MATCH,PROXY"\n'));
});

test('build 语义：409 分支、跳过注释与注释净化', () => {
  assert.equal(built.get('B7-null-aggregate').error.status, 409);
  assert.equal(built.get('B8-all-disabled').error.extra.code, 'profile_no_members');
  assert.equal(built.get('B8-all-disabled').error.message, '没有可用成员，无法生成整包配置');
  const skips = built.get('B9-skips-normalized');
  assert.ok(skips.content.includes(`# 已跳过代理订阅「${SUB.off}」：已停用`));
  assert.equal(skips.skipped.length, 4);
  assert.ok(built.get('B9-skips-raw').content.includes('# 已跳过规则集「#99999」：已删除或不可用'));
  assert.ok(built.get('B14-comment-0').content.includes('# 名称：x y\n'));
  assert.ok(built.get('B14-comment-1').content.includes('# 名称：a b\n'));
  assert.ok(built.get('B14-comment-3').content.includes('# 名称：\n'));
  const chain = built.get('B10-chain-final');
  assert.ok(chain.warnings.includes('最终规则引用的策略组「B」不可用，已回退 DIRECT'));
});

test('无隐藏链接：createLinks:false 不写库，true 写入一条隐藏链接', () => {
  const actual = runNoLink(dbModule, buildProfileContent);
  assertSame(actual, EXPECTED['B4-no-link'], 'B4-no-link');
  assert.equal(actual.rowsAddedByPreview, 0);
  assert.equal(actual.rowsAddedByCreate, 1);
  assert.equal(actual.row.hidden, 1);
  assert.equal(actual.row.tokenMatches, true);
});
