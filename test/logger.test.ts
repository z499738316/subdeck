import assert from 'node:assert/strict';
import test from 'node:test';

import { createLogger } from '../src/infra/logger.js';

function createSink() {
  const lines: string[] = [];
  return { lines, sink: (line: string) => lines.push(line) };
}

test('createLogger：输出单行 JSON，包含 level/time/message/context', () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  logger.info('hello');

  assert.equal(lines.length, 1);
  assert.equal(lines[0].includes('\n'), false);
  const record = JSON.parse(lines[0]);
  assert.equal(record.level, 'info');
  assert.match(record.time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(record.message, 'hello');
  assert.deepEqual(record.context, {});
});

test('createLogger：requestId/module 提升到顶层，其余字段进入 context', () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  logger.info('request done', {
    requestId: 'req-1',
    module: 'http',
    status: 200,
    nested: { a: 1 },
  });

  const record = JSON.parse(lines[0]);
  assert.equal(record.requestId, 'req-1');
  assert.equal(record.module, 'http');
  assert.deepEqual(record.context, { status: 200, nested: { a: 1 } });
});

test('createLogger：四个级别阈值按 debug < info < warn < error 过滤', () => {
  const cases = [
    { level: 'debug', expected: ['debug', 'info', 'warn', 'error'] },
    { level: 'info', expected: ['info', 'warn', 'error'] },
    { level: 'warn', expected: ['warn', 'error'] },
    { level: 'error', expected: ['error'] },
  ];

  for (const { level, expected } of cases) {
    const { lines, sink } = createSink();
    const logger = createLogger({ level, sink });
    logger.debug('d');
    logger.info('i');
    logger.warn('w');
    logger.error('e');
    assert.deepEqual(
      lines.map((line) => JSON.parse(line).level),
      expected,
    );
  }
});

test('createLogger/setLevel：非法级别抛 RangeError', () => {
  assert.throws(() => createLogger({ level: 'trace', sink: () => {} }), RangeError);

  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  assert.throws(() => logger.setLevel('verbose'), RangeError);
  logger.setLevel('debug');
  logger.debug('after-set-level');
  assert.equal(lines.length, 1);
});

test('脱敏：敏感键在顶层、嵌套对象与数组中全部替换为 [REDACTED]', () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  logger.info('redaction', {
    authorization: 'sentinel-authorization',
    Cookie: 'sentinel-cookie',
    token: 'sentinel-token',
    access_token: 'sentinel-access-token',
    refresh_token: 'sentinel-refresh-token',
    id_token: 'sentinel-id-token',
    api_key: 'sentinel-api-key',
    apikey: 'sentinel-apikey',
    secret: 'sentinel-secret',
    password: 'sentinel-password',
    key: 'sentinel-key',
    apiKey: 'sentinel-camel-api-key',
    keep: 'visible-value',
    nested: {
      authorization: 'sentinel-nested-authorization',
      headers: { 'x-api-key': 'sentinel-header-api-key' },
    },
    list: [{ token: 'sentinel-list-token' }, { deeper: [{ password: 'sentinel-array-password' }] }],
  });

  assert.equal(lines[0].includes('sentinel-'), false);
  const record = JSON.parse(lines[0]);
  assert.equal(record.context.authorization, '[REDACTED]');
  assert.equal(record.context.Cookie, '[REDACTED]');
  assert.equal(record.context.access_token, '[REDACTED]');
  assert.equal(record.context.refresh_token, '[REDACTED]');
  assert.equal(record.context.id_token, '[REDACTED]');
  assert.equal(record.context.apikey, '[REDACTED]');
  assert.equal(record.context.apiKey, '[REDACTED]');
  assert.equal(record.context.nested.headers['x-api-key'], '[REDACTED]');
  assert.equal(record.context.list[1].deeper[0].password, '[REDACTED]');
  assert.equal(record.context.keep, 'visible-value');
});

test('脱敏：Error 记录保留 name/message/stack，隐藏 headers.authorization', () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  const error: Error & { config?: unknown } = new Error('upstream failed');
  error.config = { headers: { authorization: 'Bearer sentinel-bearer' } };
  logger.error(error);

  const record = JSON.parse(lines[0]);
  assert.equal(record.message, 'upstream failed');
  assert.equal(record.context.error.name, 'Error');
  assert.equal(record.context.error.message, 'upstream failed');
  assert.equal(typeof record.context.error.stack, 'string');
  assert.equal(record.context.error.stack.includes('upstream failed'), true);
  assert.equal(record.context.error.config.headers.authorization, '[REDACTED]');
  assert.equal(lines[0].includes('sentinel-bearer'), false);
});

test('脱敏：URL 去掉 userinfo/query/hash，敏感 query 不出现在任意字符串', () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  logger.info('fetch https://user:pass@example.com/path?token=abc&x=1#frag done');
  logger.info('call /api/items?token=abc&limit=2');

  const urlRecord = JSON.parse(lines[0]);
  assert.equal(urlRecord.message, 'fetch https://example.com/path done');
  assert.equal(lines[0].includes('abc'), false);
  assert.equal(lines[0].includes('?token'), false);
  assert.equal(lines[0].includes('user:pass'), false);

  const relativeRecord = JSON.parse(lines[1]);
  assert.equal(relativeRecord.message, 'call /api/items');
  assert.equal(lines[1].includes('abc'), false);
});

test('child：合并绑定字段且不污染父 logger', () => {
  const { lines, sink } = createSink();
  const parent = createLogger({ level: 'debug', sink, base: { service: 'subdeck' } });
  const child = parent.child({ requestId: 'req-1', module: 'http' });

  child.info('from child');
  parent.info('from parent');

  const childRecord = JSON.parse(lines[0]);
  const parentRecord = JSON.parse(lines[1]);
  assert.equal(childRecord.requestId, 'req-1');
  assert.equal(childRecord.module, 'http');
  assert.equal(childRecord.service, 'subdeck');
  assert.equal('requestId' in parentRecord, false);
  assert.equal('module' in parentRecord, false);
  assert.equal(parentRecord.service, 'subdeck');
});

// SEC-P1-01：message / 普通字段 / Error.message / stack / 数组 / 嵌套对象里的
// 内嵌凭证也必须脱敏；只替换凭证值，保留可读结构与非敏感内容。
const INLINE_SECRETS = {
  password: 'sentinel-inline-pass-9f3a',
  passwd: 'sentinel-inline-passwd-9f3a',
  token: 'sentinel-inline-token-9f3a',
  accessToken: 'sentinel-inline-access-9f3a',
  refreshToken: 'sentinel-inline-refresh-9f3a',
  secret: 'sentinel-inline-secret-9f3a',
  apiKey: 'sentinel-inline-apikey-9f3a',
  apikey: 'sentinel-inline-apikey2-9f3a',
  key: 'sentinel-inline-key-9f3a',
  sig: 'sentinel-inline-sig-9f3a',
  signature: 'sentinel-inline-signature-9f3a',
  auth: 'sentinel-inline-auth-9f3a',
};

function assertNoInlineSecrets(output: string) {
  for (const [name, value] of Object.entries(INLINE_SECRETS)) {
    assert.equal(output.includes(value), false, `${name} 的明文进入了日志`);
  }
}

test('字符串内嵌凭证：Authorization Bearer/Basic 只替换值，保留上下文', () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  logger.info(`upstream 401: Authorization: Bearer ${INLINE_SECRETS.token}, retry later`);
  logger.info(`proxy hop: Proxy-Authorization: Basic ${INLINE_SECRETS.key} failed`);

  assertNoInlineSecrets(lines.join('\n'));
  assert.equal(lines[0].includes('upstream 401'), true);
  assert.equal(lines[0].includes('retry later'), true);
  assert.equal(lines[0].includes('Authorization: [REDACTED]'), true);
  assert.equal(lines[1].includes('Proxy-Authorization: [REDACTED]'), true);
  assert.equal(lines[1].includes('proxy hop'), true);
});

test('字符串内嵌凭证：password/token/secret/api_key/sig 等赋值只替换值', () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  logger.info(
    [
      'request failed',
      `password=${INLINE_SECRETS.password}`,
      `passwd=${INLINE_SECRETS.passwd}`,
      `token=${INLINE_SECRETS.token}`,
      `access_token=${INLINE_SECRETS.accessToken}`,
      `refresh_token=${INLINE_SECRETS.refreshToken}`,
      `secret=${INLINE_SECRETS.secret}`,
      `api_key=${INLINE_SECRETS.apiKey}`,
      `apikey=${INLINE_SECRETS.apikey}`,
      `key=${INLINE_SECRETS.key}`,
      `sig=${INLINE_SECRETS.sig}`,
      `signature=${INLINE_SECRETS.signature}`,
      `auth=${INLINE_SECRETS.auth}`,
      'user=alice',
    ].join(' '),
  );

  assertNoInlineSecrets(lines[0]);
  const message = JSON.parse(lines[0]).message;
  assert.equal(message.includes('request failed'), true);
  assert.equal(message.includes('user=alice'), true);
  assert.equal(message.includes('password=[REDACTED]'), true);
  assert.equal(message.includes('access_token=[REDACTED]'), true);
  assert.equal(message.includes('api_key=[REDACTED]'), true);
  assert.equal(message.includes('signature=[REDACTED]'), true);
  assert.equal(message.includes('auth=[REDACTED]'), true);
});

test('字符串内嵌凭证：普通字段、数组元素、嵌套对象与 JSON 体同样脱敏且结构保留', () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  logger.info('payload', {
    note: `callback token=${INLINE_SECRETS.token} done`,
    list: [
      `Authorization: Bearer ${INLINE_SECRETS.key}`,
      { deep: `api_key: ${INLINE_SECRETS.apiKey}` },
    ],
    body: `{"password":"${INLINE_SECRETS.password}","user":"bob"}`,
    keep: 'visible-value',
  });

  assertNoInlineSecrets(lines[0]);
  const record = JSON.parse(lines[0]);
  assert.equal(record.context.keep, 'visible-value');
  assert.equal(record.context.note, 'callback token=[REDACTED] done');
  assert.equal(record.context.list[0], 'Authorization: [REDACTED]');
  assert.equal(record.context.list[1].deep, 'api_key: [REDACTED]');
  assert.deepEqual(JSON.parse(record.context.body), { password: '[REDACTED]', user: 'bob' });
});

test('字符串内嵌凭证：Error message 与 stack 中的凭证被替换且保留诊断信息', () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  const error = new Error(
    `upstream failed password=${INLINE_SECRETS.password} token=${INLINE_SECRETS.token}`,
  );
  logger.error(error);

  assertNoInlineSecrets(lines[0]);
  const record = JSON.parse(lines[0]);
  assert.equal(record.message.includes('upstream failed'), true);
  assert.equal(record.message.includes('password=[REDACTED]'), true);
  assert.equal(record.context.error.message.includes('upstream failed'), true);
  assert.equal(record.context.error.stack.includes('upstream failed'), true);
  assert.equal(record.context.error.stack.includes(INLINE_SECRETS.token), false);
});

test('字符串内嵌凭证：URL userinfo 与敏感 query 参数不落日志', () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  const dbHost = 'db.' + 'internal';
  logger.info(`db postgres://sentinel-user:sentinel-dbpass-9f3a@${dbHost}:5432/app ready`);
  logger.info(
    'callback https://example.com/hook?auth=sentinel-auth-9f3a&sig=sentinel-sig-9f3a&limit=2',
  );
  logger.info('plain /api/items?credential=sentinel-cred-9f3a&x=1');

  const output = lines.join('\n');
  for (const sentinel of [
    'sentinel-user',
    'sentinel-dbpass-9f3a',
    'sentinel-auth-9f3a',
    'sentinel-sig-9f3a',
    'sentinel-cred-9f3a',
  ]) {
    assert.equal(output.includes(sentinel), false, `${sentinel} 的明文进入了日志`);
  }
  assert.equal(lines[0].includes(`postgres://${dbHost}:5432/app ready`), true);
  assert.equal(lines[1].includes('https://example.com/hook'), true);
  assert.equal(lines[2].includes('plain /api/items'), true);
});

test('脱敏：auth/sig/signature/credential 等参数名的大小写与分隔符变体', () => {
  const { lines, sink } = createSink();
  const logger = createLogger({ sink });
  logger.info('variants', {
    auth: INLINE_SECRETS.auth,
    Auth: INLINE_SECRETS.auth,
    'x-auth-token': INLINE_SECRETS.token,
    sig: INLINE_SECRETS.sig,
    signature: INLINE_SECRETS.signature,
    sign: INLINE_SECRETS.sig,
    credential: INLINE_SECRETS.auth,
    credentials: INLINE_SECRETS.auth,
    keep: 'visible-value',
  });

  assertNoInlineSecrets(lines[0]);
  const record = JSON.parse(lines[0]);
  for (const key of [
    'auth',
    'Auth',
    'x-auth-token',
    'sig',
    'signature',
    'sign',
    'credential',
    'credentials',
  ]) {
    assert.equal(record.context[key], '[REDACTED]', `${key} 未脱敏`);
  }
  assert.equal(record.context.keep, 'visible-value');
});
