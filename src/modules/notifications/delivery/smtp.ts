/*
 * SMTP 通知投递：4.13.0 起基于 nodemailer（MIT-0，零传递依赖）的 SMTP transport。
 * 只连接配置的 host:port，不跟随重定向；密码只参与 AUTH，不进入日志或错误文案。
 * 与 HTTP 渠道共享单次 10 秒总 deadline；失败归入现有投递错误类别，由通知 UI 直接展示。
 *
 * 安全口径：
 * - secure:true 只走隐式 TLS；secure:false 不因 465 端口自动切换。
 * - 非 secure + 有密码 + 未显式 allowInsecureAuth 时 requireTLS，服务器无 STARTTLS 直接失败。
 * - 不设置 rejectUnauthorized/ignoreTLS 跳过证书或明文降级；IP host 不发 SNI。
 * - 认证只使用服务器通告的机制（nodemailer 默认协商）；未通告可用机制时不发送凭据。
 * - 错误只保留固定类别与固定文案，nodemailer 原始 message/response 不透出。
 */
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import type { SendMailOptions } from 'nodemailer';
import { classifyFetchError, errorReason } from './errors.js';
import type { ChannelConfig } from './request.js';

interface DeliveryResult {
  ok: boolean;
  kind: string;
  status: number;
  message: string;
}

interface SmtpTarget {
  host: string;
  port: number;
  secure: boolean;
  allowInsecureAuth: boolean;
  requireTLS: boolean;
  username: string;
  password: string;
  from: string;
  to: string[];
}

interface TransportTarget {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  allowInsecureAuth?: boolean;
  username: string;
  password: string;
}

interface MailTarget {
  from: string;
  to: string[];
}

interface AuthResponse {
  status?: number;
}

interface PlainAuthOptions {
  authMethods: string[];
  sendCommand: (command: string, callback: (err: unknown, data: AuthResponse) => void) => void;
  resolve: () => void;
  reject: (err: unknown) => void;
}

type PlainAuthHandler = (options: PlainAuthOptions) => void;

type TransportOptions = {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  ignoreTLS: boolean;
  opportunisticTLS: boolean;
  name: string;
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
  dnsTimeout: number;
  socketCloseTimeout: number;
  tls?: { servername: string };
  auth?: { user: string; pass: string };
  forceAuth?: boolean;
  customAuth?: { PLAIN: PlainAuthHandler };
};

interface MailInfo {
  rejected?: unknown;
}

interface SendOutcome {
  timedOut: boolean;
  info: MailInfo | null;
}

interface SmtpErrorView {
  code?: unknown;
  responseCode?: unknown;
  command?: unknown;
  subdeckAuth?: unknown;
  name?: unknown;
  originalCode?: unknown;
}

interface SmtpErrorClassification {
  kind: string;
  message: string;
  status?: number;
}

interface SmtpMailInput {
  config: ChannelConfig;
  title: unknown;
  message: unknown;
  deadline?: number;
  signal?: AbortSignal;
}

interface AuthError extends Error {
  subdeckAuth?: string;
}

const MAIL_LIMIT = 192 * 1024;
const EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const EHLO_NAME = 'subdeck.local';
const AUTH_FAILED_MESSAGE = 'SMTP 认证失败，请检查用户名与密码';
const AUTH_UNAVAILABLE_MESSAGE = 'SMTP 服务器不支持可用的认证方式';
const STARTTLS_REQUIRED_MESSAGE = 'SMTP 服务器不支持 STARTTLS，已拒绝明文发送密码';
const INVALID_RESPONSE_MESSAGE = 'SMTP 响应格式错误';
const PARTIAL_REJECT_MESSAGE = 'SMTP 部分收件人被拒绝';
export const SMTP_TIMEOUT_MS = 10_000;

function failure(kind: string, message = '', status = 0): DeliveryResult {
  return { ok: false, kind, status, message: message || errorReason(kind) };
}

/** 认证：优先 PLAIN；服务器未通告可用机制时不发送凭据（保持旧实现的拒绝口径）。 */
function plainAuthHandler(target: TransportTarget): PlainAuthHandler {
  return ({ authMethods, sendCommand, resolve, reject }) => {
    if (!authMethods.includes('PLAIN')) {
      const error: AuthError = new Error('SMTP authentication mechanism unavailable');
      error.subdeckAuth = 'unavailable';
      reject(error);
      return;
    }
    const token = Buffer.from(`\0${target.username}\0${target.password}`, 'utf8').toString(
      'base64',
    );
    sendCommand(`AUTH PLAIN ${token}`, (err, data) => {
      if (err) {
        reject(err);
        return;
      }
      if (data.status === 235) resolve();
      else reject(new Error(`SMTP authentication failed with status ${Number(data.status) || 0}`));
    });
  };
}

function transportTimeouts(deadline: number): number {
  const remaining = Math.max(1, deadline - Date.now());
  return Math.min(remaining, SMTP_TIMEOUT_MS);
}

/** nodemailer transport 选项：TLS/认证/超时口径集中在此，供单测断言。 */
export function buildTransportOptions(
  target: TransportTarget,
  deadline: number = Date.now() + SMTP_TIMEOUT_MS,
): TransportOptions {
  const timeout = transportTimeouts(deadline);
  const options: TransportOptions = {
    host: target.host,
    port: target.port,
    secure: target.secure === true,
    requireTLS: target.requireTLS === true,
    ignoreTLS: false,
    opportunisticTLS: false,
    name: EHLO_NAME,
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
    dnsTimeout: timeout,
    socketCloseTimeout: 0,
  };
  // 非 IP host 用 host 做 SNI；IP host 不传 servername（Node 拒绝 IP SNI）。
  if (!net.isIP(target.host)) options.tls = { servername: target.host };
  if (target.username) {
    options.auth = { user: target.username, pass: target.password };
    // 服务器未通告 AUTH 时也要进入认证阶段，由 PLAIN handler 决定是否发送凭据。
    options.forceAuth = true;
    options.customAuth = { PLAIN: plainAuthHandler(target) };
  }
  return options;
}

function sanitizeSubject(value: unknown): string {
  const text = String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 200)
    .trim();
  return text || 'Sub-Deck';
}

function composeText(title: unknown, message: unknown): string {
  return [String(title || '').trim(), String(message || '').trim()].filter(Boolean).join('\n\n');
}

/** 邮件内容：固定 base64 正文、单 Message-ID、无 Bcc/X-Mailer、不读取文件/URL。 */
export function buildMailOptions(
  target: MailTarget,
  title: unknown,
  text: string,
): SendMailOptions {
  return {
    from: target.from,
    to: [...target.to],
    subject: sanitizeSubject(title),
    text,
    encoding: 'base64',
    messageId: `<${randomUUID()}@subdeck.local>`,
    xMailer: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

function validAddress(value: unknown): boolean {
  const text = String(value || '');
  return text.length > 0 && text.length <= 254 && EMAIL_PATTERN.test(text);
}

function validHost(value: string): boolean {
  // 与渠道归一化同口径：拒绝空白/控制字符、协议与路径，避免命令注入或误解析。
  // eslint-disable-next-line no-control-regex -- 有意拒绝 C0 控制字符和 DEL
  return value.length > 0 && !/[\s\u0000-\u001f\u007f/\\@]/.test(value);
}

function readTarget(config: ChannelConfig): SmtpTarget {
  const host = String(config?.host || '').trim();
  const port = Number(config?.port);
  const from = String(config?.from || '').trim();
  const to = Array.isArray(config?.to) ? config.to.map((item) => String(item).trim()) : [];
  if (!validHost(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw failure('invalid_url', 'SMTP 配置不完整');
  }
  // 传输层再校验一次地址：拒绝 CR/LF/空白与多余收件人，避免邮件头/命令注入。
  if (!validAddress(from) || to.length === 0 || to.length > 10 || !to.every(validAddress)) {
    throw failure('invalid_url', 'SMTP 地址无效');
  }
  const password = String(config.password || '');
  return {
    host,
    port,
    secure: config.secure === true,
    allowInsecureAuth: config.allowInsecureAuth === true,
    requireTLS: config.secure !== true && password !== '' && config.allowInsecureAuth !== true,
    username: String(config.username || ''),
    password,
    from,
    to,
  };
}

function tlsFromError(err: unknown): string {
  const view = err as SmtpErrorView | null | undefined;
  return classifyFetchError({ code: String(view?.originalCode || view?.code || '') });
}

/** nodemailer 错误 → 既有投递类别；只保留固定文案，不透出服务器响应或凭据。 */
function classifySmtpError(err: unknown, target: SmtpTarget | null): SmtpErrorClassification {
  const view = err as SmtpErrorView | null | undefined;
  const code = String(view?.code || '').toUpperCase();
  const responseCode = Number(view?.responseCode) || 0;
  const command = String(view?.command || '').toUpperCase();
  if (code === 'EAUTH') {
    if (view?.subdeckAuth === 'unavailable')
      return { kind: 'auth', message: AUTH_UNAVAILABLE_MESSAGE };
    return { kind: 'auth', message: AUTH_FAILED_MESSAGE };
  }
  if (code === 'ETIMEDOUT') return { kind: 'timeout', message: '' };
  // deadline 到点由 AbortController 中止；正常情况下外层已按 timeout 返回，这里兜底防误归类。
  if (code === 'EABORT' || view?.name === 'AbortError') return { kind: 'timeout', message: '' };
  if (code === 'EDNS') return { kind: 'dns', message: '' };
  if (code === 'EPROTOCOL') {
    return { kind: 'invalid_response', message: INVALID_RESPONSE_MESSAGE };
  }
  if (code === 'ETLS') {
    // requireTLS 下服务器拒绝 STARTTLS：保持旧实现的精确文案（不降级明文）。
    if (target?.requireTLS && !target.secure && responseCode >= 400 && command === 'STARTTLS') {
      return { kind: 'tls', message: STARTTLS_REQUIRED_MESSAGE };
    }
    return { kind: 'tls', message: '' };
  }
  if (code === 'EENVELOPE' || code === 'EMESSAGE') {
    return responseCode
      ? { kind: 'smtp', message: `SMTP 服务器返回 ${responseCode}`, status: responseCode }
      : { kind: 'smtp', message: '' };
  }
  if (responseCode) {
    // EHLO/连接阶段的 4xx/5xx 回复按服务器拒绝处理，与旧实现一致。
    return { kind: 'smtp', message: `SMTP 服务器返回 ${responseCode}`, status: responseCode };
  }
  return { kind: tlsFromError(err), message: '' };
}

function asFailure(err: unknown, target: SmtpTarget | null): DeliveryResult {
  const failureLike = err as DeliveryResult | null | undefined;
  if (failureLike && failureLike.ok === false) return failureLike;
  const { kind, message, status } = classifySmtpError(err, target);
  return failure(kind, message, status || 0);
}

/**
 * 外层总 deadline：到点用 AbortSignal 中止在途 SMTP 连接（nodemailer 收到 abort 后关闭连接，
 * socketCloseTimeout:0 时直接销毁 socket），再按超时返回；返回后 sendMail 不可能再以成功结算。
 * transport.close() 只释放 transport 自身，不关闭 send() 持有的活动连接，因此不能替代 abort。
 */
async function sendWithDeadline(
  transport: ReturnType<typeof nodemailer.createTransport>,
  mail: SendMailOptions,
  deadline: number,
  signal?: AbortSignal,
): Promise<SendOutcome> {
  const remaining = deadline - Date.now();
  if (remaining <= 0 || signal?.aborted) return { timedOut: true, info: null };
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolveTimeout: ((outcome: SendOutcome) => void) | null = null;
  const onAbort = () => {
    timedOut = true;
    controller.abort();
    resolveTimeout?.({ timedOut: true, info: null });
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeout = new Promise<SendOutcome>((resolve) => {
    resolveTimeout = resolve;
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      resolve({ timedOut: true, info: null });
    }, remaining);
  });
  try {
    const sending = transport.sendMail({ ...mail, signal: controller.signal }).then(
      (info: MailInfo): SendOutcome => ({ timedOut: false, info }),
      (err: unknown): SendOutcome => {
        // abort 与 deadline 同一刻发生时以 deadline 为准，避免把中止误报成连接类错误。
        if (timedOut) return { timedOut: true, info: null };
        throw err;
      },
    );
    // 外层 deadline 先到时要保证底层 promise 的拒绝不会变成 unhandled rejection。
    sending.catch(() => {});
    return await Promise.race([sending, timeout]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * 发送一封纯文本通知邮件。返回投递结果对象（不抛异常），与 HTTP 渠道结果同构。
 * 调用方负责把 title/message 收敛到上限；正文超限直接失败，不建立连接。
 */
export async function sendSmtpMail({
  config,
  title,
  message,
  deadline = Date.now() + SMTP_TIMEOUT_MS,
  signal,
}: SmtpMailInput): Promise<DeliveryResult> {
  let target: SmtpTarget;
  let mail: SendMailOptions;
  try {
    target = readTarget(config);
    const text = composeText(title, message);
    if (Buffer.byteLength(text, 'utf8') > MAIL_LIMIT) return failure('too_large');
    mail = buildMailOptions(target, title, text);
  } catch (err) {
    return asFailure(err, null);
  }
  if (deadline - Date.now() <= 0 || signal?.aborted) return failure('timeout');
  let transport: ReturnType<typeof nodemailer.createTransport> | null = null;
  try {
    transport = nodemailer.createTransport(buildTransportOptions(target, deadline));
    const outcome = await sendWithDeadline(transport, mail, deadline, signal);
    if (outcome.timedOut) return failure('timeout');
    const rejected = Array.isArray(outcome.info?.rejected) ? outcome.info.rejected : [];
    // 06-decision-01：多收件人部分被拒时已接受者可能收到；固定文案，不回显地址。
    if (rejected.length > 0) return failure('smtp', PARTIAL_REJECT_MESSAGE);
    return { ok: true, kind: '', status: 0, message: '' };
  } catch (err) {
    return asFailure(err, target);
  } finally {
    transport?.close();
  }
}
