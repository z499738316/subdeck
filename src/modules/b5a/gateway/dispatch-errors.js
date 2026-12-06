/* `/ai` 错误响应封装：预算头、429 Retry-After 与脱敏详情。 */
import { HttpError } from '../../../infra/errors.js';
import { AI_CORS_HEADERS, AiUpstreamError, sanitizeUpstreamError } from '../../ai-gateway/core.js';

export function createSendFailure(nonChatInbound, sendGatewayError) {
  return (err, fallbackMessage = '网关内部错误') => {
    if (err instanceof AiUpstreamError || err instanceof HttpError) {
      const budgetHeaders = err?.extra?.headers || {};
      const errorExtra = err?.extra?.error || null;
      const detail =
        nonChatInbound && err instanceof AiUpstreamError && err.detail
          ? sanitizeUpstreamError(String(err.detail), [], [], 2048)
          : '';
      const message = detail ? `${err.message}：${detail}` : err.message;
      const retryHeader =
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
