/*
 * SMTP 通知投递（零第三方依赖）：隐式 TLS / STARTTLS、PLAIN / LOGIN 认证。
 * 只连接配置的 host:port，不跟随重定向；密码只参与 AUTH，不进入日志或错误文案。
 * 与 HTTP 渠道共享单次 deadline；失败归入现有投递错误类别，由通知 UI 直接展示。
 */
import net from 'node:net';
import tls from 'node:tls';
import { randomUUID } from 'node:crypto';
import { ERROR_MESSAGES, classifyFetchError, errorReason } from './errors.js';

const REPLY_LIMIT = 16 * 1024;
const MAIL_LIMIT = 192 * 1024;
const EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const EHLO_NAME = 'subdeck.local';
export const SMTP_TIMEOUT_MS = 10_000;

function failure(kind, message = '') {
  return { ok: false, kind, status: 0, message: message || errorReason(kind) };
}

function asFailure(err) {
  if (err && err.ok === false) return err;
  const kind = String(err?.kind || '') || classifyFetchError(err);
  const message = typeof err?.message === 'string' ? err.message : '';
  return failure(kind, message.startsWith('SMTP') ? message : '');
}

function networkFailure(err) {
  return failure(classifyFetchError(err));
}

function connect({ host, port, secure, deadline }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host })
      : net.connect({ host, port });
    const timer = setTimeout(
      () => {
        socket.destroy();
        reject(failure('timeout'));
      },
      Math.max(1, deadline - Date.now()),
    );
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(networkFailure(err));
    });
  });
}

/** STARTTLS：拆除明文监听，把底层 socket 交给 TLS 重新握手。 */
function upgradeToTls(socket, host, deadline) {
  return new Promise((resolve, reject) => {
    socket.removeAllListeners('data');
    socket.removeAllListeners('error');
    socket.removeAllListeners('close');
    const secure = tls.connect({ socket, servername: net.isIP(host) ? undefined : host });
    const timer = setTimeout(
      () => {
        secure.destroy();
        reject(failure('timeout'));
      },
      Math.max(1, deadline - Date.now()),
    );
    secure.once('secureConnect', () => {
      clearTimeout(timer);
      resolve(secure);
    });
    secure.once('error', (err) => {
      clearTimeout(timer);
      reject(networkFailure(err));
    });
  });
}

/** 单次 SMTP 会话的行读取器：按 CRLF 聚多行响应，所有等待共享 deadline。 */
function rejectWaiter(state, err) {
  state.failureState = err;
  const current = state.waiter;
  state.waiter = null;
  if (current) {
    clearTimeout(current.timer);
    current.reject(err);
  }
}

function finishResponse(state, code) {
  const current = state.waiter;
  state.waiter = null;
  clearTimeout(current.timer);
  current.resolve({ code, lines: state.lines });
  state.lines = [];
}

function pumpReplies(state) {
  if (!state.waiter || state.failureState) return;
  let index = state.buffer.indexOf('\r\n');
  while (index >= 0) {
    const line = state.buffer.slice(0, index);
    state.buffer = state.buffer.slice(index + 2);
    const match = /^(\d{3})([ -])(.*)$/.exec(line);
    if (!match) {
      rejectWaiter(state, failure('invalid_response', 'SMTP 响应格式错误'));
      state.socket.destroy();
      return;
    }
    state.lines.push(match[3]);
    if (match[2] === ' ') {
      finishResponse(state, Number(match[1]));
      return;
    }
    index = state.buffer.indexOf('\r\n');
  }
}

function onReaderData(state, chunk) {
  if (state.failureState) return;
  state.buffer += chunk;
  if (state.buffer.length > REPLY_LIMIT) {
    rejectWaiter(state, failure('invalid_response', 'SMTP 响应过大'));
    state.socket.destroy();
    return;
  }
  pumpReplies(state);
}

function readReply(state) {
  if (state.failureState) return Promise.reject(state.failureState);
  if (state.waiter) return Promise.reject(failure('invalid_response', 'SMTP 响应读取冲突'));
  return new Promise((resolve, reject) => {
    const remaining = state.deadline - Date.now();
    if (remaining <= 0) {
      reject(failure('timeout'));
      return;
    }
    const timer = setTimeout(() => {
      state.waiter = null;
      reject(failure('timeout'));
    }, remaining);
    state.waiter = { resolve, reject, timer };
    pumpReplies(state);
  });
}

function createConnection(socket, deadline) {
  const state = { socket, deadline, buffer: '', lines: [], waiter: null, failureState: null };
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => onReaderData(state, chunk));
  socket.once('error', (err) => rejectWaiter(state, networkFailure(err)));
  socket.once('close', () => rejectWaiter(state, failure('connect', ERROR_MESSAGES.connect)));
  const write = (data) => {
    if (state.failureState) throw state.failureState;
    socket.write(data);
  };
  return {
    socket,
    reply: () => readReply(state),
    command: (line) => {
      write(`${line}\r\n`);
      return readReply(state);
    },
    send: (data) => {
      write(data);
      return readReply(state);
    },
    close: () => socket.destroy(),
  };
}

function ensureReply(reply, allowed) {
  if (allowed.includes(reply.code)) return;
  if (reply.code === 534 || reply.code === 535) {
    throw failure('auth', 'SMTP 认证失败，请检查用户名与密码');
  }
  throw failure('smtp', `SMTP 服务器返回 ${reply.code}`);
}

function authMechanisms(reply) {
  const line = reply.lines.find((item) => /^AUTH[ =]/i.test(item));
  if (!line) return [];
  return line.slice(4).replace(/^=/, ' ').toUpperCase().split(/\s+/).filter(Boolean);
}

function supportsStartTls(reply) {
  return reply.lines.some((line) => /^STARTTLS\b/i.test(line));
}

async function authenticate(conn, target, ehlo) {
  if (!target.username) return;
  const mechanisms = authMechanisms(ehlo);
  if (mechanisms.includes('PLAIN')) {
    const token = Buffer.from(`\0${target.username}\0${target.password}`, 'utf8').toString(
      'base64',
    );
    ensureReply(await conn.command(`AUTH PLAIN ${token}`), [235]);
    return;
  }
  if (mechanisms.includes('LOGIN')) {
    ensureReply(await conn.command('AUTH LOGIN'), [334]);
    ensureReply(await conn.command(Buffer.from(target.username, 'utf8').toString('base64')), [334]);
    ensureReply(await conn.command(Buffer.from(target.password, 'utf8').toString('base64')), [235]);
    return;
  }
  throw failure('auth', 'SMTP 服务器不支持可用的认证方式');
}

async function transact(conn, target, mail, deadline) {
  ensureReply(await conn.reply(), [220]);
  let ehlo = await conn.command(`EHLO ${EHLO_NAME}`);
  ensureReply(ehlo, [250]);
  if (!target.secure && supportsStartTls(ehlo)) {
    ensureReply(await conn.command('STARTTLS'), [220]);
    conn = createConnection(await upgradeToTls(conn.socket, target.host, deadline), deadline);
    ehlo = await conn.command(`EHLO ${EHLO_NAME}`);
    ensureReply(ehlo, [250]);
  } else if (!target.secure && target.password && !target.allowInsecureAuth) {
    throw failure('tls', 'SMTP 服务器不支持 STARTTLS，已拒绝明文发送密码');
  }
  await authenticate(conn, target, ehlo);
  ensureReply(await conn.command(`MAIL FROM:<${target.from}>`), [250]);
  for (const recipient of target.to) {
    ensureReply(await conn.command(`RCPT TO:<${recipient}>`), [250, 251]);
  }
  ensureReply(await conn.command('DATA'), [354]);
  ensureReply(await conn.send(`${mail}.\r\n`), [250]);
  await conn.command('QUIT').catch(() => {});
  return conn;
}

function encodeSubject(value) {
  const text = String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 200)
    .trim();
  if (!text) return 'Sub-Deck';
  if (/^[\x20-\x7e]+$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

function buildMail({ from, to, subject, text }) {
  const body = Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/(.{76})(?=.)/g, '$1\r\n');
  return [
    `Date: ${new Date().toUTCString()}`,
    `From: <${from}>`,
    `To: ${to.map((item) => `<${item}>`).join(', ')}`,
    `Subject: ${encodeSubject(subject)}`,
    `Message-ID: <${randomUUID()}@subdeck.local>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
    '',
  ].join('\r\n');
}

function validAddress(value) {
  const text = String(value || '');
  return text.length > 0 && text.length <= 254 && EMAIL_PATTERN.test(text);
}

function readTarget(config) {
  const host = String(config?.host || '').trim();
  const port = Number(config?.port);
  const from = String(config?.from || '').trim();
  const to = Array.isArray(config?.to) ? config.to.map((item) => String(item).trim()) : [];
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw failure('invalid_url', 'SMTP 配置不完整');
  }
  // 传输层再校验一次地址：拒绝 CR/LF/空白与多余收件人，避免邮件头/命令注入。
  if (!validAddress(from) || to.length === 0 || to.length > 10 || !to.every(validAddress)) {
    throw failure('invalid_url', 'SMTP 地址无效');
  }
  return {
    host,
    port,
    secure: config.secure === true,
    allowInsecureAuth: config.allowInsecureAuth === true,
    username: String(config.username || ''),
    password: String(config.password || ''),
    from,
    to,
  };
}

/**
 * 发送一封纯文本通知邮件。返回投递结果对象（不抛异常），与 HTTP 渠道结果同构。
 * 调用方负责把 title/message 收敛到上限；正文超限直接失败，避免撑爆服务器。
 */
export async function sendSmtpMail({
  config,
  title,
  message,
  deadline = Date.now() + SMTP_TIMEOUT_MS,
}) {
  let target;
  let mail;
  try {
    target = readTarget(config);
    const text = [String(title || '').trim(), String(message || '').trim()]
      .filter(Boolean)
      .join('\n\n');
    if (Buffer.byteLength(text, 'utf8') > MAIL_LIMIT) return failure('too_large');
    mail = buildMail({ from: target.from, to: target.to, subject: title, text });
  } catch (err) {
    return asFailure(err);
  }
  let conn = null;
  try {
    conn = createConnection(await connect({ ...target, deadline }), deadline);
    conn = await transact(conn, target, mail, deadline);
    return { ok: true, kind: '', status: 0, message: '' };
  } catch (err) {
    return asFailure(err);
  } finally {
    conn?.close();
  }
}
