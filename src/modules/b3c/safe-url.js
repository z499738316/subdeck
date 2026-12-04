/*
 * B3c 体检外呼 SSRF 校验（复制自既有安全内核，增加可注入 lookup）。
 * 语义：只 http(s)、拒绝 userinfo、默认阻止私网/回环；allowPrivate 仅供 AI 上游
 * 产品口径（本批体检路由永不暴露该开关）；fake-IP 例外与旧实现一致。
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { isBlockedHostname, isPrivateIp } from '../../shared/net-guard.js';
import { HttpError } from '../../infra/errors.js';

function isFakeIp(address) {
  const value = String(address || '')
    .trim()
    .toLowerCase();
  if (net.isIPv4(value)) {
    const [a, b] = value.split('.').map(Number);
    return a === 198 && (b === 18 || b === 19);
  }
  return net.isIPv6(value) && value.startsWith('fdfe:dcba:9876:');
}

async function defaultLookup(host) {
  return dns.lookup(host, { all: true, verbatim: true });
}

export function createSafeUrl({ lookup = defaultLookup } = {}) {
  if (typeof lookup !== 'function') throw new Error('createSafeUrl 需要 lookup');
  return async function assertSafeUrl(value, { allowPrivate = false } = {}) {
    let parsed;
    try {
      parsed = new URL(String(value));
    } catch {
      throw new HttpError(400, '来源 URL 不合法');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new HttpError(400, '来源只支持 http/https 地址');
    }
    if (parsed.username || parsed.password) {
      throw new HttpError(400, '来源 URL 不能包含账号密码');
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!host) throw new HttpError(400, '来源 URL 缺少域名');
    if (allowPrivate) return parsed;
    if (isBlockedHostname(host)) {
      throw new HttpError(400, `源地址 ${host} 指向本地网络，已阻止`);
    }
    const literalIp = net.isIP(host) > 0;
    if (literalIp && isPrivateIp(host)) {
      throw new HttpError(400, `源地址 ${host} 指向内网，已阻止`);
    }
    let addresses;
    try {
      addresses = await lookup(host);
    } catch {
      throw new HttpError(502, `无法解析源域名 ${host}`);
    }
    if (!Array.isArray(addresses) || !addresses.length) {
      throw new HttpError(502, `无法解析源域名 ${host}`);
    }
    const blocked = addresses.some(
      (address) => isPrivateIp(address.address) && !(!literalIp && isFakeIp(address.address)),
    );
    if (blocked) throw new HttpError(400, `源地址 ${host} 指向内网，已阻止`);
    return parsed;
  };
}
