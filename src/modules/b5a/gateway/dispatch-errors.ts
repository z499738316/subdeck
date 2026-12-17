/* `/ai` 错误响应封装：预算头、429 Retry-After 与脱敏详情。 */
import { HttpError } from '../../../infra/errors.js';
import { AI_CORS_HEADERS, AiUpstreamError, sanitizeUpstreamError } from '../../ai-gateway/core.js';

/** 网关错误发送 seam（dispatch 的 buildGatewayContext 注入，运行期签名不变）。 */
export type SendGatewayError = (
  status: number,
  message: unknown,
  headers?: Record<string, string>,
  errorExtra?: unknown,
) => void;

/** HttpError.extra 的局部视图：只在 instanceof 守卫后读取既有预算头/错误码。 */
interface HttpErrorExtra {
  headers?: Record<string, string>;
  error?: unknown;
  budget?: unknown;
}

/** 预算元数据（scope/scopeId/period/metric/used/limit/resetAt）随错误信封下发。 */
function mergeErrorExtra(extra: HttpErrorExtra | undefined) {
  const base = extra?.error;
  const budget = extra?.budget;
  if (!budget || typeof budget !== 'object') return base || null;
  if (!base || typeof base !== 'object') return { budget };
  return { ...(base as Record<string, unknown>), budget };
}

export function createSendFailure(nonChatInbound: boolean, sendGatewayError: SendGatewayError) {
  return (err: unknown, fallbackMessage = '网关内部错误') => {
    if (err instanceof AiUpstreamError || err instanceof HttpError) {
      const budgetHeaders: Record<string, string> =
        (err?.extra as HttpErrorExtra | undefined)?.headers || {};
      const errorExtra = mergeErrorExtra(err?.extra as HttpErrorExtra | undefined);
      const detail =
        nonChatInbound && err instanceof AiUpstreamError && err.detail
          ? sanitizeUpstreamError(String(err.detail), [], [], 2048)
          : '';
      const message = detail ? `${err.message}：${detail}` : err.message;
      const retryHeader: Record<string, string> =
        err instanceof AiUpstreamError && err.status === 429 && err.retryAfter
          ? { 'Retry-After': err.retryAfter }
          : {};
      sendGatewayError(
        err.status,
        message,
        { ...AI_CORS_HEADERS, ...retryHeader, ...budgetHeaders },
        errorExtra,
      );
      return;
    }
    sendGatewayError(500, fallbackMessage, AI_CORS_HEADERS);
  };
}
