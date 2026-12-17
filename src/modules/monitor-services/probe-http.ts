/*
 * HTTP(S) 探测（R-02/R-03/R-08/R-14）。
 *
 * 手动逐跳重定向（≤5），每跳重新解析并校验地址；连接固定使用已校验 IP，
 * Host/SNI 仍为原域名，不在连接阶段二次 DNS。只 GET/HEAD，固定 UA/Accept，
 * 无 Cookie/Authorization/自定义头/请求体，不使用系统代理；TLS 默认校验且不可关闭。
 *
 * 4.10.0 起支持可选响应断言：判定顺序固定为状态码 → 响应时间 → 响应头 →
 * 正文，只有配置正文断言（包含/不包含/JSON）且前三步全部通过后才读取正文，
 * 且请求带 `Accept-Encoding: identity`；正文读取上限 256 KiB（UTF-8 字节），
 * 超限立即 destroy 并判 `body_too_large`；压缩/非 UTF-8 判 `body_undecodable`；
 * 读取共用探测总 deadline；不保存、不记录正文。无断言时保持 4.9.0 行为
 * （响应头到达即 destroy，不读正文）。
 */
import http from 'node:http';
import https from 'node:https';
import { VERSION } from '../../infra/config.js';
import {
  MAX_BODY_BYTES,
  evaluateBodyAssertions,
  evaluateHeaderAssertion,
  hasBodyAssertions,
} from './assertions.js';
import { normalizeHostname, parseIpv4, parseIpv6 } from './target-guard.js';
import { classifyError, familyOf, revalidateTarget } from './validation.js';
import type { ResolvedAddress } from './validation.js';

export const MAX_REDIRECTS = 5;
export const USER_AGENT = `Subdeck-Monitor/${VERSION}`;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

export interface ProbeResult {
  ok: boolean;
  responseMs: number | null;
  errorType: string;
  httpStatus: number;
  certExpiresAt: string | null;
  redirects?: number;
  failureReason?: string;
  slowLimitMs?: number | null;
  [key: string]: unknown;
}

interface ProbeHttpOptions {
  method?: unknown;
  expectedStatus?: unknown;
  timeoutMs?: number;
  deps?: Record<string, unknown>;
  assertions?: unknown;
  signal?: AbortSignal | null;
  [key: string]: unknown;
}

interface AssertionsLike {
  maxResponseMs?: unknown;
}

interface CertLike {
  valid_to?: unknown;
}

interface IncomingResponseLike {
  statusCode?: unknown;
  headers?: Record<string, unknown>;
  socket?: { getPeerCertificate?: () => unknown } | null;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  destroy(): void;
}

interface ClientRequestLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  end(): void;
  destroy(error?: unknown): void;
}

type RequestFn = (
  options: Record<string, unknown>,
  callback: (res: IncomingResponseLike) => void,
) => ClientRequestLike;

type BodyReadResult = { ok: true; text: string } | { ok: false; errorType: string };

interface BodyReader {
  promise: Promise<BodyReadResult>;
  fail(errorType: string): void;
}

interface HopInfo {
  statusCode: number;
  headers: Record<string, unknown> | undefined;
  certExpiresAt: string | null;
  responseMs: number;
  redirect: boolean;
}

type HopSuccess = HopInfo & { readBody?: () => Promise<BodyReadResult> };

interface HopFailure {
  errorType: string;
}

type HopOutcome = HopSuccess | HopFailure;

interface RequestState {
  settled: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  request: ClientRequestLike | null;
  bodyReader: BodyReader | null;
  finish(value: HopOutcome): void;
  clearTimer(): void;
}

interface RequestContext {
  isHttps: boolean;
  deps: Record<string, unknown>;
  hopStart: number;
  wantBody: boolean;
  expectedStatus: unknown;
  config: unknown;
  signal?: AbortSignal | null;
}

interface HopOptions {
  wantBody: boolean;
  hopStart: number;
  expectedStatus: unknown;
  config: unknown;
  signal?: AbortSignal | null;
}

type RedirectResult = { ok: true; url: string } | { ok: false; errorType: string };

function nowMs(deps: Record<string, unknown> | null | undefined): number {
  return typeof deps?.now === 'function' ? (deps.now as () => number)() : Date.now();
}

function failure(errorType: string, redirects = 0): ProbeResult {
  return {
    ok: false,
    responseMs: null,
    errorType,
    httpStatus: 0,
    certExpiresAt: null,
    redirects,
    failureReason: '',
    slowLimitMs: null,
  };
}

function certExpiryOf(res: IncomingResponseLike): string | null {
  try {
    // 边界：TLS socket 证书对象视图；只读取既有 valid_to。
    const cert = res.socket?.getPeerCertificate?.() as CertLike | null | undefined;
    if (!cert || !cert.valid_to) return null;
    const parsed = Date.parse(cert.valid_to as string);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  } catch {
    return null;
  }
}

function requestOptions(
  url: URL,
  resolvedAddress: ResolvedAddress,
  method: string,
  deps: Record<string, unknown>,
  wantBody: boolean,
): Record<string, unknown> {
  const isHttps = url.protocol === 'https:';
  const hostname = normalizeHostname(url.hostname);
  const headers: Record<string, string> = {
    Host: url.host,
    'User-Agent': USER_AGENT,
    Accept: '*/*',
  };
  // 只有需要读取正文时要求不压缩；其余配置保持 4.9.0 请求头。
  if (wantBody) headers['Accept-Encoding'] = 'identity';
  const options: Record<string, unknown> = {
    host: resolvedAddress.address,
    family: resolvedAddress.family || familyOf(resolvedAddress.address),
    port: url.port ? Number(url.port) : isHttps ? 443 : 80,
    path: `${url.pathname || '/'}${url.search}`,
    method,
    headers,
    agent: false,
    rejectUnauthorized: true,
  };
  if (isHttps) {
    if (parseIpv4(hostname) === null && parseIpv6(hostname) === null) {
      options.servername = hostname;
    }
    if (deps.ca) options.ca = deps.ca;
  }
  return options;
}

function bodyError(errorType: string): BodyReadResult {
  return { ok: false, errorType };
}

function abortError(): BodyReadResult {
  return { ok: false, errorType: 'aborted' };
}

function bodyPreflightError(res: IncomingResponseLike): string | null {
  const encoding = String(res.headers?.['content-encoding'] || '').toLowerCase();
  if (encoding && encoding !== 'identity') return 'body_undecodable';
  const declared = Number(res.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return 'body_too_large';
  return null;
}

function destroyResponse(res: IncomingResponseLike): void {
  try {
    res.destroy();
  } catch {
    /* ignore */
  }
}

/** 响应体读取：按字节上限累计，压缩/超限/不可解码直接失败；不保留正文。 */
function createBodyReader(
  res: IncomingResponseLike,
  signal: AbortSignal | null = null,
): BodyReader {
  const chunks: Buffer[] = [];
  let total = 0;
  let settled = false;
  let settle: (value: BodyReadResult) => void = () => {};
  const promise = new Promise<BodyReadResult>((resolve) => {
    settle = resolve;
  });
  const destroy = (): void => destroyResponse(res);
  const finish = (value: BodyReadResult): void => {
    if (settled) return;
    settled = true;
    if (signal) signal.removeEventListener('abort', onAbort);
    settle(value);
  };
  const onAbort = (): void => {
    finish(abortError());
    destroy();
  };
  if (signal?.aborted) {
    onAbort();
    return { promise, fail: () => {} };
  }
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const fail = (errorType: string): void => {
    finish(bodyError(errorType));
    destroy();
  };
  const preflight = bodyPreflightError(res);
  if (preflight) {
    fail(preflight);
    return { promise, fail };
  }
  res.on('data', (chunk) => {
    if (settled) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buffer.length;
    if (total > MAX_BODY_BYTES) {
      fail('body_too_large');
      return;
    }
    chunks.push(buffer);
  });
  res.on('end', () => {
    try {
      finish({ ok: true, text: TEXT_DECODER.decode(Buffer.concat(chunks)) });
    } catch {
      finish(bodyError('body_undecodable'));
    }
  });
  res.on('aborted', () => finish(bodyError('reset')));
  res.on('error', () => finish(bodyError('reset')));
  return { promise, fail };
}

function onTimeout(state: RequestState): void {
  const error = new Error('request timeout') as Error & { code?: string };
  error.code = 'ETIMEDOUT';
  state.clearTimer();
  // 先结算 timeout 再销毁：销毁触发的 aborted/error 不得覆盖 timeout（D1）。
  state.bodyReader?.fail('timeout');
  state.finish({ errorType: 'timeout' });
  try {
    state.request?.destroy(error);
  } catch {
    /* ignore */
  }
}

function finishWithoutBody(state: RequestState, res: IncomingResponseLike, info: HopInfo): void {
  state.clearTimer();
  state.finish(info);
  res.destroy();
}

function startBodyRead(
  state: RequestState,
  res: IncomingResponseLike,
  info: HopInfo,
  signal: AbortSignal | null = null,
): void {
  state.bodyReader = createBodyReader(res, signal);
  void state.bodyReader.promise.then(() => state.clearTimer());
  state.finish({ ...info, readBody: () => state.bodyReader?.promise as Promise<BodyReadResult> });
}

function onResponse(state: RequestState, res: IncomingResponseLike, context: RequestContext): void {
  const statusCode = Number(res.statusCode) || 0;
  const headers = res.headers;
  const responseMs = Math.max(0, Math.round(nowMs(context.deps) - context.hopStart));
  const certExpiresAt = context.isHttps ? certExpiryOf(res) : null;
  const redirect = REDIRECT_STATUSES.has(statusCode);
  res.on('error', () => {});
  const info: HopInfo = { statusCode, headers, certExpiresAt, responseMs, redirect };
  if (!context.wantBody || redirect) {
    finishWithoutBody(state, res, info);
    return;
  }
  // 判定顺序固定：状态码 → 响应时间 → 响应头；全部通过后才读取正文。
  // 状态码不符或 slow 时立即断开、正文消费为 0（B-1 红线 / AC-02）。
  if (statusCode !== context.expectedStatus) {
    finishWithoutBody(state, res, info);
    return;
  }
  // 边界：断言配置视图；Number.isInteger 通过即数字，与 base 读取同一字段。
  const maxResponseMs = (context.config as AssertionsLike | null | undefined)?.maxResponseMs;
  const slowLimit = Number.isInteger(maxResponseMs) ? (maxResponseMs as number) : null;
  if (slowLimit !== null && responseMs > slowLimit) {
    finishWithoutBody(state, res, info);
    return;
  }
  if (!evaluateHeaderAssertion(context.config, headers).ok) {
    finishWithoutBody(state, res, info);
    return;
  }
  startBodyRead(state, res, info, context.signal || null);
}

function onRequestError(state: RequestState, err: unknown): void {
  state.clearTimer();
  state.bodyReader?.fail('reset');
  state.finish({ errorType: classifyError(err) });
}

function createRequestState(
  resolve: (value: HopOutcome) => void,
  signal: AbortSignal | null,
  abortHandler: (state: RequestState) => void,
): RequestState {
  const listener = (): void => abortHandler(state);
  const state: RequestState = {
    settled: false,
    timer: null,
    request: null,
    bodyReader: null,
    finish(value): void {
      if (state.settled) return;
      state.settled = true;
      if (signal) signal.removeEventListener('abort', listener);
      resolve(value);
    },
    clearTimer(): void {
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
    },
  };
  if (signal) signal.addEventListener('abort', listener, { once: true });
  return state;
}

function abortRequestHop(state: RequestState): void {
  if (state.settled) return;
  state.clearTimer();
  state.bodyReader?.fail('aborted');
  state.finish({ errorType: 'aborted' });
  try {
    state.request?.destroy(new Error('aborted'));
  } catch {
    /* ignore */
  }
}

function requestHop(
  url: URL,
  resolved: { addresses: ResolvedAddress[] },
  method: string,
  deadline: number,
  deps: Record<string, unknown>,
  { wantBody, hopStart, expectedStatus, config }: HopOptions,
  signal: AbortSignal | null = null,
): Promise<HopOutcome> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ errorType: 'aborted' });
      return;
    }
    const timeout = Math.max(1, deadline - nowMs(deps));
    const isHttps = url.protocol === 'https:';
    // 边界：注入 httpRequest/httpsRequest 为兼容桩；base 直接使用真值注入或 node 实现。
    const requestFn = (
      isHttps ? deps.httpsRequest || https.request : deps.httpRequest || http.request
    ) as RequestFn;
    const state = createRequestState(resolve, signal, abortRequestHop);
    state.timer = setTimeout(() => onTimeout(state), timeout);
    if (typeof state.timer.unref === 'function') state.timer.unref();
    try {
      const options = requestOptions(url, resolved.addresses[0], method, deps, wantBody);
      const onResponseCallback = (res: IncomingResponseLike): void =>
        onResponse(state, res, {
          isHttps,
          deps,
          hopStart,
          wantBody,
          expectedStatus,
          config,
          signal,
        });
      state.request = requestFn(options, onResponseCallback);
      state.request.on('error', (err) => onRequestError(state, err));
      state.request.end();
    } catch (err) {
      state.clearTimer();
      state.finish({ errorType: classifyError(err) });
    }
  });
}

/** 计算重定向目标；拒绝非 http(s)、userinfo、fragment、控制字符与超长。 */
export function resolveRedirect(current: unknown, location: unknown): RedirectResult {
  if (typeof location !== 'string' || !location.trim()) return { ok: false, errorType: 'redirect' };
  // eslint-disable-next-line no-control-regex -- 拒绝 Location 中的控制字符
  if (/[\u0000-\u001f\u007f]/.test(location) || location.length > 2000) {
    return { ok: false, errorType: 'redirect' };
  }
  let next: URL;
  try {
    next = new URL(location, current as string | URL);
  } catch {
    return { ok: false, errorType: 'redirect' };
  }
  if (next.protocol !== 'http:' && next.protocol !== 'https:') {
    return { ok: false, errorType: 'redirect' };
  }
  if (next.username || next.password) return { ok: false, errorType: 'redirect' };
  if (next.hash) return { ok: false, errorType: 'redirect' };
  if (!next.hostname) return { ok: false, errorType: 'redirect' };
  return { ok: true, url: next.toString() };
}

function finalResult(outcome: HopSuccess, matchesStatus: boolean): ProbeResult {
  return {
    ok: matchesStatus,
    responseMs: outcome.responseMs,
    errorType: matchesStatus ? '' : 'http_status',
    httpStatus: outcome.statusCode,
    certExpiresAt: outcome.certExpiresAt || null,
    failureReason: '',
    slowLimitMs: null,
  };
}

/** 断言失败结果（errorType 只取 content_mismatch / slow）。 */
function assertionFailure(
  outcome: HopSuccess,
  errorType: string,
  failureReason: string,
  slowLimitMs: number | null = null,
): ProbeResult {
  return {
    ok: false,
    responseMs: outcome.responseMs,
    errorType,
    httpStatus: outcome.statusCode,
    certExpiresAt: outcome.certExpiresAt || null,
    failureReason,
    slowLimitMs,
  };
}

/** 最终响应断言评估：状态码 → 响应时间 → 响应头 → 正文；首个失败即返回。 */
async function evaluateFinalResponse(
  outcome: HopSuccess,
  expectedStatus: unknown,
  config: unknown,
  wantBody: boolean,
): Promise<ProbeResult> {
  if (outcome.statusCode !== expectedStatus) return finalResult(outcome, false);
  // 边界：断言配置视图；Number.isInteger 通过即数字。
  const maxResponseMs = (config as AssertionsLike | null | undefined)?.maxResponseMs;
  const slowLimit = Number.isInteger(maxResponseMs) ? (maxResponseMs as number) : null;
  if (slowLimit !== null && outcome.responseMs > slowLimit) {
    return assertionFailure(outcome, 'slow', '', slowLimit);
  }
  const header = evaluateHeaderAssertion(config, outcome.headers);
  if (!header.ok) return assertionFailure(outcome, 'content_mismatch', header.reason || '');
  if (wantBody) {
    // 边界：wantBody 时 startBodyRead 必已挂载 readBody；base 直接调用同一函数。
    const readBody = outcome.readBody as () => Promise<BodyReadResult>;
    const body = await readBody();
    if ('errorType' in body) {
      // 读取阶段超时/连接重置保持既有错误类别；其余按内容不可校验处理。
      if (body.errorType === 'timeout' || body.errorType === 'reset') {
        return { ...assertionFailure(outcome, body.errorType, ''), httpStatus: outcome.statusCode };
      }
      if (body.errorType === 'aborted') {
        return { ...assertionFailure(outcome, 'aborted', ''), httpStatus: outcome.statusCode };
      }
      return assertionFailure(outcome, 'content_mismatch', body.errorType);
    }
    const content = evaluateBodyAssertions(config, body.text);
    if (!content.ok) return assertionFailure(outcome, 'content_mismatch', content.reason || '');
  }
  return finalResult(outcome, true);
}

/**
 * 单次探测尝试（含重定向链）。deps: { resolver, httpRequest, httpsRequest, ca, now }。
 * 返回 { ok, responseMs, errorType, httpStatus, certExpiresAt, redirects, failureReason, slowLimitMs }。
 */
export async function probeHttp(
  target: unknown,
  options: Record<string, unknown> = {},
): Promise<ProbeResult> {
  const opts = options as ProbeHttpOptions;
  const method = opts.method === undefined ? 'GET' : opts.method;
  const expectedStatus = opts.expectedStatus === undefined ? 200 : opts.expectedStatus;
  const timeoutMs = opts.timeoutMs === undefined ? 10_000 : opts.timeoutMs;
  const deps = opts.deps || {};
  const signal = opts.signal instanceof AbortSignal ? opts.signal : null;
  if (signal?.aborted) return failure('aborted');
  const assertions = opts.assertions === undefined ? {} : opts.assertions;
  const httpMethod = String(method || 'GET').toUpperCase();
  const config: unknown = assertions && typeof assertions === 'object' ? assertions : {};
  const wantBody = httpMethod !== 'HEAD' && hasBodyAssertions(config);
  const deadline = nowMs(deps) + timeoutMs;
  let current = String(target);
  let redirects = 0;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (signal?.aborted) return failure('aborted', redirects);
    const remaining = deadline - nowMs(deps);
    if (remaining <= 0) return failure('timeout', redirects);
    const hopStart = nowMs(deps);
    const resolved = await revalidateTarget('http', current, {
      resolver: deps.resolver,
      timeoutMs: remaining,
      signal,
    });
    if (signal?.aborted) return failure('aborted', redirects);
    if (!resolved.ok) return failure(resolved.errorType, redirects);
    let url: URL;
    try {
      url = new URL(current);
    } catch {
      return failure('invalid_target', redirects);
    }
    const outcome = await requestHop(
      url,
      resolved,
      httpMethod,
      deadline,
      deps,
      { wantBody, hopStart, expectedStatus, config, signal },
      signal,
    );
    if (signal?.aborted) return failure('aborted', redirects);
    if ('errorType' in outcome) return failure(outcome.errorType, redirects);
    if (outcome.redirect || REDIRECT_STATUSES.has(outcome.statusCode)) {
      if (redirects >= MAX_REDIRECTS) return failure('redirect', redirects);
      const next = resolveRedirect(current, outcome.headers?.location);
      if ('errorType' in next) return failure(next.errorType, redirects);
      redirects += 1;
      current = next.url;
      continue;
    }
    const result = await evaluateFinalResponse(outcome, expectedStatus, config, wantBody);
    return { ...result, redirects };
  }
  return failure('redirect', redirects);
}
