/*
 * 外部冻结面（report/agent/install/status/public/ai）的框架级错误出口。
 *
 * Fastify 在路由匹配前抛出 FST_ERR_BAD_URL / FST_ERR_MAX_PARAM_LENGTH 时不会执行
 * onRequest/onSend，也不带路由 config.external；这里按原始 URL 的严格字面前缀
 * （禁止 `/api/*` 通配）识别外部面，按旧协议原生响应返回：
 * status-page 404 HTML、/install 404 文本或 405、report 404 JSON、agent 404 文本/JSON；
 * 公开订阅家族（/sub、/profile、/rules、/tvbox、/booksource、/opml、/raw）
 * 一律 404 纯文本，与旧入口框架级失败一致，不落 3.0 JSON 400/414。
 * 4.1.0 起旧 `/deck`、`/cc`、`/i`、`/status-page`、`/api/host` 前缀不再识别，
 * 其框架级失败走通用 400/414（不触达业务、不出现 5xx）。
 */
import { randomUUID } from 'node:crypto';
import { resolveClientIp } from '../../infra/client-ip.js';
import { AI_CORS_HEADERS } from '../../modules/ai-gateway/core.js';
import {
  externalBaseHeaders,
  sendJsonOld,
  sendTextExternal,
} from './routes/b4-external-helpers.js';
import { externalKindOfPathname, rawPathname } from './route-path.js';
import {
  RATE_LIMIT_HTML,
  STATUS_PAGE_404_HEADERS,
  STATUS_PAGE_NOT_FOUND_HTML,
} from '../../modules/monitor-services/public-status-page.js';

/** 原始请求 seam：与外部面 helper 的 ExternalRequest 同形。 */
interface FrameworkRawRequest {
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string; [key: symbol]: unknown };
  connection?: { remoteAddress?: string };
}

/** 框架级错误请求 seam。 */
interface FrameworkRequest {
  id?: unknown;
  method?: unknown;
  raw: FrameworkRawRequest;
}

/** 原始响应 seam：与外部面 helper 的 RawResponseLike 同形。 */
interface FrameworkRawResponse {
  headersSent?: boolean;
  writeHead(status: number, headers: Record<string, unknown>): unknown;
  end(payload?: unknown): unknown;
  destroy(): unknown;
}

/** 框架级错误 reply seam。 */
interface FrameworkReply {
  raw: FrameworkRawResponse;
}

/** 由原始 URL 识别外部冻结面；非法百分号编码不影响字面前缀判断。 */
export function externalFrameworkKind(rawUrl: unknown) {
  return externalKindOfPathname(rawPathname(rawUrl));
}

function sendStatusPage404(request: FrameworkRequest, raw: FrameworkRawResponse) {
  const body = Buffer.from(STATUS_PAGE_NOT_FOUND_HTML, 'utf8');
  raw.writeHead(404, {
    ...externalBaseHeaders(request),
    ...STATUS_PAGE_404_HEADERS,
    'Content-Length': body.length,
  });
  raw.end(body);
}

/** 框架级 /status 错误出口与渲染器共享 IP 限流桶；超限返回与渲染器一致的 429 静态页。 */
export interface StatusPageLimitPort {
  consume(ip: unknown): { allowed: boolean; retryAfterSec?: number };
}

function sendStatusPageRateLimited(
  request: FrameworkRequest,
  raw: FrameworkRawResponse,
  decision: { retryAfterSec?: number },
) {
  const body = Buffer.from(RATE_LIMIT_HTML, 'utf8');
  const seconds = Math.max(1, Math.ceil(Number(decision.retryAfterSec) || 1));
  raw.writeHead(429, {
    ...externalBaseHeaders(request),
    ...STATUS_PAGE_404_HEADERS,
    'Retry-After': String(seconds),
    'Content-Length': body.length,
  });
  if (String(request.method || '').toUpperCase() === 'HEAD') raw.end();
  else raw.end(body);
}

function isOpenAiAiRest(rest: string) {
  return (
    rest === '/v1/chat/completions' ||
    rest === '/v1/responses' ||
    rest === '/v1/responses/compact' ||
    rest === '/v1/embeddings' ||
    rest === '/v1/rerank' ||
    rest === '/v1/audio/speech' ||
    rest === '/v1/audio/transcriptions' ||
    rest === '/v1/images/generations' ||
    rest === '/v1/moderations' ||
    rest === '/v1/videos' ||
    rest.startsWith('/v1/videos/')
  );
}

function writeAiJson(
  raw: FrameworkRawResponse,
  status: number,
  headers: Record<string, unknown>,
  body: unknown,
) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  raw.writeHead(status, {
    ...headers,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
  });
  raw.end(payload);
}

function aiRestOf(pathname: string) {
  const match = pathname.match(/^\/ai\/([A-Za-z0-9._-]+)(\/.*)?$/);
  return match?.[2] ? match[2].replace(/\/+$/, '') : '';
}

/** AI 协议 404 错误体：OpenAI REST 与 Anthropic 两种形状。 */
interface OpenAiNotFoundBody {
  error: { message: string; type: string; param: null; code: null };
}

interface AnthropicNotFoundBody {
  type: string;
  error: { type: string; message: string };
}

function aiNotFoundBody(openAi: boolean): OpenAiNotFoundBody | AnthropicNotFoundBody {
  return openAi
    ? { error: { message: 'Not Found', type: 'invalid_request_error', param: null, code: null } }
    : { type: 'error', error: { type: 'not_found_error', message: 'Not Found' } };
}

/** `/ai` 框架级出口：CORS/request-id 必带；OPTIONS 204；其余协议 404。 */
function sendAiFrameworkError(request: FrameworkRequest, raw: FrameworkRawResponse) {
  // 不采信入站 x-request-id：框架级错误同样生成新的 UUID。
  const requestId = randomUUID();
  const headers = {
    ...externalBaseHeaders(request),
    ...AI_CORS_HEADERS,
    'request-id': requestId,
    'x-request-id': requestId,
  };
  if (String(request.method || '').toUpperCase() === 'OPTIONS') {
    raw.writeHead(204, headers);
    raw.end();
    return;
  }
  const pathname = rawPathname(request.raw?.url);
  if (/^\/ai\/[A-Za-z0-9._-]+\/v1\/models\//.test(pathname)) {
    writeAiJson(raw, 400, headers, {
      type: 'error',
      error: { type: 'invalid_request_error', message: '模型 ID 不合法' },
    });
    return;
  }
  writeAiJson(raw, 404, headers, aiNotFoundBody(isOpenAiAiRest(aiRestOf(pathname))));
}

/** 外部面框架错误按旧协议原生响应输出（不套 3.0 JSON）；逐方法保持旧语义。 */
export function sendExternalFrameworkError(
  kind: string,
  request: FrameworkRequest,
  reply: FrameworkReply,
  options: { statusPageLimit?: StatusPageLimitPort | null } = {},
) {
  const raw = reply.raw;
  const method = String(request.method || '').toUpperCase();
  if (kind === 'ai') return sendAiFrameworkError(request, raw);
  if (kind === 'mcp') {
    // 框架级错误（非法百分号/超长参数）发生在路由匹配前：按旧协议原生 404 JSON 输出。
    return sendJsonOld(request, raw, 404, {
      jsonrpc: '2.0',
      error: {
        code: -32004,
        message: 'Endpoint not found',
        data: { error_code: 'endpoint_not_found' },
      },
    });
  }
  if (kind === 'status-page') {
    const limiter = options.statusPageLimit;
    if (limiter) {
      const decision = limiter.consume(resolveClientIp(request.raw));
      if (!decision.allowed) return sendStatusPageRateLimited(request, raw, decision);
    }
    return sendStatusPage404(request, raw);
  }
  if (kind === 'public') {
    // 公开订阅家族：旧入口框架级解析失败是 404 纯文本；任何方法（含 POST/HEAD）都
    // 不新增 405/OPTIONS，也不输出 ETag/CORS/Last-Modified。
    return sendTextExternal(request, raw, 404, 'Not Found');
  }
  if (kind === 'report') {
    return sendJsonOld(request, raw, 404, { error: { message: '接口不存在' } });
  }
  const pathname = rawPathname(request.raw?.url);
  if (kind === 'install-link') {
    if (method !== 'GET') {
      return sendTextExternal(request, raw, 405, 'Method Not Allowed', { Allow: 'GET' });
    }
    return sendTextExternal(request, raw, 404, 'Not Found');
  }
  // agent：GET/HEAD 与通配路径 404 文本；精确两段路由的非读方法保持旧 404 JSON。
  const assetRest = pathname.replace(/^\/api\/v1\/host\/agent\/?/, '');
  const exactAssetShape = assetRest.split('/').filter(Boolean).length === 2;
  if (method !== 'GET' && method !== 'HEAD' && exactAssetShape) {
    return sendJsonOld(request, raw, 404, { error: { message: '接口不存在' } });
  }
  return sendTextExternal(request, raw, 404, 'Not Found');
}
