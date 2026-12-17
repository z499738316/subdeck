/*
 * W1-2 访问日志写入路径：prepared statement 复用、同步写入、并发、写失败降级与恢复、
 * 字段脱敏/截断/499/safeDetail 语义回归。全部使用临时 DATA_DIR。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { createAccessLogSink } from '../src/modules/b6a/access-log.js';
import { createCcAccessLogWriter } from '../src/modules/b5a/gateway/access-log.js';
import type { PlatformDatabase } from '../src/types/db.js';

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
  const proxy = {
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
  return { db: proxy as unknown as PlatformDatabase, prepareCalls: () => prepareCalls };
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

test('prepared 复用：100 次写入只 prepare 一次，返回即落库', (t) => {
  const { db } = tempDb(t);
  const wrapped = countingDb(db);
  const sink = createAccessLogSink(wrapped.db);
  for (let index = 0; index < 100; index += 1) {
    sink(makeRecord({ requestId: `req-${index}`, status: index === 0 ? 499 : 200 }));
  }
  assert.equal(wrapped.prepareCalls(), 1, 'INSERT 语句只 prepare 一次');
  const row = db.prepare('SELECT COUNT(*) AS n FROM access_logs').get() as { n: number };
  assert.equal(Number(row.n), 100, '每次调用同步写入');
});

test('并发写入：40 个并行调用行数精确、requestId 与字段无错位', async (t) => {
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

test('run 失败不抛错、warn 只含 name/code，丢弃缓存后恢复写入', (t) => {
  const { db } = tempDb(t);
  const control: FailureControl = { failPrepare: false, failRun: true };
  const wrapped = countingDb(db, control);
  const sink = createAccessLogSink(wrapped.db);
  const output = captureStdout(() => sink(makeRecord({ requestId: 'failed-run' })));
  const warn = warnContext(output);
  assert.equal(warn.message, '访问日志写入失败');
  assert.deepEqual(Object.keys(warn.context).sort(), ['code', 'name']);
  assert.equal(warn.context.code, 'SQLITE_BUSY');
  assert.equal(output.includes('database is locked'), false);
  assert.equal(output.includes('/sub/'), false);
  assert.equal(wrapped.prepareCalls(), 1);
  sink(makeRecord({ requestId: 'after-run' }));
  sink(makeRecord({ requestId: 'after-run-2' }));
  assert.equal(wrapped.prepareCalls(), 2, 'run 失败后丢弃缓存并重新 prepare');
  const rows = db.prepare('SELECT COUNT(*) AS n FROM access_logs').get() as { n: number };
  assert.equal(Number(rows.n), 2);
});

test('prepare 失败（关闭/只读）不抛错，后续恢复重新 prepare 并写入', (t) => {
  const { db } = tempDb(t);
  const control: FailureControl = { failPrepare: true, failRun: false };
  const wrapped = countingDb(db, control);
  const sink = createAccessLogSink(wrapped.db);
  const output = captureStdout(() => sink(makeRecord({ requestId: 'failed-prepare' })));
  const warn = warnContext(output);
  assert.equal(warn.message, '访问日志写入失败');
  assert.deepEqual(Object.keys(warn.context).sort(), ['code', 'name']);
  assert.equal(output.includes('database is closed'), false);
  sink(makeRecord({ requestId: 'recovered' }));
  assert.equal(wrapped.prepareCalls(), 2);
  const rows = db.prepare('SELECT request_id, status FROM access_logs').all() as Array<{
    request_id: string;
    status: number;
  }>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].request_id, 'recovered');
});

test('字段/脱敏/截断/499/safeDetail 语义回归', (t) => {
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

test('A19 AI 网关访问日志 writer：prepared 复用、同步写入、失败重置恢复与字段不变', (t) => {
  const { db } = tempDb(t);
  const wrapped = countingDb(db);
  const writer = createCcAccessLogWriter({ db: wrapped.db });
  for (let index = 0; index < 100; index += 1) {
    writer.write(makeAiEntry({ requestId: `ai-${index}`, status: index === 0 ? 499 : 200 }));
  }
  assert.equal(wrapped.prepareCalls(), 1, 'AI 访问日志 INSERT 只 prepare 一次');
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
  assert.equal(
    Number((db.prepare('SELECT COUNT(*) AS n FROM access_logs').get() as { n: number }).n),
    100,
  );
});

test('A19 AI 网关访问日志 writer：run/prepare 失败重置缓存且告警只含 name/code', (t) => {
  const { db } = tempDb(t);
  const control: FailureControl = { failPrepare: false, failRun: true };
  const wrapped = countingDb(db, control);
  const writer = createCcAccessLogWriter({ db: wrapped.db });
  const output = captureStdout(() =>
    writer.write(makeAiEntry({ requestId: 'failed-run', path: '/ai/secret-canary' })),
  );
  const warn = warnContext(output);
  assert.equal(warn.message, 'AI 网关访问日志写入失败');
  assert.deepEqual(Object.keys(warn.context).sort(), ['code', 'name']);
  assert.equal(warn.context.code, 'SQLITE_BUSY');
  assert.equal(output.includes('secret-canary'), false);
  assert.equal(output.includes('SQLITE'), true);
  writer.write(makeAiEntry({ requestId: 'recovered-run' }));
  assert.equal(wrapped.prepareCalls(), 2, 'run 失败后重新 prepare 并恢复');
  assert.equal(
    Number((db.prepare('SELECT COUNT(*) AS n FROM access_logs').get() as { n: number }).n),
    1,
  );

  const prepareDb = tempDb(t);
  const prepareControl: FailureControl = { failPrepare: true, failRun: false };
  const wrappedPrepare = countingDb(prepareDb.db, prepareControl);
  const prepareWriter = createCcAccessLogWriter({ db: wrappedPrepare.db });
  const prepareOutput = captureStdout(() =>
    prepareWriter.write(makeAiEntry({ requestId: 'failed-prepare' })),
  );
  const prepareWarn = warnContext(prepareOutput);
  assert.equal(prepareWarn.message, 'AI 网关访问日志写入失败');
  assert.deepEqual(Object.keys(prepareWarn.context).sort(), ['code', 'name']);
  assert.equal(prepareOutput.includes('database is closed'), false);
  prepareWriter.write(makeAiEntry({ requestId: 'recovered-prepare' }));
  assert.equal(wrappedPrepare.prepareCalls(), 2);
  const rows = prepareDb.db.prepare('SELECT request_id FROM access_logs').all() as Array<{
    request_id: string;
  }>;
  assert.deepEqual(
    rows.map((item) => item.request_id),
    ['recovered-prepare'],
  );
});
