/* 公共路由请求校验辅助：入口/可用性/请求头/请求体方法规则（纯函数 + 固定错误输出）。 */
import { buildPublicRequestHeaders, hasPatCredential } from './public-http-headers.js';
import { publicErrorResponse, requestHasBody, headerString } from './public-http-control-state.js';
import type {
  PublicHttpControlDeps,
  PublicHttpControlState,
  PublicPluginSnapshot,
} from './public-http-control-state.js';
import type { PublicHttpRawRequest, PublicHttpRawResponse } from './public-http-session-core.js';
import type { PublicHttpDenyReason } from './plugin-http-limits.js';

export interface ValidatedRequest {
  headers: Record<string, string>;
  hasBody: boolean;
}
export function headerChecks(
  deps: PublicHttpControlDeps,
  state: PublicHttpControlState,
  rawReq: PublicHttpRawRequest,
  rawRes: PublicHttpRawResponse,
  requestId: string,
  snapshot: PublicPluginSnapshot,
): ValidatedRequest | null {
  if (hasPatCredential(rawReq.headers || {})) {
    publicErrorResponse(
      deps,
      state,
      rawReq,
      rawRes,
      requestId,
      snapshot,
      401,
      'invalid_credential',
      'invalid_credential',
      {
        'www-authenticate': 'Bearer',
      },
    );
    return null;
  }
  const built = buildPublicRequestHeaders(rawReq.headers || {}, requestId);
  if (!built.ok) {
    const credential = built.code === 'invalid_credential';
    publicErrorResponse(
      deps,
      state,
      rawReq,
      rawRes,
      requestId,
      snapshot,
      credential ? 401 : 400,
      credential ? 'invalid_credential' : 'invalid_headers',
      built.code,
      credential ? { 'www-authenticate': 'Bearer' } : {},
    );
    return null;
  }
  return { headers: built.headers, hasBody: requestHasBody(rawReq) };
}

export function bodyChecks(
  deps: PublicHttpControlDeps,
  state: PublicHttpControlState,
  rawReq: PublicHttpRawRequest,
  rawRes: PublicHttpRawResponse,
  requestId: string,
  snapshot: PublicPluginSnapshot,
  method: string,
  hasBody: boolean,
): boolean {
  const encoding = headerString(rawReq, 'content-encoding').trim().toLowerCase();
  if (encoding && encoding !== 'identity') {
    publicErrorResponse(
      deps,
      state,
      rawReq,
      rawRes,
      requestId,
      snapshot,
      415,
      'unsupported_encoding',
      'unsupported_encoding',
    );
    return false;
  }
  if ((method === 'GET' || method === 'HEAD') && hasBody) {
    publicErrorResponse(
      deps,
      state,
      rawReq,
      rawRes,
      requestId,
      snapshot,
      400,
      'invalid_body',
      'invalid_body',
    );
    return false;
  }
  const declared = Number(headerString(rawReq, 'content-length').split(',')[0].trim());
  if (hasBody && Number.isFinite(declared) && declared > deps.timings.maxRequestBodyBytes) {
    publicErrorResponse(
      deps,
      state,
      rawReq,
      rawRes,
      requestId,
      snapshot,
      413,
      'payload_too_large',
      'payload_too_large',
    );
    return false;
  }
  return true;
}

export function availabilityProblem(
  snapshot: PublicPluginSnapshot,
): { status: number; code: string; reason: PublicHttpDenyReason } | null {
  if (!snapshot.enabled || !snapshot.publicHttp) {
    return { status: 404, code: 'not_found', reason: 'not_found' };
  }
  if (snapshot.httpCapable === false) {
    return { status: 404, code: 'not_found', reason: 'not_found' };
  }
  if (snapshot.status !== 'running' || !snapshot.channel || snapshot.httpCapable !== true) {
    return { status: 503, code: 'plugin_unavailable', reason: 'plugin_unavailable' };
  }
  return null;
}
