/*
 * 配置生成域特征测试（S4-10）：在 base（cba28a6）上锁定 generateAggregateConfig /
 * previewAggregateConfig / buildRulesAggregateContent / fetchAggregateFormat /
 * renderAggregateContent 的输出。
 *
 * - 只 import src/aggregates.js、src/db.js、src/errors.js、Node 内置模块与 fixtures，
 *   保证同一文件在拆分前与拆分后都能跑（对内部目录布局无感）。
 * - 期望值 test/fixtures/aggregate-config-characterization.json 由 base 实现生成，
 *   本文件不提供重新生成开关；每组同时做 deepStrictEqual 与 JSON 字符串比较（锁 key 顺序）。
 * - Sub-Store 引擎用 127.0.0.1 随机端口 stub（记录请求）；临时 DATA_DIR 用后即删。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BASE_URL,
  computeConfigCases,
  createSubStoreStub,
} from './fixtures/aggregate-config-characterization.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s410char-'));
process.env.DATA_DIR = dataDir;
delete process.env.SUBSTORE_API_URL;

const api = await import('../src/aggregates.js');
const dbm = await import('../src/db.js');

const stub = createSubStoreStub();
await stub.started;
process.env.SUBSTORE_API_URL = stub.origin();
let RESULTS;
try {
  RESULTS = await computeConfigCases({ api, dbm, stub });
} finally {
  await stub.close();
  delete process.env.SUBSTORE_API_URL;
}

test.after(() => {
  try {
    dbm.db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'aggregate-config-characterization.json',
);
const EXPECTED = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

test('用例矩阵与期望文件一一对应', () => {
  const ids = Object.keys(RESULTS);
  assert.equal(new Set(ids).size, ids.length, '用例 id 不得重复');
  assert.deepEqual([...ids].sort(), Object.keys(EXPECTED).sort());
});

test('全矩阵快照：生成 / 预览 / 规则聚合 / 格式转换输出完整一致', () => {
  for (const [id, result] of Object.entries(RESULTS)) {
    assert.ok(EXPECTED[id], `${id} 缺少期望值`);
    assert.deepStrictEqual(result, EXPECTED[id], id);
    assert.equal(JSON.stringify(result), JSON.stringify(EXPECTED[id]), `${id} 字段顺序`);
  }
});

test('G1 生成快照关键语义（人工复核锚点）', () => {
  const g1 = EXPECTED['G1-generate-default'];
  assert.ok(g1.content.startsWith('# Sub-Deck 聚合配置\n'), '头部注释');
  assert.ok(g1.content.includes('mixed-port: 7890'), '默认混合端口');
  assert.ok(!g1.content.includes('\ndns:'), 'dns=system 时无 dns 段');
  assert.ok(g1.content.includes('"name":"s410c-node-a"'), '节点 JSON 原样输出');
  assert.ok(!g1.content.includes('_substore_meta'), '下划线私有字段剔除');
  assert.ok(g1.content.includes('"s410c-node-a 2"'), '重名节点追加序号');
  assert.ok(g1.content.includes('"🚀 节点选择 (节点)"'), '保留名改写');
  // 资源直链停用后订阅聚合预览不再生成 rule-providers/RULE-SET：
  // 不再出现资源路径、资源 slug、资源 token 或旧告警注释。
  assert.ok(!g1.content.includes('rule-providers:'), '预览不应生成 rule-providers');
  assert.ok(!g1.content.includes('/rules/proxy/'), '预览不得出现资源直链');
  assert.ok(!g1.content.includes('s410c-restok'), '预览不得出现资源 token');
  assert.ok(!g1.content.includes('s410c-rules'), '预览不得出现资源 slug');
  assert.ok(!g1.content.includes('规则集'), '不应再有规则集跳过注释');
  assert.ok(g1.content.includes(`rules:\n  - "MATCH,🐟 漏网之鱼"\n`), '规则段只保留 MATCH');
  assert.deepEqual(g1.stats, { proxies: 5, providers: 0, rules: 1, skipped: 0 });
  const post = g1.requests.find((item) => item.method === 'POST');
  assert.ok(post.body.name.startsWith('__subdeck_agg_'), '内部集合命名');
  assert.deepEqual(post.body.subscriptions, ['s410c-sub-a', 's410c-sub-b']);
  const download = g1.requests.find((item) => item.path.startsWith('/download/'));
  assert.equal(download.query, 'target=ClashMeta');
});

test('G2 fake-ip 段与错误态文案', () => {
  const g2 = EXPECTED['G2-generate-fakeip'];
  assert.ok(g2.content.includes('\ndns:\n'), 'fake-ip dns 段');
  assert.ok(g2.content.includes('  fake-ip-range: 198.18.0.1/16'), 'fake-ip 网段');
  assert.equal(EXPECTED['G3a-generate-empty-nodes'].status, 502);
  assert.equal(
    EXPECTED['G3a-generate-empty-nodes'].message,
    '订阅聚合「s410c 空节点聚合」中没有可用节点',
  );
  assert.equal(EXPECTED['G3b-generate-all-disabled'].status, 503);
  assert.equal(
    EXPECTED['G3b-generate-all-disabled'].message,
    '订阅聚合「s410c 全停用聚合」中的代理订阅均已停用',
  );
  assert.equal(EXPECTED['G3c-generate-no-subscription'].status, 400);
  assert.equal(EXPECTED['G3c-generate-no-subscription'].message, '请至少选择一个代理订阅');
});

test('G4 renderAggregateContent 的 {{BASE}} 替换语义', () => {
  assert.equal(api.renderAggregateContent('a{{BASE}}b', ''), 'ab');
  assert.equal(
    api.renderAggregateContent('a{{BASE}}b', 'https://s410.example.test/'),
    'ahttps://s410.example.testb',
  );
  assert.equal(api.renderAggregateContent('no placeholder', BASE_URL), 'no placeholder');
  assert.equal(
    api.renderAggregateContent('{{BASE}}.html', 'https://s410.example.test/$&'),
    'https://s410.example.test/$&.html',
  );
});

test('G6/G9/G10 错误态与透传口径', () => {
  assert.equal(EXPECTED['G6a-rules-all-skipped'].status, 502);
  assert.ok(EXPECTED['G6a-rules-all-skipped'].message.includes('（已停用）'));
  assert.equal(EXPECTED['G6a-rules-all-skipped'].extra.skipped.length, 2);
  assert.deepEqual(EXPECTED['G6b-rules-empty'].extra, { skipped: [] });
  assert.equal(EXPECTED['G6b-rules-empty'].message, '代理规则聚合中没有启用中的规则');
  assert.equal(EXPECTED['G9-preview-error'].status, 400);
  assert.equal(EXPECTED['G9-preview-error'].message, '名称不能为空');
  assert.equal(EXPECTED['G10a-fetch-with-options'].result.passthrough, true);
  assert.equal(
    EXPECTED['G10a-fetch-with-options'].requests.find((item) => item.path.startsWith('/download/'))
      .query,
    'target=Surge&includeUnsupportedProxy=true&prettyYaml=true&noFlow=true',
  );
  assert.equal(
    EXPECTED['G10b-fetch-default'].requests.find((item) => item.path.startsWith('/download/'))
      .query,
    'target=Stash',
  );
  assert.equal(EXPECTED['G10c-fetch-empty-content'].status, 502);
  assert.equal(EXPECTED['G10c-fetch-empty-content'].message, '订阅引擎格式「Loon」没有返回内容');
  assert.equal(EXPECTED['G10d-fetch-non-substore'].status, 400);
  assert.equal(EXPECTED['G10d-fetch-non-substore'].message, '只有订阅聚合支持订阅格式转换');
  assert.equal(EXPECTED['G10e-fetch-null-format'].status, 400);
  assert.equal(EXPECTED['G10e-fetch-null-format'].message, '订阅格式不正确');
  assert.equal(EXPECTED['G10f-fetch-string-format'].status, 400);
  assert.equal(EXPECTED['G10f-fetch-string-format'].message, '订阅格式不正确');
});

test('G8 预览关键语义（{{BASE}} 已替换、书源降级、导出面）', () => {
  const substore = EXPECTED['G8-preview-substore'].result;
  assert.equal(substore.kind, 'substore');
  assert.ok(!substore.content.includes('{{BASE}}'), '{{BASE}} 已替换');
  assert.ok(substore.content.includes(BASE_URL), 'baseUrl 已写入节点');
  const tvbox = EXPECTED['G8-preview-tvbox'];
  assert.ok(JSON.stringify(tvbox).includes(BASE_URL), 'tvbox 预览带 baseUrl');
  assert.match(
    JSON.stringify(tvbox),
    /\/tvbox\/s410c-prev-tvbox\/source\/[0-9a-f]{16}\.json/,
    'tvbox 预览使用聚合自有子地址',
  );
  assert.ok(!JSON.stringify(tvbox).includes('/tvbox/s410c-tv.json'), 'tvbox 预览不得指向资源直链');
  const profile = EXPECTED['G8-preview-profile'];
  assert.ok(
    profile.content.includes('/profile/s410c-prev-profile/rule/'),
    'profile provider 自有路径',
  );
  assert.ok(!profile.content.includes('/rules/proxy/'), 'profile 预览不得出现资源直链');
  assert.ok(!profile.content.includes('s410c-rules.alpha'), 'profile 预览不得出现资源 slug');
  assert.ok(profile.content.includes('token=****'), 'profile 预览 token 掩码');
  assert.ok(!profile.content.includes('s410c-proftok'), 'profile 预览不得回显完整 token');
  const degraded = EXPECTED['G8-preview-book-source-degraded'];
  assert.equal(degraded.content, '[]\n');
  assert.ok(degraded.warnings.length >= 1, '降级分支给出 warning');
  const exports = EXPECTED['G11-export-names'];
  assert.equal(exports.length, 34, `导出数应为 34，实际 ${exports.length}`);
  assert.ok(exports.includes('buildFileAggregateContent'), '文件聚合生成入口已导出');
  assert.ok(exports.includes('inspectAggregateContentCache'), '内容快照读入口已导出');
  assert.deepEqual(exports, [...exports].sort(), '导出面已排序');
});
