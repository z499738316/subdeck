import assert from 'node:assert/strict';
import test from 'node:test';

import { createLogger, errText, moduleLogger, redactUrls } from '../src/infra/logger.js';

type ErrorSample = { message?: unknown; code?: unknown };

// 旧表达式原样保留作 oracle（S3-6b 各文件副本，base d89bc4e），统一函数必须逐字节一致。
const OLD_URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
// eslint-disable-next-line no-control-regex -- oracle 复刻旧 clampText 的 C0/DEL 匹配
const OLD_CONTROL_RE = /[\u0000-\u001f\u007f]/g;
const oldClampText = (value: unknown, max: number) =>
  String(value ?? '')
    .replace(OLD_CONTROL_RE, ' ')
    .trim()
    .slice(0, max);
const oldV1 = (err: ErrorSample) =>
  String(err?.message ?? err)
    .replace(OLD_URL_RE, '[url]')
    .slice(0, 200);
const oldV2 = (err: ErrorSample) =>
  oldClampText(String(err?.message ?? err).replace(OLD_URL_RE, '[url]'), 200);
const oldV3 = (err: ErrorSample) =>
  String(err?.code || err?.message || 'unknown')
    .replace(OLD_URL_RE, '[url]')
    .slice(0, 200);
const oldV4 = (text: unknown, max: number) =>
  String(text ?? '')
    .replace(OLD_URL_RE, '[url]')
    .slice(0, max);

const TEXTS = [
  'connect https://example.invalid/a?token=s36b2-secret failed',
  'http://example.invalid/x',
  'postgres://user:pass@db.invalid:5432/app 拒绝连接',
  'ftp://files.invalid/pub/a.txt',
  'two https://a.invalid/1 and http://b.invalid/2?sig=s36b2',
  '失败：https://a.invalid/path，请重试。',
  'see (https://a.invalid/x), then.',
  'ctl https://a.invalid/p\u0001q tail\u0002',
  '  \t padded https://a.invalid/x \n ',
  'a'.repeat(199),
  'a'.repeat(200),
  'a'.repeat(201),
  'b'.repeat(500),
  'b'.repeat(501),
  `${'c'.repeat(199)}😀tail`,
  `${'c'.repeat(499)}😀tail`,
  '',
];

function errorSamples(): unknown[] {
  const samples = [];
  for (const text of TEXTS) {
    samples.push(new Error(text), text);
  }
  const withCode: Error & { code?: string } = new Error('boom https://a.invalid/x');
  withCode.code = 'ECONNRESET';
  const urlCode: Error & { code?: string } = new Error('m');
  urlCode.code = 'E https://a.invalid/c';
  samples.push(
    null,
    undefined,
    0,
    42,
    Number.NaN,
    { a: 1 },
    { message: 123 },
    { message: { nested: true } },
    { message: null },
    new Error(''),
    withCode,
    urlCode,
    { code: '' },
    Symbol.for('s36b2').description,
  );
  return samples;
}

test('errText 默认 = V1（去 URL、截 200），覆盖 URL/超长/非 Error', () => {
  for (const err of errorSamples() as ErrorSample[]) {
    assert.equal(errText(err), oldV1(err), String(err?.message ?? err));
  }
});

test('errText stripControl = V2（去 URL → 控制字符换空格 → trim → 截 200）', () => {
  for (const err of errorSamples() as ErrorSample[]) {
    assert.equal(errText(err, { stripControl: true }), oldV2(err), String(err?.message ?? err));
  }
  // URL 正则先吞掉控制字符：顺序不可换。
  assert.equal(
    errText('x https://a.invalid/p\u0001q y' as ErrorSample, { stripControl: true }),
    'x [url] y',
  );
});

test('redactUrls = V3（调用处保留 code 优先取值）与 V4（200/500 上限）', () => {
  for (const err of errorSamples() as ErrorSample[]) {
    assert.equal(redactUrls(err?.code || err?.message || 'unknown'), oldV3(err));
  }
  for (const text of [...TEXTS, null, undefined, 0, 12.5, { a: 1 }]) {
    assert.equal(redactUrls(text), oldV4(text, 200));
    assert.equal(redactUrls(text, 500), oldV4(text, 500));
    // substore-embedded 重启失败：旧写法 urlFree(x).slice(0, 200)。
    assert.equal(redactUrls(text, 200), oldV4(text, 500).slice(0, 200));
  }
});

test('errText 显式 max 与边界', () => {
  assert.equal(errText(new Error('a'.repeat(300)), { max: 10 }), 'a'.repeat(10));
  assert.equal(errText(new Error('a'.repeat(201))).length, 200);
  assert.equal(errText(null), 'null');
  assert.equal(errText(undefined), 'undefined');
  assert.equal(redactUrls(null), '');
});

function collect() {
  const lines: Record<string, unknown>[] = [];
  return { lines, sink: (line: string) => lines.push(JSON.parse(line)) };
}

test('moduleLogger：不传 logger 时新建默认 logger 且 module 正确', () => {
  const writes: string[] = [];
  const original = process.stdout.write;
  process.stdout.write = (chunk) => {
    writes.push(String(chunk));
    return true;
  };
  try {
    moduleLogger('s36b2-default').info('hi');
    moduleLogger('s36b2-undef', undefined).info('hi');
  } finally {
    process.stdout.write = original;
  }
  assert.deepEqual(
    writes.map((line) => JSON.parse(line).module),
    ['s36b2-default', 's36b2-undef'],
  );
});

test('moduleLogger：注入 sink logger 用源码 module；已带 module 时被覆盖', () => {
  const { lines, sink } = collect();
  moduleLogger('db', createLogger({ sink })).warn('a', { n: 1 });
  moduleLogger('db', createLogger({ sink }).child({ module: 'other' })).warn('b');
  moduleLogger('db', moduleLogger('db', createLogger({ sink }))).info('c');
  assert.deepEqual(
    lines.map((record) => [record.level, record.message, record.module]),
    [
      ['warn', 'a', 'db'],
      ['warn', 'b', 'db'],
      ['info', 'c', 'db'],
    ],
  );
  assert.deepEqual(lines[0].context, { n: 1 });
});

test('裸 pat_ 令牌在日志文本与上下文中被脱敏', () => {
  const { lines, sink } = collect();
  const token = `pat_${'A'.repeat(48)}`;
  createLogger({ sink }).info(`调用 ${token} 失败`, { note: token });
  const text = JSON.stringify(lines);
  assert.equal(text.includes(token), false);
  assert.match(text, /pat_\[REDACTED\]/);
});

test('裸 pat_ 令牌在 URL/query 与 Authorization header 文本中也被脱敏', () => {
  const { lines, sink } = collect();
  const token = `pat_${'B'.repeat(48)}`;
  createLogger({ sink }).info(
    `GET https://hook.invalid/x?access_token=${token} Authorization: Bearer ${token}`,
  );
  const text = JSON.stringify(lines);
  assert.equal(text.includes(token), false);
});

test('moduleLogger 与旧 scoped(logger) 输出逐字段一致（去 time）', () => {
  const oldScoped = (logger: ReturnType<typeof createLogger>) => logger.child({ module: 'notify' });
  const a = collect();
  const b = collect();
  const err = new Error('send https://hook.invalid/s36b2?key=x failed');
  oldScoped(createLogger({ sink: a.sink })).warn('发送任务异常', { error: oldV1(err) });
  moduleLogger('notify', createLogger({ sink: b.sink })).warn('发送任务异常', {
    error: errText(err),
  });
  const strip = (record: Record<string, unknown>) => {
    const rest = { ...record };
    delete rest.time;
    return rest;
  };
  assert.deepEqual(b.lines.map(strip), a.lines.map(strip));
});
