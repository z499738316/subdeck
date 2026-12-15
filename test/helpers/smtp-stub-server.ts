/*
 * 本机假 SMTP 服务器：只用 127.0.0.1 随机端口，解析 EHLO/AUTH/MAIL/RCPT/DATA。
 * 支持明文、隐式 TLS（tls）与 STARTTLS 升级（starttls + tls 证书），
 * 记录命令是否在 TLS 内以及 SNI；测试覆盖 PLAIN/LOGIN、认证失败、收件人拒绝、
 * 连接关闭与异常问候；不访问外网、不落盘。
 */
import net from 'node:net';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';

const DEFAULT_GREETING = '220 scf-smtp ESMTP\r\n';

interface SmtpSession {
  commands: string[];
  commandLog: Array<{ line: string; tls: boolean }>;
  recipients: string[];
  mail: string;
  authenticated: boolean;
  mailFrom: string;
  heloName: string;
  tls: boolean;
  servername: string;
  delivered: boolean;
  finalDotAt: number;
  lateReplyAt: number;
  closedAt: number;
}

interface SmtpAuthOptions {
  user: string;
  password: string;
}

interface SmtpTlsOptions {
  key: Buffer | string;
  cert: Buffer | string;
}

interface SmtpStubOptions {
  auth?: SmtpAuthOptions | null;
  failAuth?: boolean;
  mechanisms?: string[];
  advertiseAuth?: boolean;
  rejectRecipient?: string;
  rejectRecipients?: string[];
  rejectMail?: boolean;
  rejectData?: boolean;
  stallEhlo?: boolean;
  chatty?: boolean;
  chattyIntervalMs?: number | string;
  stallData?: boolean;
  lateDataReplyMs?: number | string;
  authFailCode?: number;
  authFailText?: string;
  starttls?: boolean;
  secure?: boolean;
  tls?: SmtpTlsOptions | null;
  silent?: boolean;
  greeting?: string;
  transientMailReject?: { times?: number; code?: number; text?: string };
}

interface SmtpStubContext {
  auth: SmtpAuthOptions | null;
  failAuth: boolean;
  mechanisms: string[];
  advertiseAuth: boolean;
  rejectRecipient: string;
  rejectRecipients: string[];
  rejectMail: boolean;
  rejectData: boolean;
  stallEhlo: boolean;
  chatty: boolean;
  chattyIntervalMs: number;
  stallData: boolean;
  lateDataReplyMs: number;
  timers: Set<NodeJS.Timeout>;
  authFailCode: number;
  authFailText: string;
  starttls: boolean;
  upgraded: boolean;
  secureContext: tls.SecureContext | null;
  sockets: Set<net.Socket>;
  session: SmtpSession;
  current: net.Socket;
  buffer: string;
  inData: boolean;
  dataLines: string[];
  authStage: string;
  authUser: string;
  onData: ((chunk: Buffer) => void) | null;
  noiseTimer?: NodeJS.Timeout | null;
  transientMailReject: { remaining: number; code: number; text: string };
}

function send(ctx: SmtpStubContext, code: number, lines: string[] = ['']) {
  if (ctx.current.destroyed) return;
  const text = lines
    .map((line, index) => `${code}${index === lines.length - 1 ? ' ' : '-'}${line}`)
    .join('\r\n');
  ctx.current.write(`${text}\r\n`);
}

/** 记录并清理每个会话的定时器：stub.close() 时一并清除，避免测试进程悬挂。 */
function trackTimer(ctx: SmtpStubContext, timer: NodeJS.Timeout): NodeJS.Timeout {
  if (typeof timer.unref === 'function') timer.unref();
  ctx.timers.add(timer);
  return timer;
}

function clearTimers(ctx: SmtpStubContext) {
  for (const timer of ctx.timers) clearInterval(timer);
  ctx.timers.clear();
}

/** 异常服务器：问候后周期性发送空行，重置客户端 socket 不活动计时，使内部超时永不触发。 */
function startChatty(ctx: SmtpStubContext) {
  if (!ctx.chatty) return;
  ctx.noiseTimer = setInterval(() => {
    if (ctx.current.destroyed) return;
    ctx.current.write('\r\n');
  }, ctx.chattyIntervalMs);
  if (typeof ctx.noiseTimer.unref === 'function') ctx.noiseTimer.unref();
}

function decodeToken(value: unknown): string {
  try {
    return Buffer.from(String(value || ''), 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function finishAuth(ctx: SmtpStubContext, user: string, password: string) {
  const expected = ctx.auth;
  if (!ctx.failAuth && expected && user === expected.user && password === expected.password) {
    ctx.session.authenticated = true;
    send(ctx, 235, ['2.7.0 Authentication successful']);
    return;
  }
  send(ctx, ctx.authFailCode, [ctx.authFailText]);
}

function handleAuth(ctx: SmtpStubContext, line: string) {
  const parts = line.split(' ');
  const mechanism = String(parts[1] || '').toUpperCase();
  if (mechanism === 'PLAIN') {
    const [, user = '', password = ''] = decodeToken(parts[2]).split('\0');
    finishAuth(ctx, user, password);
    return;
  }
  if (mechanism === 'LOGIN') {
    ctx.authStage = 'username';
    send(ctx, 334, ['VXNlcm5hbWU6']);
    return;
  }
  send(ctx, 504, ['5.5.4 Unsupported authentication mechanism']);
}

function handleAuthStage(ctx: SmtpStubContext, line: string): boolean {
  if (ctx.authStage === 'username') {
    ctx.authUser = decodeToken(line);
    ctx.authStage = 'password';
    send(ctx, 334, ['UGFzc3dvcmQ6']);
    return true;
  }
  if (ctx.authStage === 'password') {
    ctx.authStage = '';
    finishAuth(ctx, ctx.authUser, decodeToken(line));
    return true;
  }
  return false;
}

function handleDataLine(ctx: SmtpStubContext, line: string) {
  if (line !== '.') {
    ctx.dataLines.push(line.startsWith('..') ? line.slice(1) : line);
    return;
  }
  ctx.inData = false;
  ctx.session.finalDotAt = Date.now();
  if (ctx.stallData) {
    // 停滞在 DATA：不提交邮件（不写 session.mail），可在 deadline 之后补发 250，
    // 用来验证客户端已中止连接、不会再完成投递。
    if (ctx.lateDataReplyMs > 0) {
      const timer = setTimeout(() => {
        ctx.timers.delete(timer);
        ctx.session.lateReplyAt = Date.now();
        send(ctx, 250, ['2.0.0 Queued']);
      }, ctx.lateDataReplyMs);
      trackTimer(ctx, timer);
    }
    return;
  }
  ctx.session.mail = ctx.dataLines.join('\r\n');
  ctx.session.delivered = true;
  ctx.dataLines = [];
  send(ctx, 250, ['2.0.0 Queued']);
}

function isRejected(ctx: SmtpStubContext, recipient: string): boolean {
  if (ctx.rejectRecipients.length > 0) {
    return ctx.rejectRecipients.some((item) => recipient.includes(item));
  }
  return Boolean(ctx.rejectRecipient) && recipient.includes(ctx.rejectRecipient);
}

function ehloLines(ctx: SmtpStubContext): string[] {
  const lines = ['scf-smtp'];
  if (ctx.starttls && !ctx.upgraded) lines.push('STARTTLS');
  if (ctx.advertiseAuth) lines.push(`AUTH ${ctx.mechanisms.join(' ')}`);
  return lines;
}

function upgradeToTls(ctx: SmtpStubContext): string {
  const plain = ctx.current;
  send(ctx, 220, ['Ready to start TLS']);
  if (ctx.onData) plain.removeListener('data', ctx.onData);
  ctx.upgraded = true;
  ctx.session.tls = true;
  const secureContext = ctx.secureContext;
  if (!secureContext) throw new Error('STARTTLS 需要 tls 证书');
  const secure = new tls.TLSSocket(plain, { isServer: true, secureContext });
  secure.on('secure', () => {
    ctx.session.servername = secure.servername || '';
  });
  secure.on('error', () => {});
  secure.on('close', () => ctx.sockets.delete(secure));
  ctx.sockets.add(secure);
  ctx.current = secure;
  ctx.onData = attach(ctx, secure);
  return 'detach';
}

function handleEnvelope(ctx: SmtpStubContext, line: string, upper: string) {
  if (upper.startsWith('AUTH ')) {
    handleAuth(ctx, line);
    return;
  }
  if (upper.startsWith('MAIL FROM:')) {
    ctx.session.mailFrom = line.slice(10).trim();
    if (ctx.transientMailReject.remaining > 0) {
      ctx.transientMailReject.remaining -= 1;
      send(ctx, ctx.transientMailReject.code, [ctx.transientMailReject.text]);
      return;
    }
    if (ctx.rejectMail) send(ctx, 550, ['5.1.0 Sender rejected']);
    else send(ctx, 250, ['2.1.0 Ok']);
    return;
  }
  if (upper.startsWith('RCPT TO:')) {
    const recipient = line.slice(8).trim();
    if (isRejected(ctx, recipient)) send(ctx, 550, ['5.1.1 No such user']);
    else {
      ctx.session.recipients.push(recipient);
      send(ctx, 250, ['2.1.5 Ok']);
    }
    return;
  }
  if (upper === 'DATA') {
    if (!ctx.rejectData) {
      ctx.inData = true;
      ctx.dataLines = [];
      send(ctx, 354, ['End data with <CR><LF>.<CR><LF>']);
      return;
    }
    send(ctx, 554, ['5.5.1 Transaction failed']);
    return;
  }
  if (upper === 'STARTTLS') {
    if (ctx.starttls && !ctx.upgraded) {
      upgradeToTls(ctx);
      return;
    }
    send(ctx, 502, ['5.5.2 Command not implemented']);
    return;
  }
  if (upper === 'QUIT') {
    send(ctx, 221, ['2.0.0 Bye']);
    ctx.current.end();
    return;
  }
  send(ctx, 502, ['5.5.2 Command not implemented']);
}

function handleLine(ctx: SmtpStubContext, line: string) {
  if (ctx.inData) {
    handleDataLine(ctx, line);
    return;
  }
  if (handleAuthStage(ctx, line)) return;
  ctx.session.commands.push(line);
  ctx.session.commandLog.push({ line, tls: ctx.session.tls });
  const upper = line.toUpperCase();
  if (upper.startsWith('EHLO ')) {
    ctx.session.heloName = line.slice(5).trim();
    if (!ctx.stallEhlo) send(ctx, 250, ehloLines(ctx));
    return;
  }
  if (upper.startsWith('HELO ')) {
    ctx.session.heloName = line.slice(5).trim();
    send(ctx, 250, ['scf-smtp']);
    return;
  }
  handleEnvelope(ctx, line, upper);
}

/** 按 CRLF 切行的二进制读取器；STARTTLS 时把剩余字节交回 socket.unshift。 */
function createReader(onLine: (line: string) => string | void) {
  let buffer = Buffer.alloc(0);
  return {
    feed(chunk: Buffer): Buffer | null {
      buffer = Buffer.concat([buffer, chunk]);
      let index;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.subarray(0, index).toString('utf8');
        buffer = buffer.subarray(index + 2);
        if (onLine(line) === 'detach') {
          const rest = buffer;
          buffer = Buffer.alloc(0);
          return rest;
        }
      }
      return null;
    },
  };
}

function attach(ctx: SmtpStubContext, sock: net.Socket): (chunk: Buffer) => void {
  const reader = createReader((line) => handleLine(ctx, line));
  const onData = (chunk: Buffer) => {
    const leftover = reader.feed(chunk);
    // STARTTLS 的 ClientHello 可能与 STARTTLS 命令同一 TCP 段到达：必须回灌给 TLS socket。
    if (leftover && leftover.length) sock.unshift(leftover);
  };
  sock.on('data', onData);
  return onData;
}

function sessionContext(
  options: SmtpStubOptions,
  socket: net.Socket,
  sessions: SmtpSession[],
  sockets: Set<net.Socket>,
  transientMailReject: { remaining: number; code: number; text: string },
): SmtpStubContext {
  const session: SmtpSession = {
    commands: [],
    commandLog: [],
    recipients: [],
    mail: '',
    authenticated: false,
    mailFrom: '',
    heloName: '',
    tls: options.secure === true,
    servername: '',
    delivered: false,
    finalDotAt: 0,
    lateReplyAt: 0,
    closedAt: 0,
  };
  sessions.push(session);
  const ctx: SmtpStubContext = {
    auth: options.auth || null,
    failAuth: options.failAuth === true,
    mechanisms: options.mechanisms || ['PLAIN', 'LOGIN'],
    advertiseAuth: options.advertiseAuth !== false,
    rejectRecipient: options.rejectRecipient || '',
    rejectRecipients: Array.isArray(options.rejectRecipients) ? options.rejectRecipients : [],
    rejectMail: options.rejectMail === true,
    rejectData: options.rejectData === true,
    stallEhlo: options.stallEhlo === true,
    chatty: options.chatty === true,
    chattyIntervalMs: Number(options.chattyIntervalMs) || 20,
    stallData: options.stallData === true,
    lateDataReplyMs: Number(options.lateDataReplyMs) || 0,
    timers: new Set(),
    authFailCode: Number(options.authFailCode) || 535,
    authFailText: options.authFailText || '5.7.8 Authentication failed',
    starttls: options.starttls === true,
    upgraded: false,
    secureContext: options.tls
      ? tls.createSecureContext({ key: options.tls.key, cert: options.tls.cert })
      : null,
    sockets,
    session,
    current: socket,
    buffer: '',
    inData: false,
    dataLines: [],
    authStage: '',
    authUser: '',
    onData: null,
    transientMailReject,
  };
  return ctx;
}

/** 停服务并清理所有会话定时器/socket，保证测试进程可退出。 */
function closeStub(
  server: net.Server,
  sockets: Set<net.Socket>,
  contexts: SmtpStubContext[],
): Promise<void> {
  return new Promise<void>((resolve) => {
    for (const ctx of contexts) {
      clearTimers(ctx);
      if (ctx.noiseTimer) clearInterval(ctx.noiseTimer);
      ctx.noiseTimer = null;
    }
    for (const socket of sockets) socket.destroy();
    server.close(() => resolve());
  });
}

/** SNI 回调：仅测试进程内按会话记录 servername 并复用同一测试证书。 */
function sniCallback(
  sni: string[],
  tlsOptions: SmtpTlsOptions,
): (name: string, callback: (err: Error | null, context: tls.SecureContext) => void) => void {
  return (name, callback) => {
    sni.push(name);
    callback(null, tls.createSecureContext({ key: tlsOptions.key, cert: tlsOptions.cert }));
  };
}

function transientMailConfig(options: SmtpStubOptions) {
  return {
    remaining: Number(options.transientMailReject?.times) || 0,
    code: Number(options.transientMailReject?.code) || 451,
    text: options.transientMailReject?.text || '4.3.0 Temporary failure',
  };
}

export async function startSmtpStub(options: SmtpStubOptions = {}): Promise<{
  port: number;
  sessions: SmtpSession[];
  sni: string[];
  openSockets: () => number;
  close: () => Promise<void>;
}> {
  const sessions: SmtpSession[] = [];
  const sockets = new Set<net.Socket>();
  const contexts: SmtpStubContext[] = [];
  const sni: string[] = [];
  const transientMailReject = transientMailConfig(options);

  const handleConnection = (socket: net.Socket, secureConnection = false) => {
    sockets.add(socket);
    const ctx = sessionContext(options, socket, sessions, sockets, transientMailReject);
    contexts.push(ctx);
    socket.on('close', () => {
      sockets.delete(socket);
      ctx.session.closedAt = Date.now();
      // 只停噪音；deadline 之后补发的响应要继续排队，用于验证客户端已中止连接。
      if (ctx.noiseTimer) clearInterval(ctx.noiseTimer);
      ctx.noiseTimer = null;
    });
    if (secureConnection) {
      ctx.session.servername = (socket as tls.TLSSocket).servername || '';
    }
    if (!options.silent) socket.write(options.greeting || DEFAULT_GREETING);
    startChatty(ctx);
    ctx.onData = attach(ctx, socket);
  };

  let server: net.Server;
  if (options.secure) {
    if (!options.tls) throw new Error('startSmtpStub: secure 需要 tls {key, cert}');
    const tlsOptions = options.tls;
    server = tls.createServer(
      {
        key: tlsOptions.key,
        cert: tlsOptions.cert,
        SNICallback: sniCallback(sni, tlsOptions),
      },
      (socket) => handleConnection(socket, true),
    );
  } else {
    if (options.starttls && !options.tls) {
      throw new Error('startSmtpStub: starttls 需要 tls {key, cert}');
    }
    server = net.createServer((socket) => handleConnection(socket, false));
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    sessions,
    sni,
    openSockets: () => sockets.size,
    close: () => closeStub(server, sockets, contexts),
  };
}
