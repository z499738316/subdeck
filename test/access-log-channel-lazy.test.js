import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * S6-Opt-3 A4：channelResolver 惰性化回归。
 * - 非 AI 列表不查 resources（0 次），即使 resources 表不可用也能返回；
 * - AI 列表每页最多解析一次 resources（1 次），channelName 与既有口径一致；
 * - resources 不可用时 AI 列表按原语义报错（证明惰性化没有吞掉依赖）。
 */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-channel-lazy-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_STATS_CACHE = '0';

const { db, insertResource } = await import('../src/db.js');
const { normalizeResourceInput } = await import('../src/resources.js');
const { flushAccessLogs, listAccessLogs, recordAccessLog } = await import('../src/logs.js');

const NOW = Date.parse('2026-11-25T12:00:00.000Z');

test.after(() => {
  try {
    flushAccessLogs();
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function insertAiResource() {
  const normalized = normalizeResourceInput({
    slug: 'synthetic-channel-a',
    name: 'Synthetic Channel A',
    kind: 'ai_model',
    ai: { model: 'synthetic-model-a', baseUrl: 'https://example.invalid/v1', auth: 'none' },
  });
  assert.deepEqual(normalized.errors, []);
  return insertResource(normalized.value);
}

function addRows(resourceId) {
  const createdAt = new Date(NOW - 3_600_000).toISOString();
  const base = {
    createdAt,
    targetType: 'ai_model',
    targetName: 'synthetic-target',
    model: 'synthetic-model-a',
  };
  recordAccessLog({ ...base, kind: 'ai', detail: { resource_id: resourceId }, durationMs: 10 });
  recordAccessLog({
    ...base,
    kind: 'ai',
    detail: { resource_slug: 'synthetic-channel-a' },
    durationMs: 20,
  });
  recordAccessLog({
    ...base,
    kind: 'ai',
    detail: { upstream_resource: 'Synthetic Historical', modelName: 'synthetic-model-a' },
    durationMs: 30,
  });
  for (let index = 0; index < 5; index += 1) {
    recordAccessLog({
      createdAt,
      kind: 'subscription',
      targetType: 'aggregate',
      targetId: 1,
      targetName: 'synthetic-target',
      method: 'GET',
      path: '/sub/synthetic-sub',
      status: 200,
      durationMs: 5 + index,
      detail: {},
    });
  }
  flushAccessLogs();
}

function countResourcesQueries(run) {
  const originalPrepare = db.prepare;
  let count = 0;
  db.prepare = function patchedPrepare(sql) {
    if (String(sql).toUpperCase().includes('FROM RESOURCES')) count += 1;
    return originalPrepare.call(db, sql);
  };
  try {
    return { result: run(), count };
  } finally {
    delete db.prepare;
  }
}

test('非 AI 列表不查 resources；AI 列表只解析一次且 channelName 与口径一致', () => {
  const resource = insertAiResource();
  addRows(resource.id);
  const params = { page: 1, pageSize: 50, range: '7d', now: NOW };

  const nonAi = countResourcesQueries(() => listAccessLogs({ ...params, kind: 'subscription' }));
  assert.equal(nonAi.count, 0, '非 AI 列表不得查询 resources');
  assert.equal(nonAi.result.items.length, 5);
  assert.ok(nonAi.result.items.every((item) => item.channelName === ''));

  const ai = countResourcesQueries(() => listAccessLogs({ ...params, kind: 'ai' }));
  assert.equal(ai.count, 1, 'AI 列表每页最多解析一次 resources');
  assert.equal(ai.result.items.length, 3);
  assert.deepEqual(
    ai.result.items.map((item) => item.channelName).sort(),
    ['Synthetic Channel A', 'Synthetic Channel A', 'Synthetic Historical'].sort(),
  );
  assert.equal(ai.result.total, 3);
  assert.equal(ai.result.page, 1);
  assert.equal(ai.result.pageSize, 50);
  assert.equal(ai.result.totalPages, 1);
});

test('resources 表不可用时：非 AI 列表仍可返回，AI 列表按原语义失败', () => {
  db.exec('ALTER TABLE resources RENAME TO resources_hidden');
  try {
    const nonAi = listAccessLogs({ page: 1, pageSize: 50, range: '7d', kind: 'raw', now: NOW });
    assert.equal(nonAi.items.length, 0);
    assert.equal(nonAi.total, 0);
    assert.throws(
      () => listAccessLogs({ page: 1, pageSize: 50, range: '7d', kind: 'ai', now: NOW }),
      /no such table: resources/,
    );
  } finally {
    db.exec('ALTER TABLE resources_hidden RENAME TO resources');
  }
});
