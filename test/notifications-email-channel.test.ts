/*
 * 邮件（SMTP）通知渠道集成：输入归一化、公开投影、两份投递链与测试通知。
 * 只用本机桩 SMTP 与合成地址，不访问外网、不写仓库数据、不输出密码。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startSmtpStub } from './helpers/smtp-stub-server.ts';
import { normalizeChannelFields } from '../src/modules/b3b/notifications/normalize/index.js';
import {
  NOTIFICATION_EVENTS,
  DEFAULT_CHANNEL_EVENTS,
  RESERVED_WEBHOOK_HEADERS,
  isSupportedType,
  publicChannel,
} from '../src/modules/b3b/notifications/channels.js';
import { clampText } from '../src/modules/b3b/text.js';
import { deliverOnceWithDeps as deliverPrimary } from '../src/modules/notifications/delivery/deliver.js';
import { deliverOnceWithDeps as deliverCopy } from '../src/modules/b3b/notifications/delivery/deliver.js';
import { sendTestNotification } from '../src/modules/b3b/notifications/delivery.js';
import type { ChannelRow, ChannelView } from '../src/modules/b3b/notifications/channels.js';
import type {
  ChannelInput,
  ExistingChannel,
} from '../src/modules/b3b/notifications/normalize/index.js';

type StubPort = { port: number };
type PublicChannelSeam = (
  crypto: { decryptSecret: (payload: string) => string | null },
  row: ChannelRow,
) => ChannelView | null;

const NORMALIZE_DEPS = Object.freeze({
  NOTIFICATION_EVENTS,
  DEFAULT_CHANNEL_EVENTS,
  clampText,
  isSupportedType,
  reservedWebhookHeaders: RESERVED_WEBHOOK_HEADERS,
});
const DELIVERY_DEPS = Object.freeze({ clampText });
const FROM = 'subdeck@example.test';
const TO = 'ops@example.test';

function stubConfig(stub: StubPort, extra: Record<string, unknown> = {}) {
  return {
    host: '127.0.0.1',
    port: stub.port,
    secure: false,
    from: FROM,
    to: [TO],
    ...extra,
  };
}

function normalize(input: ChannelInput, existing: ExistingChannel | null = null) {
  return normalizeChannelFields(input, existing, NORMALIZE_DEPS);
}

function normalizedValue(result: ReturnType<typeof normalize>) {
  const value = result.value;
  assert.ok(value, `归一化必须成功：${result.errors.join('；')}`);
  return value;
}

function emailInput(stub: StubPort, extra: Record<string, unknown> = {}) {
  return {
    type: 'email',
    name: '邮件通知',
    events: ['source_sync_failed'],
    enabled: true,
    host: '127.0.0.1',
    port: stub.port,
    secure: false,
    from: FROM,
    to: [TO],
    ...extra,
  };
}

test('归一化：合法配置、密码留空保留、clearPassword 清除', () => {
  const stub = { port: 2525 };
  const created = normalize(emailInput(stub, { username: 'bot', password: 'pass-123' }));
  assert.deepEqual(created.errors, []);
  assert.equal(normalizedValue(created).type, 'email');
  assert.deepEqual(normalizedValue(created).config, {
    type: 'email',
    host: '127.0.0.1',
    port: 2525,
    secure: false,
    allowInsecureAuth: false,
    username: 'bot',
    password: 'pass-123',
    from: FROM,
    to: [TO],
  });

  const kept = normalize(
    { type: 'email', name: '邮件通知', host: '127.0.0.1', port: 2525, from: FROM, to: [TO] },
    normalizedValue(created),
  );
  assert.deepEqual(kept.errors, []);
  assert.equal(normalizedValue(kept).config.password, 'pass-123');
  assert.equal(normalizedValue(kept).config.username, 'bot');

  const cleared = normalize(
    {
      type: 'email',
      name: '邮件通知',
      host: '127.0.0.1',
      port: 2525,
      from: FROM,
      to: [TO],
      clearPassword: true,
    },
    normalizedValue(created),
  );
  assert.deepEqual(cleared.errors, []);
  assert.equal(normalizedValue(cleared).config.password, undefined);
});

test('归一化：host/port/发件人/收件人/密码用户名校验', () => {
  const stub = { port: 2525 };
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ host: 'smtp://example.test' }, 'SMTP 服务器地址不能包含空白、协议或路径'],
    [{ host: 'bad host' }, 'SMTP 服务器地址不能包含空白、协议或路径'],
    [{ port: 0 }, 'SMTP 端口需为 1–65535 的整数'],
    [{ from: 'not-an-email' }, '发件人不是合法的邮箱地址'],
    [{ to: [] }, '至少填写一个收件邮箱'],
    [{ to: ['a@example.test', 'bad'] }, '收件人不是合法的邮箱地址'],
    [{ password: 'pass-123', username: '' }, '填写 SMTP 密码时必须填写用户名'],
  ];
  for (const [patch, expected] of cases) {
    const result = normalize(emailInput(stub, patch));
    assert.ok(result.errors.includes(expected), `${JSON.stringify(patch)} -> ${result.errors}`);
  }
  const list = normalize(emailInput(stub, { to: `${TO}, second@example.test` }));
  assert.deepEqual(list.errors, []);
  assert.deepEqual(normalizedValue(list).config.to, [TO, 'second@example.test']);
});

test('公开投影：maskedTarget 为 host:port，meta 回显非敏感字段，不返回密码', () => {
  const config = {
    host: '127.0.0.1',
    port: 2525,
    secure: true,
    allowInsecureAuth: false,
    username: 'bot',
    password: 'pass-123',
    from: FROM,
    to: [TO],
  };
  const crypto = { decryptSecret: () => JSON.stringify(config) };
  const view = (publicChannel as PublicChannelSeam)(crypto, {
    id: 1,
    name: '邮件通知',
    type: 'email',
    enabled: 1,
    events: '["source_sync_failed"]',
    config_encrypted: 'cipher',
    last_test_at: '',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  });
  assert.ok(view, '公开投影必须返回渠道视图');
  assert.equal(view.maskedTarget, '127.0.0.1:2525');
  assert.equal(view.hasSecret, true);
  assert.equal(view.meta.host, '127.0.0.1');
  assert.equal(view.meta.port, 2525);
  assert.equal(view.meta.secure, true);
  assert.equal(view.meta.username, 'bot');
  assert.equal(view.meta.from, FROM);
  assert.deepEqual(view.meta.to, [TO]);
  assert.equal('password' in view.meta, false);
  assert.ok(!JSON.stringify(view).includes('pass-123'));
});

test('两份投递链均通过 SMTP 发出邮件', async () => {
  for (const deliver of [deliverPrimary, deliverCopy]) {
    const stub = await startSmtpStub();
    try {
      const result = await deliver(DELIVERY_DEPS, {
        channel: { type: 'email', config: stubConfig(stub) },
        payload: { title: '邮件主题', message: '邮件正文' },
      });
      assert.equal(result.ok, true, result.message);
      const session = stub.sessions[0];
      assert.equal(session.recipients[0], `<${TO}>`);
      assert.ok(session.mail.includes('Subject:'));
    } finally {
      await stub.close();
    }
  }
});

test('测试通知：成功与 SMTP 失败均返回结构化文案且不含密码', async () => {
  const stub = await startSmtpStub();
  try {
    const ok = await sendTestNotification({
      channel: { type: 'email', config: stubConfig(stub) },
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.message, '测试通知已发送');
  } finally {
    await stub.close();
  }

  const failed = await sendTestNotification({
    channel: {
      type: 'email',
      config: stubConfig({ port: 1 }, { username: 'bot', password: 'secret-pass' }),
    },
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.errorKind, 'connect');
  assert.ok(!failed.message.includes('secret-pass'));
});

test('测试通知：无 STARTTLS 且有密码返回 tls 固定文案，不发送凭据', async () => {
  const stub = await startSmtpStub({ auth: { user: 'bot', password: 'secret-pass' } });
  try {
    const result = await sendTestNotification({
      channel: {
        type: 'email',
        config: stubConfig(stub, { username: 'bot', password: 'secret-pass' }),
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.errorKind, 'tls');
    assert.equal(result.message, '测试失败：SMTP 服务器不支持 STARTTLS，已拒绝明文发送密码');
    assert.ok(!stub.sessions[0].commands.some((line: string) => line.startsWith('AUTH ')));
    assert.ok(!JSON.stringify(result).includes('secret-pass'));
  } finally {
    await stub.close();
  }
});
