/*
 * 虚拟客户端模拟请求执行器（Phase 4 批 2，F-4 / R-29 / R-30）：
 * - 单请求 ≤5 秒（AbortController + signal 真正中止），单次工具调用合计 ≤10 秒；
 * - 单响应 ≤5 MiB：声明 Content-Length 或实际字节数超限即拒绝，且发生在任何解析之前；
 * - 异常就地收口为类别码（timeout / response_too_large / internal_error），
 *   不保留异常 message / stack / 地址 / 正文，不抛 500；
 * - 只经注入的 simulateRequest 端口（Fastify inject 晚绑定），不触发任何网络出站。
 */
import type {
  ClientSimulationPorts,
  SimulationRequestSpec,
  SimulationResponse,
} from './client-simulation-types.js';

export const SIM_PER_REQUEST_TIMEOUT_MS = 5000;
export const SIM_TOTAL_TIMEOUT_MS = 10_000;
export const SIM_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

export type SimFailureCode = 'timeout' | 'response_too_large' | 'internal_error';

export interface SimRequestSuccess {
  ok: true;
  status: number;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  body: string;
  bytes: number;
  latencyMs: number;
}

export interface SimRequestFailure {
  ok: false;
  code: SimFailureCode;
  httpStatus: number;
  latencyMs: number;
}

export type SimRequestOutcome = SimRequestSuccess | SimRequestFailure;
export type SimRequestInput = Omit<SimulationRequestSpec, 'signal'>;

function elapsedSince(started: number, now: () => number): number {
  return Math.max(0, Number(now()) - started);
}

/** 大小写无关读取响应头（响应头键不落报告，仅用于判定与计数核对）。 */
export function headerOf(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string {
  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== target) continue;
    const value = headers[key];
    return Array.isArray(value) ? value.join(', ') : String(value ?? '');
  }
  return '';
}

export function byteLengthOf(body: string): number {
  return Buffer.byteLength(body, 'utf8');
}

function isAbortError(error: unknown): boolean {
  const view = error as { name?: unknown; code?: unknown } | null | undefined;
  return view?.name === 'AbortError' || view?.code === 'ABORT_ERR';
}

function declaredTooLarge(headers: SimulationResponse['headers']): boolean {
  const declared = headerOf(headers, 'content-length').trim();
  if (!/^\d+$/.test(declared)) return false;
  return Number(declared) > SIM_MAX_RESPONSE_BYTES;
}

/** 响应形状检查与大小判定（解析前按字节数拒绝；不截断正文）。 */
export function inspectResponse(
  response: SimulationResponse | null | undefined,
  started: number,
  now: () => number,
): SimRequestOutcome {
  const latencyMs = elapsedSince(started, now);
  if (!response || typeof response !== 'object') {
    return { ok: false, code: 'internal_error', httpStatus: 0, latencyMs };
  }
  const status = Number(response.status);
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    return { ok: false, code: 'internal_error', httpStatus: 0, latencyMs };
  }
  const headers = response.headers && typeof response.headers === 'object' ? response.headers : {};
  if (declaredTooLarge(headers)) {
    return { ok: false, code: 'response_too_large', httpStatus: status, latencyMs };
  }
  const body = typeof response.body === 'string' ? response.body : '';
  const bytes = byteLengthOf(body);
  if (bytes > SIM_MAX_RESPONSE_BYTES) {
    return { ok: false, code: 'response_too_large', httpStatus: status, latencyMs };
  }
  return { ok: true, status, headers, body, bytes, latencyMs };
}

async function performRequest(
  port: NonNullable<ClientSimulationPorts['request']>,
  spec: SimulationRequestSpec,
  started: number,
  now: () => number,
): Promise<SimRequestOutcome> {
  try {
    const response = await port(spec);
    return inspectResponse(response, started, now);
  } catch (error) {
    if (spec.signal.aborted || isAbortError(error)) {
      return { ok: false, code: 'timeout', httpStatus: 0, latencyMs: elapsedSince(started, now) };
    }
    return {
      ok: false,
      code: 'internal_error',
      httpStatus: 0,
      latencyMs: elapsedSince(started, now),
    };
  }
}

function timeoutPromise(
  timeoutMs: number,
  controller: AbortController,
  started: number,
  now: () => number,
): { promise: Promise<SimRequestOutcome>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<SimRequestOutcome>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ ok: false, code: 'timeout', httpStatus: 0, latencyMs: elapsedSince(started, now) });
    }, timeoutMs);
    if (timer && typeof timer === 'object' && 'unref' in timer) timer.unref();
  });
  return {
    promise,
    cancel: () => {
      if (timer) clearTimeout(timer);
    },
  };
}

async function runRequest(
  ports: ClientSimulationPorts,
  deadline: number,
  spec: SimRequestInput,
  now: () => number,
  outerSignal?: AbortSignal,
): Promise<SimRequestOutcome> {
  const port = ports.request;
  if (typeof port !== 'function') {
    return { ok: false, code: 'internal_error', httpStatus: 0, latencyMs: 0 };
  }
  const remaining = deadline - Number(now());
  if (remaining <= 0) return { ok: false, code: 'timeout', httpStatus: 0, latencyMs: 0 };
  const timeoutMs = Math.min(SIM_PER_REQUEST_TIMEOUT_MS, remaining);
  const started = Number(now());
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (outerSignal?.aborted) controller.abort();
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = timeoutPromise(timeoutMs, controller, started, now);
  const pending = performRequest(port, { ...spec, signal: controller.signal }, started, now);
  pending.catch((): undefined => undefined);
  const outcome = await Promise.race([pending, timer.promise]);
  timer.cancel();
  outerSignal?.removeEventListener('abort', onOuterAbort);
  return outcome;
}

export interface SimulationRunner {
  request(spec: SimRequestInput): Promise<SimRequestOutcome>;
  remainingMs(): number;
}

/** 单次工具调用运行器：总预算 10 秒，跨多次请求共享剩余时间。 */
export function createSimulationRunner(
  ports: ClientSimulationPorts,
  now: () => number,
  outerSignal?: AbortSignal,
): SimulationRunner {
  const deadline = Number(now()) + SIM_TOTAL_TIMEOUT_MS;
  return {
    request: (spec) => runRequest(ports, deadline, spec, now, outerSignal),
    remainingMs: () => deadline - Number(now()),
  };
}
