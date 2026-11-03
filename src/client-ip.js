import net from 'node:net';

/** 去掉 IPv4-mapped IPv6 前缀、方括号、端口和 zone id，保留合法 IP。 */
function normalizeIp(value) {
  let text = String(value || '').trim();
  if (!text) return '';
  // 部分代理会在 XFF 中追加 ip:port 或 [ipv6]:port。
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(text)) {
    text = text.slice(0, text.lastIndexOf(':'));
  } else if (/^\[[0-9a-fA-F:.]+\]:\d{1,5}$/.test(text)) {
    text = text.slice(1, text.lastIndexOf(']'));
  }
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  const zone = text.indexOf('%');
  if (zone !== -1) text = text.slice(0, zone);
  if (/^::ffff:\d{1,3}(?:\.\d{1,3}){3}$/i.test(text)) text = text.slice(7);
  return net.isIP(text) ? text : '';
}

/** 把 `TRUST_PROXY` 解析成 BlockList；空值或非法值表示不信任任何代理。 */
let cachedTrustValue;
let cachedTrustList;
function buildTrustList(value) {
  const key = String(value || '');
  if (key === cachedTrustValue) return cachedTrustList;
  const list = new net.BlockList();
  let count = 0;
  for (const raw of key.split(',')) {
    const item = raw.trim();
    if (!item) continue;
    const slash = item.indexOf('/');
    const address = normalizeIp(slash === -1 ? item : item.slice(0, slash));
    const version = net.isIP(address);
    if (!version) continue;
    const type = version === 6 ? 'ipv6' : 'ipv4';
    if (slash === -1) {
      list.addAddress(address, type);
      count += 1;
      continue;
    }
    const prefix = Number(item.slice(slash + 1));
    const max = version === 6 ? 128 : 32;
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) continue;
    list.addSubnet(address, prefix, type);
    count += 1;
  }
  cachedTrustValue = key;
  cachedTrustList = count ? list : null;
  return cachedTrustList;
}

function isTrusted(list, address) {
  if (!list || !address) return false;
  const version = net.isIP(address);
  if (!version) return false;
  return list.check(address, version === 6 ? 'ipv6' : 'ipv4');
}

/**
 * 解析真实客户端 IP。
 *
 * 默认不信任 `X-Forwarded-For`：只有直连对端在 `TRUST_PROXY` 列表中时，
 * 才从右向左取第一个不在信任列表里的地址。这样客户端伪造的 XFF 首值
 * 不会绕过登录限流，也不会污染审计和访问日志。
 */
export function resolveClientIp(req, { trustProxy = process.env.TRUST_PROXY } = {}) {
  const socketIp = normalizeIp(
    req?.socket?.remoteAddress || req?.connection?.remoteAddress || ''
  );
  const list = buildTrustList(trustProxy);
  if (!list || !socketIp || !isTrusted(list, socketIp)) {
    return socketIp || 'unknown';
  }

  const forwarded = String(req?.headers?.['x-forwarded-for'] || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  for (let index = forwarded.length - 1; index >= 0; index -= 1) {
    const address = normalizeIp(forwarded[index]);
    if (!address) {
      // 链中出现无法解析的条目时无法确认右侧地址，失败关闭：
      // 宁可记录代理地址，也不把左侧可伪造的值当成客户端。
      return socketIp;
    }
    if (!isTrusted(list, address)) return address;
  }
  if (forwarded.length) return normalizeIp(forwarded[0]) || socketIp;

  const realIp = normalizeIp(req?.headers?.['x-real-ip'] || '');
  return realIp || socketIp;
}
