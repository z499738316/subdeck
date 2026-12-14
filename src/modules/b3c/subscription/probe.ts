/*
 * 订阅单地址探测（复制旧 probe 内核，注入 fetchImpl/assertSafeUrl）。
 * 安全语义：逐跳校验、最多 5 跳、manual 重定向、收到响应头即取消正文、
 * 浏览器 UA 清洗；不写入完整 URL/正文。
 */
import { firstUrlLine, hostOf, sanitizeUserAgent } from './helpers.js';
import type { FetchResponseLike } from '../book-source/outcome.js';

const MAX_REDIRECTS = 5;
const DEFAULT_UA = 'clash.meta/v1.19.33';

export interface SubscriptionUserInfo {
  upload: number | null;
  download: number | null;
  total: number | null;
  expire: number | null;
  userinfoPresent: boolean;
}

export interface SubscriptionProbeOutcome {
  status: string;
  kind: string;
  errorCode: string;
  httpStatus: number;
  ttfbMs: number;
  host: string;
  contentType: string;
  userinfo: SubscriptionUserInfo;
  redirects: number;
  noFlow?: boolean;
}

export interface SubscriptionProbeDeps {
  fetchImpl(
    url: URL,
    init: {
      method: string;
      redirect: string;
      headers: Record<string, string>;
      signal: AbortSignal;
    },
  ): Promise<FetchResponseLike>;
  assertSafeUrl(url: string, options: { allowPrivate: boolean }): Promise<URL>;
  timeoutMs?: number;
}

/** 未迁移 JS seam 与注入错误的宽松形状（只读取固定 code/name，不改运行期）。 */
interface ProbeErrorLike {
  message?: unknown;
  code?: unknown;
  name?: unknown;
  cause?: ProbeErrorLike;
  errors?: ProbeErrorLike[];
}

interface HopContext {
  current: URL;
  host: string;
  userAgent: string;
  started: number;
  deadline: number;
  redirects: number;
  fetchImpl: SubscriptionProbeDeps['fetchImpl'];
  assertSafeUrl: SubscriptionProbeDeps['assertSafeUrl'];
  signal: AbortSignal | null;
  ttfbMs?: number;
  contentType?: string;
}

/** 已拿到响应头的 hop 上下文（ttfb/contentType 必填）。 */
type ResponseHopContext = HopContext & { ttfbMs: number; contentType: string };

type HopOutcome =
  | { outcome: SubscriptionProbeOutcome }
  | { response: FetchResponseLike; ttfbMs: number; contentType: string };

function parseNonNegativeInt(value: unknown): number | null {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const parsed = Number.parseInt(text, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function parseSubscriptionUserInfo(raw: unknown): SubscriptionUserInfo {
  const text = String(raw || '').trim();
  const result: SubscriptionUserInfo = {
    upload: null,
    download: null,
    total: null,
    expire: null,
    userinfoPresent: Boolean(text),
  };
  if (!text) return result;
  const fields = new Map();
  for (const part of text.split(/[;,]/)) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const key = part.slice(0, index).trim().toLowerCase();
    const value = part.slice(index + 1).trim();
    if (key) fields.set(key, value);
  }
  result.upload = parseNonNegativeInt(fields.get('upload'));
  result.download = parseNonNegativeInt(fields.get('download'));
  result.total = parseNonNegativeInt(fields.get('total'));
  const rawExpire = parseNonNegativeInt(fields.get('expire'));
  if (rawExpire !== null) {
    if (rawExpire === 0) result.expire = 0;
    else if (String(rawExpire).length >= 13) result.expire = rawExpire;
    else result.expire = rawExpire * 1000;
  }
  return result;
}

const TLS_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'ERR_TLS_INVALID_PROTOCOL_VERSION',
  'ERR_TLS_PROTOCOL_VERSION_CONFLICT',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
  'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA',
  'ERR_SSL_PACKET_LENGTH_TOO_LONG',
  'EPROTO',
]);
const DNS_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN']);
const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'EPIPE',
  'EADDRNOTAVAIL',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CLOSED',
  'UND_ERR_ABORTED',
]);
const STORED_CODES = new Set([...TLS_CODES, ...DNS_CODES, ...NETWORK_CODES]);

function collectCodes(
  err: ProbeErrorLike | null | undefined,
  out: string[] = [],
  depth = 0,
): string[] {
  if (!err || depth > 4) return out;
  const code = String(err.code || '').toUpperCase();
  if (code) out.push(code);
  if (Array.isArray(err.errors)) {
    for (const nested of err.errors) collectCodes(nested, out, depth + 1);
  }
  if (err.cause && err.cause !== err) collectCodes(err.cause, out, depth + 1);
  return out;
}

function classifySafeUrlError(raw: unknown): string {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 message。
  const err = raw as ProbeErrorLike | null | undefined;
  const message = String(err?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('无法解析')) return 'dns';
  return 'invalid_url';
}

function classifyProbeError(raw: unknown): { kind: string; errorCode: string } {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 name/code/cause。
  const err = raw as ProbeErrorLike | null | undefined;
  const codes = collectCodes(err);
  const stored = codes.filter((code) => STORED_CODES.has(code));
  const pick = (allow: (code: string) => boolean) => stored.find(allow) || '';
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
    return { kind: 'timeout', errorCode: pick((code) => NETWORK_CODES.has(code)) };
  }
  if (codes.some((code) => DNS_CODES.has(code))) {
    return { kind: 'dns', errorCode: pick((code) => DNS_CODES.has(code)) };
  }
  if (codes.some((code) => TLS_CODES.has(code) || /CERT|TLS|SSL/.test(code))) {
    return { kind: 'tls', errorCode: pick((code) => TLS_CODES.has(code)) };
  }
  return { kind: 'connect', errorCode: pick((code) => NETWORK_CODES.has(code)) };
}

function makeOutcome({
  host,
  redirects,
  kind,
  errorCode,
  httpStatus,
  ttfbMs,
  contentType,
  userinfo,
}: {
  host: string;
  redirects: number;
  kind: string;
  errorCode: string;
  httpStatus: number;
  ttfbMs: number;
  contentType: string;
  userinfo: SubscriptionUserInfo;
}): SubscriptionProbeOutcome {
  return {
    status: kind ? 'failed' : 'ok',
    kind,
    errorCode,
    httpStatus,
    ttfbMs,
    host,
    contentType,
    userinfo,
    redirects,
  };
}

function failedOutcome(
  context: { host: string; redirects: number },
  kind: string,
  httpStatus = 0,
): SubscriptionProbeOutcome {
  return makeOutcome({
    host: context.host,
    redirects: context.redirects,
    kind,
    errorCode: '',
    httpStatus,
    ttfbMs: 0,
    contentType: '',
    userinfo: parseSubscriptionUserInfo(''),
  });
}

async function requestHop(ctx: HopContext): Promise<HopOutcome> {
  const remaining = ctx.deadline - Date.now();
  if (remaining <= 0) return { outcome: failedOutcome(ctx, 'timeout') };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  const onAbort = () => controller.abort();
  if (ctx.signal?.aborted) onAbort();
  else ctx.signal?.addEventListener('abort', onAbort, { once: true });
  let response: FetchResponseLike;
  try {
    response = await ctx.fetchImpl(ctx.current, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': ctx.userAgent },
      signal: controller.signal,
    });
  } catch (err) {
    const classification = classifyProbeError(err);
    return {
      outcome: makeOutcome({
        host: ctx.host,
        redirects: ctx.redirects,
        kind: classification.kind,
        errorCode: classification.errorCode,
        httpStatus: 0,
        ttfbMs: 0,
        contentType: '',
        userinfo: parseSubscriptionUserInfo(''),
      }),
    };
  } finally {
    clearTimeout(timer);
    ctx.signal?.removeEventListener('abort', onAbort);
  }
  return {
    response,
    ttfbMs: Date.now() - ctx.started,
    contentType: String(response.headers.get('content-type') || '')
      .trim()
      .slice(0, 200),
  };
}

async function followRedirect(
  response: FetchResponseLike,
  ctx: ResponseHopContext,
): Promise<{ outcome: SubscriptionProbeOutcome } | { current: URL }> {
  if (response.body) await response.body.cancel().catch(() => {});
  if (ctx.redirects >= MAX_REDIRECTS) {
    return { outcome: failedOutcome(ctx, 'redirects', response.status) };
  }
  const location = response.headers.get('location');
  if (!location) return { outcome: failedOutcome(ctx, 'redirects', response.status) };
  try {
    const current = await ctx.assertSafeUrl(new URL(location, ctx.current).href, {
      allowPrivate: false,
    });
    return { current };
  } catch (err) {
    return { outcome: failedOutcome(ctx, classifySafeUrlError(err), response.status) };
  }
}

async function finalOutcome(
  response: FetchResponseLike,
  ctx: ResponseHopContext,
): Promise<SubscriptionProbeOutcome> {
  if (response.body) await response.body.cancel().catch(() => {});
  const ok = response.status >= 200 && response.status < 300;
  return makeOutcome({
    host: ctx.host,
    redirects: ctx.redirects,
    kind: ok ? '' : response.status >= 500 ? 'http_5xx' : 'http_4xx',
    errorCode: '',
    httpStatus: response.status,
    ttfbMs: ctx.ttfbMs,
    contentType: ctx.contentType,
    userinfo: parseSubscriptionUserInfo(ok ? response.headers.get('subscription-userinfo') : ''),
  });
}

export type SubscriptionProbeFn = (
  url: unknown,
  options?: { ua?: unknown; timeoutMs?: unknown; signal?: AbortSignal | null },
) => Promise<SubscriptionProbeOutcome>;

export function createSubscriptionProbe({
  fetchImpl,
  assertSafeUrl,
  timeoutMs = 10_000,
}: Partial<SubscriptionProbeDeps> = {}): SubscriptionProbeFn {
  if (typeof fetchImpl !== 'function') throw new Error('订阅探测需要 fetchImpl');
  if (typeof assertSafeUrl !== 'function') throw new Error('订阅探测需要 assertSafeUrl');
  return async function probeSubscriptionUrl(
    url,
    { ua = '', timeoutMs: override, signal = null } = {},
  ) {
    const initial = firstUrlLine(url);
    const started = Date.now();
    const deadline = started + Math.max(1, Number(override) || timeoutMs);
    const host = hostOf(initial);
    const userAgent = sanitizeUserAgent(ua) || DEFAULT_UA;
    let current: URL;
    try {
      current = await assertSafeUrl(initial, { allowPrivate: false });
    } catch (err) {
      return makeOutcome({
        host,
        redirects: 0,
        kind: classifySafeUrlError(err),
        errorCode: '',
        httpStatus: 0,
        ttfbMs: 0,
        contentType: '',
        userinfo: parseSubscriptionUserInfo(''),
      });
    }
    let redirects = 0;
    while (true) {
      const ctx = {
        current,
        host,
        userAgent,
        started,
        deadline,
        redirects,
        fetchImpl,
        assertSafeUrl,
        signal,
      };
      const hop = await requestHop(ctx);
      if ('outcome' in hop) return hop.outcome;
      const responseCtx = { ...ctx, ttfbMs: hop.ttfbMs, contentType: hop.contentType };
      if ([301, 302, 303, 307, 308].includes(hop.response.status)) {
        const redirect = await followRedirect(hop.response, responseCtx);
        if ('outcome' in redirect) return redirect.outcome;
        current = redirect.current;
        redirects += 1;
        continue;
      }
      return finalOutcome(hop.response, responseCtx);
    }
  };
}
