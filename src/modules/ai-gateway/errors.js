import { sseEvent } from '../../shared/ai/protocol/index.js';

export class AiUpstreamError extends Error {
  constructor(
    message,
    {
      status = 502,
      upstreamStatus = 0,
      retryable = true,
      detail = '',
      headers = null,
      errorExtra = null,
      ttsAudioFailure = '',
      retryAfter = '',
    } = {},
  ) {
    super(String(message || 'AI 上游请求失败'));
    this.name = 'AiUpstreamError';
    this.status = status;
    this.upstreamStatus = upstreamStatus;
    this.retryable = retryable;
    // 脱敏后的上游详情只用于管理端“测试连接”与本地排障，不直接返回给网关客户端。
    this.detail = String(detail || '');
    // 需要透传给客户端的响应头（目前仅 429 的 Retry-After），与 HttpError.extra 对齐。
    this.extra = {};
    if (headers && typeof headers === 'object') this.extra.headers = headers;
    // 迁移未完成时固定返回 error.code=tts_resource_needs_resave，不依赖 detail。
    if (errorExtra && typeof errorExtra === 'object') this.extra.error = errorExtra;
    // 429 上游 Retry-After（仅 B5a 分发器透传；旧 HTTP 不消费，保持 parity）。
    this.retryAfter = String(retryAfter || '');
    // 管理员 TTS 连接测试的内部标记（'empty' | 'invalid'）：只由 testAiUpstream
    // 转成固定的 tts_test_audio_* code；公开 /ai 路径不读取、不暴露。
    this.ttsAudioFailure =
      ttsAudioFailure === 'empty' || ttsAudioFailure === 'invalid' ? ttsAudioFailure : '';
  }
}

export function anthropicErrorType(status) {
  switch (Number(status)) {
    case 400:
      return 'invalid_request_error';
    case 401:
      return 'authentication_error';
    case 403:
      return 'permission_error';
    case 404:
      return 'not_found_error';
    case 405:
      return 'invalid_request_error';
    case 413:
      return 'request_too_large';
    case 429:
      return 'rate_limit_error';
    case 503:
      return 'overloaded_error';
    case 529:
      return 'overloaded_error';
    default:
      return 'api_error';
  }
}

export function sendAnthropicError(res, status, message, headers = {}, errorExtra = null) {
  const extra = errorExtra && typeof errorExtra === 'object' ? errorExtra : {};
  if (res.headersSent) {
    if (!res.writableEnded) {
      res.write(
        sseEvent('error', {
          type: 'error',
          error: {
            type: anthropicErrorType(status),
            message: String(message || '请求失败'),
            ...extra,
          },
        }),
      );
      res.end();
    }
    return;
  }
  const code = [400, 401, 403, 404, 405, 413, 429, 500, 502, 503, 504, 529].includes(Number(status))
    ? Number(status)
    : 500;
  const body = JSON.stringify({
    type: 'error',
    error: {
      type: anthropicErrorType(code),
      message: String(message || '请求失败'),
      ...extra,
    },
  });
  res.writeHead(code, {
    ...headers,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

export function openAiErrorType(status) {
  switch (Number(status)) {
    case 400:
    case 404:
    case 405:
    case 413:
    case 415:
    case 422:
      return 'invalid_request_error';
    case 401:
      return 'authentication_error';
    case 403:
      return 'permission_error';
    case 429:
      return 'rate_limit_error';
    case 500:
    case 502:
    case 503:
    case 504:
    case 529:
      return 'server_error';
    default:
      return 'api_error';
  }
}

export function sendOpenAiError(res, status, message, headers = {}, errorExtra = null) {
  const extra = errorExtra && typeof errorExtra === 'object' ? errorExtra : {};
  const body = {
    error: {
      message: String(message || '请求失败'),
      type: openAiErrorType(status),
      param: null,
      code: null,
      ...extra,
    },
  };
  if (res.headersSent) {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(body)}\n\ndata: [DONE]\n\n`);
      res.end();
    }
    return;
  }
  const code = [400, 401, 403, 404, 405, 413, 415, 422, 429, 500, 502, 503, 504, 529].includes(
    Number(status),
  )
    ? Number(status)
    : 500;
  res.writeHead(code, {
    ...headers,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}
