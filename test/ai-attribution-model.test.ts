/*
 * 归因纯规则与采集器单测：错误分类、最终错误类别、响应类型、候选/尝试重试语义、
 * 有界截断（51 候选/21 尝试）、8000 字符预裁剪与异常隔离。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpError } from '../src/infra/errors.js';
import { safeDetail } from '../src/infra/access-log-detail.js';
import { createRequestLog } from '../src/modules/b5a/gateway/access-log.js';
import { AiUpstreamError } from '../src/modules/ai-gateway/errors.js';
import {
  applyAttributionDetail,
  classifyAttemptError,
  explicitErrorCategory,
  finalErrorCategory,
  responseTypeFor,
} from '../src/modules/ai-gateway/attribution-model.js';
import {
  createAttributionTracker,
  markAttributionAttemptFailed,
  markAttributionError,
  notifyAttributionAttemptStart,
  recordAttributionSkipped,
  runWithAttributionTracker,
  skipAttributionCandidate,
  startAttribution,
} from '../src/modules/ai-gateway/attribution-tracker.js';
import {
  ATTRIBUTION_DETAIL_LIMIT,
  ATTRIBUTION_ERROR_CATEGORIES,
  ATTRIBUTION_SKIP_REASONS,
  logMaskFromHint,
} from '../src/shared/ai/attribution.js';
import { decodeAttribution, withoutAttributionDetail } from '../src/shared/ai/attribution-codec.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type TestJson = any;

function candidateEntry(id: number, name = `资源${id}`, model = `m${id}`) {
  const row = {
    model: `up-${model}`,
    mappings: [model],
    effectiveType: 'chat',
    effectiveEndpoints: [],
  };
  return {
    resource: { id, name, slug: `res-${id}`, enabled: true },
    row,
    target: { resourceId: id, model: `up-${model}`, type: 'chat', priority: 10, weight: 10 },
    mode: 'primary_backup',
    valid: true,
  };
}

function selection(
  index: number,
  resource: { id: number; name: string; slug: string },
  model = 'm',
) {
  return {
    candidateIndex: index,
    model,
    upstreamModel: `up-${model}`,
    resource,
    protocol: 'openai',
    endpointType: 'openai',
    targetType: 'chat',
    mode: 'primary_backup',
    priority: 10,
    weight: 10,
  };
}

test('掩码只保留末 4 位，短值/无标记回落 ****', () => {
  assert.equal(logMaskFromHint('Zxyw****abcd'), '****abcd');
  assert.equal(logMaskFromHint('****9876'), '****9876');
  assert.equal(logMaskFromHint('****'), '****');
  assert.equal(logMaskFromHint(''), '****');
  assert.equal(logMaskFromHint(null), '****');
  assert.equal(logMaskFromHint('abcd****'), '****');
});

test('尝试错误类别映射固定枚举', () => {
  const cases: Array<[unknown, string, string]> = [
    [new AiUpstreamError('x', { status: 504, upstreamStatus: 0 }), 'upstream_timeout', '超时'],
    [new AiUpstreamError('x', { status: 502, upstreamStatus: 408 }), 'upstream_timeout', '408'],
    [
      new AiUpstreamError('x', { status: 429, upstreamStatus: 429 }),
      'upstream_rate_limited',
      '429',
    ],
    [new AiUpstreamError('x', { status: 502, upstreamStatus: 401 }), 'upstream_auth', '401'],
    [new AiUpstreamError('x', { status: 502, upstreamStatus: 403 }), 'upstream_auth', '403'],
    [new AiUpstreamError('x', { status: 502, upstreamStatus: 503 }), 'upstream_unavailable', '5xx'],
    [new AiUpstreamError('x', { status: 400, upstreamStatus: 400 }), 'upstream_rejected', '400'],
    [new AiUpstreamError('x', { status: 502, upstreamStatus: 0 }), 'upstream_network', 'network'],
    [new HttpError(400, '来源 URL 不合法'), 'upstream_blocked', 'blocked'],
    [new HttpError(499, '客户端已断开'), 'client_abort', '499'],
    [Object.assign(new Error('x'), { name: 'AbortError' }), 'client_abort', 'abort'],
    [new Error('unknown'), 'upstream_network', 'unknown'],
  ];
  for (const [err, expected, label] of cases) {
    assert.equal(classifyAttemptError(err), expected, label);
  }
  assert.equal(classifyAttemptError(new Error('x'), { aborted: true }), 'client_abort');
});

test('recordGatewayError 显式类别推导', () => {
  const budget = new HttpError(429, '预算', {
    code: 'ai_budget_exceeded',
    error: { code: 'ai_budget_exceeded' },
  });
  assert.equal(explicitErrorCategory(budget), 'gateway_budget');
  const quota = new HttpError(429, '配额', {
    code: 'ai_rpm_exceeded',
    error: { code: 'ai_rpm_exceeded' },
  });
  assert.equal(explicitErrorCategory(quota), 'gateway_quota');
  assert.equal(explicitErrorCategory(new HttpError(400, '未配置端点')), 'gateway_unavailable');
  assert.equal(explicitErrorCategory(new HttpError(404, '不在模型池中')), 'gateway_unavailable');
  assert.equal(
    explicitErrorCategory(new HttpError(404, '该聚合未配置对话模型')),
    'gateway_unavailable',
  );
  assert.equal(explicitErrorCategory(new HttpError(400, '字段错误')), 'gateway_invalid');
  assert.equal(explicitErrorCategory(new HttpError(500, '内部')), 'gateway_internal');
  const noKey = new AiUpstreamError('该聚合的对话模型当前均不可用', { status: 503 });
  assert.equal(explicitErrorCategory(noKey), 'gateway_unavailable');
  const upstream429 = new AiUpstreamError('x', { status: 429, upstreamStatus: 429 });
  assert.equal(explicitErrorCategory(upstream429), 'upstream_rate_limited');
});

test('最终错误类别推导与固定枚举校验', () => {
  const noKey = new AiUpstreamError('该聚合的对话模型当前均不可用', { status: 503 });
  assert.equal(finalErrorCategory({ status: 499, detail: {} }), 'client_abort');
  assert.equal(
    finalErrorCategory({ status: 200, detail: { stream_error: true } }),
    'stream_mid_error',
  );
  assert.equal(
    finalErrorCategory({
      status: 502,
      detail: { error: { type: 'upstream_error', code: 429, status_code: 502 } },
    }),
    'upstream_rate_limited',
  );
  assert.equal(
    finalErrorCategory({
      status: 400,
      detail: { error: { type: 'http_error', code: 0, status_code: 400 } },
    }),
    'gateway_invalid',
  );
  assert.equal(
    finalErrorCategory({
      status: 429,
      detail: {},
      explicitError: 'gateway_budget',
    }),
    'gateway_budget',
  );
  assert.equal(finalErrorCategory({ status: 429, detail: {} }), 'gateway_quota');
  assert.equal(finalErrorCategory({ status: 500, detail: {} }), 'gateway_internal');
  assert.equal(finalErrorCategory({ status: 0, detail: {} }), 'none');
  for (const category of [
    classifyAttemptError(new HttpError(400, 'x')),
    explicitErrorCategory(noKey) || 'none',
    finalErrorCategory({ status: 500, detail: {} }),
  ]) {
    assert.ok((ATTRIBUTION_ERROR_CATEGORIES as readonly string[]).includes(category));
  }
});

test('响应类型按 headersSent/content-type 计算并带安全回退', () => {
  const response = (contentType: string) => ({
    headersSent: true,
    getHeader: (name: string) => (name === 'content-type' ? contentType : null),
  });
  assert.equal(
    responseTypeFor(response('text/event-stream; charset=utf-8'), { status: 200, isStream: true }),
    'sse',
  );
  assert.equal(
    responseTypeFor(response('application/json; charset=utf-8'), { status: 200 }),
    'json',
  );
  assert.equal(responseTypeFor(response('audio/mpeg'), { status: 200 }), 'binary');
  assert.equal(responseTypeFor({ headersSent: false }, { status: 499, isStream: true }), '');
  assert.equal(responseTypeFor({}, { status: 200, isStream: true }), 'sse');
  assert.equal(responseTypeFor({}, { status: 0, isStream: false }), '');
});

function makeTraceWithMany() {
  const tracker = createAttributionTracker({ now: () => 1000 });
  tracker.start({ requestId: 'r-51' });
  const entries = Array.from({ length: 51 }, (_, index) => candidateEntry(index + 1));
  tracker.planCandidates(entries, { clientModel: 'm' });
  tracker.candidateSelected(selection(1, { id: 1, name: '资源1', slug: 'res-1' }));
  for (let index = 0; index < 21; index += 1) {
    tracker.attemptStart({ id: 7, name: 'up-key', ordinal: 1, prefix: 'sk-****abcd' });
    tracker.attemptHeadersReceived(200);
  }
  return tracker.finalize({ status: 200, detail: {}, res: { headersSent: true }, isStream: false });
}

test('51 候选/21 尝试截断保留前 N/真实总数/final 与 retry 计数', () => {
  const trace = makeTraceWithMany();
  assert.ok(trace);
  assert.equal(trace.candidatesTotal, 51);
  assert.equal(trace.attemptsTotal, 21);
  assert.equal(trace.candidates.length, 50);
  assert.equal(trace.attempts.length, 20);
  assert.equal(trace.truncated, true);
  assert.equal(trace.retryCount, 20);
  assert.equal(trace.failoverCount, 0);
  assert.equal(trace.final.finalAttemptIndex, 21);
  assert.equal(trace.final.finalCandidateIndex, 1);
  assert.equal(trace.final.finalUpstreamKeyId, 7);
  assert.equal(trace.final.finalUpstreamKeyPrefix, '****abcd');
  assert.equal(trace.final.attemptsTotal, 21);
  assert.equal(trace.final.candidatesTotal, 51);
  assert.equal(trace.final.truncated, true);
  assert.equal(trace.attempts[0]?.retry, false);
  assert.equal(trace.attempts[1]?.retry, true);
  assert.ok(trace.attempts.every((item) => item.result === 'success'));
});

test('候选排序/跳过原因/候选索引重映射与 retry/failover 语义', () => {
  const tracker = createAttributionTracker({ now: () => 2000 });
  tracker.start({ requestId: 'r-order' });
  tracker.planCandidates([candidateEntry(1, 'A'), candidateEntry(2, 'B'), candidateEntry(3, 'C')], {
    clientModel: 'm1',
  });
  tracker.addSkipped(candidateEntry(9, 'D'), 'invalid_config', { clientModel: 'm1' });
  tracker.skipCandidate(2, 'no_key');
  tracker.candidateSelected(selection(1, { id: 1, name: 'A', slug: 'res-1' }, 'm1'));
  tracker.attemptStart({ id: 11, name: 'k1', ordinal: 1, prefix: 'p1' });
  tracker.attemptHeadersReceived(429);
  tracker.markAttemptFailed(new AiUpstreamError('x', { status: 429, upstreamStatus: 429 }));
  tracker.candidateSelected(selection(3, { id: 3, name: 'C', slug: 'res-3' }, 'm1'));
  tracker.attemptStart({ id: 12, name: 'k2', ordinal: 1, prefix: 'p2' });
  tracker.attemptHeadersReceived(200);
  const trace = tracker.finalize({ status: 200, detail: {}, res: { headersSent: true } });
  assert.ok(trace);
  assert.deepEqual(
    trace.candidates.map((item) => [item.index, item.resourceId, item.attempted, item.skipReason]),
    [
      [1, 1, true, ''],
      [2, 2, false, 'no_key'],
      [3, 3, true, ''],
      [4, 9, false, 'invalid_config'],
    ],
  );
  assert.equal(trace.candidatesTotal, 4);
  assert.equal(trace.attempts.length, 2);
  assert.equal(trace.attempts[0]?.candidateIndex, 1);
  assert.equal(trace.attempts[1]?.candidateIndex, 3);
  assert.equal(trace.attempts[1]?.retry, false);
  assert.equal(trace.attempts[1]?.failover, true);
  assert.equal(trace.retryCount, 0);
  assert.equal(trace.failoverCount, 1);
  assert.equal(trace.final.finalCandidateIndex, 3);
  assert.equal(trace.final.finalResourceId, 3);
  assert.equal(trace.final.finalUpstreamKeyName, 'k2');
  assert.deepEqual(trace.candidates[0]?.attemptIndexes, [1]);
  assert.deepEqual(trace.candidates[1]?.attemptIndexes, []);
  assert.deepEqual(trace.candidates[2]?.attemptIndexes, [2]);
  for (const item of trace.candidates) {
    assert.ok([...ATTRIBUTION_SKIP_REASONS, ''].includes(item.skipReason));
  }
});

test('文本清洗限长、异常隔离与既有字段保留', () => {
  const tracker = createAttributionTracker();
  tracker.start({ requestId: 'r-clean' });
  tracker.planCandidates(
    [{ ...candidateEntry(1, `长\u0000名${'字'.repeat(120)}`), mode: 'regular' }],
    { clientModel: 'm' },
  );
  tracker.candidateSelected({
    ...selection(
      1,
      { id: 1, name: `长\u0000名${'字'.repeat(120)}`, slug: `slug${'s'.repeat(120)}` },
      'm',
    ),
  });
  tracker.attemptStart({
    id: 5,
    name: `键\u0007名${'a'.repeat(100)}`,
    ordinal: 2,
    prefix: `sk-${'x'.repeat(100)}`,
  });
  tracker.attemptHeadersReceived(200);
  const trace = tracker.finalize({
    status: 200,
    detail: { candidate_index: 1, upstream_attempts: 1 },
    res: { headersSent: true, getHeader: () => 'application/json' },
  });
  assert.ok(trace);
  assert.equal(Array.from(trace.candidates[0]?.resourceName || '').length, 80);
  assert.equal(Array.from(trace.attempts[0]?.upstreamKeyName || '').length, 60);
  assert.equal(trace.attempts[0]?.upstreamKeyPrefix, '****xxxx');
  assert.equal(trace.attempts[0]?.upstreamKeyOrdinal, 2);
  assert.equal(/\p{Cc}/u.test(trace.candidates[0]?.resourceName || ''), false);

  const detail = { candidate_index: 1, upstream_attempts: 1 };
  const badSource = {
    finalize() {
      throw new Error('boom-secret');
    },
  };
  assert.deepEqual(applyAttributionDetail(detail, badSource, { status: 200 }), detail);
  assert.deepEqual(withoutAttributionDetail({ ...detail, attribution: { v: 1 } }), detail);
});

test('detail 预裁剪：总长 ≤8000、合法 JSON、不触发占位；极小预算省略归因', () => {
  const trace = makeTraceWithMany();
  assert.ok(trace);
  const source = { finalize: () => trace };
  const detail: Record<string, unknown> = {
    request_id: 'r-budget',
    upstream_key_name: 'k'.repeat(60),
    model: 'm'.repeat(120),
    note: 'n'.repeat(2000),
  };
  const withAttr = applyAttributionDetail(detail, source, { status: 200 }) as Record<
    string,
    unknown
  >;
  const stored = withAttr.attribution as Record<string, unknown>;
  assert.ok(stored);
  assert.equal(detail.attribution, undefined, '不修改原 detail');
  assert.equal(detail.note, withAttr.note);
  const encoded = safeDetail(withAttr);
  assert.ok(encoded.length <= ATTRIBUTION_DETAIL_LIMIT, `len=${encoded.length}`);
  const parsed = JSON.parse(encoded);
  assert.equal(parsed.note, detail.note);
  assert.ok(parsed.attribution);
  assert.ok(decodeAttribution(parsed.attribution));
  assert.equal(parsed.summary, undefined, '不得触发 safeDetail 占位');
  assert.equal(parsed.attribution.ct, 51);
  assert.equal(parsed.attribution.at, 21);

  const huge = { blob: 'x'.repeat(7950) };
  const omitted = applyAttributionDetail(huge, source, { status: 200 }) as Record<string, unknown>;
  assert.equal(Object.hasOwn(omitted, 'attribution'), false);
  assert.equal(omitted.blob, huge.blob);
});

test('detail 预算裁剪从尾部裁候选/尝试但保留 final 与真实总数', () => {
  const trace = makeTraceWithMany();
  assert.ok(trace);
  const detail: Record<string, unknown> = { note: 'n'.repeat(6800) };
  const withAttr = applyAttributionDetail(
    detail,
    { finalize: () => trace },
    {
      status: 200,
    },
  ) as Record<string, unknown>;
  const stored = withAttr.attribution as Record<string, unknown>;
  assert.ok(stored, '仍保留归因');
  assert.equal(stored.ct, 51);
  assert.equal(stored.at, 21);
  assert.equal(stored.t, 1);
  assert.ok((stored.c as unknown[]).length < 50);
  assert.ok((stored.a as unknown[]).length <= 20);
  const final = stored.f as unknown[];
  assert.equal(final[0], 200);
  assert.equal(final[3], 21);
  assert.equal(final[15], 21);
  assert.equal(final[14], 51);
  const encoded = safeDetail(withAttr);
  assert.ok(encoded.length <= ATTRIBUTION_DETAIL_LIMIT);
  assert.equal(JSON.parse(encoded).summary, undefined);
});

test('采集器外部 helper 在 trackers 抛错时吞掉异常', () => {
  const throwing = {
    start() {
      throw new Error('start');
    },
    planCandidates() {
      throw new Error('plan');
    },
    addSkipped() {
      throw new Error('skip');
    },
    skipCandidate() {
      throw new Error('skipCandidate');
    },
    attemptStart() {
      throw new Error('attempt');
    },
    attemptHeadersReceived() {
      throw new Error('headers');
    },
    markAttemptFailed() {
      throw new Error('failed');
    },
    markStreamError() {
      throw new Error('stream');
    },
    markError() {
      throw new Error('error');
    },
    candidateSelected() {
      throw new Error('selected');
    },
    setExplicitError() {
      throw new Error('explicit');
    },
    finalize() {
      throw new Error('finalize');
    },
  };
  runWithAttributionTracker(throwing, () => {
    startAttribution({ requestId: 'x' });
    recordAttributionSkipped({}, 'other');
    skipAttributionCandidate(1, 'other');
    notifyAttributionAttemptStart({});
    markAttributionAttemptFailed(new Error('x'));
    markAttributionError(new HttpError(429, 'x'));
  });
  assert.ok(true);
});

function fakeResponse() {
  const listeners = new Map<string, Array<() => void>>();
  const res: TestJson = {
    statusCode: 200,
    writableFinished: true,
    writableEnded: true,
    headersSent: true,
    socket: { bytesWritten: 0 },
    getHeader: (name: string) => (name === 'content-type' ? 'application/json' : null),
    once(event: string, listener: () => void) {
      const list = listeners.get(event) || [];
      list.push(listener);
      listeners.set(event, list);
      return res;
    },
    on(event: string, listener: () => void) {
      return res.once(event, listener);
    },
    setHeader() {
      return res;
    },
    writeHead() {
      return res;
    },
    write() {
      return true;
    },
    end() {
      return res;
    },
  };
  return res;
}

test('访问日志写入：tracker finalize 抛错时既有 detail 字段保持不变且无 attribution', () => {
  const entries: Array<Record<string, unknown>> = [];
  const log = createRequestLog({
    request: { method: 'POST', url: '/ai/agg/v1/messages', headers: {} },
    res: fakeResponse(),
    writer: {
      write: (entry) => entries.push(entry as unknown as Record<string, unknown>),
      flush: () => {},
      dispose: () => {},
    },
    now: () => 1_700_000_000_000,
  });
  log.setRequestId('req-throw');
  log.setContext({ kind: 'ai', detail: { candidate_index: 1, upstream_attempts: 1 } });
  log.setAttribution({
    finalize() {
      throw new Error('tracker exploded secret');
    },
  });
  log.finalize();
  assert.equal(entries.length, 1);
  const entry = entries[0] as { status: number; detail: string; requestId: string };
  assert.equal(entry.requestId, 'req-throw');
  assert.equal(entry.status, 200);
  const detail = JSON.parse(entry.detail);
  assert.deepEqual(detail, { candidate_index: 1, upstream_attempts: 1 });
  assert.equal(entry.detail.includes('secret'), false);
});

test('499 等上游响应头/未建连接阶段：attempt 标记 interrupted/client_abort 且耗时为真实等待', () => {
  let now = 10_000;
  const tracker = createAttributionTracker({ now: () => now });
  tracker.start({ requestId: 'r-wait-head' });
  tracker.planCandidates([candidateEntry(1, 'A')], { clientModel: 'm1' });
  tracker.candidateSelected(selection(1, { id: 1, name: 'A', slug: 'res-1' }, 'm1'));
  tracker.attemptStart({ id: 7, name: 'k', ordinal: 1, prefix: 'sk-xxxx1111' });
  now += 250;
  const trace = tracker.finalize({
    status: 499,
    detail: {},
    res: { headersSent: false },
    isStream: true,
  });
  assert.ok(trace);
  assert.equal(trace.attemptsTotal, 1);
  const attempt = trace.attempts[0];
  assert.equal(attempt?.result, 'interrupted');
  assert.equal(attempt?.errorCategory, 'client_abort');
  assert.equal(attempt?.durationMs, 250);
  assert.equal(attempt?.upstreamStatus, 0);
  assert.equal(attempt?.upstreamKeyPrefix, '****1111');
  assert.equal(attempt?.retry, false);
  assert.equal(attempt?.failover, false);
  assert.equal(trace.final.clientStatus, 499);
  assert.equal(trace.final.errorCategory, 'client_abort');
  assert.equal(trace.final.finalCandidateIndex, 1);
  assert.equal(trace.final.finalAttemptIndex, 1);
  assert.equal(trace.final.responseType, '');
  assert.equal(trace.candidates[0]?.attempted, true);

  // 已收到失败响应头后保持真实失败状态，不被 499 覆盖。
  const tracker2 = createAttributionTracker({ now: () => 5000 });
  tracker2.start({ requestId: 'r-failed-head' });
  tracker2.planCandidates([candidateEntry(1, 'A')], { clientModel: 'm1' });
  tracker2.candidateSelected(selection(1, { id: 1, name: 'A', slug: 'res-1' }, 'm1'));
  tracker2.attemptStart({ id: 8, name: 'k2', ordinal: 1, prefix: '****2222' });
  tracker2.attemptHeadersReceived(503);
  const failedTrace = tracker2.finalize({
    status: 499,
    detail: {},
    res: { headersSent: false },
  });
  assert.ok(failedTrace);
  assert.equal(failedTrace.attempts[0]?.result, 'failed');
  assert.equal(failedTrace.attempts[0]?.errorCategory, 'upstream_unavailable');
  assert.equal(failedTrace.attempts[0]?.upstreamStatus, 503);
});
