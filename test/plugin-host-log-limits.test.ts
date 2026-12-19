import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  LOG_LEVELS,
  parseLogLines,
  redactLogPatterns,
  sanitizeLogLine,
  truncateUtf8,
} from '../src/modules/plugin-host/log-format.js';
import { createLogManager } from '../src/modules/plugin-host/log-manager.js';
import {
  listLogFiles,
  logFilePath,
  queryLogs,
  rotateIfNeeded,
  safeLogBytes,
  trimLogDirectory,
} from '../src/modules/plugin-host/log-store.js';
import { LOG_FILE_MAX_BYTES } from '../src/modules/plugin-host/types.js';
import { createPluginHostContext } from './helpers/plugin-host-fixtures.ts';

function isCode(status: number, code: string) {
  return (err: unknown) => {
    const error = err as { status?: number; extra?: { code?: string } };
    return error?.status === status && error?.extra?.code === code;
  };
}

test('日志脱敏与清洗：ANSI/控制字符、URL 凭据、Authorization/Cookie、token 形态与配置密钥', () => {
  const secret = 'p@ss word/}=SECRET';
  const raw =
    `\u001b[31mred\u001b[0m\rline\u0000x https://user:pass@example.com/a ` +
    `Authorization: Bearer abcdef123456 Cookie: sid=xyz sk_live_1234567890 token=abc123 ` +
    `raw=${secret} enc=${encodeURIComponent(secret)} json=${JSON.stringify(secret).slice(1, -1)}`;
  const out = sanitizeLogLine(raw, [secret]);
  assert.equal(out.includes('\u001b'), false);
  assert.equal(out.includes('\r'), false);
  assert.equal(out.includes('\u0000'), false);
  assert.equal(out.includes('user:pass'), false);
  assert.equal(out.includes('abcdef123456'), false);
  assert.equal(out.includes('sid=xyz'), false);
  assert.equal(out.includes('sk_live_1234567890'), false);
  assert.equal(out.includes('abc123'), false);
  assert.equal(out.includes(secret), false);
  assert.equal(out.includes(encodeURIComponent(secret)), false);
  assert.match(out, /\[REDACTED\]/);
  assert.equal(sanitizeLogLine('short secret', ['abc']).includes('short secret'), true);
  const patterns = redactLogPatterns('password=hunter2 API_KEY: kk Bearer token123456');
  assert.equal(patterns.includes('hunter2'), false);
  assert.equal(patterns.includes('kk'), false);
  assert.equal(patterns.includes('token123456'), false);
});

test('日志截断与解析：8 KiB 上限、UTF-8 边界、损坏行与非法级别跳过', () => {
  const long = sanitizeLogLine('中'.repeat(6000), []);
  assert.ok(Buffer.byteLength(long, 'utf8') <= 8192);
  assert.equal(long.includes('�'), false);
  assert.equal(truncateUtf8('abc', 3), 'abc');
  assert.equal(truncateUtf8('中中中', 4), '中');
  const valid = JSON.stringify({ time: 't', level: 'info', source: 'stdout', message: 'ok' });
  const bad = JSON.stringify({ time: 't', level: 'verbose', source: 'stdout', message: 'bad' });
  const parsed = parseLogLines(Buffer.from(`${valid}\nnot-json\n${bad}\n`));
  assert.deepEqual(parsed, [{ time: 't', level: 'info', source: 'stdout', message: 'ok' }]);
  assert.deepEqual([...LOG_LEVELS], ['debug', 'info', 'warn', 'error']);
});

test('日志管理器：单条截断、2 MiB/分钟限速与窗口重置', async (t) => {
  const host = await createPluginHostContext(t);
  const manager = createLogManager({ dataDir: host.dataDir, clock: host.clock.now });
  assert.equal(manager.write('zz-log-rate', 'info', 'log.write', 'x'.repeat(20_000)), true);
  const entries = manager.query('zz-log-rate', {});
  assert.equal(entries.length, 1);
  assert.ok(Buffer.byteLength(entries[0].message, 'utf8') <= 8192);
  let accepted = 0;
  for (let i = 0; i < 300; i += 1) {
    if (manager.write('zz-log-rate2', 'info', 'stdout', 'y'.repeat(8000))) accepted += 1;
  }
  assert.ok(accepted > 200 && accepted < 300, `accepted=${accepted}`);
  assert.equal(manager.write('zz-log-rate2', 'info', 'stdout', 'z'.repeat(8000)), false);
  assert.ok(safeLogBytes('zz-log-rate2', host.dataDir) <= 2 * 1024 * 1024 + 1024);
  host.clock.advance(60_001);
  assert.equal(manager.write('zz-log-rate2', 'info', 'stdout', 'after-window'), true);
});

test('日志流缓冲：多行拆分、stderr 级别、超长无换行截断、flush 落地', async (t) => {
  const host = await createPluginHostContext(t);
  const manager = createLogManager({ dataDir: host.dataDir, clock: host.clock.now });
  manager.feed('zz-log-buf', 'stdout', Buffer.from('one\ntwo\npart'));
  manager.feed('zz-log-buf', 'stderr', Buffer.from('err1\nerr2\n'));
  assert.deepEqual(
    manager.query('zz-log-buf', {}).map((e) => [e.source, e.level, e.message]),
    [
      ['stdout', 'info', 'one'],
      ['stdout', 'info', 'two'],
      ['stderr', 'error', 'err1'],
      ['stderr', 'error', 'err2'],
    ],
  );
  manager.flushStreams('zz-log-buf');
  assert.deepEqual(manager.query('zz-log-buf', {}).at(-1)?.message, 'part');
  const huge = 'q'.repeat(9000);
  manager.feed('zz-log-buf2', 'stdout', Buffer.from(huge));
  manager.flushStreams('zz-log-buf2');
  const stored = manager.query('zz-log-buf2', {});
  assert.equal(stored.length, 1);
  assert.ok(Buffer.byteLength(stored[0].message, 'utf8') <= 8192);
});

test('轮转与留存：最多 4 个轮转文件、7 天清理、目录总量 20 MiB 清理与查询过滤', async (t) => {
  const host = await createPluginHostContext(t);
  const id = 'zz-log-rot';
  const base = logFilePath(host.dataDir, id);
  fs.mkdirSync(path.dirname(base), { recursive: true });
  for (let i = 0; i < 5; i += 1) {
    fs.writeFileSync(base, `base-${i}\n`);
    rotateIfNeeded(host.dataDir, id, LOG_FILE_MAX_BYTES, host.clock.now);
  }
  fs.writeFileSync(base, 'current\n');
  const files = listLogFiles(host.dataDir, id);
  assert.equal(files.length, 5);
  assert.equal(fs.readFileSync(base, 'utf8'), 'current\n');
  assert.equal(fs.readFileSync(`${base}.1`, 'utf8'), 'base-4\n');
  assert.equal(fs.readFileSync(`${base}.4`, 'utf8'), 'base-1\n');
  assert.equal(fs.existsSync(`${base}.5`), false);
  const oldTime = new Date(host.clock.now() - 8 * 24 * 60 * 60 * 1000);
  fs.utimesSync(`${base}.4`, oldTime, oldTime);
  trimLogDirectory(host.dataDir, id, host.clock.now);
  assert.equal(fs.existsSync(`${base}.4`), false);
  const bigId = 'zz-log-big';
  const bigBase = logFilePath(host.dataDir, bigId);
  fs.mkdirSync(path.dirname(bigBase), { recursive: true });
  for (const suffix of ['', '.1', '.2', '.3', '.4']) {
    fs.writeFileSync(`${bigBase}${suffix}`, '');
    fs.truncateSync(`${bigBase}${suffix}`, 5 * 1024 * 1024);
  }
  assert.ok(safeLogBytes(bigId, host.dataDir) > 20 * 1024 * 1024);
  trimLogDirectory(host.dataDir, bigId, host.clock.now);
  assert.ok(safeLogBytes(bigId, host.dataDir) <= 20 * 1024 * 1024);
  assert.equal(fs.existsSync(`${bigBase}.4`), false);
  assert.equal(fs.existsSync(`${bigBase}.1`), true);
});

test('日志查询：默认 200/上限 1000、level/before 过滤与非法级别拒绝', async (t) => {
  const host = await createPluginHostContext(t);
  const id = 'zz-log-query';
  const manager = createLogManager({ dataDir: host.dataDir, clock: host.clock.now });
  for (let i = 0; i < 205; i += 1) {
    const level = i % 2 === 0 ? 'info' : 'warn';
    manager.write(id, level, 'log.write', `m-${i}`);
  }
  const defaults = manager.query(id, {});
  assert.equal(defaults.length, 200);
  assert.equal(defaults[0].message, 'm-5');
  assert.equal(defaults.at(-1)?.message, 'm-204');
  assert.equal(manager.query(id, { limit: 5000 }).length, 205);
  const warns = manager.query(id, { level: 'warn', limit: 7 });
  assert.equal(warns.length, 7);
  assert.ok(warns.every((entry) => entry.level === 'warn'));
  const beforeFuture = manager.query(id, {
    before: new Date(host.clock.now() + 1000).toISOString(),
    limit: 5000,
  });
  assert.equal(beforeFuture.length, 205);
  const beforeNow = manager.query(id, { before: new Date(host.clock.now()).toISOString() });
  assert.equal(beforeNow.length, 0);
  const beforePast = manager.query(id, { before: '2000-01-01T00:00:00.000Z' });
  assert.equal(beforePast.length, 0);
  assert.throws(
    () => queryLogs(host.dataDir, id, { level: 'verbose' }),
    isCode(422, 'invalid_params'),
  );
});
