/* host.http.stream 出站取数：复用 http.request 策略薄层、逐跳 DNS/私网/元数据校验与重定向语义。 */
import {
  checkAddressPolicy,
  isRedirectStatus,
  parseNextUrl,
  resolveAddresses,
  validateHop,
} from './outbound-client.js';
import type { DnsAddress, HopDeps } from './outbound-client.js';
import { failDenied, filteredHeaders, nextMethodAndBody } from './outbound-client-request.js';
import type { ParsedStreamInput } from './outbound-stream-request.js';
import type { PluginPermissions } from './types.js';

export interface StreamFetchHooks {
  signal: AbortSignal;
  maxRedirects: number;
  permissions: PluginPermissions;
  deps: HopDeps;
  body: ReadableStream<Uint8Array> | null;
  hasBody: boolean;
  onBodyDropped: () => void;
}

export interface StreamHopState {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array> | null;
  hasBody: boolean;
}

export interface StreamFetchResult {
  response: Response;
  finalMethod: string;
  finalUrl: URL;
}

function redirectNextHop(
  response: Response,
  state: StreamHopState,
  hop: number,
  hooks: StreamFetchHooks,
): StreamHopState {
  const location = response.headers.get('location');
  if (!location) failDenied('重定向缺少目标地址');
  if (hop === hooks.maxRedirects) failDenied('重定向次数超限');
  const nextUrl = parseNextUrl(location, state.url);
  if (state.url.protocol === 'https:' && nextUrl.protocol === 'http:') {
    failDenied('不允许 HTTPS 降级为 HTTP');
  }
  const next = nextMethodAndBody(response.status, state.method, undefined);
  const dropsBody =
    response.status === 303 ||
    ((response.status === 301 || response.status === 302) && state.method === 'POST');
  if (state.hasBody && !dropsBody) {
    failDenied('流式请求不支持带请求体的重定向');
  }
  const crossHost = nextUrl.host !== state.url.host;
  return {
    url: nextUrl,
    method: next.method,
    headers: filteredHeaders(state.headers, crossHost),
    body: dropsBody ? null : state.body,
    hasBody: dropsBody ? false : state.hasBody,
  };
}

async function sendStreamHop(
  state: StreamHopState,
  hooks: StreamFetchHooks,
  addressesOut?: DnsAddress[],
): Promise<Response> {
  validateHop(state.url, hooks.permissions);
  const addresses = await resolveAddresses(state.url, hooks.deps.lookup);
  checkAddressPolicy(state.url, addresses, hooks.permissions);
  if (addressesOut) addressesOut.push(...addresses);
  if (hooks.signal.aborted) failDenied('出站请求超时');
  const init = {
    method: state.method,
    headers: filteredHeaders(state.headers, false),
    redirect: 'manual' as const,
    signal: hooks.signal,
    ...(state.body ? { body: state.body, duplex: 'half' as const } : {}),
  };
  try {
    return await hooks.deps.fetchPinned(state.url.href, init, addresses);
  } catch (err) {
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    failDenied(hooks.signal.aborted ? '出站请求超时' : '出站请求失败');
  }
}

export async function fetchStreamWithRedirects(
  parsed: ParsedStreamInput,
  hooks: StreamFetchHooks,
): Promise<StreamFetchResult> {
  let state: StreamHopState = {
    url: parsed.url,
    method: parsed.method,
    headers: parsed.headers,
    body: parsed.hasBody ? hooks.body : null,
    hasBody: parsed.hasBody,
  };
  for (let hop = 0; hop <= hooks.maxRedirects; hop += 1) {
    const response = await sendStreamHop(state, hooks);
    if (!isRedirectStatus(response.status)) {
      return { response, finalMethod: state.method, finalUrl: state.url };
    }
    let next: StreamHopState;
    try {
      next = redirectNextHop(response, state, hop, hooks);
    } finally {
      try {
        await response.body?.cancel();
      } catch {
        /* 已取消/无正文 */
      }
    }
    if (state.hasBody && !next.hasBody) hooks.onBodyDropped();
    state = next;
  }
  return failDenied('重定向次数超限');
}
