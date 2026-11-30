import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

/*
 * AI-2-2 访问日志新增键的纯单测：
 * - 名称清洗（控制字符、首尾空白、60 码点截断）；
 * - finalizeLogContext 只增不改：非 499 加 candidate_index/upstream_attempts，
 *   499 的 abort_* 四键逐字节不变且只允许 upstream_key_*；
 * - 生产抽样夹具（成功 / 502 / 499）与合成行同一套断言。
 *
 * 不启动服务、不访问网络；临时 DATA_DIR 只为导入 db 模块。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-t22-detail-'));
process.env.DATA_DIR = dataDir;

const { cleanUpstreamKeyName, finalizeLogContext } =
  await import('../src/infra/access-log-detail.js');
const { keyLogIdentity } = await import('../src/modules/ai-gateway/internal/upstream-key-utils.js');
const { recordGatewayCandidate, recordGatewayUpstreamKey } =
  await import('../src/modules/ai-gateway/public/usage-context.js');
const { createAbortTracker, markCandidateSelected } =
  await import('../src/modules/ai-gateway/abort-tracker.js');
const { db } = await import('../src/db.js');

const FIXTURE_PATH = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  'fixtures',
  'ai-access-log-samples.json',
);

after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function lifecycleOf({
  stage = 'upstream_responded',
  upstreamStatus = 200,
  candidateIndex = 2,
  attempts = 3,
  firstByteMs = 0,
} = {}) {
  return { snapshot: () => ({ stage, upstreamStatus, candidateIndex, attempts, firstByteMs }) };
}

function contextOf(row) {
  return {
    kind: 'ai',
    isStream: Boolean(row.isStream),
    firstByteMs: Number(row.firstByteMs) || 0,
    detail: structuredClone(row.detail),
  };
}

function injectUpstreamKey(context, key) {
  const setAccessContext = (_res, patch) => {
    context.detail = { ...context.detail, ...(patch.detail || {}) };
  };
  recordGatewayUpstreamKey({}, key, setAccessContext);
}

function assertOnlyAdded(output, baselineDetail, allowedNewKeys, expectedNewValues) {
  const oldKeys = Object.keys(baselineDetail);
  for (const key of oldKeys) {
    assert.ok(Object.hasOwn(output.detail, key), `旧键 ${key} 不得丢失`);
    assert.equal(
      JSON.stringify(output.detail[key]),
      JSON.stringify(baselineDetail[key]),
      `旧键 ${key} 的值必须逐字节不变`,
    );
  }
  const oldOrder = Object.keys(output.detail).filter((key) => oldKeys.includes(key));
  assert.deepEqual(oldOrder, oldKeys, '旧键相对顺序不得改变');
  const newKeys = Object.keys(output.detail).filter((key) => !oldKeys.includes(key));
  assert.deepEqual([...newKeys].sort(), [...allowedNewKeys].sort());
  for (const [key, value] of Object.entries(expectedNewValues)) {
    assert.equal(output.detail[key], value, `${key} 应等于注入值`);
  }
  return newKeys;
}

function syntheticCommonDetail() {
  return {
    request_id: 'req-fixture-synthetic',
    request_type: 'chat',
    client_model: 'fixture-client-model',
    upstream_resource: 'fixture-upstream',
    resource_id: 3,
    resource_slug: 'fixture-upstream-slug',
    protocol: 'openai',
    target_type: 'chat',
    mode: 'primary_backup',
    priority: 10,
    weight: 20,
    endpoint_type: 'openai',
    cache: { read_tokens: 1, creation_tokens: 2 },
    no_usage_from_upstream: false,
    upstream_request_id: 'upstream-fixture-1',
  };
}

function syntheticRows() {
  const common = syntheticCommonDetail();
  return [
    {
      label: 'synthetic-200',
      kind: 'ai',
      status: 200,
      method: 'POST',
      variant: '/v1/messages',
      path: '/cc/fixture-ai/v1/messages',
      isStream: false,
      firstByteMs: 120,
      detail: { ...common },
    },
    {
      label: 'synthetic-502',
      kind: 'ai',
      status: 502,
      method: 'POST',
      variant: '/v1/messages',
      path: '/cc/fixture-ai/v1/messages',
      isStream: false,
      firstByteMs: 0,
      detail: { ...common, request_id: 'req-fixture-synthetic-502' },
    },
    {
      label: 'synthetic-499',
      kind: 'ai',
      status: 499,
      method: 'POST',
      variant: '/v1/messages',
      path: '/cc/fixture-ai/v1/messages',
      isStream: true,
      firstByteMs: 0,
      detail: {
        ...common,
        request_id: 'req-fixture-synthetic-499',
        abort_stage: 'awaiting_upstream_headers',
        abort_upstream_status: 0,
        abort_candidate_index: 2,
        abort_upstream_attempts: 3,
      },
    },
  ];
}

test('名称清洗：删 Cc 控制字符、去首尾空白、按码点截 60、空值返回空串', () => {
  assert.equal(cleanUpstreamKeyName('  主密钥  '), '主密钥');
  assert.equal(cleanUpstreamKeyName('主\n密\t钥'), '主密钥');
  assert.equal(cleanUpstreamKeyName('主\u0085密\u009f钥'), '主密钥');
  assert.equal(cleanUpstreamKeyName('\u0000\u001f\u007f'), '');
  assert.equal(cleanUpstreamKeyName(null), '');
  assert.equal(cleanUpstreamKeyName(undefined), '');
  const emoji = '😀'.repeat(61);
  const cleaned = cleanUpstreamKeyName(emoji);
  assert.equal(Array.from(cleaned).length, 60, '必须按码点而不是 UTF-16 code unit 截断');
  assert.equal(cleaned, '😀'.repeat(60));
  const mixed = `${'a'.repeat(30)}${'😀'.repeat(30)}!`;
  assert.equal(Array.from(cleanUpstreamKeyName(mixed)).length, 60);
});

test('keyLogIdentity：只返回 id/name，auth=none 归一为数字 0 且不带名称', () => {
  assert.deepEqual(
    keyLogIdentity({ id: 12, name: '主密钥', key: 'sk-secret', mask: 'sk-ab…wxyz' }),
    {
      id: 12,
      name: '主密钥',
    },
  );
  assert.deepEqual(keyLogIdentity({ id: 'none', key: '' }), { id: 0, name: '' });
  assert.equal(keyLogIdentity({ id: 'abc', name: 'x' }), null);
  assert.equal(keyLogIdentity({ id: -1, name: 'x' }), null);
  assert.equal(keyLogIdentity(null), null);
});

test('recordGatewayUpstreamKey：只写清洗后的 id/name；id=0 不写名称；非法 id 不写', () => {
  const writes = [];
  const setAccessContext = (_res, patch) => writes.push(patch);
  recordGatewayUpstreamKey({}, { id: 12, name: '主\n密\t钥' }, setAccessContext);
  recordGatewayUpstreamKey({}, { id: 12, name: 'x'.repeat(61) }, setAccessContext);
  recordGatewayUpstreamKey({}, { id: 0, name: '不该写' }, setAccessContext);
  recordGatewayUpstreamKey({}, { id: 'none', name: '不该写' }, setAccessContext);
  recordGatewayUpstreamKey({}, { id: -1, name: 'x' }, setAccessContext);

  assert.equal(writes[0].detail.upstream_key_id, 12);
  assert.equal(writes[0].detail.upstream_key_name, '主密钥');
  assert.equal(writes[1].detail.upstream_key_name.length, 60);
  assert.equal(writes[2].detail.upstream_key_id, 0);
  assert.equal(writes[2].detail.upstream_key_name, undefined);
  assert.equal(
    Object.hasOwn(JSON.parse(JSON.stringify(writes[2].detail)), 'upstream_key_name'),
    false,
  );
  assert.equal(writes[3].detail.upstream_key_id, 0);
  assert.equal(writes.length, 4, '非法 id 不应写上下文');
});

test('tracker.upstreamKeySelected：回调只收 {id,name}，回调抛错不向外传播', () => {
  const seen = [];
  const tracker = createAbortTracker({
    onUpstreamKey: (key) => {
      seen.push(key);
      throw new Error('observer boom');
    },
  });
  assert.doesNotThrow(() => tracker.upstreamKeySelected({ id: 7, name: '备密钥' }));
  assert.deepEqual(seen, [{ id: 7, name: '备密钥' }]);
  assert.deepEqual(Object.keys(seen[0]).sort(), ['id', 'name']);
});

test('finalizeLogContext：非 AI、无生命周期、未触达上游都不加新键', () => {
  const base = { kind: 'subscription', detail: { request_id: 'req-1' } };
  assert.equal(finalizeLogContext(base, { status: 200, lifecycle: lifecycleOf() }), base);

  const noLifecycle = { kind: 'ai', detail: { request_id: 'req-2' } };
  assert.equal(finalizeLogContext(noLifecycle, { status: 200 }), noLifecycle);

  const zeroAttempts = { kind: 'ai', detail: { request_id: 'req-3' } };
  const lifecycleZero = {
    snapshot: () => ({ stage: 'pre_upstream', attempts: 0, candidateIndex: 2 }),
  };
  assert.equal(
    finalizeLogContext(zeroAttempts, { status: 200, lifecycle: lifecycleZero }),
    zeroAttempts,
  );
});

test('finalizeLogContext：非 499 触达上游后加 candidate_index/upstream_attempts，旧键逐字节不变', () => {
  const context = {
    kind: 'ai',
    isStream: true,
    firstByteMs: 240,
    detail: {
      request_id: 'req-4',
      model: 'fixture-model',
      upstream_key_id: 12,
      upstream_key_name: '主密钥',
    },
  };
  const before = structuredClone(context);
  const output = finalizeLogContext(context, {
    status: 200,
    lifecycle: lifecycleOf({ candidateIndex: 2, attempts: 3 }),
  });
  assert.deepEqual(context, before, '输入 detail 不得被原地修改');
  assert.equal(output.detail.candidate_index, 2);
  assert.equal(output.detail.upstream_attempts, 3);
  assert.equal(output.detail.upstream_key_id, 12);
  assert.equal(output.detail.upstream_key_name, '主密钥');
  assert.equal(output.detail.request_id, 'req-4');
  assert.equal(output.firstByteMs, 240);
  assert.equal(
    finalizeLogContext(context, { status: 200, lifecycle: lifecycleOf({ attempts: 1000 }) }).detail
      .upstream_attempts,
    999,
  );
});

test('候选归属边界：候选被选定但未真正发出请求，model 取选定候选，candidate_index/密钥取最后实际发出', () => {
  const context = { kind: 'ai', detail: { request_id: 'req-candidate-boundary' } };
  const setAccessContext = (_res, patch) => {
    const { detail, ...rest } = patch;
    Object.assign(context, rest);
    context.detail = { ...context.detail, ...(detail || {}) };
  };
  const tracker = createAbortTracker({
    onCandidate: (candidate) => recordGatewayCandidate({}, candidate, setAccessContext),
    onUpstreamKey: (key) => recordGatewayUpstreamKey({}, key, setAccessContext),
  });
  tracker.enter();
  markCandidateSelected(tracker, {
    candidateIndex: 1,
    model: 'mapped-model-1',
    resource: { id: 101, name: '上游 1', slug: 'upstream-1' },
    protocol: 'anthropic',
    endpointType: 'anthropic',
  });
  tracker.upstreamKeySelected({ id: 11, name: '候选1密钥' });
  tracker.upstreamRequestSent();
  tracker.upstreamHeadersReceived(500);
  // 候选 2 被选定（model/资源归属已写），但在真正发出请求前失败。
  markCandidateSelected(tracker, {
    candidateIndex: 2,
    model: 'mapped-model-2',
    resource: { id: 102, name: '上游 2', slug: 'upstream-2' },
    protocol: 'anthropic',
    endpointType: 'anthropic',
  });
  const output = finalizeLogContext(context, { status: 502, lifecycle: tracker });
  assert.equal(output.model, 'mapped-model-2', 'model 取被选定候选的归属');
  assert.equal(output.detail.resource_id, 102);
  assert.equal(output.detail.candidate_index, 1, 'candidate_index 只计真正发出的候选');
  assert.equal(output.detail.upstream_attempts, 1);
  assert.equal(output.detail.upstream_key_id, 11, '密钥取最后一次实际发出请求的那把');
  assert.equal(output.detail.upstream_key_name, '候选1密钥');
});

test('finalizeLogContext：499 行 abort_* 四键逐字节不变，不写 candidate_index/upstream_attempts', () => {
  const context = {
    kind: 'ai',
    isStream: true,
    firstByteMs: 0,
    detail: {
      request_id: 'req-5',
      model: 'fixture-model',
      upstream_key_id: 7,
      upstream_key_name: '备密钥',
      note: 'keep',
    },
  };
  const output = finalizeLogContext(context, {
    status: 499,
    clientStarted: true,
    lifecycle: lifecycleOf({
      stage: 'streaming',
      upstreamStatus: 200,
      candidateIndex: 2,
      attempts: 3,
      firstByteMs: 15,
    }),
  });
  assert.equal(output.firstByteMs, 15);
  assert.deepEqual(
    {
      abort_stage: output.detail.abort_stage,
      abort_upstream_status: output.detail.abort_upstream_status,
      abort_candidate_index: output.detail.abort_candidate_index,
      abort_upstream_attempts: output.detail.abort_upstream_attempts,
    },
    {
      abort_stage: 'streaming',
      abort_upstream_status: 200,
      abort_candidate_index: 2,
      abort_upstream_attempts: 3,
    },
  );
  assert.equal(Object.hasOwn(output.detail, 'candidate_index'), false);
  assert.equal(Object.hasOwn(output.detail, 'upstream_attempts'), false);
  assert.equal(output.detail.upstream_key_id, 7);
  assert.equal(output.detail.upstream_key_name, '备密钥');
  assert.equal(output.detail.note, 'keep');
});

test('finalizeLogContext：499 无生命周期按 unknown 兜底，且不补 upstream_key_*', () => {
  const output = finalizeLogContext(
    { kind: 'ai', detail: { request_id: 'req-6' } },
    { status: 499, lifecycle: null },
  );
  assert.deepEqual(
    {
      stage: output.detail.abort_stage,
      status: output.detail.abort_upstream_status,
      candidate: output.detail.abort_candidate_index,
      attempts: output.detail.abort_upstream_attempts,
    },
    { stage: 'unknown', status: 0, candidate: 0, attempts: 0 },
  );
  assert.equal(Object.hasOwn(output.detail, 'upstream_key_id'), false);
  assert.equal(Object.hasOwn(output.detail, 'candidate_index'), false);
});

test('合成行 200/502：旧键逐字节不变，只允许 4 个新键且等于注入值', () => {
  for (const row of syntheticRows().filter((item) => item.status !== 499)) {
    const context = contextOf(row);
    const baseline = structuredClone(row.detail);
    injectUpstreamKey(context, { id: 12, name: '主密钥' });
    const output = finalizeLogContext(context, {
      status: row.status,
      lifecycle: lifecycleOf({ candidateIndex: 2, attempts: 3, firstByteMs: row.firstByteMs }),
    });
    assertOnlyAdded(
      output,
      baseline,
      ['upstream_key_id', 'upstream_key_name', 'candidate_index', 'upstream_attempts'],
      {
        upstream_key_id: 12,
        upstream_key_name: '主密钥',
        candidate_index: 2,
        upstream_attempts: 3,
      },
    );
  }
});

test('合成行 499：abort_* 与基线相同，新增键只允许 upstream_key_*', () => {
  const row = syntheticRows().find((item) => item.status === 499);
  const baseline = structuredClone(row.detail);
  const inputDetail = structuredClone(row.detail);
  for (const key of Object.keys(inputDetail)) {
    if (key.startsWith('abort_')) delete inputDetail[key];
  }
  const context = { ...contextOf(row), detail: inputDetail };
  injectUpstreamKey(context, { id: 12, name: '主密钥' });
  const output = finalizeLogContext(context, {
    status: 499,
    lifecycle: lifecycleOf({
      stage: baseline.abort_stage,
      upstreamStatus: baseline.abort_upstream_status,
      candidateIndex: baseline.abort_candidate_index,
      attempts: baseline.abort_upstream_attempts,
      firstByteMs: row.firstByteMs,
    }),
  });
  assertOnlyAdded(output, baseline, ['upstream_key_id', 'upstream_key_name'], {
    upstream_key_id: 12,
    upstream_key_name: '主密钥',
  });
  assert.equal(Object.hasOwn(output.detail, 'candidate_index'), false);
  assert.equal(Object.hasOwn(output.detail, 'upstream_attempts'), false);
});

function assertFixtureShape(fixture) {
  assert.equal(fixture.meta.source, 'production-read-only');
  assert.ok(fixture.meta.loginCount >= 1 && fixture.meta.loginCount <= 2);
  assert.equal(fixture.rows.length, 3);
  assert.deepEqual(
    fixture.rows.map((row) => row.status).sort((a, b) => a - b),
    [200, 499, 502],
  );
  for (const row of fixture.rows) {
    assert.equal(row.kind, 'ai');
    assert.deepEqual(Object.keys(row.detail).sort(), [...fixture.meta.rows[row.label].keys].sort());
    const dump = JSON.stringify(row);
    assert.ok(!/sk-[A-Za-z0-9_-]{6,}/.test(dump), `${row.label} 不得含密钥形态`);
    assert.ok(!/Bearer\s+/i.test(dump), `${row.label} 不得含 Authorization`);
    assert.ok(!dump.includes('key_cipher'), `${row.label} 不得含 key_cipher`);
    assert.ok(!dump.includes('Authorization'), `${row.label} 不得含 Authorization`);
    assert.ok(!/http:\/\/127\.0\.0\.1:\d+/.test(dump), `${row.label} 不得含上游 URL`);
  }
}

function assertFixtureRow(row) {
  const baseline = structuredClone(row.detail);
  if (row.status === 499) {
    const inputDetail = structuredClone(row.detail);
    for (const key of Object.keys(inputDetail)) {
      if (key.startsWith('abort_')) delete inputDetail[key];
    }
    const context = { ...contextOf(row), detail: inputDetail };
    injectUpstreamKey(context, { id: 12, name: '主密钥' });
    const output = finalizeLogContext(context, {
      status: 499,
      lifecycle: lifecycleOf({
        stage: baseline.abort_stage,
        upstreamStatus: baseline.abort_upstream_status,
        candidateIndex: baseline.abort_candidate_index,
        attempts: baseline.abort_upstream_attempts,
        firstByteMs: row.firstByteMs,
      }),
    });
    assertOnlyAdded(output, baseline, ['upstream_key_id', 'upstream_key_name'], {
      upstream_key_id: 12,
      upstream_key_name: '主密钥',
    });
    assert.equal(Object.hasOwn(output.detail, 'candidate_index'), false);
    assert.equal(Object.hasOwn(output.detail, 'upstream_attempts'), false);
    return;
  }
  const context = contextOf(row);
  injectUpstreamKey(context, { id: 12, name: '主密钥' });
  const output = finalizeLogContext(context, {
    status: row.status,
    lifecycle: lifecycleOf({ candidateIndex: 2, attempts: 3, firstByteMs: row.firstByteMs }),
  });
  assertOnlyAdded(
    output,
    baseline,
    ['upstream_key_id', 'upstream_key_name', 'candidate_index', 'upstream_attempts'],
    {
      upstream_key_id: 12,
      upstream_key_name: '主密钥',
      candidate_index: 2,
      upstream_attempts: 3,
    },
  );
}

test('生产抽样夹具：脱敏行只增不改（缺失时 skip 并明确记阻塞）', async (t) => {
  if (!fs.existsSync(FIXTURE_PATH)) {
    t.skip('生产抽样夹具缺失，AC-04 阻塞（环境阻塞）');
    return;
  }
  const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
  assertFixtureShape(fixture);
  for (const row of fixture.rows) assertFixtureRow(row);
});
