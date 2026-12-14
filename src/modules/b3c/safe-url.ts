/*
 * B3c 体检外呼 SSRF 校验（保留可注入 lookup 的既有签名）。
 * 语义：只 http(s)、拒绝 userinfo、默认阻止私网/回环；allowPrivate 仅供 AI 上游
 * 产品口径（本批体检路由永不暴露该开关）；fake-IP 例外与旧实现一致。
 * 解析与校验的唯一实现在 src/infra/outbound-http.js；返回值携带本次解析结果，
 * 统一出站传输直接绑定该结果，避免连接阶段二次解析。
 */
import dns from 'node:dns/promises';
import { resolveSafeTarget } from '../../infra/outbound-http.js';

function defaultLookup(host: string) {
  return dns.lookup(host, { all: true, verbatim: true });
}

export function createSafeUrl({ lookup = defaultLookup }: { lookup?: typeof defaultLookup } = {}) {
  if (typeof lookup !== 'function') throw new Error('createSafeUrl 需要 lookup');
  return async function assertSafeUrl(value: unknown, { allowPrivate = false } = {}) {
    return resolveSafeTarget(value, { allowPrivate, lookup });
  };
}
