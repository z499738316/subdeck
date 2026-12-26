/*
 * SMTP → nodemailer（4.13.0）行为矩阵：隐式 TLS / STARTTLS、认证机制与失败文案、
 * 凭据不泄漏、10 秒总 deadline、地址与正文边界、邮件编码与 nodemailer 选项契约。
 * 只连 127.0.0.1 随机端口、合成证书与合成地址；不访问外网、不发真实邮件。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  SMTP_TIMEOUT_MS,
  buildMailOptions,
  buildTransportOptions,
  sendSmtpMail,
} from '../src/modules/notifications/delivery/smtp.js';
import { createTestCert, opensslAvailable, withTlsCa } from './helpers/outbound-testkit.ts';
import { startSmtpStub } from './helpers/smtp-stub-server.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HAS_OPENSSL = opensslAvailable();
const FROM = 'subdeck@example.test';
const TO = 'ops@example.test';
const USERNAME = 'bot';
const PASSWORD = 'secret-pass-123';
const AUTH_FAILED = 'SMTP 认证失败，请检查用户名与密码';
const AUTH_UNAVAILABLE = 'SMTP 服务器不支持可用的认证方式';
const STARTTLS_REQUIRED = 'SMTP 服务器不支持 STARTTLS，已拒绝明文发送密码';
const KINDS = new Set([
  'invalid_url',
  'auth',
  'tls',
  'timeout',
  'dns',
  'connect',
  'invalid_response',
  'too_large',
  'smtp',
]);
const pems = HAS_OPENSSL
  ? createTestCert('IP:127.0.0.1,DNS:localhost,DNS:smtp.example.test')
  : null;
const skipTls = HAS_OPENSSL ? false : 'openssl 不可用';

// 批次 10j：证书仅在 openssl 可用时装配；缺失即失败（与直接解引用等价的显式守卫）。
function requirePems(): NonNullable<typeof pems> {
  assert.ok(pems, '测试证书不可用');
  return pems;
}
test.after(() => pems?.cleanup());

type SmtpCommandLogItem = { line: string; tls: boolean };
type SmtpSession = {
  commands: string[];
  commandLog: SmtpCommandLogItem[];
  recipients: string[];
  mail: string;
  authenticated: boolean;
  tls: boolean;
  delivered: boolean;
  finalDotAt: number;
  lateReplyAt: number;
  closedAt: number;
};
type SmtpStub = Omit<Awaited<ReturnType<typeof startSmtpStub>>, 'sessions'> & {
  sessions: SmtpSession[];
};
type TransportOptions = {
  secure: boolean;
  requireTLS: boolean;
  ignoreTLS: boolean;
  opportunisticTLS: boolean;
  name: string;
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
  dnsTimeout: number;
  tls?: { servername: string };
  auth?: { user: string; pass: string };
  forceAuth?: boolean;
  customAuth?: { PLAIN: (...args: never[]) => unknown };
  [key: string]: unknown;
};

function config(stub: SmtpStub, extra: Record<string, unknown> = {}) {
  return { host: '127.0.0.1', port: stub.port, secure: false, from: FROM, to: [TO], ...extra };
}

async function withTestCa(run: () => Promise<unknown>) {
  const patched = withTlsCa(requirePems().cert);
  try {
    return await run();
  } finally {
    patched.restore();
  }
}

function headerBlock(mail: string) {
  const split = mail.indexOf('\r\n\r\n');
  assert.ok(split > 0, '邮件必须包含头/正文分隔');
  return mail.slice(0, split);
}

function bodyText(mail: string) {
  const split = mail.indexOf('\r\n\r\n');
  const body = mail.slice(split + 4).replace(/\r\n/g, '');
  return Buffer.from(body, 'base64').toString('utf8');
}

function rawHeader(headers: string, name: string) {
  const lines = headers.split('\r\n');
  const index = lines.findIndex((line) => line.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  if (index < 0) return '';
  const parts = [lines[index]];
  for (let i = index + 1; i < lines.length && /^[ \t]/.test(lines[i]); i += 1) parts.push(lines[i]);
  return parts.join('\r\n');
}

function decodedSubject(headers: string) {
  const raw = rawHeader(headers, 'Subject')
    .replace(/^Subject:\s*/i, '')
    .replace(/\r\n[ \t]+/g, ' ');
  const words = raw.match(/=\?UTF-8\?B\?[^?]*\?=/gi) || [];
  if (!words.length) return raw;
  return words.map((word) => Buffer.from(word.slice(10, -2), 'base64').toString('utf8')).join('');
}

function assertNoLeak(payload: unknown, values: string[]) {
  const text = JSON.stringify(payload);
  for (const value of values) assert.ok(!text.includes(value), `结果不得包含 ${value}`);
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000, intervalMs = 10) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return predicate();
}

test('AC-01 配置校验：host/port/from/to 非法或注入时不建立连接', async () => {
  const stub: SmtpStub = await startSmtpStub();
  try {
    const base = config(stub);
    const cases = [
      { host: '' },
      { host: 'smtp://example.test' },
      { host: 'bad host' },
      { port: 0 },
      { port: 70000 },
      { port: 1.5 },
      { from: 'not-an-email' },
      { from: `${'a'.repeat(250)}@example.test` },
      { from: 'a@example.test\r\nRCPT TO:<victim@example.test>' },
      { to: [] },
      { to: ['ops@example.test', 'bad'] },
      { to: ['a@example.test\r\nBcc: victim@example.test'] },
      { to: Array.from({ length: 11 }, (_, index) => `a${index}@example.test`) },
    ];
    for (const patch of cases) {
      const result = await sendSmtpMail({
        config: { ...base, ...patch },
        title: '注入',
        message: 'ok',
      });
      assert.equal(result.ok, false, JSON.stringify(patch));
      assert.equal(result.kind, 'invalid_url', JSON.stringify(patch));
      assert.ok(['SMTP 配置不完整', 'SMTP 地址无效'].includes(result.message), result.message);
      assert.equal(result.status, 0);
    }
    assert.equal(stub.sessions.length, 0, '非法地址不得触达 SMTP 服务器');
  } finally {
    await stub.close();
  }
});

test(
  'AC-02 隐式 TLS：受信证书成功、IP 不发 SNI、host 发 SNI、坏证书 tls 且不发命令',
  { skip: skipTls },
  async () => {
    const stub: SmtpStub = await startSmtpStub({ secure: true, tls: pems });
    try {
      await withTestCa(async () => {
        const ipResult = await sendSmtpMail({
          config: config(stub, { secure: true }),
          title: 'TLS',
          message: 'ok',
        });
        assert.deepEqual(ipResult, { ok: true, kind: '', status: 0, message: '' });
        assert.equal(stub.sessions[0].tls, true);
        assert.ok(stub.sessions[0].commands.includes('DATA'));
        assert.equal(stub.sessions[0].mail.length > 0, true);
        assert.deepEqual(stub.sni, [], 'IP host 不发 SNI');

        const hostResult = await sendSmtpMail({
          config: { ...config(stub, { secure: true }), host: 'localhost' },
          title: 'TLS',
          message: 'ok',
        });
        assert.equal(hostResult.ok, true, hostResult.message);
        assert.deepEqual(stub.sni, ['localhost'], '非 IP host 用 host 做 SNI');
      });
    } finally {
      await stub.close();
    }

    const badStub: SmtpStub = await startSmtpStub({ secure: true, tls: pems });
    try {
      const bad = await sendSmtpMail({
        config: config(badStub, { secure: true }),
        title: 'TLS',
        message: 'ok',
      });
      assert.equal(bad.ok, false);
      assert.equal(bad.kind, 'tls');
      assert.equal(bad.message, 'TLS 握手失败');
      assert.equal(badStub.sessions.length, 0, '握手失败不得进入 SMTP 会话');
    } finally {
      await badStub.close();
    }
  },
);

test('AC-03 STARTTLS：升级后才 AUTH/MAIL/DATA，匿名与认证均成功', { skip: skipTls }, async () => {
  const stub: SmtpStub = await startSmtpStub({
    starttls: true,
    tls: pems,
    auth: { user: USERNAME, password: PASSWORD },
  });
  try {
    await withTestCa(async () => {
      const anonymous = await sendSmtpMail({
        config: config(stub),
        title: 'STARTTLS',
        message: 'anon',
      });
      assert.equal(anonymous.ok, true, anonymous.message);
      const log = stub.sessions[0].commandLog;
      const upgrade = log.findIndex((item) => item.line === 'STARTTLS');
      assert.ok(upgrade > 0, '必须发送 STARTTLS');
      assert.deepEqual(
        log.slice(0, upgrade).map((item) => item.line),
        ['EHLO subdeck.local'],
      );
      assert.ok(log.slice(0, upgrade).every((item) => item.tls === false));
      assert.ok(
        log.slice(upgrade + 1).every((item) => item.tls === true),
        '升级后所有命令必须在 TLS 内',
      );
      assert.equal(log[upgrade + 1].line, 'EHLO subdeck.local');
      assert.ok(stub.sessions[0].mail.length > 0);

      const authenticated = await sendSmtpMail({
        config: config(stub, { username: USERNAME, password: PASSWORD }),
        title: 'STARTTLS',
        message: 'auth',
      });
      assert.equal(authenticated.ok, true, authenticated.message);
      const second = stub.sessions[1].commandLog;
      const authLine = second.find((item) => item.line.startsWith('AUTH '));
      assert.ok(authLine && authLine.tls === true, 'AUTH 必须在 TLS 内');
      assert.equal(stub.sessions[1].authenticated, true);
    });
  } finally {
    await stub.close();
  }

  const badStub: SmtpStub = await startSmtpStub({ starttls: true, tls: pems });
  try {
    const bad = await sendSmtpMail({ config: config(badStub), title: 'STARTTLS', message: 'bad' });
    assert.equal(bad.kind, 'tls');
    assert.equal(bad.message, 'TLS 握手失败');
    assert.ok(
      !badStub.sessions[0].commands.some(
        (line) => line.startsWith('AUTH ') || line.startsWith('MAIL FROM:'),
      ),
    );
  } finally {
    await badStub.close();
  }
});

test('AC-04 无 STARTTLS + 密码 + 未允许明文：tls 固定文案且不发凭据/邮件', async () => {
  const stub: SmtpStub = await startSmtpStub({ auth: { user: USERNAME, password: PASSWORD } });
  try {
    const result = await sendSmtpMail({
      config: config(stub, { username: USERNAME, password: PASSWORD }),
      title: '明文',
      message: 'ok',
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'tls');
    assert.equal(result.message, STARTTLS_REQUIRED);
    assert.deepEqual(stub.sessions[0].commands, ['EHLO subdeck.local', 'STARTTLS']);
    assert.equal(stub.sessions[0].mail, '');
    assertNoLeak(result, [PASSWORD, USERNAME, 'AUTH PLAIN']);
  } finally {
    await stub.close();
  }
});

test('AC-05 allowInsecureAuth：明文 PLAIN/LOGIN 均放行并成功', async () => {
  for (const mechanism of ['PLAIN', 'LOGIN']) {
    const stub: SmtpStub = await startSmtpStub({
      auth: { user: USERNAME, password: PASSWORD },
      mechanisms: [mechanism],
    });
    try {
      const result = await sendSmtpMail({
        config: config(stub, { username: USERNAME, password: PASSWORD, allowInsecureAuth: true }),
        title: '明文认证',
        message: 'ok',
      });
      assert.equal(result.ok, true, `${mechanism}: ${result.message}`);
      assert.equal(stub.sessions[0].authenticated, true);
      assert.ok(!stub.sessions[0].commands.some((line) => line === 'STARTTLS'));
      const authLine = stub.sessions[0].commandLog.find((item) => item.line.startsWith('AUTH '));
      assert.ok(authLine && authLine.tls === false, 'allowInsecureAuth 下认证在明文连接内');
    } finally {
      await stub.close();
    }
  }
});

test('AC-06/07 认证：未通告机制不发送凭据；535/534 固定 auth 文案且不泄漏', async () => {
  const noAuth: SmtpStub = await startSmtpStub({
    auth: { user: USERNAME, password: PASSWORD },
    advertiseAuth: false,
  });
  try {
    const result = await sendSmtpMail({
      config: config(noAuth, { username: USERNAME, password: PASSWORD, allowInsecureAuth: true }),
      title: '认证',
      message: 'ok',
    });
    assert.equal(result.kind, 'auth');
    assert.equal(result.message, AUTH_UNAVAILABLE);
    assert.deepEqual(
      noAuth.sessions[0].commands,
      ['EHLO subdeck.local'],
      '未通告机制不得发送 AUTH',
    );
    assert.equal(noAuth.sessions[0].mail, '');
    assertNoLeak(result, [PASSWORD, USERNAME]);
  } finally {
    await noAuth.close();
  }

  for (const code of [535, 534]) {
    const stub: SmtpStub = await startSmtpStub({
      auth: { user: USERNAME, password: 'other-password' },
      failAuth: true,
      authFailCode: code,
      authFailText: `5.7.8 password ${PASSWORD} rejected for ${USERNAME}`,
    });
    try {
      const result = await sendSmtpMail({
        config: config(stub, { username: USERNAME, password: PASSWORD, allowInsecureAuth: true }),
        title: '认证失败',
        message: 'ok',
      });
      assert.equal(result.ok, false);
      assert.equal(result.kind, 'auth');
      assert.equal(result.message, AUTH_FAILED);
      assert.equal(stub.sessions[0].mail, '');
      const token = Buffer.from(`\0${USERNAME}\0${PASSWORD}`, 'utf8').toString('base64');
      assertNoLeak(result, [PASSWORD, USERNAME, token, '5.7.8', 'AUTH PLAIN']);
    } finally {
      await stub.close();
    }
  }
});

test('AC-08 连接拒绝与 DNS 解析失败：单次调用固定类别与文案、不抛异常（重试由 dispatcher 负责）', async () => {
  const stub: SmtpStub = await startSmtpStub();
  const port = stub.port;
  await stub.close();
  const refused = await sendSmtpMail({
    config: { host: '127.0.0.1', port, secure: false, from: FROM, to: [TO] },
    title: 'connect',
    message: 'ok',
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.kind, 'connect');
  assert.equal(refused.message, '连接失败');
  assert.equal(refused.status, 0);

  const dns = await sendSmtpMail({
    config: { host: 'no-such-mail-host.invalid', port: 25, secure: false, from: FROM, to: [TO] },
    title: 'dns',
    message: 'ok',
  });
  assert.equal(dns.ok, false);
  assert.equal(dns.kind, 'dns');
  assert.equal(dns.message, 'DNS 解析失败');
  assert.equal(dns.status, 0);
});

test('AC-09 deadline：过期立即 timeout；静默/停摆服务器在期限+1s 内 timeout', async () => {
  const past = await sendSmtpMail({
    config: { host: '127.0.0.1', port: 1, secure: false, from: FROM, to: [TO] },
    title: 'timeout',
    message: 'ok',
    deadline: Date.now() - 1,
  });
  assert.equal(past.kind, 'timeout');
  assert.equal(past.message, '连接超时');

  const silent: SmtpStub = await startSmtpStub({ silent: true });
  try {
    const started = Date.now();
    const result = await sendSmtpMail({
      config: config(silent),
      title: 'timeout',
      message: 'ok',
      deadline: Date.now() + 300,
    });
    const elapsed = Date.now() - started;
    assert.equal(result.kind, 'timeout');
    assert.ok(elapsed >= 250 && elapsed <= 1300, `静默桩超时耗时 ${elapsed}ms`);
  } finally {
    await silent.close();
  }

  const stalled: SmtpStub = await startSmtpStub({ stallEhlo: true });
  try {
    const started = Date.now();
    const result = await sendSmtpMail({
      config: config(stalled),
      title: 'timeout',
      message: 'ok',
      deadline: Date.now() + 300,
    });
    const elapsed = Date.now() - started;
    assert.equal(result.kind, 'timeout');
    assert.ok(elapsed <= 1300, `EHLO 停摆超时耗时 ${elapsed}ms`);
  } finally {
    await stalled.close();
  }
});

test('AC-09 deadline 中止在途连接：持续发数据的服务器超时后 socket 关闭', async () => {
  // 问候后持续发送空行且不应答 EHLO，客户端 socket 不活动计时被反复重置。
  // 修复前外层 race 返回 timeout 但 transport.close() 不拆在途连接，socket 会一直存活。
  const chatty: SmtpStub = await startSmtpStub({ stallEhlo: true, chatty: true });
  try {
    const started = Date.now();
    const result = await sendSmtpMail({
      config: config(chatty),
      title: '超时中止',
      message: 'ok',
      deadline: Date.now() + 300,
    });
    const returnedAt = Date.now();
    assert.equal(result.kind, 'timeout');
    assert.equal(result.message, '连接超时');
    assert.ok(returnedAt - started <= 1300, `deadline 返回耗时 ${returnedAt - started}ms`);
    assert.ok(
      await waitFor(() => chatty.openSockets() === 0, 1000),
      'deadline 返回后底层 socket 必须在有限时间内关闭',
    );
    const session = chatty.sessions[0];
    assert.ok(session.closedAt > 0, '桩必须观察到 socket 关闭');
    assert.ok(
      session.closedAt - started <= 1300,
      `socket 关闭时间 ${session.closedAt - started}ms`,
    );
    assert.equal(session.mail, '');
    assert.equal(session.delivered, false);
    assert.deepEqual(session.commands, ['EHLO subdeck.local'], '超时后不得继续投递');
  } finally {
    await chatty.close();
  }
});

test('AC-09 deadline 中止停滞的 DATA：超时后补发的 250 不完成投递', async () => {
  // 停滞在 DATA 且持续发空行，服务器在 deadline 之后才补发 250。
  // 修复后客户端已在 deadline 销毁连接，补发的 250 不可能完成投递。
  const stalledData: SmtpStub = await startSmtpStub({
    stallData: true,
    lateDataReplyMs: 1200,
    chatty: true,
  });
  try {
    const started = Date.now();
    const result = await sendSmtpMail({
      config: config(stalledData),
      title: 'DATA 停滞',
      message: 'ok',
      deadline: Date.now() + 400,
    });
    const returnedAt = Date.now();
    assert.equal(result.kind, 'timeout');
    assert.equal(result.message, '连接超时');
    assert.ok(returnedAt - started <= 1500, `deadline 返回耗时 ${returnedAt - started}ms`);
    const session = stalledData.sessions[0];
    assert.ok(
      await waitFor(() => session.finalDotAt > 0, 1000),
      '客户端应已把 DATA 正文发到服务器',
    );
    assert.ok(
      await waitFor(() => stalledData.openSockets() === 0, 1000),
      'deadline 返回后底层 socket 必须在有限时间内关闭',
    );
    assert.ok(session.closedAt > 0, '桩必须观察到 socket 关闭');
    assert.ok(
      session.closedAt - started <= 1000,
      `socket 应在 deadline 附近关闭（实际 ${session.closedAt - started}ms）`,
    );
    assert.ok(
      await waitFor(() => session.lateReplyAt > 0, 3000),
      '服务器应在 deadline 之后补发 250',
    );
    assert.ok(
      session.closedAt < session.lateReplyAt,
      '客户端 socket 必须在服务器补发 250 之前关闭',
    );
    assert.equal(session.mail, '', '停滞的 DATA 不得提交邮件');
    assert.equal(session.delivered, false);
    assert.equal(stalledData.openSockets(), 0);
    assert.deepEqual(session.commands, [
      'EHLO subdeck.local',
      `MAIL FROM:<${FROM}>`,
      `RCPT TO:<${TO}>`,
      'DATA',
    ]);
  } finally {
    await stalledData.close();
  }
});

test(
  'AC-09 默认调用在 10 秒内返回 timeout（无 30s/120s/600s 默认等待）',
  { timeout: 15_000 },
  async () => {
    const silent: SmtpStub = await startSmtpStub({ silent: true });
    try {
      const started = Date.now();
      const result = await sendSmtpMail({
        config: config(silent),
        title: '默认超时',
        message: 'ok',
      });
      const elapsed = Date.now() - started;
      assert.equal(result.kind, 'timeout');
      assert.ok(elapsed >= 9_000 && elapsed <= 11_500, `默认 deadline 耗时 ${elapsed}ms`);
    } finally {
      await silent.close();
    }
  },
);

test('AC-10 响应异常：格式错误 invalid_response；MAIL/RCPT/DATA 5xx 为 smtp 且不回显原文', async () => {
  const invalid: SmtpStub = await startSmtpStub({ greeting: 'HELLO there\r\n' });
  try {
    const result = await sendSmtpMail({ config: config(invalid), title: '异常', message: 'ok' });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'invalid_response');
    assert.equal(result.message, 'SMTP 响应格式错误');
    assertNoLeak(result, ['HELLO there']);
  } finally {
    await invalid.close();
  }

  const longStub: SmtpStub = await startSmtpStub({ greeting: `220 ${'x'.repeat(20 * 1024)}\r\n` });
  try {
    const result = await sendSmtpMail({ config: config(longStub), title: '长响应', message: 'ok' });
    assert.equal(result.ok, true, '不再保留 16 KiB 响应硬上限（nodemailer 1 MiB 内正常解析）');
  } finally {
    await longStub.close();
  }

  const mailReject: SmtpStub = await startSmtpStub({ rejectMail: true });
  try {
    const result = await sendSmtpMail({ config: config(mailReject), title: 'MAIL', message: 'ok' });
    assert.equal(result.kind, 'smtp');
    assert.equal(result.message, 'SMTP 服务器返回 550');
    assertNoLeak(result, ['Sender rejected']);
    assert.equal(mailReject.sessions[0].mail, '');
  } finally {
    await mailReject.close();
  }

  const dataReject: SmtpStub = await startSmtpStub({ rejectData: true });
  try {
    const result = await sendSmtpMail({ config: config(dataReject), title: 'DATA', message: 'ok' });
    assert.equal(result.kind, 'smtp');
    assert.equal(result.message, 'SMTP 服务器返回 554');
    assert.equal(dataReject.sessions[0].mail, '');
  } finally {
    await dataReject.close();
  }

  const rcptReject: SmtpStub = await startSmtpStub({ rejectRecipient: TO });
  try {
    const result = await sendSmtpMail({ config: config(rcptReject), title: 'RCPT', message: 'ok' });
    assert.equal(result.kind, 'smtp');
    assert.equal(result.message, 'SMTP 服务器返回 550');
    assert.equal(rcptReject.sessions[0].mail, '');
  } finally {
    await rcptReject.close();
  }
});

test('AC-10/06-decision-01 多收件人部分拒绝：固定文案、不含地址、已接受者可能收到', async () => {
  const stub: SmtpStub = await startSmtpStub({ rejectRecipients: ['bad@example.test'] });
  try {
    const result = await sendSmtpMail({
      config: { ...config(stub), to: ['good@example.test', 'bad@example.test'] },
      title: '部分拒绝',
      message: 'ok',
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'smtp');
    assert.equal(result.message, 'SMTP 部分收件人被拒绝');
    assert.deepEqual(stub.sessions[0].recipients, ['<good@example.test>']);
    assert.ok(stub.sessions[0].mail.length > 0, '已接受收件人可能收到（06-decision-01）');
    assertNoLeak(result, ['good@example.test', 'bad@example.test']);
  } finally {
    await stub.close();
  }

  const all: SmtpStub = await startSmtpStub({
    rejectRecipients: ['a@example.test', 'b@example.test'],
  });
  try {
    const result = await sendSmtpMail({
      config: { ...config(all), to: ['a@example.test', 'b@example.test'] },
      title: '全部拒绝',
      message: 'ok',
    });
    assert.equal(result.kind, 'smtp');
    assert.equal(result.message, 'SMTP 服务器返回 550');
    assert.equal(all.sessions[0].mail, '');
  } finally {
    await all.close();
  }
});

test('AC-11 正文上限：恰好 192 KiB 尝试发送，超出不建立连接', async () => {
  const stub: SmtpStub = await startSmtpStub();
  try {
    const limit = 192 * 1024;
    const exact = await sendSmtpMail({
      config: config(stub),
      title: '',
      message: 'x'.repeat(limit),
    });
    assert.equal(exact.ok, true, exact.message);
    assert.equal(stub.sessions.length, 1);
    assert.ok(stub.sessions[0].mail.length > 0);

    const over = await sendSmtpMail({
      config: config(stub),
      title: '',
      message: 'x'.repeat(limit + 1),
    });
    assert.equal(over.ok, false);
    assert.equal(over.kind, 'too_large');
    assert.equal(over.message, '响应过大');
    assert.equal(stub.sessions.length, 1, '超限不得新建连接');
  } finally {
    await stub.close();
  }
});

test('AC-12 邮件编码：UTF-8 标题 B 编码、正文 base64、结构与标题清洗', async () => {
  const stub: SmtpStub = await startSmtpStub();
  try {
    const title = '测试通知';
    const message = '第一行\n第二行';
    const result = await sendSmtpMail({ config: config(stub), title, message });
    assert.equal(result.ok, true, result.message);
    const mail = stub.sessions[0].mail;
    const headers = headerBlock(mail);
    assert.match(headers, /Subject: =\?UTF-8\?B\?/);
    assert.equal(decodedSubject(headers), title);
    // nodemailer 11 起 SMTP DATA 正文行结尾规范为 CRLF（RFC 5321 口径）。
    assert.equal(bodyText(mail), '测试通知\r\n\r\n第一行\r\n第二行');
    assert.match(headers, /Content-Type: text\/plain; charset=utf-8/i);
    assert.match(headers, /Content-Transfer-Encoding: base64/i);
    assert.match(headers, new RegExp(`From: <?${FROM}>?`));
    assert.match(headers, new RegExp(`To: <?${TO}>?`));
    assert.ok(!/^Bcc:/im.test(headers), '不得出现 Bcc');
    assert.ok(!/^X-Mailer:/im.test(headers), '不得出现 X-Mailer');
    assert.match(headers, /^Date: /m);
    assert.match(headers, /^MIME-Version: 1\.0$/m);
    const ids = headers.match(/^Message-ID: .+$/gim) || [];
    assert.equal(ids.length, 1, '只允许一个 Message-ID');
    assert.match(ids[0], /^Message-ID: <[0-9a-f-]{36}@subdeck\.local>$/i);

    await sendSmtpMail({ config: config(stub), title: 'ASCII', message: 'plain body' });
    const asciiMail = stub.sessions[1].mail;
    assert.match(headerBlock(asciiMail), /Content-Transfer-Encoding: base64/i);
    assert.equal(bodyText(asciiMail), 'ASCII\r\n\r\nplain body');

    await sendSmtpMail({
      config: config(stub),
      title: '  line1\r\nline2  ',
      message: 'ok',
    });
    assert.equal(decodedSubject(headerBlock(stub.sessions[2].mail)), 'line1 line2');

    await sendSmtpMail({ config: config(stub), title: '', message: 'ok' });
    assert.equal(decodedSubject(headerBlock(stub.sessions[3].mail)), 'Sub-Deck');

    await sendSmtpMail({ config: config(stub), title: '中'.repeat(250), message: 'ok' });
    assert.equal(decodedSubject(headerBlock(stub.sessions[4].mail)), '中'.repeat(200));
  } finally {
    await stub.close();
  }
});

test('AC-13 返回值恒为 {ok,kind,status,message}；成功结构与失败类别集合不变', async () => {
  const stub: SmtpStub = await startSmtpStub();
  try {
    const success = await sendSmtpMail({ config: config(stub), title: '结构', message: 'ok' });
    assert.deepEqual(Object.keys(success).sort(), ['kind', 'message', 'ok', 'status']);
    assert.deepEqual(success, { ok: true, kind: '', status: 0, message: '' });
  } finally {
    await stub.close();
  }

  const failures = [
    await sendSmtpMail({ config: { host: '', port: 25 }, title: 'x', message: 'y' }),
    await sendSmtpMail({
      config: { host: '127.0.0.1', port: 1, secure: false, from: FROM, to: [TO] },
      title: 'x',
      message: 'y',
    }),
    await sendSmtpMail({
      config: { host: '127.0.0.1', port: 25, from: FROM, to: [TO] },
      title: 'x',
      message: 'x'.repeat(200 * 1024),
    }),
  ];
  for (const result of failures) {
    assert.deepEqual(Object.keys(result).sort(), ['kind', 'message', 'ok', 'status']);
    assert.equal(result.ok, false);
    assert.equal(result.status, 0);
    assert.equal(typeof result.kind, 'string');
    assert.ok(KINDS.has(result.kind), `未知类别 ${result.kind}`);
    assert.equal(typeof result.message, 'string');
    assert.ok(result.message.length > 0);
  }
});

test('AC-14/15 静态约束：不关闭证书校验、不启用 logger/debug、无 proxy/pool/nodemailer 内置重试', () => {
  const source = fs.readFileSync(
    path.join(ROOT, 'src/modules/notifications/delivery/smtp.ts'),
    'utf8',
  );
  assert.doesNotMatch(source, /rejectUnauthorized\s*:/, '不得关闭证书校验');
  assert.doesNotMatch(source, /\b(?:logger|debug)\s*:/, '不得启用 nodemailer logger/debug');
  assert.doesNotMatch(source, /\bconsole\./, '不得打印错误对象/凭据');
  assert.doesNotMatch(source, /\b(?:pool|proxy)\s*:/, '不得启用 pool/proxy');
  assert.doesNotMatch(source, /\bretry\s*:/i, '不得启用 nodemailer 内置重试选项');
});

test('AC-15 选项契约：secure/requireTLS/auth/SNI/超时', () => {
  const target = {
    host: 'smtp.example.test',
    port: 465,
    secure: false,
    allowInsecureAuth: false,
    requireTLS: true,
    username: USERNAME,
    password: PASSWORD,
    from: FROM,
    to: [TO],
  };
  const options: TransportOptions = buildTransportOptions(target, Date.now() + 500);
  assert.equal(options.secure, false, 'secure:false 不因 465 端口自动启用隐式 TLS');
  assert.equal(options.requireTLS, true);
  assert.equal(options.ignoreTLS, false);
  assert.equal(options.opportunisticTLS, false);
  assert.equal(options.name, 'subdeck.local');
  assert.ok(options.tls, '缺少 TLS 选项');
  assert.equal(options.tls.servername, 'smtp.example.test');
  assert.deepEqual(options.auth, { user: USERNAME, pass: PASSWORD });
  assert.equal(options.forceAuth, true);
  assert.ok(options.customAuth && typeof options.customAuth.PLAIN === 'function');
  for (const key of ['connectionTimeout', 'greetingTimeout', 'socketTimeout', 'dnsTimeout']) {
    assert.ok(
      (options[key] as number) > 0 && (options[key] as number) <= 500,
      `${key}=${options[key]} 必须不超过剩余 deadline`,
    );
  }
  for (const key of ['pool', 'proxy', 'logger', 'debug']) assert.equal(key in options, false, key);

  const secure: TransportOptions = buildTransportOptions(
    { ...target, port: 465, secure: true, requireTLS: false },
    Date.now() + SMTP_TIMEOUT_MS,
  );
  assert.equal(secure.secure, true);
  assert.equal(secure.requireTLS, false);
  assert.equal('tls' in secure, true);
  assert.ok(secure.tls, '缺少 TLS 选项');
  assert.equal(secure.tls.servername, 'smtp.example.test');

  const anonymous: TransportOptions = buildTransportOptions(
    { ...target, host: '127.0.0.1', port: 25, requireTLS: false, username: '', password: '' },
    Date.now() + SMTP_TIMEOUT_MS,
  );
  assert.equal('auth' in anonymous, false, 'username 为空不传 auth');
  assert.equal('forceAuth' in anonymous, false);
  assert.equal('tls' in anonymous, false, 'IP host 不传 servername/SNI');
  for (const key of ['connectionTimeout', 'greetingTimeout', 'socketTimeout']) {
    assert.ok((anonymous[key] as number) <= SMTP_TIMEOUT_MS, `${key} 默认不超过 10 秒`);
  }

  const insecure: TransportOptions = buildTransportOptions(
    { ...target, allowInsecureAuth: true, requireTLS: false },
    Date.now() + SMTP_TIMEOUT_MS,
  );
  assert.equal(insecure.requireTLS, false);
});

test('AC-15 邮件选项：base64 正文、单 Message-ID、无 Bcc、不访问文件/URL', () => {
  const target = {
    host: 'smtp.example.test',
    port: 465,
    secure: false,
    from: FROM,
    to: [TO],
  };
  const mail = buildMailOptions(target, '标题', '正文');
  assert.equal(mail.encoding, 'base64');
  assert.equal(mail.xMailer, false);
  assert.ok(mail.messageId, '缺少 Message-ID');
  assert.match(mail.messageId, /^<[0-9a-f-]{36}@subdeck\.local>$/);
  assert.deepEqual(mail.to, [TO]);
  assert.equal(mail.from, FROM);
  assert.equal('bcc' in mail, false);
  assert.equal(mail.disableFileAccess, true);
  assert.equal(mail.disableUrlAccess, true);
});
