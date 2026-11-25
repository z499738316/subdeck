import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-token-test-'));
process.env.DATA_DIR = dataDir;
// S6-Opt-3：既有统计用例在关闭缓存下运行（缓存开启路径由 traffic-stats-cache.test.js 覆盖）。
process.env.SUB_DECK_STATS_CACHE = '0';

const { flushAccessLogs, getTrafficStats, recordAccessLog } = await import('../src/logs.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const NOW = Date.parse('2026-11-07T12:00:00.000Z');

function reset() {
  flushAccessLogs();
  db.exec('DELETE FROM access_logs; DELETE FROM resources;');
}

function aiRow({
  index = 0,
  model = 't16-model',
  rowPath = '/v1/messages',
  inputTokens = 0,
  outputTokens = 0,
  detail = { protocol: 'anthropic', upstream_resource: 't16-channel' },
  createdAt = new Date(NOW - index * 1000).toISOString(),
  status = 200,
} = {}) {
  recordAccessLog({
    createdAt,
    kind: 'ai',
    targetType: 'ai',
    targetName: '',
    path: rowPath,
    status,
    bytes: 100,
    durationMs: 120,
    model,
    inputTokens,
    outputTokens,
    firstByteMs: 100,
    isStream: false,
    detail,
  });
}

function stats(range = '24h', now = NOW) {
  flushAccessLogs();
  return getTrafficStats({ range, now, tzMinutes: 0 });
}

const ANTHROPIC_ROW = {
  model: 't16-anthropic',
  rowPath: '/v1/messages',
  inputTokens: 100,
  outputTokens: 50,
  detail: {
    protocol: 'anthropic',
    upstream_resource: 't16-channel',
    cache: { read_tokens: 200, creation_tokens: 30 },
  },
};

test('AC-T16-01 Anthropic：五卡片口径 380/100/50/200/30', () => {
  reset();
  aiRow(ANTHROPIC_ROW);
  const ai = stats('24h').ai;
  assert.deepEqual(ai.tokens, {
    input: 100,
    billableInput: 100,
    output: 50,
    cacheRead: 200,
    cacheWrite: 30,
    total: 380,
  });
  const seriesPoint = ai.series.find((point) => point.total > 0);
  assert.equal(seriesPoint.input, 100);
  assert.equal(seriesPoint.rawInput, 100);
  assert.equal(seriesPoint.output, 50);
  assert.equal(seriesPoint.cacheRead, 200);
  assert.equal(seriesPoint.cacheWrite, 30);
  assert.equal(seriesPoint.total, 380);
  const channel = ai.channels.find((row) => row.channel === 't16-channel');
  assert.ok(channel, '渠道行应可归属');
  assert.equal(channel.inputTokens, 100);
  assert.equal(channel.billableInputTokens, 100);
  assert.equal(channel.outputTokens, 50);
  assert.equal(channel.cacheReadTokens, 200);
  assert.equal(channel.cacheWriteTokens, 30);
});

for (const [name, rowPath] of [
  ['Chat', '/v1/chat/completions'],
  ['Responses', '/v1/responses'],
]) {
  test(`AC-T16-02 OpenAI ${name}：原始输入 300 扣减缓存读后 340/100/40/200/0`, () => {
    reset();
    aiRow({
      model: `t16-openai-${name.toLowerCase()}`,
      rowPath,
      inputTokens: 300,
      outputTokens: 40,
      detail: { protocol: 'openai', upstream_resource: 't16-channel', cache: { read_tokens: 200 } },
    });
    const ai = stats('24h').ai;
    assert.deepEqual(ai.tokens, {
      input: 300,
      billableInput: 100,
      output: 40,
      cacheRead: 200,
      cacheWrite: 0,
      total: 340,
    });
    const channel = ai.channels.find((row) => row.channel === 't16-channel');
    assert.equal(channel.inputTokens, 300);
    assert.equal(channel.billableInputTokens, 100);
    assert.equal(channel.cacheReadTokens, 200);
    assert.equal(channel.cacheWriteTokens, 0);
    /* 原始输入 = 非缓存输入 + 缓存读取，页面据此显示 300 = 100 + 200。 */
    assert.equal(channel.inputTokens, channel.billableInputTokens + channel.cacheReadTokens);
  });
}

test('AC-T16-02 路径推断协议：detail 无 protocol 时 chat/completions 按 OpenAI 扣减', () => {
  reset();
  aiRow({
    model: 't16-path-infer',
    rowPath: '/v1/chat/completions',
    inputTokens: 300,
    outputTokens: 40,
    detail: { upstream_resource: 't16-channel', cache: { read_tokens: 200 } },
  });
  const ai = stats('24h').ai;
  assert.equal(ai.tokens.billableInput, 100);
  assert.equal(ai.tokens.total, 340);
});

test('AC-T16-03 混合协议 / 历史缺失 / 脏 detail / count_tokens', () => {
  reset();
  aiRow({ ...ANTHROPIC_ROW, model: 't16-a' });
  aiRow({
    model: 't16-b',
    rowPath: '/v1/chat/completions',
    inputTokens: 300,
    outputTokens: 40,
    detail: { protocol: 'openai', upstream_resource: 't16-channel', cache: { read_tokens: 200 } },
  });
  aiRow({
    model: 't16-c',
    inputTokens: 10,
    outputTokens: 5,
    detail: { protocol: 'anthropic', upstream_resource: 't16-channel' },
  });
  aiRow({
    model: 't16-d',
    inputTokens: 7,
    outputTokens: 3,
    detail: 'not-json',
  });
  aiRow({
    model: 't16-e',
    rowPath: '/v1/messages/count_tokens',
    inputTokens: 999,
    outputTokens: 0,
    detail: { protocol: 'anthropic', upstream_resource: 't16-channel' },
  });
  const ai = stats('24h').ai;
  assert.deepEqual(ai.tokens, {
    input: 417,
    billableInput: 217,
    output: 98,
    cacheRead: 400,
    cacheWrite: 30,
    total: 745,
  });
  assert.equal(ai.tokens.billableInput + ai.tokens.output + ai.tokens.cacheRead + ai.tokens.cacheWrite, 745);
  assert.ok(!JSON.stringify(ai.channels).includes('999'), 'count_tokens 的 999 不得进入任何 token');
  assert.equal(ai.tokens.billableInput, 100 + 100 + 10 + 7, '脏 detail 行仍计入输入');
  const emptyDetail = ai.channels.find((row) => row.model === 't16-c');
  assert.equal(emptyDetail.cacheReadTokens, 0);
  assert.equal(emptyDetail.cacheWriteTokens, 0);
});

test('AC-T16-03 异常 OpenAI：缓存读大于原始输入时输入归零，不出现负数', () => {
  reset();
  aiRow({
    model: 't16-abnormal',
    rowPath: '/v1/chat/completions',
    inputTokens: 50,
    outputTokens: 10,
    detail: { protocol: 'openai', upstream_resource: 't16-channel', cache: { read_tokens: 80 } },
  });
  const ai = stats('24h').ai;
  assert.deepEqual(ai.tokens, {
    input: 50,
    billableInput: 0,
    output: 10,
    cacheRead: 80,
    cacheWrite: 0,
    total: 90,
  });
  const point = ai.series.find((item) => item.total > 0);
  assert.equal(point.input, 0);
  assert.equal(point.total, 90);
  assert.ok(point.input >= 0 && point.total >= 0);
});

test('AC-T16-03 仅缓存窗口：总量 200，趋势仍有数据', () => {
  reset();
  aiRow({
    model: 't16-cache-only',
    inputTokens: 0,
    outputTokens: 0,
    detail: {
      protocol: 'anthropic',
      upstream_resource: 't16-channel',
      cache: { read_tokens: 200, creation_tokens: 0 },
    },
  });
  const ai = stats('24h').ai;
  assert.deepEqual(ai.tokens, {
    input: 0,
    billableInput: 0,
    output: 0,
    cacheRead: 200,
    cacheWrite: 0,
    total: 200,
  });
  assert.equal(
    ai.series.reduce((sum, point) => sum + point.total, 0),
    200,
    '仅缓存窗口的趋势柱高不得为 0 或缺失'
  );
  assert.ok(ai.series.some((point) => point.cacheRead === 200));
});

test('AC-T16-04 窗口切换：24h 380；7d/30d 720/200/90/400/30', () => {
  reset();
  aiRow({ ...ANTHROPIC_ROW, model: 't16-a' });
  aiRow({
    model: 't16-b',
    rowPath: '/v1/chat/completions',
    inputTokens: 300,
    outputTokens: 40,
    detail: { protocol: 'openai', upstream_resource: 't16-channel', cache: { read_tokens: 200 } },
    createdAt: new Date(NOW - 3 * 86_400_000).toISOString(),
  });
  const day = stats('24h').ai.tokens;
  assert.deepEqual(day, {
    input: 100,
    billableInput: 100,
    output: 50,
    cacheRead: 200,
    cacheWrite: 30,
    total: 380,
  });
  for (const range of ['7d', '30d']) {
    const tokens = stats(range).ai.tokens;
    assert.deepEqual(tokens, {
      input: 400,
      billableInput: 200,
      output: 90,
      cacheRead: 400,
      cacheWrite: 30,
      total: 720,
    });
  }
});

function seedT16Stats() {
  reset();
  aiRow({ ...ANTHROPIC_ROW, model: 't16-a' });
  aiRow({
    model: 't16-b',
    rowPath: '/v1/chat/completions',
    inputTokens: 300,
    outputTokens: 40,
    detail: { protocol: 'openai', upstream_resource: 't16-channel', cache: { read_tokens: 200 } },
  });
  aiRow({
    model: 't16-c',
    inputTokens: 10,
    outputTokens: 5,
    detail: { protocol: 'anthropic', upstream_resource: 't16-channel' },
  });
  const ai = stats('7d').ai;
  assert.deepEqual(ai.tokens, {
    input: 410,
    billableInput: 210,
    output: 95,
    cacheRead: 400,
    cacheWrite: 30,
    total: 735,
  });
  assert.equal(
    ai.series.reduce((sum, point) => sum + point.total, 0),
    735,
    '趋势所有时间桶 total 之和必须等于卡片总量'
  );
  for (const point of ai.series) {
    assert.equal(
      point.total,
      point.input + point.output + point.cacheRead + point.cacheWrite,
      `桶 ${point.label} 的四项之和必须等于 total`
    );
  }
  return ai;
}

function assertT16ChannelRows(ai) {
  const rows = new Map(ai.channels.map((row) => [row.model, row]));
  const a = rows.get('t16-a');
  assert.deepEqual(
    {
      input: a.billableInputTokens,
      raw: a.inputTokens,
      output: a.outputTokens,
      cacheRead: a.cacheReadTokens,
      cacheWrite: a.cacheWriteTokens,
    },
    { input: 100, raw: 100, output: 50, cacheRead: 200, cacheWrite: 30 }
  );
  const b = rows.get('t16-b');
  assert.deepEqual(
    {
      input: b.billableInputTokens,
      raw: b.inputTokens,
      output: b.outputTokens,
      cacheRead: b.cacheReadTokens,
      cacheWrite: b.cacheWriteTokens,
    },
    { input: 100, raw: 300, output: 40, cacheRead: 200, cacheWrite: 0 }
  );
  assert.equal(b.inputTokens, b.billableInputTokens + b.cacheReadTokens);
  const c = rows.get('t16-c');
  assert.deepEqual(
    {
      input: c.billableInputTokens,
      raw: c.inputTokens,
      output: c.outputTokens,
      cacheRead: c.cacheReadTokens,
      cacheWrite: c.cacheWriteTokens,
    },
    { input: 10, raw: 10, output: 5, cacheRead: 0, cacheWrite: 0 }
  );
  const rowSum = [a, b, c].reduce(
    (sum, row) =>
      sum + row.billableInputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens,
    0
  );
  assert.equal(rowSum, 735, '三行四项之和必须等于卡片总量');
}

test('AC-T16-05 趋势与明细：卡片 735/210/95/400/30，逐桶与逐行同口径', () => {
  assertT16ChannelRows(seedT16Stats());
});

test('历史行无缓存字段：按 0 聚合且旧字段语义不变', () => {
  reset();
  aiRow({
    model: 't16-legacy',
    inputTokens: 80,
    outputTokens: 20,
    detail: { protocol: 'anthropic', upstream_resource: 't16-channel' },
  });
  aiRow({ model: 't16-legacy-2', inputTokens: 7, outputTokens: 3, detail: '{}' });
  const ai = stats('24h').ai;
  assert.deepEqual(ai.tokens, {
    input: 87,
    billableInput: 87,
    output: 23,
    cacheRead: 0,
    cacheWrite: 0,
    total: 110,
  });
  assert.equal(ai.series.reduce((sum, point) => sum + point.total, 0), 110);
});
