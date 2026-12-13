/*
 * AI 工具响应限读：content-length 预检 + 流式累计，绝不整包无限缓冲。
 * 所有 ai-tools 远程读取共用一个硬上限（默认 4 MiB）；调用方可用更小的
 * maxBytes 截断，但达到硬上限一律固定错误。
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
};

export const TOOL_RESPONSE_HARD_LIMIT_BYTES = 4 * 1024 * 1024;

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

/**
 * 读取响应体：最多保留 maxBytes，同时计数到 hardLimitBytes；
 * 超过硬上限立即取消 reader 并抛固定 HttpError，不继续缓冲。
 */
export async function readResponseBuffer(
  response: ResponseView,
  {
    maxBytes = TOOL_RESPONSE_HARD_LIMIT_BYTES,
    hardLimitBytes = TOOL_RESPONSE_HARD_LIMIT_BYTES,
  }: ReadOptions = {},
) {
  const limit = Math.max(1, Math.round(Number(hardLimitBytes) || TOOL_RESPONSE_HARD_LIMIT_BYTES));
  const keep = Math.max(0, Math.min(limit, Math.round(Number(maxBytes) || 0)));
  const declared = Number(response.headers?.get?.('content-length') || 0);
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => {});
    throw overLimitError(limit);
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > limit) throw overLimitError(limit);
    return {
      buffer: buffer.subarray(0, keep),
      bytes: buffer.length,
      truncated: buffer.length > keep,
    };
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let stored = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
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
