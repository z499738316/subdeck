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
import net from 'node:net';
import { Agent, FormData as UndiciFormData, fetch as undiciFetch } from 'undici';
import { isBlockedHostname, isFakeIp, isPrivateIp } from '../shared/net-guard.js';
import { attachSafeTarget, checkTargetUrl, readSafeTarget } from '../shared/safe-target.js';
import { HttpError } from './errors.js';

export { trustedTarget } from '../shared/safe-target.js';

const dnsLookup = (host) => dns.lookup(host, { all: true, verbatim: true });
const ERROR_INVALID_URL = '来源 URL 不合法';
const ERROR_PROTOCOL = '来源只支持 http/https 地址';
const ERROR_USERINFO = '来源 URL 不能包含账号密码';
const ERROR_NO_HOST = '来源 URL 缺少域名';

function parseTarget(value) {
  let parsed;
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
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new HttpError(400, ERROR_NO_HOST);
  return { parsed, host };
}

function normalizeAddresses(list) {
  return (Array.isArray(list) ? list : [])
    .map((item) => {
      const address = String(item?.address ?? item ?? '').trim();
      if (!address) return null;
      return { address, family: Number(item?.family) || net.isIP(address) || 0 };
    })
    .filter(Boolean);
}

async function lookupAddresses(host, lookup) {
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

/**
 * 解析并校验出站 URL，返回携带本次解析结果的 URL。
 * 错误消息与 tvbox/b3c 两条既有校验器逐字一致。
 */
export async function resolveSafeTarget(value, { allowPrivate = false, lookup = dnsLookup } = {}) {
  const { parsed, host } = parseTarget(value);
  // AI 上游等显式放行本机/局域网的调用方：协议与账号密码仍校验，不做私网/解析校验。
  if (allowPrivate) return attachSafeTarget(parsed, { allowPrivate: true });
  if (isBlockedHostname(host)) {
    throw new HttpError(400, `源地址 ${host} 指向本地网络，已阻止`);
  }
  const literalFamily = net.isIP(host);
  if (literalFamily && isPrivateIp(host)) {
    throw new HttpError(400, `源地址 ${host} 指向内网，已阻止`);
  }
  const addresses = literalFamily
    ? [{ address: host, family: literalFamily }]
    : await lookupAddresses(host, lookup);
  // fake-IP 例外只对「域名解析结果」生效；字面量私网/fake-IP 已在上方拒绝。
  const blocked = addresses.some(
    (item) => isPrivateIp(item.address) && !(!literalFamily && isFakeIp(item.address)),
  );
  if (blocked) {
    throw new HttpError(400, `源地址 ${host} 指向内网，已阻止`);
  }
  return attachSafeTarget(parsed, { allowPrivate: false, addresses });
}

function toUrl(input) {
  if (input instanceof URL) return input;
  if (typeof input === 'string') return new URL(input);
  if (input && typeof input === 'object' && typeof input.url === 'string') {
    return new URL(input.url);
  }
  throw new HttpError(400, ERROR_INVALID_URL);
}

/** 确定本次连接地址：校验过的目标使用同一份地址；受信/放行目标交给系统单次解析。 */
async function resolveConnection(input) {
  const tagged = readSafeTarget(input);
  if (!tagged) {
    const safe = await resolveSafeTarget(toUrl(input).href, { allowPrivate: false });
    return { url: safe, addresses: readSafeTarget(safe).addresses };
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

/** 固定 lookup：把已确定的地址原样交给 net/tls；不做私网二次判断（复用校验口径）。 */
export function createPinnedLookup(addresses) {
  const list = addresses.map((item) => ({
    address: item.address,
    family: item.family || net.isIP(item.address) || 0,
  }));
  const failClosed = (done, family) => {
    // 请求 family 在已校验集合里没有地址：按网络错误失败，绝不回退另一 family。
    const error = new Error(family ? `已校验地址中没有 IPv${family} 地址` : '已校验地址集合为空');
    error.code = 'EAI_AGAIN';
    done(error);
  };
  return (hostname, options, callback) => {
    void hostname;
    let opts = options;
    let done = callback;
    if (typeof opts === 'function') {
      done = opts;
      opts = {};
    }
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

/** 正文结束/取消/出错时销毁本次 Agent，避免 keep-alive 句柄悬挂。 */
function bindDispatcher(response, dispatcher) {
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

function once(fn) {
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
function normalizeFormData(body) {
  if (typeof FormData === 'undefined' || !(body instanceof FormData)) return body;
  if (typeof UndiciFormData !== 'function') return body;
  const converted = new UndiciFormData();
  for (const [name, value] of body.entries()) converted.append(name, value);
  return converted;
}

async function defaultOutboundFetch(input, init = {}) {
  const { url, addresses } = await resolveConnection(input);
  const dispatcher = new Agent(
    addresses && addresses.length ? { connect: { lookup: createPinnedLookup(addresses) } } : {},
  );
  const requestInit =
    init && init.body !== undefined ? { ...init, body: normalizeFormData(init.body) } : init;
  let response;
  try {
    // dispatcher 永远由本模块提供；调用方传入的 dispatcher 一律忽略。
    response = await undiciFetch(url, { ...requestInit, dispatcher });
  } catch (err) {
    dispatcher.destroy();
    throw err;
  }
  return bindDispatcher(response, dispatcher);
}

// 测试 preload 专用替换点（p2cd 合成实例 / 真库副本隔离）；生产默认始终是 undici。
let impl = defaultOutboundFetch;

export function outboundFetch(input, init) {
  return impl(input, init);
}

/** 仅供测试 preload 在进程启动早期替换；传 null 恢复生产默认。 */
export function setOutboundFetchImpl(next) {
  impl = typeof next === 'function' ? next : defaultOutboundFetch;
}
