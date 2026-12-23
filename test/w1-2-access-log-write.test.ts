/*
 * W1-2 访问日志写入路径（有界队列版）：
 * 入队不写库、flush 批量落库；prepared 复用；并发无错位；写失败整批丢弃并恢复；
 * 字段脱敏/截断/499/safeDetail 语义回归；队列满丢弃与告警；dispose 终态直写。
 * 全部使用临时 DATA_DIR。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { createAccessLogSink } from '../src/modules/b6a/access-log.js';
import {
  createCcAccessLogWriter,
  createRequestLog,
} from '../src/modules/b5a/gateway/access-log.js';
import { safeDetail } from '../src/infra/access-log-detail.js';
import { sanitizeAccessVariant } from '../src/shared/access-path.js';
import { redactPatTokens } from '../src/shared/pat-redact.js';
import type { PlatformDatabase, SqlValue } from '../src/types/db.js';

type AccessRecord = Parameters<ReturnType<typeof createAccessLogSink>>[0];
type FailureControl = { failPrepare: boolean; failRun: boolean };

function tempDb(t: TestContext): { db: PlatformDatabase } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-w1-2-'));
  fs.chmodSync(dir, 0o700);
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db };
}

function countingDb(
  db: PlatformDatabase,
  control: FailureControl = { failPrepare: false, failRun: false },
) {
  let prepareCalls = 0;
  const execCalls: string[] = [];
  const proxy = {
    // writeBatch 用 exec('BEGIN IMMEDIATE'/'COMMIT'/'ROLLBACK') 管事务；转发真实连接并记录序列。
    exec(sql: string) {
      execCalls.push(sql);
      return db.exec(sql);
    },
    prepare(sql: string) {
      prepareCalls += 1;
      if (control.failPrepare) {
        control.failPrepare = false;
        throw Object.assign(new Error('database is closed'), { code: 'SQLITE_ERROR' });
      }
      const statement = db.prepare(sql);
      if (!control.failRun) return statement;
      return {
        run() {
          control.failRun = false;
          throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
        },
      };
    },
  };
  return {
    db: proxy as unknown as PlatformDatabase,
    prepareCalls: () => prepareCalls,
    execCalls: () => execCalls,
  };
}

function makeRecord(overrides: Record<string, unknown> = {}): AccessRecord {
  return {
    createdAt: new Date().toISOString(),
    method: 'GET',
    path: '/sub/fixture',
    status: 200,
    bytes: 32,
    durationMs: 4,
    ip: '127.0.0.1',
    userAgent: 'fixture-ua',
    firstByteMs: 1,
    requestId: 'req-default',
    context: {},
    ...overrides,
  } as AccessRecord;
}

function captureStdout(run: () => void): string {
  const writes: string[] = [];
  const original = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    writes.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    run();
  } finally {
    process.stdout.write = original;
  }
  return writes.join('');
}

function warnContext(output: string): { message: string; context: Record<string, unknown> } {
  const record = JSON.parse(output.trim().split('\n').at(-1) || '{}');
  return { message: record.message, context: record.context || {} };
}

function rowCount(db: PlatformDatabase): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM access_logs').get() as { n: number };
  return Number(row.n);
}

test('prepared 复用：入队零 prepare，flush 后一次批量事务落库 100 行', (t) => {
  const { db } = tempDb(t);
  const wrapped = countingDb(db);
  const sink = createAccessLogSink(wrapped.db);
  for (let index = 0; index < 100; index += 1) {
    sink(makeRecord({ requestId: `req-${index}`, status: index === 0 ? 499 : 200 }));
  }
  assert.equal(wrapped.prepareCalls(), 0, '入队阶段不 prepare、不写库');
  assert.equal(rowCount(db), 0, '返回不落库');
  sink.flush();
  assert.equal(wrapped.prepareCalls(), 1, 'INSERT 语句只 prepare 一次');
  assert.equal(rowCount(db), 100, 'flush 后整批落库');
  assert.deepEqual(wrapped.execCalls(), ['BEGIN IMMEDIATE', 'COMMIT'], '一批一次事务');
  sink.flush();
  assert.equal(wrapped.prepareCalls(), 1, '空队列重复 flush 无新增 SQL');
  assert.equal(rowCount(db), 100);
});

test('并发写入：40 个并行入队 flush 后行数精确、requestId 与字段无错位', async (t) => {
  const { db } = tempDb(t);
  const wrapped = countingDb(db);
  const sink = createAccessLogSink(wrapped.db);
  await Promise.all(
    Array.from({ length: 40 }, (_, index) =>
      (async () => {
        await Promise.resolve();
        sink(
          makeRecord({
            requestId: `con-${index}`,
            path: `/sub/${index}`,
            status: 200 + (index % 3),
          }),
        );
      })(),
    ),
  );
  sink.flush();
  assert.equal(wrapped.prepareCalls(), 1);
  const rows = db
    .prepare('SELECT request_id, path, status FROM access_logs ORDER BY id')
    .all() as Array<{ request_id: string; path: string; status: number }>;
  assert.equal(rows.length, 40);
  assert.equal(new Set(rows.map((row) => row.request_id)).size, 40);
  for (const row of rows) {
    const index = Number(row.request_id.split('-')[1]);
    assert.equal(row.path, `/sub/${index}`);
    assert.equal(Number(row.status), 200 + (index % 3));
  }
});

test('run 失败整批丢弃不抛错、warn 含 dropped，丢弃缓存后恢复写入', (t) => {
  const { db } = tempDb(t);
  const control: FailureControl = { failPrepare: false, failRun: true };
  const wrapped = countingDb(db, control);
  const sink = createAccessLogSink(wrapped.db);
  sink(makeRecord({ requestId: 'failed-run' }));
  const output = captureStdout(() => sink.flush());
  const warn = warnContext(output);
  assert.equal(warn.message, '访问日志写入失败');
  assert.deepEqual(Object.keys(warn.context).sort(), ['code', 'dropped', 'name']);
  assert.equal(warn.context.code, 'SQLITE_BUSY');
  assert.equal(warn.context.dropped, 1, 'dropped 为整批条数');
  assert.equal(output.includes('database is locked'), false);
  assert.equal(output.includes('/sub/'), false);
  assert.deepEqual(wrapped.execCalls(), ['BEGIN IMMEDIATE', 'ROLLBACK'], '失败批开启并回滚事务');
  assert.equal(rowCount(db), 0, '失败批不落库');
  sink(makeRecord({ requestId: 'after-run' }));
  sink(makeRecord({ requestId: 'after-run-2' }));
  sink.flush();
  assert.deepEqual(
    wrapped.execCalls(),
    ['BEGIN IMMEDIATE', 'ROLLBACK', 'BEGIN IMMEDIATE', 'COMMIT'],
    '失败批回滚、恢复批正常提交',
  );
  assert.equal(wrapped.prepareCalls(), 2, 'run 失败后丢弃缓存并重新 prepare');
  assert.equal(rowCount(db), 2);
});

test('prepare 失败（关闭/只读）不抛错、warn 含 dropped，后续恢复重新 prepare 并写入', (t) => {
  const { db } = tempDb(t);
  const control: FailureControl = { failPrepare: true, failRun: false };
  const wrapped = countingDb(db, control);
  const sink = createAccessLogSink(wrapped.db);
  sink(makeRecord({ requestId: 'failed-prepare' }));
  const output = captureStdout(() => sink.flush());
  const warn = warnContext(output);
  assert.equal(warn.message, '访问日志写入失败');
  assert.deepEqual(Object.keys(warn.context).sort(), ['code', 'dropped', 'name']);
  assert.equal(output.includes('database is closed'), false);
  assert.equal(rowCount(db), 0);
  sink(makeRecord({ requestId: 'recovered' }));
  sink.flush();
  assert.equal(wrapped.prepareCalls(), 2);
  const rows = db.prepare('SELECT request_id, status FROM access_logs').all() as Array<{
    request_id: string;
    status: number;
  }>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].request_id, 'recovered');
});

test('字段/脱敏/截断/499/safeDetail 语义回归（flush 后断言）', (t) => {
  const { db } = tempDb(t);
  const sink = createAccessLogSink(db);
  const token = `pat_${'A1b2C3d4'.repeat(6)}`;
  sink(
    makeRecord({
      method: 'GET',
      path: '/sub/clean',
      status: 499,
      bytes: 77,
      durationMs: 12.6,
      firstByteMs: 3.4,
      requestId: `req-${'x'.repeat(120)}`,
      userAgent: `UA ${token} ${'u'.repeat(400)}`,
      context: {
        kind: 'http-extra-long-kind-name-0123456789abcdef',
        targetType: 'aggregate-extra-long-type-0123456789',
        targetId: '42',
        targetName: `name\u0007${token}`,
        slug: `slug\u0001${token}`,
        variant: `v\u0000${'v'.repeat(120)}`,
        detail: { url: `https://example.test/?token=${token}`, token },
      },
    }),
  );
  sink.flush();
  const row = db.prepare('SELECT * FROM access_logs ORDER BY id DESC LIMIT 1').get() as Record<
    string,
    unknown
  >;
  assert.equal(row.method, 'GET');
  assert.equal(row.path, '/sub/clean');
  assert.equal(Number(row.status), 499);
  assert.equal(Number(row.bytes), 77);
  assert.equal(Number(row.duration_ms), 13);
  assert.equal(Number(row.first_byte_ms), 3);
  assert.equal(Number(row.target_id), 42);
  assert.equal(String(row.kind).length, 32);
  assert.equal(String(row.target_type).length, 32);
  assert.equal(String(row.variant).length, 80);
  assert.equal(String(row.user_agent).length <= 300, true);
  assert.equal(String(row.request_id).length, 100);
  const text = JSON.stringify(row);
  assert.equal(text.includes(token), false, '裸 PAT 不落库');
  // eslint-disable-next-line no-control-regex -- 有意匹配控制字符验证清洗
  assert.equal(/[\u0000-\u001f]/.test(text), false, '控制字符已清洗');
  assert.match(String(row.target_name), /pat_\[REDACTED\]/);
  assert.match(String(row.detail), /\[REDACTED\]|pat_\[REDACTED\]/);
});

test('dispose 终态直写：dispose 后入队立即落库、重复 dispose/flush 不报错', (t) => {
  const { db } = tempDb(t);
  const sink = createAccessLogSink(db);
  sink(makeRecord({ requestId: 'before-dispose' }));
  assert.doesNotThrow(() => sink.dispose());
  assert.equal(rowCount(db), 1, 'dispose 先 flush 存量');
  sink(makeRecord({ requestId: 'after-dispose' }));
  assert.equal(rowCount(db), 2, '终态直写：不再等 flush/定时');
  assert.doesNotThrow(() => sink.dispose());
  assert.doesNotThrow(() => sink.flush());
  assert.equal(rowCount(db), 2);
});

type AiEntry = Parameters<ReturnType<typeof createCcAccessLogWriter>['write']>[0];

function makeAiEntry(overrides: Record<string, unknown> = {}): AiEntry {
  return {
    createdAt: new Date().toISOString(),
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 1,
    targetName: 'AI 聚合',
    slug: 'ai-agg',
    variant: '/v1/chat/completions',
    method: 'POST',
    path: '/ai/ai-agg/v1/chat/completions',
    status: 200,
    bytes: 128,
    durationMs: 12,
    ip: '127.0.0.1',
    userAgent: 'fixture',
    detail: JSON.stringify({ request_type: 'chat_completions', stream_error: true }),
    model: 'client-model',
    upstreamModel: 'up-model',
    inputTokens: 10,
    outputTokens: 5,
    isStream: true,
    firstByteMs: 8,
    requestId: 'req-ai-1',
    ...overrides,
  } as AiEntry;
}

test('A19 AI 网关 writer：入队零 prepare、flush 后一次批量事务、字段不变', (t) => {
  const { db } = tempDb(t);
  const wrapped = countingDb(db);
  const writer = createCcAccessLogWriter({ db: wrapped.db });
  for (let index = 0; index < 100; index += 1) {
    writer.write(makeAiEntry({ requestId: `ai-${index}`, status: index === 0 ? 499 : 200 }));
  }
  assert.equal(wrapped.prepareCalls(), 0, '入队阶段不写库');
  assert.equal(rowCount(db), 0);
  writer.flush();
  assert.equal(wrapped.prepareCalls(), 1, 'AI 访问日志 INSERT 只 prepare 一次');
  assert.deepEqual(wrapped.execCalls(), ['BEGIN IMMEDIATE', 'COMMIT']);
  const row = db.prepare('SELECT * FROM access_logs WHERE request_id = ?').get('ai-1') as Record<
    string,
    unknown
  >;
  assert.equal(row.kind, 'ai');
  assert.equal(row.target_type, 'aggregate');
  assert.equal(row.target_id, 1);
  assert.equal(row.target_name, 'AI 聚合');
  assert.equal(row.slug, 'ai-agg');
  assert.equal(row.variant, '/v1/chat/completions');
  assert.equal(row.method, 'POST');
  assert.equal(row.path, '/ai/ai-agg/v1/chat/completions');
  assert.equal(row.status, 200);
  assert.equal(row.bytes, 128);
  assert.equal(row.duration_ms, 12);
  assert.equal(row.ip, '127.0.0.1');
  assert.equal(row.user_agent, 'fixture');
  assert.equal(
    row.detail,
    JSON.stringify({ request_type: 'chat_completions', stream_error: true }),
  );
  assert.equal(row.model, 'client-model');
  assert.equal(row.upstream_model, 'up-model');
  assert.equal(row.input_tokens, 10);
  assert.equal(row.output_tokens, 5);
  assert.equal(row.is_stream, 1);
  assert.equal(row.first_byte_ms, 8);
  assert.equal(row.request_id, 'ai-1');
  assert.equal(rowCount(db), 100);
});

test('A19 AI 网关 writer：run/prepare 失败整批丢弃、warn 含 dropped、恢复重写', (t) => {
  const { db } = tempDb(t);
  const control: FailureControl = { failPrepare: false, failRun: true };
  const wrapped = countingDb(db, control);
  const writer = createCcAccessLogWriter({ db: wrapped.db });
  writer.write(makeAiEntry({ requestId: 'failed-run', path: '/ai/secret-canary' }));
  const output = captureStdout(() => writer.flush());
  const warn = warnContext(output);
  assert.equal(warn.message, 'AI 网关访问日志写入失败');
  assert.deepEqual(Object.keys(warn.context).sort(), ['code', 'dropped', 'name']);
  assert.equal(warn.context.code, 'SQLITE_BUSY');
  assert.equal(warn.context.dropped, 1);
  assert.equal(output.includes('secret-canary'), false);
  assert.equal(output.includes('SQLITE'), true);
  assert.equal(rowCount(db), 0, '失败批不落库');
  writer.write(makeAiEntry({ requestId: 'recovered-run' }));
  writer.flush();
  assert.equal(wrapped.prepareCalls(), 2, 'run 失败后重新 prepare 并恢复');
  assert.equal(rowCount(db), 1);

  const prepareDb = tempDb(t);
  const prepareControl: FailureControl = { failPrepare: true, failRun: false };
  const wrappedPrepare = countingDb(prepareDb.db, prepareControl);
  const prepareWriter = createCcAccessLogWriter({ db: wrappedPrepare.db });
  prepareWriter.write(makeAiEntry({ requestId: 'failed-prepare' }));
  const prepareOutput = captureStdout(() => prepareWriter.flush());
  const prepareWarn = warnContext(prepareOutput);
  assert.equal(prepareWarn.message, 'AI 网关访问日志写入失败');
  assert.deepEqual(Object.keys(prepareWarn.context).sort(), ['code', 'dropped', 'name']);
  assert.equal(prepareOutput.includes('database is closed'), false);
  prepareWriter.write(makeAiEntry({ requestId: 'recovered-prepare' }));
  prepareWriter.flush();
  assert.equal(wrappedPrepare.prepareCalls(), 2);
  const rows = prepareDb.db.prepare('SELECT request_id FROM access_logs').all() as Array<{
    request_id: string;
  }>;
  assert.deepEqual(
    rows.map((item) => item.request_id),
    ['recovered-prepare'],
  );
});

test('AI 网关 writer 队列满：第 2001 条丢弃不抛错、告警含 dropped 且不泄漏记录', (t) => {
  const { db } = tempDb(t);
  const wrapped = countingDb(db);
  const writer = createCcAccessLogWriter({ db: wrapped.db });
  for (let index = 0; index < 2000; index += 1) {
    writer.write(makeAiEntry({ requestId: `bulk-${index}` }));
  }
  const canaryPath = '/ai/queue-full-canary';
  const canaryId = 'bulk-dropped-canary';
  const output = captureStdout(() => {
    assert.doesNotThrow(() => writer.write(makeAiEntry({ requestId: canaryId, path: canaryPath })));
    writer.flush();
  });
  const warn = warnContext(output);
  assert.equal(warn.message, 'AI 网关访问日志队列已满，丢弃记录');
  assert.deepEqual(Object.keys(warn.context).sort(), ['dropped']);
  assert.equal(warn.context.dropped, 1);
  assert.equal(output.includes(canaryPath), false, '被丢记录路径不进日志');
  assert.equal(output.includes(canaryId), false, '被丢记录标识不进日志');
  assert.equal(rowCount(db), 2000, '已入队 2000 行全落库');
  const first = db.prepare('SELECT request_id FROM access_logs ORDER BY id ASC LIMIT 1').get() as {
    request_id: string;
  };
  const last = db.prepare('SELECT request_id FROM access_logs ORDER BY id DESC LIMIT 1').get() as {
    request_id: string;
  };
  assert.equal(first.request_id, 'bulk-0', '顺序保持');
  assert.equal(last.request_id, 'bulk-1999');
  const dropped = db
    .prepare('SELECT COUNT(*) AS n FROM access_logs WHERE request_id = ?')
    .get(canaryId) as { n: number };
  assert.equal(Number(dropped.n), 0, '丢弃行不入库');
});

test('AI 网关 writer 批量事务：200 行一事务，400 行两事务', (t) => {
  const { db } = tempDb(t);
  const wrapped = countingDb(db);
  const writer = createCcAccessLogWriter({ db: wrapped.db });
  for (let index = 0; index < 200; index += 1) {
    writer.write(makeAiEntry({ requestId: `batch-a-${index}` }));
  }
  writer.flush();
  assert.deepEqual(wrapped.execCalls(), ['BEGIN IMMEDIATE', 'COMMIT'], '一批一次事务');
  for (let index = 0; index < 400; index += 1) {
    writer.write(makeAiEntry({ requestId: `batch-b-${index}` }));
  }
  writer.flush();
  assert.deepEqual(
    wrapped.execCalls(),
    ['BEGIN IMMEDIATE', 'COMMIT', 'BEGIN IMMEDIATE', 'COMMIT', 'BEGIN IMMEDIATE', 'COMMIT'],
    '400 行按 batchSize 切两批、各一次事务',
  );
  assert.equal(rowCount(db), 600);
});

test('AI 网关 writer dispose：终态直写、重复 dispose/flush 不报错', (t) => {
  const { db } = tempDb(t);
  const wrapped = countingDb(db);
  const writer = createCcAccessLogWriter({ db: wrapped.db });
  writer.write(makeAiEntry({ requestId: 'before-dispose' }));
  assert.doesNotThrow(() => writer.dispose());
  assert.equal(rowCount(db), 1, 'dispose 先 flush 存量');
  writer.write(makeAiEntry({ requestId: 'after-dispose' }));
  assert.equal(rowCount(db), 2, '终态直写：不再等 flush/定时');
  assert.doesNotThrow(() => writer.dispose());
  assert.doesNotThrow(() => writer.flush());
  assert.equal(rowCount(db), 2);
});

/* ───── 安全终审返工：N1（targetId 归一）、N2（剩余批次合并告警）、Q3（事务与关闭分支） ───── */

/**
 * targetId 归一矩阵：仅真实正整数（含整数字符串）写数值，其余一律 NULL。
 * 读方（归因、日志接口、用量分组）以 NULL 表示「未归属」，0 会被当成真实聚合 id。
 */
const TARGET_ID_CASES: Array<[string, unknown, number | null]> = [
  ['null', null, null],
  ['undefined', undefined, null],
  ['empty', '', null],
  ['blank', '   ', null],
  ['false', false, null],
  ['true', true, null],
  ['text', 'x', null],
  ['float-text', '12.5', null],
  ['zero', 0, null],
  ['zero-text', '0', null],
  ['negative', -3, null],
  ['object', {}, null],
  ['number', 7, 7],
  ['numeric-text', '42', 42],
  ['padded-text', ' 7 ', 7],
  ['integral-float', 12.0, 12],
];

type TargetIdRow = { request_id: string; target_id: number | null };

function targetIdByRequest(db: PlatformDatabase): Map<string, number | null> {
  const rows = db.prepare('SELECT request_id, target_id FROM access_logs').all() as TargetIdRow[];
  return new Map(rows.map((row) => [row.request_id, row.target_id]));
}

function assertTargetIdMatrix(byId: Map<string, number | null>, prefix: string): void {
  for (const [label, , expected] of TARGET_ID_CASES) {
    assert.equal(byId.get(`${prefix}-${label}`), expected, `targetId ${label}`);
  }
  assert.equal(byId.get(`${prefix}-default-context`), null, '默认上下文（聚合未解析）→ NULL');
  assert.equal(byId.size, TARGET_ID_CASES.length + 1);
}

/** 取整行用于逐列比较：剔除自增 id 与用于定位的 request_id，其余各列全部参与比较。 */
function comparableRow(db: PlatformDatabase, requestId: string): Record<string, unknown> {
  const row = db.prepare('SELECT * FROM access_logs WHERE request_id = ?').get(requestId) as Record<
    string,
    unknown
  >;
  delete row.id;
  delete row.request_id;
  return row;
}

function warnsOf(output: string): Array<{ message: string; context: Record<string, unknown> }> {
  return output
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => warnContext(line));
}

test('N1 b6a sink：targetId 仅真实正整数写数值，null/空串/布尔/非整数一律 NULL', (t) => {
  const { db } = tempDb(t);
  const sink = createAccessLogSink(db);
  for (const [label, targetId] of TARGET_ID_CASES) {
    sink(makeRecord({ requestId: `n1-b6a-${label}`, context: { targetId } }));
  }
  sink(makeRecord({ requestId: 'n1-b6a-default-context' }));
  sink.flush();
  assertTargetIdMatrix(targetIdByRequest(db), 'n1-b6a');
});

const LEGACY_SINK_INSERT_SQL = `INSERT INTO access_logs
  (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
   status, bytes, duration_ms, ip, user_agent, detail, first_byte_ms, request_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** 改造前 b6a 逐行同步 INSERT 的参数映射（HEAD 版口径），作为独立参照。 */
function legacySinkParams(record: AccessRecord): SqlValue[] {
  const context = record.context || {};
  const legacyClean = (value: unknown, max = 200): string =>
    redactPatTokens(String(value ?? ''))
      // eslint-disable-next-line no-control-regex -- 与生产 clean 同式：剥离 C0/DEL
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .slice(0, max);
  const legacyTargetId = Number.isInteger(Number(context.targetId))
    ? Number(context.targetId)
    : null;
  return [
    record.createdAt,
    legacyClean(context.kind || 'http', 32),
    legacyClean(context.targetType || 'public', 32),
    legacyTargetId,
    legacyClean(context.targetName || '', 200),
    legacyClean(context.slug || '', 200),
    sanitizeAccessVariant(context.variant, { maxLength: 80 }),
    legacyClean(record.method, 16),
    record.path,
    Number(record.status) || 0,
    Number(record.bytes) || 0,
    Math.max(0, Math.round(Number(record.durationMs) || 0)),
    legacyClean(record.ip, 64),
    legacyClean(record.userAgent, 300),
    safeDetail(context.detail || {}),
    Math.max(0, Math.round(Number(record.firstByteMs) || 0)),
    legacyClean(record.requestId, 100),
  ];
}

/** b6a 逐列等价夹具：固定时钟与全部字段，只有 targetId 变化。 */
function n1Record(requestId: string, targetId: unknown): AccessRecord {
  return makeRecord({
    createdAt: '2026-12-22T00:00:00.000Z',
    requestId,
    method: 'POST',
    path: '/sub/n1-eq',
    status: 499,
    bytes: 77,
    durationMs: 12.6,
    firstByteMs: 3.4,
    userAgent: 'UA n1-eq',
    context: {
      kind: 'subscription',
      targetType: 'aggregate',
      targetId,
      targetName: 'N1 聚合',
      slug: 'n1-eq',
      variant: '/sub/n1-eq',
      detail: { cache: 'stale', n: 1 },
    },
  });
}

test('N1 b6a 逐列等价：等价域内与改造前逐行同步 INSERT 各列相同；显式 null 由 0 改为 NULL', (t) => {
  const { db } = tempDb(t);
  const sink = createAccessLogSink(db);
  const legacyInsert = db.prepare(LEGACY_SINK_INSERT_SQL);
  // 等价域：默认上下文（undefined）、真实 id、整数字符串。
  const equivalent: unknown[] = [undefined, 42, '42'];
  for (const [index, targetId] of equivalent.entries()) {
    legacyInsert.run(...legacySinkParams(n1Record(`n1-eq-${index}-old`, targetId)));
    sink(n1Record(`n1-eq-${index}-new`, targetId));
  }
  sink.flush();
  for (let index = 0; index < equivalent.length; index += 1) {
    assert.deepEqual(
      comparableRow(db, `n1-eq-${index}-new`),
      comparableRow(db, `n1-eq-${index}-old`),
      `等价域第 ${index} 组逐列一致`,
    );
  }
  // 既有缺陷对照：改造前的表达式把显式 null 写成 0（Number(null) = 0），现写 NULL。
  legacyInsert.run(...legacySinkParams(n1Record('n1-eq-null-old', null)));
  sink(n1Record('n1-eq-null-new', null));
  sink.flush();
  assert.equal(comparableRow(db, 'n1-eq-null-old').target_id, 0, '改造前：null → 0');
  assert.equal(comparableRow(db, 'n1-eq-null-new').target_id, null, '现：null → NULL');
});

type RequestLogWriter = Parameters<typeof createRequestLog>[0]['writer'];
type RequestLogResponse = Parameters<typeof createRequestLog>[0]['res'];

function fakeResponse(): RequestLogResponse {
  return {
    statusCode: 200,
    writableFinished: true,
    writableEnded: true,
    headersSent: true,
    socket: { bytesWritten: 128 },
    once: () => undefined,
    on: () => undefined,
    setHeader: () => undefined,
    writeHead: () => undefined,
    write: () => true,
    end: () => undefined,
  } as unknown as RequestLogResponse;
}

/**
 * 走真实 createRequestLog → buildLogEntry → writer.write 路径。
 * 不传 targetId 即默认上下文：聚合未解析的 404 族请求（dispatch 不会 setContext）。
 */
function emitRequestLog(writer: RequestLogWriter, requestId: string, targetId?: unknown): void {
  const log = createRequestLog({
    request: { method: 'POST', url: '/ai/n1-missing/v1/messages', headers: {} },
    res: fakeResponse(),
    writer,
  });
  if (targetId !== undefined) log.setContext({ targetId });
  log.setRequestId(requestId);
  log.finalize();
}

test('N1 b5a writer：经 createRequestLog 的 targetId 归一，默认上下文（404 族）落 NULL', (t) => {
  const { db } = tempDb(t);
  const writer = createCcAccessLogWriter({ db });
  for (const [label, targetId] of TARGET_ID_CASES) {
    emitRequestLog(writer, `n1-b5a-${label}`, targetId);
  }
  emitRequestLog(writer, 'n1-b5a-default-context');
  writer.flush();
  assertTargetIdMatrix(targetIdByRequest(db), 'n1-b5a');
});

function capturingWriter(): RequestLogWriter & { entries: AiEntry[] } {
  const entries: AiEntry[] = [];
  return {
    entries,
    write(entry) {
      entries.push(entry);
    },
    flush() {},
    dispose() {},
  };
}

const LEGACY_AI_INSERT_SQL = `INSERT INTO access_logs
  (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
   status, bytes, duration_ms, ip, user_agent, detail, model, upstream_model,
   input_tokens, output_tokens, is_stream, first_byte_ms, request_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** 改造前 b5a 逐行同步 INSERT（HEAD 版口径）：entry 原样绑定，target_id 为 context.targetId ?? null。 */
function insertLegacyAiRow(db: PlatformDatabase, entry: AiEntry, rawTargetId: unknown): void {
  db.prepare(LEGACY_AI_INSERT_SQL).run(
    entry.createdAt,
    entry.kind,
    entry.targetType,
    (rawTargetId ?? null) as SqlValue,
    entry.targetName,
    entry.slug,
    entry.variant,
    entry.method,
    entry.path,
    entry.status,
    entry.bytes,
    entry.durationMs,
    entry.ip,
    entry.userAgent,
    entry.detail,
    entry.model,
    entry.upstreamModel,
    entry.inputTokens,
    entry.outputTokens,
    entry.isStream ? 1 : 0,
    entry.firstByteMs,
    entry.requestId,
  );
}

test('N1 b5a 逐列等价：等价域内与改造前逐行同步 INSERT 各列相同', (t) => {
  const { db } = tempDb(t);
  const writer = createCcAccessLogWriter({ db });
  const capture = capturingWriter();
  // 等价域：null/undefined（404 族默认上下文）、真实 id、整数字符串（INTEGER 列亲和转换后同值）。
  const equivalent: unknown[] = [null, undefined, 42, '42'];
  for (const [index, targetId] of equivalent.entries()) {
    emitRequestLog(capture, `n1-ai-eq-${index}`, targetId);
    const entry = capture.entries[index];
    insertLegacyAiRow(db, { ...entry, requestId: `n1-ai-eq-${index}-old` }, targetId);
    writer.write({ ...entry, requestId: `n1-ai-eq-${index}-new` });
  }
  writer.flush();
  for (let index = 0; index < equivalent.length; index += 1) {
    assert.deepEqual(
      comparableRow(db, `n1-ai-eq-${index}-new`),
      comparableRow(db, `n1-ai-eq-${index}-old`),
      `等价域第 ${index} 组逐列一致`,
    );
  }
});

test('N1 b5a 口径差异（有意）：空串改造前落 TEXT 空串，现 NULL', (t) => {
  const { db } = tempDb(t);
  const writer = createCcAccessLogWriter({ db });
  const capture = capturingWriter();
  emitRequestLog(capture, 'n1-ai-diff', '');
  const entry = capture.entries[0];
  insertLegacyAiRow(db, { ...entry, requestId: 'n1-ai-diff-old' }, '');
  writer.write({ ...entry, requestId: 'n1-ai-diff-new' });
  writer.flush();
  assert.equal(comparableRow(db, 'n1-ai-diff-old').target_id, '', '改造前：空串落 TEXT 空串');
  assert.equal(comparableRow(db, 'n1-ai-diff-new').target_id, null, '现：NULL');
});

test('N2 b6a 写失败连带丢弃剩余批次：合并告警一次、只含 dropped、不泄漏记录', (t) => {
  const { db } = tempDb(t);
  const wrapped = countingDb(db, { failPrepare: false, failRun: true });
  const sink = createAccessLogSink(wrapped.db);
  for (let index = 0; index < 450; index += 1) {
    sink(makeRecord({ requestId: `n2-${index}`, path: `/sub/n2-canary-${index}` }));
  }
  const output = captureStdout(() => sink.flush());
  const warns = warnsOf(output);
  assert.deepEqual(
    warns.map((warn) => warn.message),
    ['访问日志写入失败', '访问日志写失败后丢弃剩余批次记录'],
  );
  assert.equal(warns[0].context.dropped, 200, '失败批 200 行由 writeBatch 告警');
  assert.deepEqual(Object.keys(warns[1].context), ['dropped'], '合并告警只含条数');
  assert.equal(warns[1].context.dropped, 250, '被连带丢弃的剩余行数');
  assert.equal(output.includes('n2-canary'), false, '告警不含任何记录内容');
  assert.deepEqual(wrapped.execCalls(), ['BEGIN IMMEDIATE', 'ROLLBACK'], '失败后不再开后续批次');
  assert.equal(rowCount(db), 0);
  sink(makeRecord({ requestId: 'n2-after' }));
  assert.equal(
    captureStdout(() => sink.flush()),
    '',
    '恢复写入不再告警',
  );
  assert.equal(rowCount(db), 1);
});

test('N2 b5a 写失败连带丢弃剩余批次：合并告警一次、只含 dropped、不泄漏记录', (t) => {
  const { db } = tempDb(t);
  const wrapped = countingDb(db, { failPrepare: false, failRun: true });
  const writer = createCcAccessLogWriter({ db: wrapped.db });
  for (let index = 0; index < 450; index += 1) {
    writer.write(makeAiEntry({ requestId: `n2-ai-${index}`, path: `/ai/n2-canary-${index}` }));
  }
  const output = captureStdout(() => writer.flush());
  const warns = warnsOf(output);
  assert.deepEqual(
    warns.map((warn) => warn.message),
    ['AI 网关访问日志写入失败', 'AI 网关访问日志写失败后丢弃剩余批次记录'],
  );
  assert.deepEqual(Object.keys(warns[1].context), ['dropped'], '合并告警只含条数');
  assert.equal(warns[1].context.dropped, 250, '被连带丢弃的剩余行数');
  assert.equal(output.includes('n2-canary'), false, '告警不含任何记录内容');
  assert.equal(rowCount(db), 0);
  writer.write(makeAiEntry({ requestId: 'n2-ai-after' }));
  assert.equal(
    captureStdout(() => writer.flush()),
    '',
    '恢复写入不再告警',
  );
  assert.equal(rowCount(db), 1);
});

/** 透传真实连接并暴露 isTransaction 的代理：记录 writer 发出的事务语句序列。 */
function transactionAwareDb(db: PlatformDatabase, failingSql = '') {
  const execCalls: string[] = [];
  let failNext = true;
  const proxy = {
    get isTransaction() {
      return db.isTransaction;
    },
    exec(sql: string) {
      // 注入指定事务语句失败一次（不转发），模拟 BEGIN/COMMIT 自身失败。
      if (sql === failingSql && failNext) {
        failNext = false;
        throw Object.assign(new Error('injected failure'), { code: 'SQLITE_IOERR' });
      }
      execCalls.push(sql);
      return db.exec(sql);
    },
    prepare(sql: string) {
      return db.prepare(sql);
    },
  };
  return { db: proxy as unknown as PlatformDatabase, execCalls: () => execCalls };
}

test('Q3① 连接已处于他人事务：不开事务、不写入、不回滚他人事务、告警 TransactionActive', (t) => {
  const { db } = tempDb(t);
  const wrapped = transactionAwareDb(db);
  const sink = createAccessLogSink(wrapped.db);
  db.exec('BEGIN IMMEDIATE'); // 其他模块开启的写事务
  sink(makeRecord({ requestId: 'q3-tx-active' }));
  const warn = warnContext(captureStdout(() => sink.flush()));
  assert.equal(warn.message, '访问日志写入失败');
  assert.equal(warn.context.name, 'TransactionActive');
  assert.equal(warn.context.dropped, 1);
  assert.deepEqual(wrapped.execCalls(), [], '日志 writer 未发出任何 BEGIN/ROLLBACK/COMMIT');
  assert.equal(db.isTransaction, true, '他人事务仍在，未被回滚');
  assert.equal(rowCount(db), 0);
  db.exec('ROLLBACK');
  sink(makeRecord({ requestId: 'q3-tx-after' }));
  sink.flush();
  assert.equal(rowCount(db), 1, '事务释放后恢复正常写入');
});

test('Q3② COMMIT 失败必回滚：事务不留滞，随后其他模块的 BEGIN IMMEDIATE 可成功', (t) => {
  const { db } = tempDb(t);
  const wrapped = transactionAwareDb(db, 'COMMIT');
  const sink = createAccessLogSink(wrapped.db);
  sink(makeRecord({ requestId: 'q3-commit-fail' }));
  const output = captureStdout(() => sink.flush());
  const warn = warnContext(output);
  assert.equal(warn.message, '访问日志写入失败');
  assert.equal(warn.context.code, 'SQLITE_IOERR');
  assert.equal(warn.context.dropped, 1);
  assert.equal(output.includes('injected failure'), false, '告警不含错误文本');
  assert.deepEqual(wrapped.execCalls(), ['BEGIN IMMEDIATE', 'ROLLBACK'], 'COMMIT 失败后回滚');
  assert.equal(db.isTransaction, false, '事务未遗留');
  assert.equal(rowCount(db), 0, '不留半批');
  assert.doesNotThrow(() => {
    db.exec('BEGIN IMMEDIATE');
    db.exec('COMMIT');
  }, '其他模块随后仍可开启写事务');
  sink(makeRecord({ requestId: 'q3-commit-after' }));
  sink.flush();
  assert.equal(rowCount(db), 1, '下一批重新 prepare 并恢复');
});

test('Q3② BEGIN 失败：无事务连接上的 ROLLBACK 被吞掉，不留事务、有告警', (t) => {
  const { db } = tempDb(t);
  const wrapped = transactionAwareDb(db, 'BEGIN IMMEDIATE');
  const sink = createAccessLogSink(wrapped.db);
  sink(makeRecord({ requestId: 'q3-begin-fail' }));
  const warn = warnContext(captureStdout(() => sink.flush()));
  assert.equal(warn.message, '访问日志写入失败');
  assert.equal(warn.context.code, 'SQLITE_IOERR');
  assert.deepEqual(wrapped.execCalls(), ['ROLLBACK'], 'BEGIN 未执行；其后的 ROLLBACK 抛错被吞掉');
  assert.equal(db.isTransaction, false);
  assert.equal(rowCount(db), 0);
});

test('Q3④ 连接关闭后：两处 writer 的 write/flush/dispose 均不抛错', (t) => {
  const { db } = tempDb(t);
  const sink = createAccessLogSink(db);
  const writer = createCcAccessLogWriter({ db });
  sink(makeRecord({ requestId: 'q3-closed-queued' }));
  db.close();
  assert.doesNotThrow(() => sink(makeRecord({ requestId: 'q3-closed-after' })));
  assert.doesNotThrow(() => writer.write(makeAiEntry({ requestId: 'q3-closed-ai' })));
  const output = captureStdout(() => {
    assert.doesNotThrow(() => sink.flush());
    assert.doesNotThrow(() => sink.dispose());
    assert.doesNotThrow(() => writer.flush());
    assert.doesNotThrow(() => writer.dispose());
  });
  const messages = warnsOf(output).map((warn) => warn.message);
  assert.ok(messages.includes('访问日志写入失败'), '通用 sink 关闭后的写入按写失败口径告警');
  assert.ok(messages.includes('AI 网关访问日志写入失败'), 'AI writer 同口径告警');
});
