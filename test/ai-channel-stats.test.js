import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-channel-test-'));
process.env.DATA_DIR = dataDir;
// S6-Opt-3：既有统计用例在关闭缓存下运行（缓存开启路径由 traffic-stats-cache.test.js 覆盖）。
process.env.SUB_DECK_STATS_CACHE = '0';

const { flushAccessLogs, getTrafficStats, listAccessLogs, recordAccessLog } = await import(
  '../src/logs.js'
);
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const NOW = Date.parse('2026-11-05T12:00:00.000Z');

function reset() {
  flushAccessLogs();
  db.exec('DELETE FROM access_logs; DELETE FROM resources;');
}

function insertAiResource(slug, name) {
  const now = new Date(NOW).toISOString();
  const result = db
    .prepare(
      `INSERT INTO resources (slug, name, kind, created_at, updated_at)
       VALUES (?, ?, 'ai_model', ?, ?)`
    )
    .run(slug, name, now, now);
  return Number(result.lastInsertRowid);
}

function aiRow({
  index = 0,
  detail = {},
  model = 'gpt-x',
  path: rowPath = '/v1/chat/completions',
  status = 200,
  inputTokens = 10,
  outputTokens = 20,
  firstByteMs = 100,
  stream = false,
} = {}) {
  recordAccessLog({
    createdAt: new Date(NOW - 60_000 - index * 1000).toISOString(),
    kind: 'ai',
    targetType: 'ai',
    targetName: '',
    path: rowPath,
    status,
    bytes: 100,
    durationMs: firstByteMs + 50,
    model,
    inputTokens,
    outputTokens,
    firstByteMs,
    isStream: stream,
    detail,
  });
}

function channelsOf(now = NOW) {
  flushAccessLogs();
  return getTrafficStats({ range: '24h', now, tzMinutes: 0 }).ai.channels;
}

function combos(overrides = {}, now = NOW) {
  return listAccessLogs({ range: '30d', pageSize: 100, now, ...overrides });
}

function seedChannelGroupStats() {
  reset();
  const alpha = insertAiResource('alpha-channel', 'Alpha 渠道');
  const beta = insertAiResource('beta-channel', 'Beta 渠道');
  const gone = insertAiResource('gone-channel', '已删除渠道');

  aiRow({ index: 0, model: 'gpt-x', detail: { resource_id: alpha }, status: 500, stream: true });
  aiRow({ index: 1, model: 'gpt-x', detail: { resource_slug: 'alpha-channel' }, firstByteMs: 300, inputTokens: 5, outputTokens: 5 });
  // count_tokens 计入请求数，但不计入 token（既有口径不变）。
  aiRow({
    index: 2,
    model: 'gpt-x',
    detail: { resource_id: alpha },
    path: '/v1/messages/count_tokens',
    inputTokens: 999,
    outputTokens: 999,
    firstByteMs: 0,
  });
  aiRow({ index: 3, model: 'gpt-x', detail: { resource_id: beta } });
  aiRow({ index: 4, model: 'gpt-x', detail: {} });
  aiRow({ index: 5, model: 'gpt-y', detail: { resource_id: alpha } });
  aiRow({
    index: 6,
    model: 'gpt-z',
    detail: { resource_id: gone, upstream_resource: '历史旧渠道' },
  });
  db.prepare('DELETE FROM resources WHERE id = ?').run(gone);

  const stats = (() => {
    flushAccessLogs();
    return getTrafficStats({ range: '24h', now: NOW, tzMinutes: 0 });
  })();
  const channels = stats.ai.channels;
  const alphaX = channels.find(
    (item) => item.channelKey === `id:${alpha}` && item.model === 'gpt-x'
  );
  assert.ok(alphaX, '同一渠道的 resource_id / resource_slug 记录必须合并');
  assert.equal(alphaX.channel, 'Alpha 渠道');
  assert.equal(alphaX.requests, 3);
  assert.equal(alphaX.inputTokens, 15);
  assert.equal(alphaX.outputTokens, 25);
  assert.equal(alphaX.errors, 1);
  assert.equal(alphaX.avgFirstByteMs, 200);
  assert.equal(alphaX.streamRequests, 1);
  return { channels, stats, alpha, beta };
}

function assertChannelGroupsAfterDelete({ channels, stats, alpha, beta }) {
  const betaX = channels.find(
    (item) => item.channelKey === `id:${beta}` && item.model === 'gpt-x'
  );
  assert.ok(betaX, '同模型不同渠道必须拆成独立行');
  assert.equal(betaX.channel, 'Beta 渠道');
  assert.equal(betaX.requests, 1);

  // FR-9：未归属分组不进入 AI 消耗明细，只在独立来源中供访问日志筛选。
  assert.ok(
    !channels.some((item) => item.channelKey === '' && item.model === 'gpt-x'),
    '没有渠道信息的记录不再出现在 AI 消耗明细'
  );
  assert.equal(stats.ai.unattributedRequests, 1);
  const unresolvedAccess = stats.ai.accessChannels.find(
    (item) => item.channelKey === '' && item.model === 'gpt-x'
  );
  assert.ok(unresolvedAccess, '访问日志的独立渠道来源仍需保留未记录渠道');
  assert.equal(unresolvedAccess.channel, '未记录渠道');
  assert.equal(unresolvedAccess.requests, 1);

  const historical = channels.find((item) => item.model === 'gpt-z');
  assert.ok(historical, '资源删除后仍应保留历史渠道行');
  assert.equal(historical.channelKey, 'hist:历史旧渠道');
  assert.equal(historical.channel, '历史旧渠道');

  // 当前资源改名后，展示名跟随最新名称，分组键仍稳定。
  db.prepare('UPDATE resources SET name = ? WHERE id = ?').run('Alpha 新名称', alpha);
  const renamed = channelsOf().find(
    (item) => item.channelKey === `id:${alpha}` && item.model === 'gpt-x'
  );
  assert.equal(renamed.channel, 'Alpha 新名称');
  assert.equal(renamed.requests, 3);
}

test('AI 消耗按渠道与模型组合分组：ID/slug 合并、同名不同渠道拆分、删除后回退历史名称', () => {
  assertChannelGroupsAfterDelete(seedChannelGroupStats());
});

test('AI 渠道组合不截断，超过 12 组仍全部返回，便于前端保留已选组合', () => {
  reset();
  const bulk = insertAiResource('bulk-channel', '批量渠道');
  for (let index = 0; index < 14; index += 1) {
    aiRow({ index, model: `bulk-model-${index}`, detail: { resource_id: bulk } });
  }
  const channels = channelsOf();
  const bulkRows = channels.filter((item) => item.channelKey === `id:${bulk}`);
  assert.equal(bulkRows.length, 14);
  for (let index = 0; index < 14; index += 1) {
    assert.ok(bulkRows.some((item) => item.model === `bulk-model-${index}`));
  }
  assert.ok(channels.length > 12);
});

test('访问日志渠道筛选与归属优先级一致，并返回详情渠道名', () => {
  reset();
  const alpha = insertAiResource('alpha-channel', 'Alpha 渠道');
  const beta = insertAiResource('beta-channel', 'Beta 渠道');
  const gone = insertAiResource('gone-channel', '已删除渠道');

  // f1/f2 同一渠道，一条带 ID、一条只有 slug，按 ID 过滤都要命中。
  aiRow({ index: 0, model: 'gpt-x', path: '/req/f1', detail: { req: 'f1', resource_id: alpha } });
  aiRow({ index: 1, model: 'gpt-x', path: '/req/f2', detail: { req: 'f2', resource_slug: 'alpha-channel' } });
  aiRow({ index: 2, model: 'gpt-x', path: '/req/f3', detail: { req: 'f3', resource_id: beta } });
  // 资源已删除，但保留历史名称，不属于「未记录渠道」。
  aiRow({ index: 3, model: 'gpt-z', path: '/req/f4', detail: { req: 'f4', resource_id: gone, upstream_resource: '历史旧渠道' } });
  // 真正无法归属的记录。
  aiRow({ index: 4, model: 'unknown-model', path: '/req/f5', detail: { req: 'f5' } });
  aiRow({ index: 5, model: 'gpt-y', path: '/req/f6', detail: { req: 'f6', resource_id: alpha } });
  db.prepare('DELETE FROM resources WHERE id = ?').run(gone);

  const refs = (options) => combos(options).items.map((item) => item.detail.req);
  const count = (options) => combos(options).total;

  assert.equal(count({ kind: 'ai', resourceId: String(alpha) }), 3);
  assert.deepEqual(new Set(refs({ kind: 'ai', resourceId: String(alpha) })), new Set(['f1', 'f2', 'f6']));

  assert.equal(count({ kind: 'ai', resourceSlug: 'alpha-channel' }), 1);
  assert.deepEqual(refs({ kind: 'ai', resourceSlug: 'alpha-channel' }), ['f2']);

  assert.equal(count({ kind: 'ai', channel: '历史旧渠道' }), 1);
  assert.deepEqual(refs({ kind: 'ai', channel: '历史旧渠道' }), ['f4']);

  assert.equal(count({ kind: 'ai', channel: '__none__' }), 1);
  assert.deepEqual(refs({ kind: 'ai', channel: '__none__' }), ['f5']);

  // 渠道 + 模型组合精确匹配，避免同名模型跨渠道串数据。
  assert.equal(count({ kind: 'ai', resourceId: String(alpha), model: 'gpt-x' }), 2);
  assert.deepEqual(new Set(refs({ kind: 'ai', resourceId: String(alpha), model: 'gpt-x' })), new Set(['f1', 'f2']));
  assert.equal(count({ kind: 'ai', resourceId: String(alpha), model: 'gpt-y' }), 1);
  assert.deepEqual(refs({ kind: 'ai', resourceId: String(alpha), model: 'gpt-y' }), ['f6']);

  const all = combos({ kind: 'ai' }).items;
  const names = new Map(all.map((item) => [item.detail.req, item.channelName]));
  assert.equal(names.get('f1'), 'Alpha 渠道');
  assert.equal(names.get('f2'), 'Alpha 渠道');
  assert.equal(names.get('f3'), 'Beta 渠道');
  assert.equal(names.get('f4'), '历史旧渠道');
  assert.equal(names.get('f5'), '未记录渠道');
  assert.equal(names.get('f6'), 'Alpha 渠道');
});
