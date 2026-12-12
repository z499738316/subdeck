/*
 * 书源体检 fetch 域基础件（S4-17 自 src/book-source-checks.js 原样移出）。
 *
 * 只承载单地址探测的错误分类、响应体限额读取与中止结果构造；不含 run 级
 * 限频/批次/通知状态。SSRF/重定向安全语义零改动：
 * - BODY_LIMIT/SNIFF_LIMIT 仍为 2 MB / 64 KB；
 * - hopAbortOutcome/reserveHostSlot 需要根门面注入 safeHost 与 timing 活引用
 *   （deps.getTiming()，禁止 import 期快照，set/reset ForTest 替换对象后立即生效）。
 */
const BODY_LIMIT = 2 * 1024 * 1024;
const SNIFF_LIMIT = 64 * 1024;

/** 注入 fetch 的响应体最小接口（生产为 ReadableStream）。 */
export interface FetchBodyLike {
  getReader(): {
    read(): Promise<{ done: boolean; value?: Uint8Array }>;
    cancel(): Promise<void>;
    releaseLock(): void;
  };
  cancel(): Promise<void>;
}

export interface FetchResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  body?: FetchBodyLike | null;
}

/** 未迁移 JS seam 与注入错误的宽松形状（错误码/原因只读取，不改变运行期）。 */
export interface ErrorLike {
  message?: unknown;
  code?: unknown;
  name?: unknown;
  cause?: ErrorLike;
  errors?: unknown[];
  deadline?: unknown;
}

export interface AbortOutcomeOptions {
  cancelled?: boolean;
  incomplete?: boolean;
  sourceTimedOut?: boolean;
  runTimedOut?: boolean;
  hopTimedOut?: boolean;
}

export interface AbortOutcome {
  kind: string;
  reasonCode: string;
  httpStatus: number;
}

export interface HostPacingState {
  hostNext?: Map<string, number>;
}

export interface HostPacingMap extends Map<string, number> {
  hostNext?: Map<string, number>;
}

export interface HopDeps {
  safeHost(value: unknown): string;
  getTiming(): { hostIntervalMs: number };
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function classifySafeUrlError(raw: unknown): string {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 message。
  const err = raw as ErrorLike | null | undefined;
  const message = String(err?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('无法解析')) return 'dns_error';
  return 'invalid_url';
}

function classifyFetchError(raw: unknown): string {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 code/cause。
  const err = raw as ErrorLike | null | undefined;
  const cause = err?.cause || err;
  const code = String(cause?.code || err?.code || '').toUpperCase();
  if (code.includes('ENOTFOUND') || code.includes('EAI_AGAIN')) return 'dns_error';
  if (
    code.includes('CERT') ||
    code.includes('TLS') ||
    code.includes('SSL') ||
    code === 'EPROTO' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  ) {
    return 'tls_error';
  }
  if (code.includes('TIMEOUT') || code === 'ETIMEDOUT') return 'connect_timeout';
  return 'connect_error';
}

function httpReason(status: unknown): { status: string; reasonCode: string } {
  const code = Number(status) || 0;
  if (code === 401) return { status: 'unknown', reasonCode: 'http_401' };
  if (code === 403) return { status: 'unknown', reasonCode: 'http_403' };
  if (code === 429) return { status: 'unknown', reasonCode: 'rate_limited' };
  if (code === 404) return { status: 'suspect', reasonCode: 'http_404' };
  if (code === 410) return { status: 'suspect', reasonCode: 'http_410' };
  if (code >= 500 && code <= 599) return { status: 'suspect', reasonCode: 'http_5xx' };
  if (code >= 300 && code <= 399) return { status: 'unknown', reasonCode: 'http_3xx' };
  return { status: 'unknown', reasonCode: 'http_4xx' };
}

async function readBodyLimited(
  response: FetchResponseLike,
  { deadlineAt = 0, signal }: { deadlineAt?: number; signal?: AbortSignal | null } = {},
): Promise<{ bytes: number; truncated: boolean; sample: string }> {
  if (!response.body) {
    return { bytes: 0, truncated: false, sample: '' };
  }
  const reader = response.body.getReader();
  const sampleParts: Uint8Array[] = [];
  let sampleBytes = 0;
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (deadlineAt && Date.now() >= deadlineAt) {
        throw Object.assign(new Error('deadline'), { name: 'AbortError', deadline: true });
      }
      const { done, value } = await reader.read();
      if (done) break;
      // base 对 done=false 但 value 缺失会在 Buffer.from 抛 TypeError；此处显式抛同型错误。
      if (value === undefined) throw new TypeError('响应体块缺失');
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (sampleBytes < SNIFF_LIMIT) {
        const part = chunk.subarray(0, SNIFF_LIMIT - sampleBytes);
        sampleParts.push(part);
        sampleBytes += part.length;
      }
      if (total >= BODY_LIMIT) {
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  return {
    bytes: total,
    truncated,
    sample: Buffer.concat(sampleParts).toString('utf8').slice(0, SNIFF_LIMIT),
  };
}

function abortOutcome({
  cancelled,
  incomplete,
  sourceTimedOut,
  runTimedOut,
  hopTimedOut,
}: AbortOutcomeOptions): AbortOutcome {
  if (cancelled) return { kind: 'unknown', reasonCode: 'cancelled', httpStatus: 0 };
  if (incomplete || sourceTimedOut || runTimedOut) {
    return { kind: 'unknown', reasonCode: 'incomplete', httpStatus: 0 };
  }
  if (hopTimedOut) return { kind: 'suspect', reasonCode: 'connect_timeout', httpStatus: 0 };
  return { kind: 'suspect', reasonCode: 'connect_error', httpStatus: 0 };
}

// 单请求定时器可能先于单条/批次预算定时器 1–2ms 触发；由“谁先到期”决定分类会漂移，
// 因此预算受限的 hop 超时一律按预算中止记录，只有真正的 requestTimeout 才是 connect_timeout。
function hopAbortOutcome(
  deps: HopDeps,
  url: unknown,
  redirects: number,
  budgetBound: boolean,
): AbortOutcome & { redirects: number; host: string; attempts: number } {
  const abort = budgetBound ? { incomplete: true } : { hopTimedOut: true };
  return { ...abortOutcome(abort), redirects, host: deps.safeHost(url), attempts: 1 };
}

async function reserveHostSlot(
  deps: HopDeps,
  host: string,
  state: HostPacingState | HostPacingMap,
  signal?: AbortSignal | null,
  intervalMs: number = deps.getTiming().hostIntervalMs,
): Promise<void> {
  const key = String(host || '').toLowerCase();
  if (!key) return;
  const now = Date.now();
  const next = Math.max(now, state.hostNext?.get(key) || 0);
  if (state.hostNext) state.hostNext.set(key, next + intervalMs);
  const wait = next - now;
  if (wait > 0) await sleep(wait, signal);
}

export {
  sleep,
  classifySafeUrlError,
  classifyFetchError,
  httpReason,
  readBodyLimited,
  abortOutcome,
  hopAbortOutcome,
  reserveHostSlot,
};
