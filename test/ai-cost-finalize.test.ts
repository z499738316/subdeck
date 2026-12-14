/*
 * AI-3 费用键的落库收尾过滤：非计费 AI 行剥掉五个费用键，其他 detail 不动；
 * 计费行原样保留。499 用 finalize 算出的状态（含合成 499），不是 res.statusCode。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { finalizeAiCostContext, omitCostDetailKeys } from '../src/infra/access-log-detail.js';

const COST = { cost: 0.0123, cost_mode: 'usage', cost_unknown: true, cost_unbilled: true };

test('计费行保留费用键', () => {
  const context = { kind: 'ai', detail: { request_id: 'r1', ...COST } };
  const out = finalizeAiCostContext(context, {
    status: 200,
    method: 'POST',
    path: '/cc/t3/v1/chat/completions',
  });
  assert.strictEqual(out, context);
});

test('499 / 5xx / count_tokens / stream_error / GET 剥掉五键，其他键保留', () => {
  const cases = [
    { status: 499, method: 'POST', path: '/cc/t3/v1/chat/completions' },
    { status: 500, method: 'POST', path: '/cc/t3/v1/messages' },
    { status: 200, method: 'POST', path: '/cc/t3/v1/messages/count_tokens' },
    {
      status: 200,
      method: 'POST',
      path: '/cc/t3/v1/chat/completions',
      detail: { stream_error: true },
    },
    { status: 200, method: 'GET', path: '/cc/t3/v1/models' },
  ];
  for (const item of cases) {
    const context = {
      kind: 'ai',
      detail: { request_id: 'r1', resource_id: 7, ...COST, ...(item.detail || {}) },
    };
    const out = finalizeAiCostContext(context, {
      status: item.status,
      method: item.method,
      path: item.path,
    });
    assert.deepEqual(out.detail, { request_id: 'r1', resource_id: 7, ...(item.detail || {}) });
  }
});

test('非 AI 行与无 detail 行原样返回', () => {
  const plain = { kind: 'subscription', detail: { ...COST } };
  assert.strictEqual(
    finalizeAiCostContext(plain, { status: 200, method: 'POST', path: '/x' }),
    plain,
  );
  const empty = { kind: 'ai', detail: {} };
  assert.strictEqual(
    finalizeAiCostContext(empty, { status: 200, method: 'GET', path: '/x' }),
    empty,
  );
});

test('omitCostDetailKeys 不改动原对象', () => {
  const detail = { request_id: 'r1', cost: 1, cost_unknown: true };
  const out = omitCostDetailKeys(detail);
  assert.deepEqual(out, { request_id: 'r1' });
  assert.equal(detail.cost, 1);
  assert.equal(detail.cost_unknown, true);
});
