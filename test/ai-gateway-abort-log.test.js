import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

/*
 * 499 访问日志排障上下文（AI 网关）：阶段状态机、字段缺省、正常/错误路径
 * 不变、脱敏、体积上限与生命周期里程碑接线的回归测试。全部使用 fake
 * req/res 与 stub fetch，不依赖真实上游、网络或生产数据。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-abort-log-'));
process.env.DATA_DIR = dataDir;
delete process.env.AI_THINKING_MODE;

const {
  flushAccessLogs,
  listAccessLogs,
  recordAccessLog,
  setAccessContext,
  setAccessLifecycle,
  trackAccess,
} = await import('../src/logs.js');
const { db, insertResource } = await import('../src/db.js');
const { encryptSecret } = await import('../src/infra/crypto.js');
const { ABORT_STAGES, createAbortTracker, markCandidateSelected, runWithAbortTracker } =
  await import('../src/modules/ai-gateway/abort-tracker.js');
const { finalizeLogContext } = await import('../src/infra/access-log-detail.js');
const { createUsageMetrics } = await import('../src/modules/ai-gateway/protocol/metrics.js');
const { recordGatewayCandidate, recordGatewayRequestBody } =
  await import('../src/modules/ai-gateway/public/usage-context.js');
const {
  handleCountTokensRequest,
  requestNonChatWithFailover,
  requestWithFailover,
  resetAiGatewayState,
} = await import('../src/modules/ai-gateway/service.js');

const originalFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* Windows 下偶发文件锁，保留临时目录即可 */
  }
});
beforeEach(() => {
  resetAiGatewayState();
});

let requestSeq = 0;

function resetLogs() {
  flushAccessLogs();
  db.exec('DELETE FROM access_logs;');
}

function fakeRequest({ url = '/cc/demo/v1/messages', method = 'POST', headers = {} } = {}) {
  return {
    method,
    url,
    headers: { 'user-agent': 'probe/1.0', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
  };
}

function fakeResponse(baselineBytes = 0) {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headersSent = false;
  res.writableFinished = false;
  res.socket = { bytesWritten: baselineBytes };
  return res;
}

function pickCandidate(tracker, index, { includeEndpointType = false } = {}) {
  markCandidateSelected(tracker, {
    candidateIndex: index,
    model: `mapped-model-${index}`,
    resource: { id: 100 + index, name: `上游 ${index}`, slug: `upstream-${index}` },
    protocol: 'anthropic',
    endpointType: 'anthropic',
    includeEndpointType,
  });
}

function simulatedRow(requestId) {
  const items = listAccessLogs({ now: Date.now(), pageSize: 100 }).items;
  return items.find((item) => item.detail?.request_id === requestId);
}

/** 模拟 AI 网关 499：进入网关 → 里程碑 → close（响应未写完）。 */
function simulateAiAbort({
  milestones = () => {},
  lifecycle = true,
  context = null,
  findRow = null,
} = {}) {
  const res = fakeResponse();
  trackAccess(fakeRequest(), res);
  const tracker = createAbortTracker({
    onCandidate: (candidate) => recordGatewayCandidate(res, candidate, setAccessContext),
  });
  if (lifecycle) setAccessLifecycle(res, tracker);
  tracker.enter();
  requestSeq += 1;
  const requestId = `abort-req-${requestSeq}`;
  const extra = context || {};
  setAccessContext(res, {
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 1,
    targetName: 'AI 演示',
    slug: 'demo',
    variant: '/v1/messages',
    ...extra,
    detail: { request_id: requestId, ...(extra.detail || {}) },
  });
  milestones(tracker, res);
  res.emit('close');
  flushAccessLogs();
  const row = findRow ? findRow() : simulatedRow(requestId);
  assert.ok(row, '499 行应落库');
  return row;
}

test('AC-01 阶段：未触达上游（pre_upstream）与缺省计数', () => {
  resetLogs();
  const row = simulateAiAbort();
  assert.equal(row.status, 499);
  assert.equal(row.detail.abort_stage, ABORT_STAGES.preUpstream);
  assert.equal(row.detail.abort_upstream_status, 0);
  assert.equal(row.detail.abort_candidate_index, 0);
  assert.equal(row.detail.abort_upstream_attempts, 0);
  assert.equal(row.bytes, 0);
  assert.ok(row.detail.request_id, 'request_id 必须存在');
});

test('AC-01 阶段：等待上游响应头（awaiting_upstream_headers）', () => {
  resetLogs();
  const row = simulateAiAbort({
    milestones: (tracker) => {
      pickCandidate(tracker, 1);
      tracker.upstreamRequestSent();
    },
  });
  assert.equal(row.detail.abort_stage, ABORT_STAGES.awaitingUpstreamHeaders);
  assert.equal(row.detail.abort_upstream_status, 0);
  assert.equal(row.detail.abort_candidate_index, 1);
  assert.equal(row.detail.abort_upstream_attempts, 1);
  assert.equal(row.model, 'mapped-model-1');
  assert.equal(row.detail.resource_id, 101);
  assert.equal(row.detail.resource_slug, 'upstream-1');
  assert.equal(row.detail.upstream_resource, '上游 1');
  assert.equal(row.detail.endpoint_type, undefined, 'messages 入口不写端点类型');
});

test('AC-01 阶段：故障转移中（第一个 500，第二个仍在等待）', () => {
  resetLogs();
  const row = simulateAiAbort({
    milestones: (tracker) => {
      pickCandidate(tracker, 1);
      tracker.upstreamRequestSent();
      tracker.upstreamHeadersReceived(500);
      pickCandidate(tracker, 2);
      tracker.upstreamRequestSent();
    },
  });
  assert.equal(row.detail.abort_stage, ABORT_STAGES.awaitingUpstreamHeaders);
  assert.equal(row.detail.abort_upstream_status, 500, '新尝试不清零上一次上游状态');
  assert.equal(row.detail.abort_candidate_index, 2);
  assert.equal(row.detail.abort_upstream_attempts, 2);
  assert.equal(row.model, 'mapped-model-2');
  assert.equal(row.detail.resource_id, 102);
});

test('AC-01 阶段：上游已响应但未写客户端（upstream_responded）', () => {
  resetLogs();
  const row = simulateAiAbort({
    milestones: (tracker) => {
      pickCandidate(tracker, 1);
      tracker.upstreamRequestSent();
      tracker.upstreamHeadersReceived(200);
    },
  });
  assert.equal(row.detail.abort_stage, ABORT_STAGES.upstreamResponded);
  assert.equal(row.detail.abort_upstream_status, 200);
  assert.equal(row.detail.abort_upstream_attempts, 1);
  assert.equal(row.detail.abort_candidate_index, 1);
  assert.equal(row.bytes, 0);
});

test('AC-01 阶段：流式传输中断开（streaming，已有首帧）', () => {
  resetLogs();
  const row = simulateAiAbort({
    context: { isStream: true },
    milestones: (tracker, res) => {
      pickCandidate(tracker, 1);
      tracker.upstreamRequestSent();
      tracker.upstreamHeadersReceived(200);
      tracker.upstreamFirstData(15);
      res.headersSent = true;
      res.socket.bytesWritten += 64;
    },
  });
  assert.equal(row.detail.abort_stage, ABORT_STAGES.streaming);
  assert.equal(row.isStream, true);
  assert.ok(row.bytes > 0);
  assert.equal(row.firstByteMs, 15);
});

test('AC-01 阶段：仅客户端 SSE 头已发出、上游首数据未到仍是 streaming', () => {
  resetLogs();
  const row = simulateAiAbort({
    context: { isStream: true },
    milestones: (tracker, res) => {
      pickCandidate(tracker, 1);
      tracker.upstreamRequestSent();
      tracker.upstreamHeadersReceived(200);
      res.headersSent = true;
      res.socket.bytesWritten += 32;
    },
  });
  assert.equal(row.detail.abort_stage, ABORT_STAGES.streaming, '不得误判为 upstream_responded');
  assert.equal(row.detail.abort_upstream_status, 200);
  assert.equal(row.firstByteMs, 0, '上游首数据未观测到');
});

test('AC-01 阶段：非流式写响应中断开（writing_response）', () => {
  resetLogs();
  const row = simulateAiAbort({
    milestones: (tracker, res) => {
      pickCandidate(tracker, 1);
      tracker.upstreamRequestSent();
      tracker.upstreamHeadersReceived(200);
      tracker.upstreamFirstData(20);
      res.headersSent = true;
      res.socket.bytesWritten += 100;
    },
  });
  assert.equal(row.detail.abort_stage, ABORT_STAGES.writingResponse);
  assert.equal(row.isStream, false);
  assert.ok(row.bytes > 0);
  assert.ok(row.firstByteMs > 0);
});

test('AC-01 补充：客户端已开始写响应后阶段不回退（后续重试不改阶段）', () => {
  resetLogs();
  const row = simulateAiAbort({
    context: { isStream: true },
    milestones: (tracker, res) => {
      pickCandidate(tracker, 1);
      tracker.upstreamRequestSent();
      tracker.upstreamHeadersReceived(200);
      tracker.upstreamFirstData(12);
      res.headersSent = true;
      res.socket.bytesWritten += 48;
      // 客户端已开始写之后即使再出现上游尝试里程碑，断开时仍取客户端阶段。
      pickCandidate(tracker, 2);
      tracker.upstreamRequestSent();
    },
  });
  assert.equal(
    row.detail.abort_stage,
    ABORT_STAGES.streaming,
    '阶段不得回退到 awaiting_upstream_headers',
  );
  assert.equal(row.detail.abort_candidate_index, 2);
  assert.equal(row.detail.abort_upstream_attempts, 2);
  assert.ok(row.bytes > 0);
});

test('P1-1 回归：upstreamFirstData >999ms 时快照保留真实毫秒，abort_* 仍为 0–999', () => {
  const tracker = createAbortTracker();
  tracker.enter();
  pickCandidate(tracker, 1);
  tracker.upstreamRequestSent();
  tracker.upstreamHeadersReceived(200);
  tracker.upstreamFirstData(2500);
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.firstByteMs, 2500, 'first_byte_ms 不得复用 abort_* 的 999 上限');
  assert.equal(snapshot.upstreamStatus, 200);
  assert.equal(snapshot.candidateIndex, 1);
  // 三个 abort_* 计数仍按 0–999 归一化（极端重复尝试也不越界）。
  for (let index = 0; index < 1000; index += 1) tracker.upstreamRequestSent();
  const saturated = tracker.snapshot();
  assert.equal(saturated.attempts, 999);
  assert.equal(saturated.firstByteMs, 2500);
});

test('P1-1 回归：499 行 first_byte_ms 保留上游首帧真实耗时（>999ms）', () => {
  resetLogs();
  const row = simulateAiAbort({
    context: { isStream: true },
    milestones: (tracker, res) => {
      pickCandidate(tracker, 1);
      tracker.upstreamRequestSent();
      tracker.upstreamHeadersReceived(200);
      tracker.upstreamFirstData(1500);
      res.headersSent = true;
      res.socket.bytesWritten += 64;
    },
  });
  assert.equal(row.status, 499);
  assert.ok(row.firstByteMs > 999, `first_byte_ms=${row.firstByteMs} 应保留真实毫秒`);
  assert.equal(row.firstByteMs, 1500);
  assert.equal(row.detail.abort_stage, ABORT_STAGES.streaming);
});

test('P1-1 回归：finalizeLogContext 不截断快照首字节，并与已有列值取最大', () => {
  const lifecycle = {
    snapshot: () => ({
      stage: ABORT_STAGES.streaming,
      upstreamStatus: 200,
      candidateIndex: 1,
      attempts: 1,
      firstByteMs: 2500,
    }),
  };
  const fromSnapshot = finalizeLogContext(
    { kind: 'ai' },
    { status: 499, lifecycle, clientStarted: true },
  );
  assert.equal(fromSnapshot.firstByteMs, 2500);
  assert.equal(fromSnapshot.detail.abort_stage, ABORT_STAGES.streaming);

  const merged = finalizeLogContext(
    { kind: 'ai', firstByteMs: 1800 },
    { status: 499, lifecycle, clientStarted: true },
  );
  assert.equal(merged.firstByteMs, 2500, '既有列值与快照取最大值');
});

test('AC-01 阶段：无生命周期上下文时按 unknown 兜底且不抛异常', () => {
  resetLogs();
  const row = simulateAiAbort({ lifecycle: false });
  assert.equal(row.status, 499);
  assert.equal(row.detail.abort_stage, ABORT_STAGES.unknown);
  assert.equal(row.detail.abort_upstream_status, 0);
  assert.equal(row.detail.abort_candidate_index, 0);
  assert.equal(row.detail.abort_upstream_attempts, 0);
});

test('AC-02 字段：0–999 整数、非负通用字段与 is_stream 请求体口径', () => {
  resetLogs();
  const row = simulateAiAbort({
    context: { isStream: true },
    milestones: (tracker) => {
      pickCandidate(tracker, 1, { includeEndpointType: true });
      tracker.upstreamRequestSent();
      tracker.upstreamHeadersReceived(200);
    },
  });
  for (const key of ['abort_upstream_status', 'abort_candidate_index', 'abort_upstream_attempts']) {
    const value = row.detail[key];
    assert.ok(Number.isInteger(value) && value >= 0 && value <= 999, `${key}=${value}`);
  }
  assert.ok(row.bytes >= 0 && row.durationMs >= 0);
  assert.equal(row.isStream, true);
  assert.equal(row.detail.endpoint_type, 'anthropic');

  // 请求体解析后按客户端 stream 写 is_stream；非对话入口不传布尔值时不写。
  const captured = [];
  const capture = (_res, context) => captured.push(context);
  recordGatewayRequestBody({}, { model: 'client-model', stream: true }, capture, { stream: true });
  recordGatewayRequestBody({}, { model: 'client-model' }, capture);
  assert.equal(captured[0].isStream, true);
  assert.equal(Object.hasOwn(captured[1], 'isStream'), false);
});

test('AC-02/AC-03 正常完成与非 499 行不写 abort_*，finish 后 close 不重复', () => {
  resetLogs();
  const res = fakeResponse();
  trackAccess(fakeRequest(), res);
  const tracker = createAbortTracker();
  setAccessLifecycle(res, tracker);
  tracker.enter();
  requestSeq += 1;
  const requestId = `abort-req-${requestSeq}`;
  setAccessContext(res, {
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 1,
    targetName: 'AI 演示',
    slug: 'demo',
    detail: { request_id: requestId },
  });
  pickCandidate(tracker, 1);
  tracker.upstreamRequestSent();
  tracker.upstreamHeadersReceived(200);
  res.statusCode = 200;
  res.writableFinished = true;
  res.socket.bytesWritten = 500;
  res.emit('finish');
  res.emit('close');

  const items = listAccessLogs({ now: Date.now() }).items;
  assert.equal(items.length, 1, 'finish 后 close 不得重复落库');
  assert.equal(items[0].status, 200);
  for (const key of Object.keys(items[0].detail)) {
    assert.ok(!key.startsWith('abort_'), `正常完成不应出现 ${key}`);
  }

  // 非 AI 的 499 同样不写 abort_*（即使注册过生命周期对象）。
  resetLogs();
  const other = fakeResponse();
  trackAccess(fakeRequest({ url: '/sub/demo' }), other);
  setAccessLifecycle(other, createAbortTracker());
  setAccessContext(other, {
    kind: 'subscription',
    targetType: 'aggregate',
    targetId: 2,
    targetName: '演示订阅',
    slug: 'demo',
    detail: { model: 'demo-model' },
  });
  other.emit('close');
  const otherRow = listAccessLogs({ now: Date.now() }).items[0];
  assert.equal(otherRow.status, 499);
  assert.equal(otherRow.detail.abort_stage, undefined);
});

test('AC-03 上游错误保持既有状态与 error 三件套，不变成 499', () => {
  resetLogs();
  const res = fakeResponse();
  trackAccess(fakeRequest(), res);
  setAccessLifecycle(res, createAbortTracker());
  requestSeq += 1;
  const requestId = `abort-req-${requestSeq}`;
  setAccessContext(res, {
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 1,
    targetName: 'AI 演示',
    slug: 'demo',
    detail: {
      request_id: requestId,
      error: { type: 'upstream_error', code: 429, status_code: 429 },
    },
  });
  res.statusCode = 429;
  res.writableFinished = true;
  res.emit('finish');

  const row = simulatedRow(requestId);
  assert.equal(row.status, 429);
  assert.deepEqual(row.detail.error, {
    type: 'upstream_error',
    code: 429,
    status_code: 429,
  });
  assert.equal(row.detail.abort_stage, undefined);
});

test('AC-02 历史 499 行（无生命周期）不补 abort_*', () => {
  resetLogs();
  recordAccessLog({
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 1,
    targetName: 'AI 演示',
    slug: 'demo',
    method: 'POST',
    path: '/cc/demo/v1/messages',
    status: 499,
    bytes: 0,
    durationMs: 30580,
    detail: { request_id: 'legacy-request' },
  });
  const row = listAccessLogs({ now: Date.now() }).items[0];
  assert.equal(row.detail.abort_stage, undefined);
  assert.equal(row.detail.abort_upstream_status, undefined);
});

/** 请求体 canary：走真实入口函数，只有 client_model/is_stream 允许进上下文。 */
function canaryRequestBody(canaries) {
  return {
    model: 'client-model',
    stream: true,
    system: [{ type: 'text', text: canaries.body }],
    messages: [
      { role: 'user', content: canaries.body },
      { role: 'user', content: [{ type: 'tool_result', content: canaries.tool }] },
    ],
    tools: [{ name: 'probe', description: canaries.tool, input_schema: { type: 'object' } }],
  };
}

/** 候选资源对象上故意携带敏感字段，候选上下文只能取既有的模型/资源键。 */
function canaryResource(canaries) {
  return {
    id: 101,
    name: '上游 1',
    slug: 'upstream-1',
    baseUrl: canaries.url,
    apiKey: canaries.key,
    prompt: canaries.prompt,
  };
}

/** 构造一次带 canary 的 499：请求头/query/请求体/候选资源对象上故意携带敏感值。 */
function simulateCanaryAbort(canaries) {
  resetLogs();
  const res = fakeResponse();
  const req = fakeRequest({
    url: `/cc/demo/v1/messages?token=${canaries.query}`,
    headers: {
      authorization: `Bearer ${canaries.auth}`,
      cookie: `sid=${canaries.cookie}`,
      'x-api-key': canaries.key,
      'x-forwarded-for': canaries.ip,
    },
  });
  trackAccess(req, res);
  const tracker = createAbortTracker({
    onCandidate: (candidate) => recordGatewayCandidate(res, candidate, setAccessContext),
  });
  setAccessLifecycle(res, tracker);
  tracker.enter();
  requestSeq += 1;
  const requestId = `abort-req-${requestSeq}`;
  recordGatewayRequestBody(res, canaryRequestBody(canaries), setAccessContext, { stream: true });
  setAccessContext(res, {
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 1,
    targetName: 'AI 演示',
    slug: 'demo',
    detail: { request_id: requestId, client_model: 'client-model' },
  });
  markCandidateSelected(tracker, {
    candidateIndex: 1,
    model: 'mapped-model-1',
    resource: canaryResource(canaries),
    protocol: 'anthropic',
    endpointType: 'anthropic',
    includeEndpointType: false,
  });
  tracker.upstreamRequestSent();
  tracker.upstreamHeadersReceived(200);
  res.emit('close');
  return simulatedRow(requestId);
}

test('AC-04 脱敏：canary 不出现在 detail，新增键只有枚举与整数', () => {
  const canaries = {
    prompt: 'CANARY_PROMPT_9f3a',
    body: 'CANARY_BODY_1c7e',
    tool: 'CANARY_TOOL_5b2d',
    auth: 'CANARY_AUTH_5c1f',
    cookie: 'CANARY_COOKIE_77bd',
    query: 'CANARY_QUERY_2e8d',
    url: 'https://canary-upstream.example/v1/messages',
    key: 'CANARY_APIKEY_4a7c',
    ip: '203.0.113.77',
  };
  const row = simulateCanaryAbort(canaries);
  const detailJson = JSON.stringify(row.detail);
  for (const [name, value] of Object.entries(canaries)) {
    assert.ok(!detailJson.includes(value), `detail 不得包含 ${name}`);
  }
  for (const key of ['upstream_url', 'base_url', 'host', 'api_key', 'prompt', 'messages']) {
    assert.equal(row.detail[key], undefined, `detail 不得包含 ${key}`);
  }
  // 请求体 canary 经由真实入口函数注入后，只保留既有标量与 stream 意图。
  assert.equal(row.detail.client_model, 'client-model');
  assert.equal(row.isStream, true);
  assert.equal(row.path, '/cc/demo/v1/messages', 'path 不得带 query');
  const abortKeys = Object.keys(row.detail).filter((key) => key.startsWith('abort_'));
  assert.deepEqual(abortKeys.sort(), [
    'abort_candidate_index',
    'abort_stage',
    'abort_upstream_attempts',
    'abort_upstream_status',
  ]);
});

test('AC-05 新增键预算：4 键最坏组合 ≤512 字节且为整数/已知枚举', () => {
  const abortPayload = {
    abort_stage: ABORT_STAGES.awaitingUpstreamHeaders,
    abort_upstream_status: 999,
    abort_candidate_index: 999,
    abort_upstream_attempts: 999,
  };
  assert.ok(Buffer.byteLength(JSON.stringify(abortPayload)) <= 512);
  assert.equal(Object.keys(abortPayload).length, 4);
  for (const value of Object.values(ABORT_STAGES)) assert.ok(value.length <= 32);
  for (const value of Object.values(abortPayload).slice(1)) {
    assert.ok(Number.isInteger(value));
  }
});

test('AC-05 100 帧不增长：首字节只记第一次，detail 不随帧数变化', () => {
  resetLogs();
  const res = fakeResponse();
  trackAccess(fakeRequest(), res);
  const tracker = createAbortTracker();
  setAccessLifecycle(res, tracker);
  tracker.enter();
  requestSeq += 1;
  const requestId = `abort-req-${requestSeq}`;
  setAccessContext(res, {
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 1,
    targetName: 'AI 演示',
    slug: 'demo',
    isStream: true,
    detail: { request_id: requestId },
  });
  pickCandidate(tracker, 1);
  tracker.upstreamRequestSent();
  tracker.upstreamHeadersReceived(200);
  const metrics = createUsageMetrics({ isStream: true });
  metrics.startedAt = Date.now() - 25;
  runWithAbortTracker(tracker, () => metrics.markFirstByte());
  const first = tracker.snapshot();
  runWithAbortTracker(tracker, () => {
    for (let index = 0; index < 100; index += 1) {
      metrics.markFirstByte();
      tracker.upstreamFirstData(999);
    }
  });
  const after = tracker.snapshot();
  assert.equal(after.firstByteMs, first.firstByteMs);
  assert.ok(first.firstByteMs >= 25, `firstByteMs=${first.firstByteMs}`);

  res.headersSent = true;
  res.socket.bytesWritten += 64;
  res.emit('close');
  const row = simulatedRow(requestId);
  assert.equal(row.detail.abort_stage, ABORT_STAGES.streaming);
  assert.ok(JSON.stringify(row.detail).length < 1024);
  const abortKeys = Object.keys(row.detail).filter((key) => key.startsWith('abort_'));
  assert.equal(abortKeys.length, 4);
  for (const key of abortKeys) {
    const value = row.detail[key];
    assert.ok(typeof value === 'string' || Number.isInteger(value), `${key} 类型`);
    assert.ok(!Array.isArray(value) && (value === null || typeof value !== 'object'));
  }
});

test('AC-05 超大 detail 仍走既有 safeDetail 降级且为合法 JSON', () => {
  resetLogs();
  const huge = 'x'.repeat(9000);
  const row = simulateAiAbort({
    // 降级后 detail 会被替换为固定摘要对象，无法再按 request_id 定位。
    findRow: () => listAccessLogs({ now: Date.now() }).items[0],
    context: { detail: { blob: huge } },
    milestones: (tracker) => {
      pickCandidate(tracker, 1);
      tracker.upstreamRequestSent();
    },
  });
  assert.equal(typeof row.detail, 'object');
  assert.equal(row.detail.truncated, true);
  assert.equal(row.detail.v, 1);
});

test('AC-01 补充：同候选多 key/thinking 重试时 attempts 可大于 candidate_index', () => {
  const tracker = createAbortTracker();
  tracker.enter();
  pickCandidate(tracker, 1);
  tracker.upstreamRequestSent();
  tracker.upstreamHeadersReceived(401);
  tracker.upstreamRequestSent();
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.attempts, 2);
  assert.equal(snapshot.candidateIndex, 1);
  assert.equal(snapshot.upstreamStatus, 401);
  assert.equal(snapshot.stage, ABORT_STAGES.awaitingUpstreamHeaders);
});

/* ---------------------- 生命周期接线：fetch / failover / 入口 ---------------------- */

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mockResponse() {
  return {
    headersSent: false,
    writableEnded: false,
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers || {};
    },
    end(body) {
      this.body = body || '';
      this.writableEnded = true;
    },
  };
}

let resourceSeq = 0;

function addAiResource({ modelType, protocol = 'anthropic', endpoints } = {}) {
  resourceSeq += 1;
  return insertResource({
    slug: `abort-ai-${resourceSeq}`,
    name: `Abort AI ${resourceSeq}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    aiKeyCipher: encryptSecret(`abort-upstream-key-${resourceSeq}`),
    ai: {
      protocol,
      ...(endpoints ? { endpoints } : {}),
      ...(modelType ? { modelType } : {}),
      baseUrl: 'https://1.1.1.1',
      model: `abort-model-${resourceSeq}`,
      models: [
        {
          model: `abort-model-${resourceSeq}`,
          mappings: [`abort-model-${resourceSeq}`, 'client-model'],
          type: modelType || 'chat',
        },
      ],
      auth: protocol === 'openai' ? 'bearer' : 'x-api-key',
      allowPrivate: false,
    },
  });
}

let aggregateSeq = 0;

function aiAggregate(modelIds, config = {}) {
  aggregateSeq += 1;
  return {
    id: 950000 + aggregateSeq,
    name: 'Abort 聚合',
    slug: `abort-agg-${aggregateSeq}`,
    kind: 'ai',
    enabled: true,
    config: { modelIds, strategy: 'first', failover: true, ...config },
  };
}

async function waitFor(predicate, timeoutMs = 2000) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('里程碑接线：failover 中 attempts/candidate/status 与断开快照', async () => {
  const first = addAiResource();
  const second = addAiResource();
  const aggregate = aiAggregate([first.id, second.id], { failover: true });
  const calls = [];
  globalThis.fetch = (url, init) => {
    calls.push(1);
    if (calls.length === 1) {
      return Promise.resolve(jsonResponse({ error: { message: 'boom' } }, 500));
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new Error('client disconnected'));
      if (init?.signal?.aborted) onAbort();
      else init.signal?.addEventListener('abort', onAbort, { once: true });
    });
  };
  const tracker = createAbortTracker();
  const controller = new AbortController();
  const run = runWithAbortTracker(tracker, () =>
    requestWithFailover(aggregate, {
      body: { model: 'client-model', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
      stream: false,
      signal: controller.signal,
    }),
  );
  try {
    await waitFor(() => calls.length >= 2);
    const snapshot = tracker.snapshot();
    assert.equal(snapshot.stage, ABORT_STAGES.awaitingUpstreamHeaders);
    assert.equal(snapshot.attempts, 2);
    assert.equal(snapshot.candidateIndex, 2);
    assert.equal(snapshot.upstreamStatus, 500, '上一次尝试的 500 保留');
    assert.equal(snapshot.firstByteMs, 0);
  } finally {
    controller.abort();
    await assert.rejects(run);
  }
});

test('里程碑接线：count_tokens 候选上下文与上游状态', async () => {
  const resource = addAiResource();
  const aggregate = aiAggregate([resource.id], { failover: false });
  globalThis.fetch = async () => jsonResponse({ input_tokens: 42 });
  const candidates = [];
  const tracker = createAbortTracker({ onCandidate: (candidate) => candidates.push(candidate) });
  const res = mockResponse();
  await runWithAbortTracker(tracker, () =>
    handleCountTokensRequest({
      res,
      aggregate,
      body: { model: 'client-model', messages: [{ role: 'user', content: 'hi' }] },
      clientHeaders: {},
      onUpstream: () => {},
      onUsage: () => {},
    }),
  );
  assert.equal(res.statusCode, 200);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].model, 'client-model');
  assert.equal(candidates[0].endpointType, 'anthropic');
  assert.equal(candidates[0].includeEndpointType, false);
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.attempts, 1);
  assert.equal(snapshot.candidateIndex, 1);
  assert.equal(snapshot.upstreamStatus, 200);
  assert.equal(snapshot.stage, ABORT_STAGES.upstreamResponded);
  assert.ok(snapshot.firstByteMs >= 0);
});

test('里程碑接线：非对话入口（embeddings）候选与状态', async () => {
  const resource = addAiResource({
    protocol: 'openai',
    modelType: 'embedding',
    endpoints: [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
  });
  const aggregate = aiAggregate([resource.id], { failover: false, scene: 'embedding' });
  globalThis.fetch = async () => jsonResponse({ data: [], usage: { prompt_tokens: 2 } });
  const candidates = [];
  const tracker = createAbortTracker({ onCandidate: (candidate) => candidates.push(candidate) });
  await runWithAbortTracker(tracker, () =>
    requestNonChatWithFailover(aggregate, {
      model: '',
      modelTypes: ['embedding'],
      endpointType: 'embeddings',
      entryLabel: '向量',
      body: { input: 'hello' },
      contentType: 'application/json',
    }),
  );
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].model, resource.ai.model);
  assert.equal(candidates[0].protocol, 'openai');
  assert.equal(candidates[0].endpointType, 'embeddings');
  assert.equal(candidates[0].includeEndpointType, true);
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.attempts, 1);
  assert.equal(snapshot.candidateIndex, 1);
  assert.equal(snapshot.upstreamStatus, 200);
  assert.equal(snapshot.stage, ABORT_STAGES.upstreamResponded);
});

test('tracker 空上下文 no-op：不在网关请求内的 fetch 不影响任何访问日志', async () => {
  const snapshot = createAbortTracker().snapshot();
  assert.equal(snapshot.stage, ABORT_STAGES.unknown);
  markCandidateSelected(null, { candidateIndex: 1, model: 'x' });
  assert.equal(await runWithAbortTracker(createAbortTracker(), async () => 7), 7);
});
