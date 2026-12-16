import { sseEvent } from '../../shared/ai/protocol/index.js';

/** 响应写出 seam：Node http ServerResponse 与 b5a 的结构性 seam 均可传入。 */
interface ErrorResponseLike {
  headersSent: boolean;
  writableEnded: boolean;
  writeHead(statusCode: number, headers: Record<string, string>): unknown;
  end(chunk?: string): unknown;
}

/** 已进入 SSE 分支时的写出视窗：运行期 res 为 http.ServerResponse（含 write）。 */
type ErrorResponseWriter = ErrorResponseLike & { write(chunk: string): unknown };

/** 透传/附带字段容器；headers 与 error 由调用方保证形态。 */
interface AiUpstreamErrorExtra {
  headers?: unknown;
  error?: unknown;
}

interface AiUpstreamErrorOptions {
  status?: number;
  upstreamStatus?: number;
  retryable?: boolean;
  detail?: unknown;
  headers?: unknown;
  errorExtra?: unknown;
  ttsAudioFailure?: unknown;
  retryAfter?: unknown;
}

/** OpenAI 错误体：固定字段 + 透传 extra（extra 可能覆盖同名键，与 base 展开顺序一致）。 */
interface OpenAiErrorBody {
  error: {
    message: string;
    type: string;
    param: null;
    code: null;
    [key: string]: unknown;
  };
}

export class AiUpstreamError extends Error {
  declare status: number;
  declare upstreamStatus: number;
  declare retryable: boolean;
  declare detail: string;
  declare extra: AiUpstreamErrorExtra;
  declare retryAfter: string;
  declare ttsAudioFailure: string;

  constructor(
    message: unknown,
    {
      status = 502,
      upstreamStatus = 0,
      retryable = true,
      detail = '',
      headers = null,
      errorExtra = null,
      ttsAudioFailure = '',
      retryAfter = '',
    }: AiUpstreamErrorOptions = {},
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

export function anthropicErrorType(status: unknown) {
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
    case 408:
      return 'api_error';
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

export function sendAnthropicError(
  res: ErrorResponseLike,
  status: number,
  message: unknown,
  headers: Record<string, string> = {},
  errorExtra: Record<string, unknown> | null = null,
) {
  const extra = errorExtra && typeof errorExtra === 'object' ? errorExtra : {};
  if (res.headersSent) {
    if (!res.writableEnded) {
      (res as ErrorResponseWriter).write(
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
  const code = [400, 401, 403, 404, 405, 408, 413, 429, 500, 502, 503, 504, 529].includes(
    Number(status),
  )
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

export function openAiErrorType(status: unknown) {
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
    case 408:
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

export function sendOpenAiError(
  res: ErrorResponseLike,
  status: number,
  message: unknown,
  headers: Record<string, string> = {},
  errorExtra: Record<string, unknown> | null = null,
) {
  const extra = errorExtra && typeof errorExtra === 'object' ? errorExtra : {};
  const body: OpenAiErrorBody = {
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
      (res as ErrorResponseWriter).write(`data: ${JSON.stringify(body)}\n\ndata: [DONE]\n\n`);
      res.end();
    }
    return;
  }
  const code = [400, 401, 403, 404, 405, 408, 413, 415, 422, 429, 500, 502, 503, 504, 529].includes(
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
