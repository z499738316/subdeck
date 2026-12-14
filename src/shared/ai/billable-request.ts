/*
 * AI 计费请求谓词（JS 侧唯一副本）。
 *
 * 与 `src/modules/logs/traffic-stats/sql.js#AI_BILLABLE_REQUEST_CONDITION` 逐项对齐：
 * POST、最终 2xx、对话或非对话推理路径、排除 count_tokens、排除流式中途错误。
 * 访问日志落库收尾用它判断「这一行是否计费请求」，不是计费行就剥掉五个费用键。
 * 修改任一侧都必须同步另一侧，并由 `test/ai-billable-request-parity.test.js` 对拍。
 */
import type { AiJsonObject } from '../../types/ai.js';

const NONCHAT_SUFFIXES = [
  '/v1/embeddings',
  '/v1/rerank',
  '/v1/audio/speech',
  '/v1/audio/transcriptions',
  '/v1/images/generations',
  '/v1/videos',
  '/v1/moderations',
];

/* SQLite LIKE 对 ASCII 大小写不敏感；这里用小写比较保持同口径。 */
function endsWithIgnoreCase(text: string, suffix: string) {
  if (text.length < suffix.length) return false;
  return text.slice(-suffix.length).toLowerCase() === suffix;
}

/**
 * 与 SQL 的 `COALESCE(json_extract(detail,'$.stream_error'), 0) = 0` 等价：
 * 缺失/null/false/数字 0 视为无 stream_error；true、非 0 数字、字符串、对象/数组
 * 都算「有」（SQLite 里文本与数字比较不相等）。
 */
function streamErrorBlocks(value: unknown) {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return true;
  if (typeof value === 'number') return value !== 0;
  return true;
}

interface BillableAiRequestRow {
  method?: unknown;
  status?: unknown;
  path?: unknown;
  detail?: AiJsonObject | null;
}

export function isBillableAiRequest({ method, status, path, detail }: BillableAiRequestRow) {
  if (method !== 'POST') return false;
  const code = Number(status) || 0;
  if (code < 200 || code >= 300) return false;
  const value = String(path || '');
  const inference =
    endsWithIgnoreCase(value, '/v1/messages') ||
    endsWithIgnoreCase(value, '/v1/chat/completions') ||
    endsWithIgnoreCase(value, '/v1/responses') ||
    endsWithIgnoreCase(value, '/v1/responses/compact') ||
    NONCHAT_SUFFIXES.some((suffix) => endsWithIgnoreCase(value, suffix));
  if (!inference) return false;
  if (endsWithIgnoreCase(value, '/count_tokens')) return false;
  return !streamErrorBlocks(detail?.stream_error);
}
