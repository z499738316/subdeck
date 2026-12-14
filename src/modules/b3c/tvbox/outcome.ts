/* S4-22 C2：探测结果分类与受限正文读取（自 src/tvbox-checks.js 随迁，语义零改动）。 */
import type { ErrorLike, FetchResponseLike } from '../book-source/outcome.js';

const BODY_LIMIT = 2 * 1024 * 1024;
export const SNIFF_LIMIT = 64 * 1024;

export function classifySafeUrlError(raw: unknown): string {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 message。
  const err = raw as ErrorLike | null | undefined;
  const message = String(err?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('无法解析')) return 'dns_error';
  return 'invalid_url';
}

export function classifyFetchError(raw: unknown): string {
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

export function httpReason(status: unknown): { status: string; reasonCode: string } {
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

/** 可重试判定输入：探测结果的最小只读字段。 */
export interface RetryableResult {
  cancelled?: boolean;
  incomplete?: boolean;
  reasonCode?: string;
}

export function isRetryable(result: RetryableResult | null): boolean {
  if (!result || result.cancelled || result.incomplete) return false;
  return (
    typeof result.reasonCode === 'string' &&
    ['dns_error', 'tls_error', 'connect_error', 'connect_timeout', 'http_5xx'].includes(
      result.reasonCode,
    )
  );
}

export interface LimitedBody {
  bytes: number;
  truncated: boolean;
  text: string;
  sample: string;
}

/** 只读取前 2 MB；保留全文用于解析，前 64 KB 用于挑战特征嗅探。 */
export async function readBodyLimitedText(
  response: FetchResponseLike,
  { deadlineAt = 0, signal }: { deadlineAt?: number; signal?: AbortSignal | null } = {},
): Promise<LimitedBody> {
  if (!response.body) return { bytes: 0, truncated: false, text: '', sample: '' };
  const reader = response.body.getReader();
  const chunks = [];
  let sampleBytes = 0;
  const sampleParts = [];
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
        const keep = chunk.subarray(0, Math.max(0, BODY_LIMIT - (total - chunk.length)));
        if (keep.length) chunks.push(keep);
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(chunk);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  return {
    bytes: Math.min(total, BODY_LIMIT),
    truncated,
    text: Buffer.concat(chunks).toString('utf8'),
    sample: Buffer.concat(sampleParts).toString('utf8'),
  };
}
