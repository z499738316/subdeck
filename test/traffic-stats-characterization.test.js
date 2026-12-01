/*
 * getTrafficStats 特征测试（S4-1）：在拆分前锁定 /api/stats/traffic 唯一实现的完整输出。
 *
 * - 只 import base 上就存在的 src/logs.js、src/db.js、src/resources.js，保证同一文件能在
 *   拆分前（b606b1b）与拆分后跑通；只用 Node 内置模块。
 * - 期望值 test/fixtures/traffic-stats-characterization.json 由 base 实现生成，本文件不提供
 *   重新生成开关；每组同时做 deepStrictEqual 与 JSON 字符串比较（锁住 key 顺序与浮点末位）。
 * - 真实时钟：holidayData 的年份窗口与表达式时间预算读 Date.now()，用例内用
 *   t.mock.timers 只 mock Date 固定为 NOW；不 mock setImmediate，日志一律显式 flush。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DATASETS,
  NOW,
  RANGES,
  TZS,
  insertDirtyAiRow,
  resetData,
} from './fixtures/traffic-stats-characterization.js';

const EXPRESSION_ENV = [
  'AI_EXPRESSION_MAX_REQUESTS',
  'AI_STATS_EXPRESSION_MAX_ROWS',
  'AI_BILLING_EXPRESSION_MAX_REQUESTS',
  'AI_EXPRESSION_TIME_BUDGET_MS',
  'AI_STATS_EXPRESSION_TIME_BUDGET_MS',
  'AI_BILLING_EXPRESSION_TIME_BUDGET_MS',
];
for (const name of EXPRESSION_ENV) delete process.env[name];
// 兜底：即使 Date mock 失效，也不会因机器慢触发表达式时间预算截断。
process.env.AI_EXPRESSION_TIME_BUDGET_MS = '600000';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-traffic-char-'));
process.env.DATA_DIR = dataDir;
// S6-Opt-3：既有统计用例在关闭缓存下运行（缓存开启路径由 traffic-stats-cache.test.js 覆盖）。
process.env.SUB_DECK_STATS_CACHE = '0';

const { db, insertResource } = await import('../src/db.js');
const { normalizeResourceInput } = await import('../src/resources.js');
const { flushAccessLogs, getTrafficStats, recordAccessLog } = await import('../src/logs.js');

const deps = { db, insertResource, normalizeResourceInput, recordAccessLog, flushAccessLogs };
const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'traffic-stats-characterization.json',
);
const EXPECTED = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

test.after(() => {
  try {
    flushAccessLogs();
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function statsAt(t, range, tzMinutes) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  try {
    return getTrafficStats({ range, now: NOW, tzMinutes });
  } finally {
    t.mock.timers.reset();
  }
}

function assertSame(actual, expected, label) {
  assert.ok(expected, `${label} 缺少期望值`);
  const projected = projectByExpectedKeys(expected, actual, '', label);
  assert.deepStrictEqual(projected, expected, label);
  assert.equal(JSON.stringify(projected), JSON.stringify(expected), `${label} 字段顺序/字面值`);
}

/*
 * AC4-1：基线夹具不可再生，新增键只放行 ai.channels[*].legacyCostRequests 与
 * ai.legacyCostRequests。先按期望值键序投影实际输出（数组按索引），再双比较；
 * 投影前先校验「去掉白名单新增键后的自身键序」等于期望键序，避免 JSON 比较
 * 因为投影而恒真。
 */
function projectByExpectedKeys(expected, actual, path, label) {
  const child = (key) => (path ? `${path}.${key}` : key);
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `${label}: ${path} 应为数组`);
    assert.equal(actual.length, expected.length, `${label}: ${path} 数组长度`);
    return expected.map((item, index) =>
      projectByExpectedKeys(item, actual[index], `${path}[${index}]`, label),
    );
  }
  if (expected && typeof expected === 'object') {
    assert.ok(actual && typeof actual === 'object', `${label}: ${path} 应为对象`);
    const expectedKeys = Object.keys(expected);
    const actualKeys = Object.keys(actual);
    for (const key of actualKeys) {
      if (expectedKeys.includes(key)) continue;
      const full = child(key);
      assert.ok(
        full === 'ai.legacyCostRequests' || /^ai\.channels\[\d+\]\.legacyCostRequests$/.test(full),
        `${label}: ${path} 出现未允许的新增键 ${full}`,
      );
    }
    const ownKeys = actualKeys.filter((key) => expectedKeys.includes(key));
    assert.deepStrictEqual(ownKeys, expectedKeys, `${label}: ${path} 原有键顺序`);
    const out = {};
    for (const key of expectedKeys) {
      out[key] = projectByExpectedKeys(expected[key], actual[key], child(key), label);
    }
    return out;
  }
  return actual;
}

function checkCase(t, { id, range, tz }) {
  const actual = statsAt(t, range, tz);
  assertSame(actual, EXPECTED[id], id);
  return actual;
}

function seedDataset(name) {
  const dataset = DATASETS.find((item) => item.name === name);
  resetData(deps);
  dataset.seed(deps);
  return dataset;
}

function runDataset(t, name) {
  const dataset = seedDataset(name);
  const results = {};
  for (const item of dataset.cases) results[item.id] = checkCase(t, item);
  return results;
}

test('快照覆盖全部期望值且没有多余条目', () => {
  const ids = DATASETS.flatMap((dataset) => dataset.cases.map((item) => item.id)).sort();
  assert.deepStrictEqual(Object.keys(EXPECTED).sort(), ids);
});

test('rich：range × tz 全交叉与半小时偏移', (t) => {
  const r = runDataset(t, 'rich');
  const ai = r['rich/24h/0'].ai;
  // count_tokens 计入请求与 countRequests，不计 token。
  assert.equal(ai.countRequests, 1);
  assert.ok(ai.tokens.input < 9999);
  // resource_id 与 resource_slug 指向同一资源时合并为一个 id: 渠道。
  const usageRows = ai.channels.filter((row) => row.channel === '渠道甲');
  assert.equal(usageRows.length, 1);
  assert.match(usageRows[0].channelKey, /^id:\d+$/);
  // 已删除资源回退历史名称；完全无归属只进 accessChannels 与 unattributedRequests。
  assert.ok(ai.channels.some((row) => row.channelKey === 'hist:已删渠道'));
  assert.equal(ai.unattributedRequests, 1);
  assert.ok(ai.accessChannels.some((row) => row.channelKey === ''));
  assert.ok(ai.channels.every((row) => row.channelKey !== ''));
  // per_unit 渠道含 cost_unknown → 部分估算；未配置价格渠道不参与费用合计。
  assert.equal(ai.costStatus, 'partial');
  assert.equal(ai.channels.find((row) => row.channel === '渠道丁').costStatus, 'unconfigured');
  assert.equal(ai.channels.find((row) => row.channel === '渠道乙').estimatedCost, 0.07);
  assert.equal(r['rich/24h/0'].series.length, 24);
  assert.equal(r['rich/7d/480'].series.length, 7);
  assert.equal(r['rich/30d/-300'].series.length, 30);
});

test('参数回落：非法 range/tz 与字符串 tz 等价于规范值', (t) => {
  seedDataset('rich');
  for (const range of ['1y', '', undefined]) {
    assertSame(statsAt(t, range, 0), EXPECTED['rich/24h/0'], `range=${String(range)}`);
  }
  for (const tz of ['abc', 1440, -1440, 1.5, undefined, null]) {
    assertSame(statsAt(t, '7d', tz), EXPECTED['rich/7d/0'], `tz=${String(tz)}`);
  }
  assertSame(statsAt(t, '7d', '480'), EXPECTED['rich/7d/480'], "tz='480'");
  assertSame(statsAt(t, '30d', '-300'), EXPECTED['rich/30d/-300'], "tz='-300'");
});

test('空库：零值桶、未配置费用', (t) => {
  const r = runDataset(t, 'empty');
  for (const range of RANGES) {
    for (const tz of TZS) {
      const stats = r[`empty/${range}/${tz}`];
      assert.equal(stats.series.length, { '24h': 24, '7d': 7, '30d': 30 }[range]);
      assert.ok(stats.series.every((row) => row.requests === 0 && row.bytes === 0));
      assert.equal(stats.ai.costStatus, 'unconfigured');
      assert.equal(stats.ai.estimatedCost, null);
      assert.deepStrictEqual(stats.ai.channels, []);
    }
  }
});

test('单条：只有 1 条非 AI 日志 / 只有 1 条 AI 日志', (t) => {
  const plain = runDataset(t, 'single-plain');
  assert.equal(plain['single/plain/24h/0'].totals.requests, 1);
  assert.equal(plain['single/plain/24h/0'].totals.aiRequests, 0);
  const ai = runDataset(t, 'single-ai');
  const stats = ai['single/ai/24h/0'];
  assert.equal(stats.totals.aiRequests, 1);
  assert.equal(stats.ai.costStatus, 'configured');
  assert.equal(stats.ai.channels.length, 1);
  assert.equal(stats.ai.estimatedCost, stats.ai.channels[0].estimatedCost);
});

test('跨天/窗口边界：since-1ms 不计入、since 计入、未来记录只进总量', (t) => {
  const r = runDataset(t, 'boundary');
  // 24h 三个 tz 共用 since；窗口内：since、7d/30d 的 6 对里晚于 since 的记录与额外 5 条。
  const day = r['boundary/24h/0'];
  assert.equal(day.since, '2026-02-28T04:00:00.000Z');
  assert.equal(day.totals.requests, 2 * 6);
  const seriesTotal = day.series.reduce((sum, row) => sum + row.requests, 0);
  assert.equal(seriesTotal, day.totals.requests - 2, '未来 1h 的记录不在桶里');
  assert.equal(r['boundary/7d/480'].since, '2026-02-22T16:00:00.000Z');
  assert.equal(r['boundary/30d/-300'].since, '2026-01-30T05:00:00.000Z');
});

test('Top-12 截断与并列排序', (t) => {
  const r = runDataset(t, 'top12');
  const stats = r['top12/24h/0'];
  assert.equal(stats.targets.length, 12);
  assert.equal(stats.variants.length, 12);
  assert.equal(stats.ai.models.length, 12);
  assert.deepStrictEqual(
    stats.ai.models.slice(0, 2).map((row) => row.model),
    ['m-m', 'm-n'],
  );
});

test('表达式计费：内置节假日日历下确定性求值', (t) => {
  const r = runDataset(t, 'expression');
  const week = r['expression/7d/480'].ai;
  assert.equal(week.costStatus, 'configured');
  assert.equal(week.channels[0].billingMode, 'expression');
  assert.equal(week.channels[0].costEvaluatedRequests, 2);
  // 2026-02-27 周五 0.02 + 2026-02-28 周六 0.01（北京时间）。
  assert.equal(week.estimatedCost, 0.03);
  // Date 固定为 NOW（北京 2026 年），节假日窗口恒为 2026–2028。
  assert.deepStrictEqual(
    week.holidayData.map((row) => row.year),
    [2026, 2027, 2028],
  );
  assert.equal(r['expression/30d/0'].ai.channels[0].costEvaluatedRequests, 3);
});

test('detail 非 JSON 的历史 AI 行按缺字段统计：与 detail={} 输出一致（FIX-1）', (t) => {
  const cases = [
    ['24h', 0],
    ['7d', 480],
    ['30d', -300],
  ];
  const withDetail = (detail) => {
    seedDataset('rich');
    insertDirtyAiRow(deps, detail);
    return cases.map(([range, tz]) => statsAt(t, range, tz));
  };
  const dirty = withDetail('not-json');
  const empty = withDetail('{}');
  cases.forEach(([range, tz], i) => {
    const label = `${range}/${tz}`;
    assert.deepStrictEqual(dirty[i], empty[i], label);
    assert.equal(JSON.stringify(dirty[i]), JSON.stringify(empty[i]), `${label} 字段顺序/字面值`);
    // 该行计入请求数，渠道归入「未记录渠道」。
    const base = EXPECTED[`rich/${range}/${tz}`];
    assert.equal(dirty[i].totals.aiRequests, base.totals.aiRequests + 1, label);
    assert.equal(dirty[i].ai.unattributedRequests, base.ai.unattributedRequests + 1, label);
  });
});
