/*
 * AC-08：AI 按访问密钥用量报表（分组/口径/状态/费用/单位/排除/meta/筛选/分页/权限）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3c, createB3cApp, json } from './helpers/b3c-app.ts';
import { seedAggregate } from './helpers/b3c-seed.ts';
import { createPatContext, patAuth } from './helpers/pat-app.ts';
import { evaluatePatAccess } from '../src/modules/auth/pat/policy.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-17T04:00:00.000Z');

type ExecStatement = {
  run(...params: unknown[]): { lastInsertRowid: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
};
type ExecDb = { prepare(sql: string): ExecStatement };

type LogInput = {
  created_at?: string;
  kind?: string;
  target_id?: number | null;
  target_name?: string;
  slug?: string;
  variant?: string;
  method?: string;
  path?: string;
  status?: number;
  model?: string;
  input_tokens?: number;
  output_tokens?: number;
  is_stream?: number;
  detail?: Record<string, unknown> | string;
  request_id?: string;
};

let logSeq = 0;

function insertLog(db: ExecDb, row: LogInput = {}): void {
  logSeq += 1;
  const detail = typeof row.detail === 'string' ? row.detail : JSON.stringify(row.detail || {});
  db.prepare(
    `INSERT INTO access_logs
       (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
        status, bytes, duration_ms, ip, user_agent, detail, model, upstream_model,
        input_tokens, output_tokens, is_stream, first_byte_ms, request_id)
     VALUES (?, ?, 'aggregate', ?, ?, ?, ?, ?, ?, ?, 10, 10, '127.0.0.1', 'test', ?, ?, ?, ?, ?, ?, 1, ?)`,
  ).run(
    row.created_at || new Date(NOW - 60_000).toISOString(),
    row.kind || 'ai',
    row.target_id === undefined ? null : row.target_id,
    row.target_name || '',
    row.slug || '',
    row.variant || '/v1/chat/completions',
    row.method || 'POST',
    row.path || '/v1/chat/completions',
    row.status === undefined ? 200 : row.status,
    detail,
    row.model || 'model-a',
    row.model || 'model-a',
    row.input_tokens || 0,
    row.output_tokens || 0,
    row.is_stream || 0,
    row.request_id || `req-k-${logSeq}`,
  );
}

function insertKey(
  db: ExecDb,
  input: {
    aggregateId: number;
    name: string;
    enabled?: number;
    keyHint?: string;
    budget?: Record<string, unknown> | null;
  },
): number {
  const now = new Date(NOW).toISOString();
  const digest = `digest-${input.name}-${Math.random().toString(36).slice(2)}`;
  const budget = input.budget ? JSON.stringify(input.budget) : null;
  const info = db
    .prepare(
      `INSERT INTO aggregate_access_keys
         (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, is_legacy,
          budget_json, created_at, updated_at)
       VALUES (?, ?, '', 'cipher', ?, ?, ?, 0, ?, ?, ?)`,
    )
    .run(
      input.aggregateId,
      input.name,
      input.keyHint || '',
      digest,
      input.enabled === undefined ? 1 : input.enabled,
      budget,
      now,
      now,
    );
  return Number(info.lastInsertRowid);
}

function isoAgo(ms: number): string {
  return new Date(NOW - ms).toISOString();
}

type UsageItem = {
  aggregateId: number | null;
  aggregateName: string;
  keyId: number | null;
  keyName: string;
  keyMask: string;
  keyStatus: string;
  requests: number;
  billableRequests: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  characters: number;
  audioSeconds: number;
  images: number;
  videoSeconds: number;
  estimatedRequests: number;
  cost: number;
  costUnknown: number;
  costStatus: string;
};
type UsageBody = {
  data: UsageItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
  meta: {
    range: string;
    since: string;
    totalRequests: number;
    attributedRequests: number;
    unattributedRequests: number;
  };
};

function findItem(body: UsageBody, predicate: (item: UsageItem) => boolean): UsageItem {
  const item = body.data.find(predicate);
  assert.ok(item, '未找到期望的密钥用量行');
  return item;
}

function approveCost(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
}

const CHAT = { variant: '/v1/chat/completions', path: '/ai/main/v1/chat/completions' };

function insertNamedKey(
  db: ExecDb,
  aggregateId: number,
  name: string,
  enabled: number,
  keyHint: string,
): number {
  return insertKey(db, { aggregateId, name, enabled, keyHint });
}

function seedKeys(db: ExecDb, aggA: number, aggB: number) {
  const keyPhone = insertNamedKey(db, aggA, '手机', 1, 'abcd****wxyz');
  const keyTv = insertNamedKey(db, aggA, '电视', 0, '****');
  const keyPartial = insertNamedKey(db, aggA, '部分费用', 1, '1234****PART');
  const keyFailOnly = insertNamedKey(db, aggA, '仅失败', 1, 'aaaa****bbbb');
  const keyFallback = insertNamedKey(db, aggA, '回退掩码', 1, '');
  const keyOther = insertNamedKey(db, aggB, '其他聚合密钥', 1, 'zzzz****9999');
  const deletedKey = insertNamedKey(db, aggA, '待删除密钥', 1, '0000****0000');
  db.prepare('DELETE FROM aggregate_access_keys WHERE id = ?').run(deletedKey);
  return { keyPhone, keyTv, keyPartial, keyFailOnly, keyFallback, keyOther, deletedKey };
}

type SeededKeys = ReturnType<typeof seedKeys>;

function seedPhoneMainLogs(db: ExecDb, aggA: number, keyPhone: number) {
  const base = { created_at: isoAgo(60_000), target_id: aggA, ...CHAT };
  insertLog(db, {
    ...base,
    input_tokens: 100,
    output_tokens: 50,
    detail: {
      access_key_id: keyPhone,
      access_key_name: '手机旧名',
      access_key_mask: '****zzzz',
      protocol: 'openai',
      cost: 0.002,
      cache: { read_tokens: 10, creation_tokens: 20 },
      secret: 'sk-plaintext-SECRET',
    },
  });
  insertLog(db, {
    ...base,
    status: 502,
    input_tokens: 7,
    output_tokens: 3,
    detail: {
      access_key_id: keyPhone,
      access_key_mask: '****zzzz',
      error: { type: 'upstream_error', code: 500, status_code: 502 },
    },
  });
  insertLog(db, {
    created_at: isoAgo(60_000),
    target_id: aggA,
    variant: '/v1/messages/count_tokens',
    path: '/ai/main/v1/messages/count_tokens',
    input_tokens: 999,
    detail: { access_key_id: keyPhone, access_key_mask: '****zzzz', cost: 0.5 },
  });
}

function seedPhoneMoreLogs(db: ExecDb, aggA: number, keyPhone: number) {
  const base = { created_at: isoAgo(60_000), target_id: aggA, ...CHAT };
  insertLog(db, { ...base, status: 499, detail: { access_key_id: keyPhone } });
  insertLog(db, { ...base, status: 429, detail: { access_key_id: keyPhone } });
  insertLog(db, { ...base, status: 404, detail: { access_key_id: keyPhone } });
  insertLog(db, {
    created_at: isoAgo(2 * DAY),
    target_id: aggA,
    ...CHAT,
    input_tokens: 1,
    output_tokens: 1,
    detail: { access_key_id: keyPhone, protocol: 'openai', cost: 0.001 },
  });
}

function seedPhoneExcluded(db: ExecDb, aggA: number, keyPhone: number) {
  const base = { created_at: isoAgo(60_000), target_id: aggA };
  insertLog(db, { ...base, ...CHAT, method: 'OPTIONS', detail: { access_key_id: keyPhone } });
  insertLog(db, {
    ...base,
    variant: '/api/hello',
    path: '/ai/main/api/hello',
    method: 'GET',
    detail: { access_key_id: keyPhone },
  });
  insertLog(db, {
    ...base,
    variant: '/v1/models',
    path: '/ai/main/v1/models',
    method: 'GET',
    detail: { access_key_id: keyPhone },
  });
  insertLog(db, {
    ...base,
    variant: '/v1/videos/vid-1',
    path: '/ai/main/v1/videos/vid-1',
    method: 'GET',
    detail: { access_key_id: keyPhone },
  });
  insertLog(db, {
    ...base,
    variant: '/v1/videos/vid-1/content',
    path: '/ai/main/v1/videos/vid-1/content',
    method: 'GET',
    detail: { access_key_id: keyPhone },
  });
  insertLog(db, { ...base, ...CHAT, status: 401, detail: {} });
  insertLog(db, { ...base, ...CHAT, status: 404, detail: {} });
  insertLog(db, { ...base, kind: 'rules', ...CHAT, detail: { access_key_id: keyPhone, cost: 9 } });
}

function seedExtraKeys(db: ExecDb, aggA: number, keys: SeededKeys) {
  const base = { created_at: isoAgo(60_000), target_id: aggA, ...CHAT };
  insertLog(db, {
    ...base,
    input_tokens: 10,
    output_tokens: 5,
    detail: {
      access_key_id: keys.keyTv,
      access_key_mask: '****',
      cost_unknown: 1,
      protocol: 'openai',
    },
  });
  insertLog(db, {
    ...base,
    input_tokens: 20,
    output_tokens: 10,
    detail: { access_key_id: keys.keyPartial, protocol: 'openai', cost: 0.3 },
  });
  insertLog(db, {
    ...base,
    input_tokens: 5,
    detail: { access_key_id: keys.keyPartial, protocol: 'openai', cost_unknown: 1 },
  });
  insertLog(db, { ...base, status: 500, detail: { access_key_id: keys.keyFailOnly } });
  insertLog(db, {
    ...base,
    input_tokens: 1,
    output_tokens: 1,
    detail: {
      access_key_id: keys.keyFallback,
      access_key_mask: '****7777',
      protocol: 'openai',
      cost: 0.01,
    },
  });
}

function seedDeletedKeyLogs(db: ExecDb, aggA: number, keys: SeededKeys) {
  const base = { target_id: aggA, ...CHAT };
  insertLog(db, {
    ...base,
    created_at: isoAgo(120_000),
    input_tokens: 30,
    output_tokens: 20,
    detail: {
      access_key_id: keys.deletedKey,
      access_key_name: '旧名',
      access_key_mask: '****1111',
      protocol: 'openai',
      cost: 0.5,
    },
  });
  insertLog(db, {
    ...base,
    created_at: isoAgo(60_000),
    status: 500,
    detail: {
      access_key_id: keys.deletedKey,
      access_key_name: '新名',
      access_key_mask: '****2222',
    },
  });
}

function seedLegacyLogs(db: ExecDb, aggA: number) {
  insertLog(db, {
    created_at: isoAgo(60_000),
    target_id: aggA,
    target_name: '旧聚合名称',
    ...CHAT,
    input_tokens: 30,
    output_tokens: 20,
    detail: { protocol: 'openai', cost: 0.1 },
  });
  insertLog(db, { created_at: isoAgo(60_000), target_id: aggA, ...CHAT, status: 500, detail: {} });
  insertLog(db, {
    created_at: isoAgo(60_000),
    target_id: null,
    target_name: '已删除聚合',
    ...CHAT,
    input_tokens: 1,
    output_tokens: 1,
    detail: { protocol: 'openai', cost: 0.2 },
  });
}

function seedOtherAggregateLogs(db: ExecDb, aggB: number, keys: SeededKeys) {
  const at = isoAgo(60_000);
  insertLog(db, {
    created_at: at,
    target_id: aggB,
    target_name: 'AI 次旧名',
    variant: '/v1/embeddings',
    path: '/ai/b/v1/embeddings',
    input_tokens: 10,
    detail: {
      access_key_id: keys.keyOther,
      access_key_mask: '****9999',
      protocol: 'openai',
      cost: 0.01,
      units: { characters: 5 },
      usage_estimated: 1,
    },
  });
  insertLog(db, {
    created_at: at,
    target_id: aggB,
    variant: '/v1/audio/speech',
    path: '/ai/b/v1/audio/speech',
    detail: {
      access_key_id: keys.keyOther,
      access_key_mask: '****9999',
      cost: 0.02,
      units: { audio_seconds: 1.5 },
      usage_estimated: 1,
    },
  });
  insertLog(db, {
    created_at: at,
    target_id: aggB,
    variant: '/v1/images/generations',
    path: '/ai/b/v1/images/generations',
    detail: {
      access_key_id: keys.keyOther,
      access_key_mask: '****9999',
      cost: 0.05,
      units: { images: 1 },
    },
  });
}

function seedOtherAggregateMore(db: ExecDb, aggB: number, keys: SeededKeys) {
  const at = isoAgo(60_000);
  insertLog(db, {
    created_at: at,
    target_id: aggB,
    variant: '/v1/videos',
    path: '/ai/b/v1/videos',
    detail: {
      access_key_id: keys.keyOther,
      access_key_mask: '****9999',
      cost: 0.1,
      units: { video_seconds: 5 },
    },
  });
  insertLog(db, {
    created_at: at,
    target_id: aggB,
    ...CHAT,
    detail: {
      access_key_id: keys.keyPhone,
      access_key_name: 'B-伪造快照',
      access_key_mask: '****9999',
      protocol: 'openai',
      cost: 0.02,
    },
  });
}

async function seedWorld() {
  const ctx = await createB3cApp({ b3cClock: () => NOW });
  const db = ctx.db as unknown as ExecDb;
  const aggA = seedAggregate(ctx.db, { name: 'AI 主聚合' });
  const aggB = seedAggregate(ctx.db, { name: 'AI 次聚合' });
  const keys = seedKeys(db, aggA, aggB);
  seedPhoneMainLogs(db, aggA, keys.keyPhone);
  seedPhoneMoreLogs(db, aggA, keys.keyPhone);
  seedPhoneExcluded(db, aggA, keys.keyPhone);
  seedExtraKeys(db, aggA, keys);
  seedDeletedKeyLogs(db, aggA, keys);
  seedLegacyLogs(db, aggA);
  seedOtherAggregateLogs(db, aggB, keys);
  seedOtherAggregateMore(db, aggB, keys);
  return { ctx, db, aggA, aggB, ...keys };
}

type World = Awaited<ReturnType<typeof seedWorld>>;

function assertUsageMeta(body: UsageBody) {
  assert.equal(body.pagination.page, 1);
  assert.equal(body.pagination.pageSize, 20);
  assert.equal(body.pagination.total, 10);
  assert.equal(body.pagination.totalPages, 1);
  assert.equal(body.pagination.hasMore, false);
  assert.equal(body.meta.range, '24h');
  assert.equal(body.meta.since, new Date(NOW - DAY).toISOString());
  assert.equal(body.meta.totalRequests, 21);
  assert.equal(body.meta.attributedRequests, 18);
  assert.equal(body.meta.unattributedRequests, 3);
  assert.equal(
    body.meta.attributedRequests + body.meta.unattributedRequests,
    body.meta.totalRequests,
  );
  assert.equal(
    body.data.reduce((sum, item) => sum + item.requests, 0),
    body.meta.totalRequests,
  );
  for (let index = 1; index < body.data.length; index += 1) {
    assert.ok(body.data[index - 1].requests >= body.data[index].requests, '按请求数降序');
  }
}

function assertPhoneAndTvRows(body: UsageBody, w: World) {
  const phone = findItem(body, (item) => item.keyId === w.keyPhone && item.aggregateId === w.aggA);
  assert.equal(phone.aggregateName, 'AI 主聚合');
  assert.equal(phone.keyName, '手机');
  assert.equal(phone.keyMask, '****wxyz');
  assert.equal(phone.keyStatus, 'enabled');
  assert.equal(phone.requests, 6);
  assert.equal(phone.billableRequests, 1);
  assert.equal(phone.failures, 4);
  assert.equal(phone.inputTokens, 107);
  assert.equal(phone.outputTokens, 53);
  assert.equal(phone.cacheReadTokens, 10);
  assert.equal(phone.cacheWriteTokens, 20);
  assert.equal(phone.estimatedRequests, 0);
  approveCost(phone.cost, 0.002);
  assert.equal(phone.costUnknown, 0);
  assert.equal(phone.costStatus, 'known');
  const tv = findItem(body, (item) => item.keyId === w.keyTv);
  assert.equal(tv.keyStatus, 'disabled');
  assert.equal(tv.keyName, '电视');
  assert.equal(tv.keyMask, '****');
  assert.equal(tv.requests, 1);
  assert.equal(tv.billableRequests, 1);
  assert.equal(tv.cost, 0);
  assert.equal(tv.costUnknown, 1);
  assert.equal(tv.costStatus, 'unknown');
}

function assertCostStatusRows(body: UsageBody, w: World) {
  const partial = findItem(body, (item) => item.keyId === w.keyPartial);
  assert.equal(partial.costStatus, 'partial');
  assert.equal(partial.costUnknown, 1);
  approveCost(partial.cost, 0.3);
  assert.equal(partial.requests, 2);
  assert.equal(partial.billableRequests, 2);
  const failOnly = findItem(body, (item) => item.keyId === w.keyFailOnly);
  assert.equal(failOnly.keyMask, '****bbbb');
  assert.equal(failOnly.requests, 1);
  assert.equal(failOnly.failures, 1);
  assert.equal(failOnly.billableRequests, 0);
  assert.equal(failOnly.costStatus, 'none');
  assert.equal(failOnly.costUnknown, 0);
  const fallback = findItem(body, (item) => item.keyId === w.keyFallback);
  assert.equal(fallback.keyMask, '****7777');
  const deleted = findItem(body, (item) => item.keyId === w.deletedKey);
  assert.equal(deleted.keyStatus, 'deleted');
  assert.equal(deleted.keyName, '新名');
  assert.equal(deleted.keyMask, '****2222');
  assert.equal(deleted.requests, 2);
  assert.equal(deleted.failures, 1);
  assert.equal(deleted.inputTokens, 30);
  assert.equal(deleted.outputTokens, 20);
  approveCost(deleted.cost, 0.5);
  assert.equal(deleted.costStatus, 'known');
}

function assertUnattributedAndOtherRows(body: UsageBody, w: World) {
  const unattributed = findItem(body, (item) => item.keyId === null && item.aggregateId === w.aggA);
  assert.equal(unattributed.aggregateName, 'AI 主聚合');
  assert.equal(unattributed.keyName, '未归属（历史）');
  assert.equal(unattributed.keyMask, '');
  assert.equal(unattributed.keyStatus, 'unattributed');
  assert.equal(unattributed.requests, 2);
  assert.equal(unattributed.failures, 1);
  assert.equal(unattributed.billableRequests, 1);
  assert.equal(unattributed.inputTokens, 30);
  assert.equal(unattributed.outputTokens, 20);
  approveCost(unattributed.cost, 0.1);
  assert.equal(unattributed.costStatus, 'known');
  const nullAgg = findItem(body, (item) => item.keyId === null && item.aggregateId === null);
  assert.equal(nullAgg.aggregateName, '已删除聚合');
  assert.equal(nullAgg.requests, 1);
  const other = findItem(body, (item) => item.keyId === w.keyOther);
  assert.equal(other.aggregateId, w.aggB);
  assert.equal(other.aggregateName, 'AI 次聚合');
  assert.equal(other.requests, 4);
  assert.equal(other.billableRequests, 4);
  assert.equal(other.failures, 0);
  assert.equal(other.inputTokens, 10);
  assert.equal(other.outputTokens, 0);
  assert.equal(other.characters, 5);
  assert.equal(other.audioSeconds, 1.5);
  assert.equal(other.images, 1);
  assert.equal(other.videoSeconds, 5);
  assert.equal(other.estimatedRequests, 2);
  approveCost(other.cost, 0.18);
  assert.equal(other.costStatus, 'known');
  const forged = findItem(body, (item) => item.keyId === w.keyPhone && item.aggregateId === w.aggB);
  assert.equal(forged.keyStatus, 'deleted');
  assert.equal(forged.keyName, 'B-伪造快照');
  assert.equal(forged.keyMask, '****9999');
  assert.equal(forged.requests, 1);
  approveCost(forged.cost, 0.02);
}

test('按密钥报表：口径/分组/状态/未归属/费用/单位/meta 对账/排除/排序', async (t) => {
  const w = await seedWorld();
  t.after(() => closeB3c(w.ctx));
  const res = await w.ctx.request('GET', '/api/v1/ai/usage/keys');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['cache-control'], 'no-store');
  const body = json(res) as UsageBody;
  assertUsageMeta(body);
  assertPhoneAndTvRows(body, w);
  assertCostStatusRows(body, w);
  assertUnattributedAndOtherRows(body, w);
  assert.equal(res.payload.includes('sk-plaintext-SECRET'), false);
  assert.equal(res.payload.includes('cipher'), false);
});

test('范围与筛选：range 7d/30d、aggregateId/keyId 组合不合并也不泄漏跨聚合密钥名', async (t) => {
  const w = await seedWorld();
  t.after(() => closeB3c(w.ctx));
  const week = await w.ctx.request('GET', '/api/v1/ai/usage/keys?range=7d');
  assert.equal(week.statusCode, 200, week.payload);
  const weekBody = json(week) as UsageBody;
  assert.equal(weekBody.meta.range, '7d');
  assert.equal(weekBody.meta.since, new Date(NOW - 7 * DAY).toISOString());
  assert.equal(weekBody.meta.totalRequests, 22);
  assert.equal(weekBody.meta.attributedRequests, 19);
  assert.equal(weekBody.meta.unattributedRequests, 3);
  const weekPhone = findItem(
    weekBody,
    (item) => item.keyId === w.keyPhone && item.aggregateId === w.aggA,
  );
  assert.equal(weekPhone.requests, 7);
  assert.equal(weekPhone.inputTokens, 108);
  assert.equal(weekPhone.outputTokens, 54);
  assert.equal(weekPhone.billableRequests, 2);
  approveCost(weekPhone.cost, 0.003);

  const thirty = await w.ctx.request('GET', '/api/v1/ai/usage/keys?range=30d');
  assert.equal(thirty.statusCode, 200, thirty.payload);
  assert.equal(json(thirty).meta.range, '30d');

  const byKey = json(
    await w.ctx.request('GET', `/api/v1/ai/usage/keys?keyId=${w.keyPhone}`),
  ) as UsageBody;
  assert.equal(byKey.meta.totalRequests, 7);
  assert.equal(byKey.meta.attributedRequests, 7);
  assert.equal(byKey.meta.unattributedRequests, 0);
  assert.equal(byKey.data.length, 2, '不同聚合同一 keyId 分组不合并');
  assert.deepEqual(
    byKey.data.map((item) => item.aggregateId).sort((left, right) => Number(left) - Number(right)),
    [w.aggA, w.aggB].sort((left, right) => left - right),
  );

  const combined = json(
    await w.ctx.request('GET', `/api/v1/ai/usage/keys?aggregateId=${w.aggB}&keyId=${w.keyPhone}`),
  ) as UsageBody;
  assert.equal(combined.data.length, 1);
  assert.equal(combined.data[0].aggregateId, w.aggB);
  assert.equal(combined.data[0].keyName, 'B-伪造快照', '不得泄漏其他聚合当前密钥名');
  assert.equal(combined.data[0].keyStatus, 'deleted');
  assert.equal(combined.meta.totalRequests, 1);

  const byAgg = json(
    await w.ctx.request('GET', `/api/v1/ai/usage/keys?aggregateId=${w.aggA}`),
  ) as UsageBody;
  assert.ok(byAgg.data.every((item) => item.aggregateId === w.aggA));
  assert.ok(byAgg.data.every((item) => item.keyName !== '其他聚合密钥'));

  await assertKeyPaging(w);
});

async function assertKeyPaging(w: World) {
  const res = await w.ctx.request('GET', '/api/v1/ai/usage/keys?page=2&pageSize=3');
  const paged = json(res) as UsageBody;
  assert.equal(paged.pagination.page, 2);
  assert.equal(paged.pagination.pageSize, 3);
  assert.equal(paged.pagination.total, 10);
  assert.equal(paged.pagination.totalPages, 4);
  assert.equal(paged.pagination.hasMore, true);
  assert.equal(paged.data.length, 3);
  assert.equal(paged.meta.totalRequests, 21);
}

test('分页默认 20、上限 200、空集合 totalPages=1、非法与未知参数 422', async (t) => {
  const ctx = await createB3cApp({ b3cClock: () => NOW });
  t.after(() => closeB3c(ctx));
  for (let index = 1; index <= 25; index += 1) {
    insertLog(ctx.db, {
      created_at: isoAgo(60_000),
      target_id: null,
      target_name: '批量聚合',
      detail: { access_key_id: index, access_key_name: `密钥 ${index}` },
    });
  }
  const first = json(await ctx.request('GET', '/api/v1/ai/usage/keys')) as UsageBody;
  assert.equal(first.pagination.pageSize, 20);
  assert.equal(first.pagination.total, 25);
  assert.equal(first.pagination.totalPages, 2);
  assert.equal(first.pagination.hasMore, true);
  assert.equal(first.data.length, 20);
  assert.equal(first.meta.totalRequests, 25);
  const second = json(await ctx.request('GET', '/api/v1/ai/usage/keys?page=2')) as UsageBody;
  assert.equal(second.data.length, 5);
  const maxSize = await ctx.request('GET', '/api/v1/ai/usage/keys?pageSize=200');
  assert.equal(maxSize.statusCode, 200, maxSize.payload);

  for (const url of [
    '/api/v1/ai/usage/keys?range=90d',
    '/api/v1/ai/usage/keys?range=bad',
    '/api/v1/ai/usage/keys?aggregateId=0',
    '/api/v1/ai/usage/keys?keyId=0',
    '/api/v1/ai/usage/keys?aggregateId=abc',
    '/api/v1/ai/usage/keys?keyId=1.5',
    '/api/v1/ai/usage/keys?page=0',
    '/api/v1/ai/usage/keys?pageSize=0',
    '/api/v1/ai/usage/keys?pageSize=201',
    '/api/v1/ai/usage/keys?foo=1',
  ]) {
    const res = await ctx.request('GET', url);
    assert.equal(res.statusCode, 422, `${url} → ${res.payload}`);
  }
  assert.equal(
    json(await ctx.request('GET', '/api/v1/ai/usage/keys?foo=1')).error.code,
    'unknown_query_parameter',
  );
  ctx.db.exec('DELETE FROM access_logs');
  const empty = json(await ctx.request('GET', '/api/v1/ai/usage/keys')) as UsageBody;
  assert.deepEqual(empty.data, []);
  assert.equal(empty.pagination.total, 0);
  assert.equal(empty.pagination.totalPages, 1);
  assert.equal(empty.pagination.hasMore, false);
  assert.equal(empty.meta.totalRequests, 0);
});

test('范围受日志保留期约束：超保留期 422 invalid_range，非法设置回落 90，直读无缓存', async (t) => {
  const ctx = await createB3cApp({ b3cClock: () => NOW });
  t.after(() => closeB3c(ctx));
  insertLog(ctx.db, { created_at: isoAgo(60_000), target_id: null, detail: {} });
  ctx.db
    .prepare(
      `INSERT INTO settings (key, value) VALUES ('log_retention_days', '7')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run();
  assert.equal((await ctx.request('GET', '/api/v1/ai/usage/keys?range=7d')).statusCode, 200);
  assert.equal((await ctx.request('GET', '/api/v1/ai/usage/keys?range=24h')).statusCode, 200);
  const denied = await ctx.request('GET', '/api/v1/ai/usage/keys?range=30d');
  assert.equal(denied.statusCode, 422, denied.payload);
  const error = json(denied).error;
  assert.equal(error.code, 'invalid_range');
  const message = '查询范围超过当前保留期（7 天）；改选较小范围，或到「日志设置」调整保留期。';
  assert.equal(error.message, message);
  assert.ok(
    error.fieldErrors.some(
      (entry: { path: string; message: string }) =>
        entry.path === 'query.range' && entry.message === message,
    ),
  );

  ctx.db.prepare("UPDATE settings SET value = 'abc' WHERE key = 'log_retention_days'").run();
  assert.equal((await ctx.request('GET', '/api/v1/ai/usage/keys?range=30d')).statusCode, 200);

  const before = json(await ctx.request('GET', '/api/v1/ai/usage/keys')) as UsageBody;
  assert.equal(before.meta.totalRequests, 1);
  insertLog(ctx.db, { created_at: isoAgo(30_000), target_id: null, detail: {} });
  const after = json(await ctx.request('GET', '/api/v1/ai/usage/keys')) as UsageBody;
  assert.equal(after.meta.totalRequests, 2, '报表直读日志，不受 10 秒统计缓存影响');
});

test('权限：Cookie/读写 PAT/只读 PAT 200，匿名 401，无明文密钥', async (t) => {
  const ctx = await createPatContext(t);
  const logId = `req-${Date.now()}`;
  ctx.db
    .prepare(
      `INSERT INTO access_logs
         (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
          status, bytes, duration_ms, ip, user_agent, detail, model, upstream_model,
          input_tokens, output_tokens, is_stream, first_byte_ms, request_id)
       VALUES (?, 'ai', 'aggregate', NULL, 'PAT 聚合', '', '/v1/chat/completions', 'POST',
               '/v1/chat/completions', 200, 10, 10, '127.0.0.1', 'test', ?, 'm', 'm',
               1, 1, 0, 1, ?)`,
    )
    .run(
      new Date(Date.now() - 1000).toISOString(),
      JSON.stringify({ access_key_id: 3, access_key_name: '设备', access_key_mask: '****abcd' }),
      logId,
    );
  const readonly = await ctx.createToken({ name: 'R-keys', permission: 'readonly' });
  const readwrite = await ctx.createToken({ name: 'W-keys', permission: 'readwrite' });
  assert.deepEqual(
    evaluatePatAccess({ permission: 'readonly', method: 'GET', routeUrl: '/api/v1/ai/usage/keys' }),
    { allowed: true },
  );
  const session = await ctx.request('GET', '/api/v1/ai/usage/keys');
  assert.equal(session.statusCode, 200, session.body);
  assert.equal(session.headers['cache-control'], 'no-store');
  const ro = await ctx.inject('GET', '/api/v1/ai/usage/keys', { headers: patAuth(readonly.token) });
  assert.equal(ro.statusCode, 200, ro.body);
  const rw = await ctx.inject('GET', '/api/v1/ai/usage/keys', {
    headers: patAuth(readwrite.token),
  });
  assert.equal(rw.statusCode, 200, rw.body);
  const anon = await ctx.inject('GET', '/api/v1/ai/usage/keys');
  assert.equal(anon.statusCode, 401);
  for (const response of [session, ro, rw]) {
    const body = json(response) as UsageBody;
    assert.equal(body.data.length, 1);
    assert.equal(body.data[0].keyName, '设备');
    assert.equal(body.data[0].keyMask, '****abcd');
    assert.equal(response.body.includes('sk-'), false);
  }
});
