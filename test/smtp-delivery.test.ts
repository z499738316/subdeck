/*
 * SMTP 投递单测：本机假服务器验证 PLAIN/LOGIN、明文密码保护、超时与错误映射。
 * 只使用 127.0.0.1 随机端口与合成凭据，不访问外网、不写仓库数据。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { startSmtpStub } from './helpers/smtp-stub-server.ts';
import { sendSmtpMail } from '../src/modules/notifications/delivery/smtp.js';

const FROM = 'subdeck@example.test';
const TO = 'ops@example.test';

type SmtpSession = {
  commands: string[];
  recipients: string[];
  mail: string;
  authenticated: boolean;
};
type SmtpStub = Omit<Awaited<ReturnType<typeof startSmtpStub>>, 'sessions'> & {
  sessions: SmtpSession[];
};

function config(stub: SmtpStub, extra: Record<string, unknown> = {}) {
  return { host: '127.0.0.1', port: stub.port, secure: false, from: FROM, to: [TO], ...extra };
}

function decodeBody(mail: string) {
  const split = mail.indexOf('\r\n\r\n');
  assert.ok(split > 0, '邮件必须包含头/正文分隔');
  const headers = mail.slice(0, split);
  const body = mail.slice(split + 4).replace(/\r\n/g, '');
  return { headers, text: Buffer.from(body, 'base64').toString('utf8') };
}

function authPlainToken(session: SmtpSession) {
  const line = session.commands.find((item) => item.startsWith('AUTH PLAIN '));
  assert.ok(line, '应使用 AUTH PLAIN');
  return Buffer.from(line.slice(11), 'base64').toString('utf8');
}

test('无认证：纯文本发送、UTF-8 标题编码、正文解码一致', async () => {
  const stub: SmtpStub = await startSmtpStub();
  try {
    const result = await sendSmtpMail({
      config: config(stub),
      title: '测试通知',
      message: '第一行\n第二行',
    });
    assert.deepEqual(result, { ok: true, kind: '', status: 0, message: '' });
    const session = stub.sessions[0];
    assert.ok(session.commands.some((line) => line === 'DATA'));
    assert.deepEqual(session.recipients, [`<${TO}>`]);
    assert.equal(session.authenticated, false);
    const { headers, text } = decodeBody(session.mail);
    assert.match(headers, /Subject: =\?UTF-8\?B\?/);
    // nodemailer 11 起 SMTP DATA 正文行结尾规范为 CRLF（RFC 5321 口径）。
    assert.equal(text, '测试通知\r\n\r\n第一行\r\n第二行');
    assert.ok(!headers.includes('Bcc:'));
  } finally {
    await stub.close();
  }
});

test('AUTH PLAIN：凭据编码正确，认证后发送成功', async () => {
  const stub: SmtpStub = await startSmtpStub({ auth: { user: 'bot', password: 'pass-123' } });
  try {
    const result = await sendSmtpMail({
      config: config(stub, { username: 'bot', password: 'pass-123', allowInsecureAuth: true }),
      title: '认证',
      message: 'ok',
    });
    assert.equal(result.ok, true, result.message);
    assert.equal(stub.sessions[0].authenticated, true);
    assert.equal(authPlainToken(stub.sessions[0]), '\0bot\0pass-123');
  } finally {
    await stub.close();
  }
});

test('AUTH LOGIN：服务器只支持 LOGIN 时仍可认证', async () => {
  const stub: SmtpStub = await startSmtpStub({
    auth: { user: 'bot', password: 'pass-123' },
    mechanisms: ['LOGIN'],
  });
  try {
    const result = await sendSmtpMail({
      config: config(stub, { username: 'bot', password: 'pass-123', allowInsecureAuth: true }),
      title: '认证',
      message: 'ok',
    });
    assert.equal(result.ok, true, result.message);
    assert.equal(stub.sessions[0].authenticated, true);
    assert.ok(stub.sessions[0].commands.includes('AUTH LOGIN'));
  } finally {
    await stub.close();
  }
});

test('认证失败返回 auth，且不泄漏密码', async () => {
  const stub: SmtpStub = await startSmtpStub({
    auth: { user: 'bot', password: 'wrong-pass' },
    failAuth: true,
  });
  try {
    const result = await sendSmtpMail({
      config: config(stub, { username: 'bot', password: 'secret-pass', allowInsecureAuth: true }),
      title: '认证失败',
      message: 'ok',
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'auth');
    assert.ok(!result.message.includes('secret-pass'));
    assert.equal(stub.sessions[0].mail, '');
  } finally {
    await stub.close();
  }
});

test('服务器不支持任何认证方式时返回 auth', async () => {
  const stub: SmtpStub = await startSmtpStub({ mechanisms: [] });
  try {
    const result = await sendSmtpMail({
      config: config(stub, { username: 'bot', password: 'pass-123', allowInsecureAuth: true }),
      title: '认证失败',
      message: 'ok',
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'auth');
  } finally {
    await stub.close();
  }
});

test('非 TLS 且服务器不支持 STARTTLS：拒绝明文发送密码', async () => {
  const stub: SmtpStub = await startSmtpStub({ auth: { user: 'bot', password: 'pass-123' } });
  try {
    const result = await sendSmtpMail({
      config: config(stub, { username: 'bot', password: 'pass-123' }),
      title: '明文',
      message: 'ok',
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'tls');
    assert.ok(!stub.sessions[0].commands.some((line) => line.startsWith('AUTH ')));
  } finally {
    await stub.close();
  }
});

test('收件人拒绝返回 smtp 且不写入邮件', async () => {
  const stub: SmtpStub = await startSmtpStub({ rejectRecipient: TO });
  try {
    const result = await sendSmtpMail({
      config: config(stub),
      title: '拒收',
      message: 'ok',
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'smtp');
    assert.equal(stub.sessions[0].mail, '');
  } finally {
    await stub.close();
  }
});

test('连接阶段超时返回 timeout', async () => {
  const stub: SmtpStub = await startSmtpStub({ silent: true });
  try {
    const result = await sendSmtpMail({
      config: config(stub),
      title: '超时',
      message: 'ok',
      deadline: Date.now() + 60,
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'timeout');
  } finally {
    await stub.close();
  }
});

test('连接拒绝返回 connect；配置不完整返回 invalid_url；超长正文返回 too_large', async () => {
  const stub: SmtpStub = await startSmtpStub();
  const port = stub.port;
  await stub.close();
  const refused = await sendSmtpMail({
    config: { host: '127.0.0.1', port, secure: false, from: FROM, to: [TO] },
    title: '连接失败',
    message: 'ok',
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.kind, 'connect');

  const invalid = await sendSmtpMail({
    config: { host: '', port: 25 },
    title: '配置',
    message: 'ok',
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.kind, 'invalid_url');

  const large = await sendSmtpMail({
    config: { host: '127.0.0.1', port: 25, from: FROM, to: [TO] },
    title: '超长',
    message: 'x'.repeat(200 * 1024),
  });
  assert.equal(large.ok, false);
  assert.equal(large.kind, 'too_large');
});

test('传输层拒绝 CRLF/非法发件人与超量收件人，不建立连接', async () => {
  const stub: SmtpStub = await startSmtpStub();
  try {
    const base = config(stub);
    const cases = [
      { ...base, from: 'a@example.test\r\nRCPT TO:<victim@example.test>' },
      { ...base, from: 'not-an-email' },
      { ...base, to: ['ops@example.test', 'bad'] },
      { ...base, to: Array.from({ length: 11 }, (_, index) => `a${index}@example.test`) },
    ];
    for (const item of cases) {
      const result = await sendSmtpMail({ config: item, title: '注入', message: 'ok' });
      assert.equal(result.ok, false);
      assert.equal(result.kind, 'invalid_url');
    }
    assert.equal(stub.sessions.length, 0, '非法地址不得触达 SMTP 服务器');
  } finally {
    await stub.close();
  }
});
