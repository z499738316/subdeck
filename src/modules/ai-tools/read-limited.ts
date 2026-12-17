/*
 * AI 工具响应限读：content-length 预检 + 流式累计，绝不整包无限缓冲。
 * 所有 ai-tools 远程读取共用一个硬上限（默认 4 MiB）；调用方可用更小的
 * maxBytes 截断，但达到硬上限一律固定错误。可选 deadline 覆盖响应头之后
 * 的正文读取（与请求起始时间共享剩余预算）。
 */
import { HttpError } from '../../infra/errors.js';

/** 响应头视图：content-length 预检只读该字段，缺失按 0 处理。 */
type ResponseHeadersView = {
  get?: (name: string) => string | null;
};

/** 响应体 reader 视图：done=true 时不再读取 value，循环先判 done。 */
type BodyReaderView = {
  read: () => Promise<{ done: boolean; value: Uint8Array }>;
  cancel: () => Promise<unknown>;
  releaseLock?: () => void;
};

/** 响应体视图：null 表示无流式 body，走 arrayBuffer 一次性读取后校验。 */
type BodyView = {
  getReader: () => BodyReaderView;
  cancel: () => Promise<unknown>;
};

/** fetch 响应视图（统一出站传输/Node 全局 Response 均满足该形状）。 */
type ResponseView = {
  headers?: ResponseHeadersView | null;
  body?: BodyView | null;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

/** 限读选项：两个上限都经 Number/有限性归一，缺省回落硬上限。 */
type ReadOptions = {
  maxBytes?: unknown;
  hardLimitBytes?: unknown;
  deadlineAt?: unknown;
  timeoutMs?: unknown;
};

export const TOOL_RESPONSE_HARD_LIMIT_BYTES = 4 * 1024 * 1024;
export const TOOL_TIMEOUT_MESSAGE = '请求超时';

/** 工具出站超时固定错误：504 + code=timeout，文案不含目标 URL/host/IP/正文。 */
export function toolTimeoutError(): HttpError {
  return new HttpError(504, TOOL_TIMEOUT_MESSAGE, { code: 'timeout' });
}

/** 识别工具超时错误（统一 code/状态，供各工具映射 error_code=timeout）。 */
export function isToolTimeoutError(err: unknown): boolean {
  if (!(err instanceof HttpError)) return false;
  const extra = (err as { extra?: { code?: unknown } }).extra;
  return extra?.code === 'timeout' && err.status === 504;
}

function isAbortLike(err: unknown): boolean {
  const view = err as { name?: unknown } | null | undefined;
  return view?.name === 'AbortError' || view?.name === 'TimeoutError';
}

export function formatByteLimit(limit: number): string {
  if (limit >= 1024 * 1024) {
    const mb = limit / 1024 / 1024;
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(limit / 1024))} KB`;
}

function overLimitError(limit: number) {
  return new HttpError(502, `源内容超过 ${formatByteLimit(limit)}`);
}

function resolveDeadline(options: ReadOptions): number {
  if (options.deadlineAt !== undefined && options.deadlineAt !== null) {
    const direct = Number(options.deadlineAt);
    if (Number.isFinite(direct)) return direct;
  }
  const timeout = Number(options.timeoutMs);
  if (Number.isFinite(timeout) && timeout > 0) return Date.now() + timeout;
  return Infinity;
}

/** 与剩余 deadline 竞争等待；超时/abort 统一取消回调并抛固定超时错误。 */
async function withDeadline<T>(
  pending: Promise<T>,
  deadlineAt: number,
  onTimeout: () => Promise<unknown> | undefined,
): Promise<T> {
  if (!Number.isFinite(deadlineAt)) return pending;
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) {
    await onTimeout()?.catch(() => {});
    throw toolTimeoutError();
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(toolTimeoutError()), remaining);
    timer.unref?.();
  });
  try {
    return await Promise.race([pending, timeout]);
  } catch (err) {
    if (isToolTimeoutError(err) || isAbortLike(err)) {
      await onTimeout()?.catch(() => {});
      throw toolTimeoutError();
    }
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function readBodyBuffer(
  reader: BodyReaderView,
  keep: number,
  limit: number,
  deadlineAt: number,
) {
  const chunks: Buffer[] = [];
  let total = 0;
  let stored = 0;
  try {
    while (true) {
      const { done, value } = await withDeadline(reader.read(), deadlineAt, () => reader.cancel());
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw overLimitError(limit);
      }
      if (stored < keep) {
        const slice = chunk.subarray(0, keep - stored);
        chunks.push(slice);
        stored += slice.length;
      }
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return { buffer: Buffer.concat(chunks, stored), bytes: total, truncated: total > keep };
}

async function readArrayBuffer(
  response: ResponseView,
  keep: number,
  limit: number,
  deadlineAt: number,
) {
  const pending = response.arrayBuffer();
  const buffer = Buffer.from(
    await withDeadline(pending, deadlineAt, () => response.body?.cancel()),
  );
  if (buffer.length > limit) throw overLimitError(limit);
  return {
    buffer: buffer.subarray(0, keep),
    bytes: buffer.length,
    truncated: buffer.length > keep,
  };
}

/**
 * 读取响应体：最多保留 maxBytes，同时计数到 hardLimitBytes；
 * 超过硬上限立即取消 reader 并抛固定 HttpError，不继续缓冲。
 * deadlineAt/timeoutMs 到期取消读取并抛固定超时错误。
 */
export async function readResponseBuffer(response: ResponseView, options: ReadOptions = {}) {
  const {
    maxBytes = TOOL_RESPONSE_HARD_LIMIT_BYTES,
    hardLimitBytes = TOOL_RESPONSE_HARD_LIMIT_BYTES,
  } = options;
  const limit = Math.max(1, Math.round(Number(hardLimitBytes) || TOOL_RESPONSE_HARD_LIMIT_BYTES));
  const keep = Math.max(0, Math.min(limit, Math.round(Number(maxBytes) || 0)));
  const deadlineAt = resolveDeadline(options);
  const declared = Number(response.headers?.get?.('content-length') || 0);
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => {});
    throw overLimitError(limit);
  }
  if (!response.body) return readArrayBuffer(response, keep, limit, deadlineAt);
  const reader = response.body.getReader();
  return readBodyBuffer(reader, keep, limit, deadlineAt);
}
