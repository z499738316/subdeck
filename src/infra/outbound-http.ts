/*
 * 统一出站 HTTP 传输（P0：DNS rebinding 修复）。
 *
 * 设计要点：
 * - URL 校验阶段（assertSafeUrl/createSafeUrl）把本次解析结果附在 URL 上
 *   （src/shared/safe-target.js）；本模块按该结果建立连接，不再二次解析。
 * - 未携带校验结果的 URL 默认按「严格」策略做一次解析+校验并立即绑定，
 *   解析失败/私网立即拒绝，绝不回退系统解析或全局 fetch。
 * - 每个请求（含重定向的每一跳）独立创建一个 undici Agent，正文结束/取消/
 *   中止后销毁；Agent 不跨请求、不跨 policy 复用，也不注册全局 dispatcher。
 * - 保留调用方的 method/headers/body/redirect/signal；不改写 URL、不关闭
 *   TLS 校验、不读取任何代理环境变量。
 */
import dns from 'node:dns/promises';
import type { RequestInit as UndiciRequestInit } from 'undici';
import { Agent, FormData as UndiciFormData, fetch as undiciFetch } from 'undici';
import {
  ipFamily,
  isBlockedHostname,
  isFakeIp,
  isPrivateIp,
  normalizeHostname,
} from '../shared/net-guard.js';
import { attachSafeTarget, checkTargetUrl, readSafeTarget } from '../shared/safe-target.js';
import { HttpError } from './errors.js';

export { trustedTarget } from '../shared/safe-target.js';

const dnsLookup = (host: string) => dns.lookup(host, { all: true, verbatim: true });
const ERROR_INVALID_URL = '来源 URL 不合法';
const ERROR_PROTOCOL = '来源只支持 http/https 地址';
const ERROR_USERINFO = '来源 URL 不能包含账号密码';
const ERROR_NO_HOST = '来源 URL 缺少域名';

interface ParsedTarget {
  parsed: URL;
  host: string;
}

function parseTarget(value: unknown): ParsedTarget {
  let parsed: URL;
  try {
    parsed = new URL(String(value));
  } catch {
    throw new HttpError(400, ERROR_INVALID_URL);
  }
  const invalid = checkTargetUrl(parsed);
  if (invalid === 'protocol') {
    throw new HttpError(400, ERROR_PROTOCOL);
  }
  if (invalid === 'userinfo') {
    throw new HttpError(400, ERROR_USERINFO);
  }
  const host = normalizeHostname(parsed.hostname);
  if (!host) throw new HttpError(400, ERROR_NO_HOST);
  return { parsed, host };
}

interface ResolvedAddress {
  address: string;
  family: number;
}

function normalizeAddresses(list: unknown): ResolvedAddress[] {
  return (Array.isArray(list) ? list : [])
    .map((item) => {
      const address = String(item?.address ?? item ?? '').trim();
      if (!address) return null;
      return { address, family: Number(item?.family) || ipFamily(address) || 0 };
    })
    .filter((item): item is ResolvedAddress => Boolean(item));
}

type AddressLookup = (host: string) => Promise<unknown>;

async function lookupAddresses(host: string, lookup: AddressLookup): Promise<ResolvedAddress[]> {
  let addresses;
  try {
    addresses = await lookup(host);
  } catch {
    throw new HttpError(502, `无法解析源域名 ${host}`);
  }
  const normalized = normalizeAddresses(addresses);
  if (!normalized.length) throw new HttpError(502, `无法解析源域名 ${host}`);
  return normalized;
}

interface ResolveSafeTargetOptions {
  allowPrivate?: boolean;
  lookup?: AddressLookup;
}

/** 出站请求 init 的本地 seam：调用方以既有 RequestInit 形态注入，这里只按 body 判断。 */
type OutboundRequestInit = {
  body?: unknown;
  method?: unknown;
  headers?: unknown;
  signal?: unknown;
};

/**
 * 解析并校验出站 URL，返回携带本次解析结果的 URL。
 * 错误消息与 tvbox/b3c 两条既有校验器逐字一致。
 */
export async function resolveSafeTarget(
  value: unknown,
  { allowPrivate = false, lookup = dnsLookup }: ResolveSafeTargetOptions = {},
): Promise<URL> {
  const { parsed, host } = parseTarget(value);
  // AI 上游等显式放行本机/局域网的调用方：协议与账号密码仍校验，不做私网/解析校验。
  if (allowPrivate) return attachSafeTarget(parsed, { allowPrivate: true });
  const addresses = await resolveSafeHost(host, { lookup });
  return attachSafeTarget(parsed, { allowPrivate: false, addresses });
}

/** 主机名解析选项：与 resolveSafeTarget 的 lookup seam 一致。 */
export interface ResolveSafeHostOptions {
  lookup?: AddressLookup;
}

/**
 * 「主机名/字面量 IP → 已校验地址」（出站校验链第 3～7 步）：保留主机名拒绝、
 * 字面量私网拒绝、DNS 全量解析、任一地址私网拒绝（域名解析结果的 fake-IP 例外）。
 * 返回的地址集合即连接唯一可用地址（createPinnedLookup），不发生二次解析。
 * 供 TCP 直连与代理隧道等非 URL 目标共用；不接 allowPrivate，私网恒拒绝。
 * 错误消息与 resolveSafeTarget 逐字一致。
 */
export async function resolveSafeHost(
  host: unknown,
  { lookup = dnsLookup }: ResolveSafeHostOptions = {},
): Promise<ResolvedAddress[]> {
  const hostname = normalizeHostname(host);
  if (!hostname) throw new HttpError(400, ERROR_NO_HOST);
  if (isBlockedHostname(hostname)) {
    throw new HttpError(400, `源地址 ${hostname} 指向本地网络，已阻止`);
  }
  const literalFamily = ipFamily(hostname);
  if (literalFamily && isPrivateIp(hostname)) {
    throw new HttpError(400, `源地址 ${hostname} 指向内网，已阻止`);
  }
  const addresses = literalFamily
    ? [{ address: hostname, family: literalFamily }]
    : await lookupAddresses(hostname, lookup);
  // fake-IP 例外只对「域名解析结果」生效；字面量私网/fake-IP 已在上方拒绝。
  const blocked = addresses.some(
    (item) => isPrivateIp(item.address) && !(!literalFamily && isFakeIp(item.address)),
  );
  if (blocked) {
    throw new HttpError(400, `源地址 ${hostname} 指向内网，已阻止`);
  }
  return addresses;
}

function toUrl(input: unknown): URL {
  if (input instanceof URL) return input;
  if (typeof input === 'string') return new URL(input);
  if (input && typeof input === 'object' && typeof (input as { url?: unknown }).url === 'string') {
    return new URL((input as { url: string }).url);
  }
  throw new HttpError(400, ERROR_INVALID_URL);
}

interface ResolvedConnection {
  url: URL;
  addresses: ReadonlyArray<ResolvedAddress> | null;
}

/** 确定本次连接地址：校验过的目标使用同一份地址；受信/放行目标交给系统单次解析。 */
async function resolveConnection(input: unknown): Promise<ResolvedConnection> {
  const tagged = readSafeTarget(input);
  if (!tagged) {
    const safe = await resolveSafeTarget(toUrl(input).href, { allowPrivate: false });
    // resolveSafeTarget 恒用 attachSafeTarget 打标；缺失时 fail-closed，绝不回退系统 DNS。
    const taggedSafe = readSafeTarget(safe);
    if (!taggedSafe) throw new Error('安全目标缺少解析结果');
    return { url: safe, addresses: taggedSafe.addresses };
  }
  const url = input instanceof URL ? input : toUrl(input);
  if (tagged.addresses && tagged.addresses.length) {
    return { url, addresses: tagged.addresses };
  }
  // 严格目标必须携带校验结果；缺失时 fail closed，绝不回退系统解析。
  if (!tagged.allowPrivate) {
    throw new HttpError(502, '出站目标缺少安全解析结果');
  }
  // allowPrivate/受信目标（管理员配置、AI 上游、Webhook）：不做私网校验，
  // 由 net/tls 在连接时解析一次并把该结果用于连接本身；解析错误保持原生形态。
  return { url, addresses: null };
}

/** undici lookup 回调 seam：err 优先，其余为地址集合或单地址。 */
type LookupCallback = (
  err: Error | null,
  addressOrList?: string | Array<{ address: string; family: number }>,
  family?: number,
) => void;

interface LookupOptions {
  all?: unknown;
  family?: unknown;
}

/** 固定 lookup：把已确定的地址原样交给 net/tls；不做私网二次判断（复用校验口径）。 */
export function createPinnedLookup(addresses: ReadonlyArray<ResolvedAddress>) {
  const list = addresses.map((item) => ({
    address: item.address,
    family: item.family || ipFamily(item.address) || 0,
  }));
  const failClosed = (done: LookupCallback, family: number) => {
    // 请求 family 在已校验集合里没有地址：按网络错误失败，绝不回退另一 family。
    const error: Error & { code?: string } = new Error(
      family ? `已校验地址中没有 IPv${family} 地址` : '已校验地址集合为空',
    );
    error.code = 'EAI_AGAIN';
    done(error);
  };
  return (
    hostname: string,
    options?: LookupOptions | LookupCallback,
    callback?: LookupCallback,
  ) => {
    void hostname;
    let opts = options;
    let done = callback;
    if (typeof opts === 'function') {
      done = opts;
      opts = {};
    }
    // net/tls 调用 lookup 时必带回调；缺失与 base 调用非函数同样抛 TypeError（不可达）。
    if (typeof done !== 'function') throw new TypeError('lookup callback 缺失');
    const family = Number(opts?.family) || 0;
    const picked = family ? list.filter((item) => item.family === family) : list;
    if (!picked.length) {
      failClosed(done, family);
      return;
    }
    if (opts?.all) {
      done(
        null,
        picked.map((item) => ({ address: item.address, family: item.family })),
      );
      return;
    }
    done(null, picked[0].address, picked[0].family);
  };
}

/** 统一出站连接句柄：只暴露销毁能力，供 WebSocket 等传输固定地址使用。 */
export interface OutboundDispatcher {
  destroy(): void;
}

/**
 * 创建固定已校验地址的每连接 undici dispatcher（供 WebSocket 等非 fetch 传输复用）。
 * addresses 为空（allowPrivate/受信目标）时由传输层单次解析；本模块仍是唯一 undici 导入点。
 */
export function createOutboundDispatcher(
  addresses: ReadonlyArray<{ address: string; family?: number }> | null,
): OutboundDispatcher {
  const normalized = (addresses || [])
    .map((item) => ({
      address: String(item.address || '').trim(),
      family: Number(item.family) || (String(item.address).includes(':') ? 6 : 4),
    }))
    .filter((item) => item.address);
  const connect = normalized.length ? { connect: { lookup: createPinnedLookup(normalized) } } : {};
  return new Agent(connect as ConstructorParameters<typeof Agent>[0]);
}

/** 出站响应 seam：只读取 status/statusText/headers/body 既有字段（undici 与 global 类型版本差异）。 */
interface FetchResponseLike {
  status: number;
  statusText: string;
  headers: unknown;
  body: unknown;
}

/** 正文结束/取消/出错时销毁本次 Agent，避免 keep-alive 句柄悬挂。 */
function bindDispatcher(response: Response, dispatcher: Agent): Response {
  const release = once(() => {
    try {
      dispatcher.destroy();
    } catch {
      /* 已销毁 */
    }
  });
  if (!response.body) {
    release();
    return response;
  }
  const reader = response.body.getReader();
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    release();
  };
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          finish();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        controller.error(err);
        finish();
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason).catch(() => {});
    },
  });
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function once(fn: () => void) {
  let called = false;
  return () => {
    if (called) return;
    called = true;
    fn();
  };
}

/**
 * Node 内置 FormData 与 undici 8 的 FormData 品牌不同：直接传给 undici fetch 会被
 * 当成字符串。这里按 entry 复制为 undici FormData（保留字段顺序、文件名与类型）。
 */
function normalizeFormData(body: unknown): unknown {
  if (typeof FormData === 'undefined' || !(body instanceof FormData)) return body;
  if (typeof UndiciFormData !== 'function') return body;
  const converted = new UndiciFormData();
  for (const [name, value] of body.entries()) converted.append(name, value);
  return converted;
}

type OutboundFetch = (input: unknown, init?: OutboundRequestInit) => Promise<Response>;

async function defaultOutboundFetch(
  input: unknown,
  init: OutboundRequestInit = {},
): Promise<Response> {
  const { url, addresses } = await resolveConnection(input);
  // 边界：connect.lookup 的 undici 回调类型与本地 seam 形参可选性不同，运行期同一函数。
  const dispatcher = new Agent(
    (addresses && addresses.length
      ? { connect: { lookup: createPinnedLookup(addresses) } }
      : {}) as ConstructorParameters<typeof Agent>[0],
  );
  const requestInit: object =
    init && init.body !== undefined ? { ...init, body: normalizeFormData(init.body) } : init;
  let response: FetchResponseLike;
  try {
    // dispatcher 永远由本模块提供；调用方传入的 dispatcher 一律忽略。
    // 边界：本地 seam 与 undici 的 RequestInit 类型版本不同（Node 26 types vs undici 8），
    // 运行期对象原样传递，仅类型层桥接。
    response = await undiciFetch(url, {
      ...requestInit,
      dispatcher,
    } as UndiciRequestInit);
  } catch (err) {
    dispatcher.destroy();
    throw err;
  }
  // 边界：undici 的 Response 与 @types/node 的全局 Response 类型版本不同，运行期对象不变。
  return bindDispatcher(response as Response, dispatcher);
}

/*
 * 测试 preload 专用替换点（p2cd 合成实例 / 真库副本隔离）；生产默认始终是 undici。
 * 类型：默认实现、可替换实现与公开函数同为 (input, init?) => Promise<Response>；
 * 消费方按 Response（或其结构视图）使用，测试 stub 按各自视图注入，运行期不变。
 */
type OutboundImpl = (input: unknown, init?: OutboundRequestInit) => Promise<Response>;
let impl: OutboundImpl = defaultOutboundFetch;

export function outboundFetch(input: unknown, init?: OutboundRequestInit): Promise<Response> {
  return impl(input, init);
}

/** 仅供测试 preload 在进程启动早期替换；传 null 恢复生产默认。 */
export function setOutboundFetchImpl(next?: OutboundFetch | null): void {
  impl = typeof next === 'function' ? next : defaultOutboundFetch;
}

/** 插件受控出站专用：调用方已完成 DNS 校验并传入固定地址，本函数只用该地址连接。 */
export async function outboundFetchPinned(
  input: string | URL,
  init: OutboundRequestInit & { redirect?: 'manual' | 'follow' | 'error' } = {},
  addresses: ReadonlyArray<{ address: string; family?: number }> = [],
): Promise<Response> {
  const url = input instanceof URL ? input : new URL(String(input));
  const normalized = addresses.map((item) => ({
    address: item.address,
    family: Number(item.family) || (item.address.includes(':') ? 6 : 4),
  }));
  const dispatcher = new Agent(
    (normalized.length
      ? { connect: { lookup: createPinnedLookup(normalized) } }
      : {}) as ConstructorParameters<typeof Agent>[0],
  );
  try {
    const response = await undiciFetch(url, {
      ...(init as UndiciRequestInit),
      dispatcher,
    } as UndiciRequestInit);
    return bindDispatcher(response as unknown as Response, dispatcher);
  } catch (err) {
    dispatcher.destroy();
    throw err;
  }
}
