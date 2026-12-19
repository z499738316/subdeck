/* L2 受控出站 http.request：network 白名单、私网/元数据策略、DNS 固定、逐跳重定向与限额。 */
import dns from 'node:dns/promises';
import { outboundFetchPinned } from '../../infra/outbound-http.js';
import {
  extractEmbeddedIpv4,
  ipFamily,
  isKnownNat64Prefix,
  isPrivateIp,
  parseIpv4,
  parseIpv6,
} from '../../shared/net-guard.js';
import { parseNetworkRule } from './manifest.js';
import type { PluginPermissions } from './types.js';
import { HTTP_REQUEST_MAX_REDIRECTS } from './types.js';
import {
  failDenied,
  filteredHeaders,
  nextMethodAndBody,
  parseInput,
  readResponseBody,
  responseHeaders,
} from './outbound-client-request.js';
import type { HopState, ParsedHttpInput } from './outbound-client-request.js';

export interface DnsAddress {
  address: string;
  family: number;
}

export type LookupFn = (host: string) => Promise<DnsAddress[]>;
export type FetchPinnedBody = string | Uint8Array | ReadableStream<Uint8Array>;
export type FetchPinnedFn = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: FetchPinnedBody;
    duplex?: 'half';
    redirect: 'manual';
    signal: AbortSignal;
  },
  addresses: DnsAddress[],
) => Promise<Response>;

/** 仅 301/302/303/307/308 视为重定向；304/其他 3xx 按普通响应处理。 */
export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

export function isRedirectStatus(status: number): boolean {
  return REDIRECT_STATUSES.has(status);
}

export interface PluginHttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface PluginHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface PluginHttpClient {
  request(permissions: PluginPermissions, input: unknown): Promise<PluginHttpResponse>;
}

function isMetadataIpv4(address: string): boolean {
  const value = parseIpv4(address);
  if (value === null) return false;
  const a = (value >>> 24) & 255;
  const b = (value >>> 16) & 255;
  const c = (value >>> 8) & 255;
  const d = value & 255;
  // 云元数据地址始终拒绝：IPv4 链路本地元数据整段与常见元数据字面量。
  if (a === 169 && b === 254) return true;
  if (a === 100 && b === 100 && c === 100 && (d === 200 || d === 201)) return true;
  return false;
}

function isMetadataIpv6(address: string): boolean {
  const groups = parseIpv6(address);
  if (!groups) return false;
  if (
    groups[0] === 0xfd00 &&
    groups[1] === 0x0ec2 &&
    groups.slice(2, 7).every((item) => item === 0) &&
    groups[7] === 0x0254
  ) {
    return true;
  }
  // 64:ff9b::/32 内非 64:ff9b::/96 或 64:ff9b:1::/48 的未知 NAT64 转换前缀 fail-closed：
  // 即使 allowPrivateNetwork=true 也拒绝，避免经未识别转换器访问云元数据。
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && !isKnownNat64Prefix(groups)) {
    return true;
  }
  return extractEmbeddedIpv4(groups).some((embedded) => isMetadataIpv4(embedded));
}

export function defaultLookup(host: string): Promise<DnsAddress[]> {
  return dns.lookup(host, { all: true, verbatim: true }) as Promise<DnsAddress[]>;
}

const defaultFetchPinned: FetchPinnedFn = (url, init, addresses) =>
  outboundFetchPinned(url, init as never, addresses);

function normalizeHost(value: string): string {
  let host = value.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host.replace(/\.+$/, '');
}

function isMetadataAddress(address: string): boolean {
  const value = String(address || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!value) return false;
  if (ipFamily(value) === 4) return isMetadataIpv4(value);
  if (ipFamily(value) === 6) return isMetadataIpv6(value);
  return false;
}

function portOf(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === 'https:' ? 443 : 80;
}

function hostMatches(ruleHost: string, host: string): boolean {
  const normalizedRule = normalizeHost(ruleHost);
  if (normalizedRule === '*') return true;
  if (normalizedRule.startsWith('*.')) {
    const suffix = normalizedRule.slice(2);
    return host === suffix || host.endsWith(`.${suffix}`);
  }
  return host === normalizedRule;
}

export function networkAllows(rules: ReadonlyArray<string>, host: string, port: number): boolean {
  const normalizedHost = normalizeHost(host);
  for (const rule of rules) {
    const parsed = parseNetworkRule(rule);
    if (!parsed.ok || !parsed.host) continue;
    if (parsed.port !== null && parsed.port !== port) continue;
    if (hostMatches(parsed.host, normalizedHost)) return true;
  }
  return false;
}

export async function resolveAddresses(url: URL, lookup: LookupFn): Promise<DnsAddress[]> {
  const host = normalizeHost(url.hostname);
  const family = ipFamily(host);
  if (family) return [{ address: host, family }];
  let addresses: DnsAddress[];
  try {
    addresses = await lookup(host);
  } catch {
    failDenied('域名解析失败');
  }
  const normalized = addresses
    .map((item) => ({
      address: String(item.address || '').trim(),
      family: Number(item.family) || ipFamily(String(item.address || '')),
    }))
    .filter((item) => item.address.length > 0);
  if (!normalized.length) failDenied('域名解析失败');
  if (normalized.some((item) => ipFamily(item.address) === 0)) {
    failDenied('目标地址不允许访问');
  }
  return normalized;
}

export function checkAddressPolicy(
  url: URL,
  addresses: DnsAddress[],
  permissions: PluginPermissions,
): void {
  const anyMetadata = addresses.some((item) => isMetadataAddress(item.address));
  if (anyMetadata) failDenied('目标地址不允许访问');
  const anyPrivate = addresses.some((item) => isPrivateIp(item.address));
  if (anyPrivate && !permissions.allowPrivateNetwork) {
    failDenied('目标地址指向内网或回环，已阻止');
  }
  if (url.protocol === 'http:') {
    if (!permissions.allowPrivateNetwork || !addresses.every((item) => isPrivateIp(item.address))) {
      failDenied('仅内网权限下允许对私网目标使用 http');
    }
  }
}

export function validateHop(url: URL, permissions: PluginPermissions): void {
  if (url.username || url.password) failDenied('不允许在 URL 中包含凭据');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') failDenied('仅支持 http/https 协议');
  if (!networkAllows(permissions.network, url.hostname, portOf(url))) {
    failDenied('目标主机不在插件网络白名单内');
  }
}

export function parseNextUrl(location: string, base: URL): URL {
  try {
    return new URL(location, base);
  } catch {
    failDenied('重定向地址无效');
  }
}

function nextHop(response: Response, state: HopState, hop: number): HopState {
  const location = response.headers.get('location');
  if (!location) failDenied('重定向缺少目标地址');
  if (hop === HTTP_REQUEST_MAX_REDIRECTS) failDenied('重定向次数超限');
  const nextUrl = parseNextUrl(location, state.url);
  if (state.url.protocol === 'https:' && nextUrl.protocol === 'http:') {
    failDenied('不允许 HTTPS 降级为 HTTP');
  }
  const crossHost = nextUrl.host !== state.url.host;
  const next = nextMethodAndBody(response.status, state.method, state.body);
  return {
    url: nextUrl,
    method: next.method,
    headers: filteredHeaders(state.headers, crossHost),
    ...(next.body !== undefined ? { body: next.body } : {}),
  };
}

export interface HopDeps {
  lookup: LookupFn;
  fetchPinned: FetchPinnedFn;
}

async function sendHop(
  state: HopState,
  permissions: PluginPermissions,
  signal: AbortSignal,
  deps: HopDeps,
): Promise<Response> {
  validateHop(state.url, permissions);
  const addresses = await resolveAddresses(state.url, deps.lookup);
  checkAddressPolicy(state.url, addresses, permissions);
  if (signal.aborted) failDenied('出站请求超时');
  try {
    return await deps.fetchPinned(
      state.url.href,
      {
        method: state.method,
        headers: filteredHeaders(state.headers, false),
        ...(state.body !== undefined ? { body: state.body } : {}),
        redirect: 'manual',
        signal,
      },
      addresses,
    );
  } catch (err) {
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    failDenied(signal.aborted ? '出站请求超时' : '出站请求失败');
  }
}

async function sendWithRedirects(
  parsed: ParsedHttpInput,
  permissions: PluginPermissions,
  signal: AbortSignal,
  deps: HopDeps,
): Promise<PluginHttpResponse> {
  let state: HopState = {
    url: parsed.url,
    method: parsed.method,
    headers: parsed.headers,
    ...(parsed.body !== undefined ? { body: parsed.body } : {}),
  };
  for (let hop = 0; hop <= HTTP_REQUEST_MAX_REDIRECTS; hop += 1) {
    const response = await sendHop(state, permissions, signal, deps);
    if (isRedirectStatus(response.status)) {
      try {
        state = nextHop(response, state, hop);
      } finally {
        try {
          await response.body?.cancel();
        } catch {
          /* 已取消/无正文 */
        }
      }
      continue;
    }
    const body = await readResponseBody(response);
    return { status: response.status, headers: responseHeaders(response), body };
  }
  return failDenied('重定向次数超限');
}

export function resolveOutboundDeps(
  options: { lookup?: LookupFn; fetchPinned?: FetchPinnedFn } = {},
): HopDeps {
  return {
    lookup: options.lookup || defaultLookup,
    fetchPinned: options.fetchPinned || defaultFetchPinned,
  };
}

export function createPluginHttpClient(
  options: {
    lookup?: LookupFn;
    fetchPinned?: FetchPinnedFn;
  } = {},
): PluginHttpClient {
  const deps = resolveOutboundDeps(options);
  return {
    async request(permissions, input) {
      const parsed = parseInput(input);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), parsed.timeoutMs);
      timer.unref?.();
      try {
        return await sendWithRedirects(parsed, permissions, controller.signal, deps);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
