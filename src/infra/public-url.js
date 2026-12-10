/**
 * 公开地址解析。
 *
 * `public_base_url` 只是可选覆盖；未配置时按可信反向代理的
 * `X-Forwarded-Proto/Host/Prefix` 或当前请求的 Host/TLS 推导。
 * 数据库只保存配置值，不保存每次请求推导出的绝对 URL。
 */
import net from 'node:net';
import { isTrustedProxyRequest } from './client-ip.js';

export const PUBLIC_URL_WARNING = {
  code: 'public_url_unavailable',
  message: '无法生成绝对地址，请使用相对路径或配置对外地址',
};

const CONTROL_RE = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 有意拒绝对外地址/主机/前缀中的 C0 控制字符和 DEL
const HOST_PORT_RE =
  /^(?:\[[0-9a-fA-F:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::(\d{1,5}))?$/;

/**
 * @param {unknown} value
 * @returns {string}
 */
function firstHeader(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * @param {unknown} text
 * @returns {boolean}
 */
function validPort(text) {
  if (text === undefined || text === null || text === '') return true;
  const port = Number(text);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * 校验 Host（域名 / IPv4 / 方括号 IPv6，可带端口）。
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidHost(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 255) return false;
  if (CONTROL_RE.test(text) || /[\s@/?#\\]/.test(text)) return false;
  if (text.startsWith('[')) {
    const match = text.match(/^\[([0-9a-fA-F:.]+)\](?::(\d{1,5}))?$/);
    if (!match) return false;
    return net.isIP(match[1]) === 6 && validPort(match[2]);
  }
  const match = text.match(HOST_PORT_RE);
  if (!match) return false;
  if (!validPort(match[1])) return false;
  const hostname = match[1] === undefined ? text : text.slice(0, text.lastIndexOf(':'));
  if (net.isIP(hostname) === 4) return true;
  if (net.isIP(hostname) === 6) return false; // IPv6 必须带方括号
  if (/^\d+(?:\.\d+){3}$/.test(hostname)) return false; // 形似 IPv4 但越界/非法
  const labels = hostname.split('.');
  if (!labels.length) return false;
  return labels.every(
    (label) =>
      label.length > 0 &&
      label.length <= 63 &&
      /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label),
  );
}

/**
 * 校验并归一化管理员配置的对外地址；返回 null 表示非法。
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizePublicBaseUrl(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 255) return null;
  if (CONTROL_RE.test(text) || text.includes('\\')) return null;
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (!isValidHost(parsed.host)) return null;
  const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  const normalized = `${parsed.protocol}//${parsed.host}${path}`;
  if (normalized.length > 255 || CONTROL_RE.test(normalized)) return null;
  return normalized;
}

/**
 * 解析 X-Forwarded-Prefix：必须以 / 开头，不能含 ..、//、?、#、控制字符；
 * 去掉尾部 /。非法返回空串（表示忽略前缀）。
 * @param {unknown} value
 * @returns {string}
 */
export function normalizePrefix(value) {
  const text = firstHeader(value);
  if (!text || !text.startsWith('/')) return '';
  if (CONTROL_RE.test(text) || text.includes('..') || text.includes('//')) return '';
  if (/[?#\\]/.test(text)) return '';
  const prefix = text.replace(/\/+$/, '');
  return prefix === '/' ? '' : prefix;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeProto(value) {
  const proto = firstHeader(value).toLowerCase();
  return proto === 'http' || proto === 'https' ? proto : '';
}

/**
 * @param {boolean} unavailable
 * @returns {object | null}
 */
function warningFor(unavailable) {
  return unavailable ? { ...PUBLIC_URL_WARNING } : null;
}

/**
 * 解析当前请求的公开地址。
 *
 * @param {{ headers?: Record<string, string | string[] | undefined>, socket?: { encrypted?: boolean } }} req Node 请求对象。
 * @param {object} [options]
 * @param {string} [options.configured] 已保存的 public_base_url（可为空）。
 * @param {string} [options.trustProxy] TRUST_PROXY 配置，默认读环境变量。
 * @param {string} [options.proxySecret] PROXY_SECRET 配置，默认读环境变量。
 * @returns {{baseUrl:string,urlSource:'configured'|'request'|'relative',
 *   publicUrlAvailable:boolean,warning:object|null,configuredInvalid:boolean}}
 */
export function resolvePublicUrl(req, options = {}) {
  const configuredRaw = String(options.configured ?? '').trim();
  const normalized = configuredRaw ? normalizePublicBaseUrl(configuredRaw) : null;
  const configuredInvalid = Boolean(configuredRaw && !normalized);

  if (normalized) {
    return {
      baseUrl: normalized,
      urlSource: 'configured',
      publicUrlAvailable: true,
      warning: null,
      configuredInvalid: false,
    };
  }

  const trusted = isTrustedProxyRequest(req, {
    trustProxy: options.trustProxy,
    proxySecret: options.proxySecret,
  });

  let proto = '';
  let host = '';
  let prefix = '';
  if (trusted) {
    proto = normalizeProto(req?.headers?.['x-forwarded-proto']);
    const forwardedHost = firstHeader(req?.headers?.['x-forwarded-host']);
    if (forwardedHost && isValidHost(forwardedHost)) host = forwardedHost;
    prefix = normalizePrefix(req?.headers?.['x-forwarded-prefix']);
  }

  if (!host) {
    const directHost = firstHeader(req?.headers?.host);
    if (isValidHost(directHost)) host = directHost;
  }
  if (!proto) {
    const encrypted = Boolean(req?.socket?.encrypted);
    proto = encrypted ? 'https' : 'http';
  }

  if (!host) {
    return {
      baseUrl: '',
      urlSource: 'relative',
      publicUrlAvailable: false,
      warning: warningFor(true),
      configuredInvalid,
    };
  }

  return {
    baseUrl: `${proto}://${host}${prefix}`,
    urlSource: 'request',
    publicUrlAvailable: true,
    warning: null,
    configuredInvalid,
  };
}

/**
 * 把端点路径拼到公开地址上；没有绝对地址时返回相对路径。
 * @param {string} [baseUrl]
 * @param {string} [pathname]
 * @returns {string}
 */
export function buildPublicUrl(baseUrl, pathname) {
  const path = String(pathname || '');
  return baseUrl ? `${baseUrl}${path}` : path;
}
