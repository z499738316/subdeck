import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { HttpError } from './errors.js';
import { isBlockedHostname, isPrivateIp } from './shared/net-guard.js';
import { isFollowableRedirect, stripCrossOriginHeaders } from './shared/redirect-headers.js';
import { buildSlug, ensureUnique } from './shared/slug.js';
import { buildConfigFromSpec } from './modules/tvbox/config/build.js';
import {
  TVBOX_DEFAULT_OPTIONS,
  TVBOX_MAX_SOURCES,
  TVBOX_SPEC_VERSION,
  normalizeTvboxSpec,
} from './modules/tvbox/normalize/spec.js';
import { collectTvboxWarnings } from './modules/tvbox/normalize/warnings.js';
import { normalizeMultiRepoChildren } from './modules/tvbox/normalize/multi-repo.js';
import { resolveRelativeTvboxUrls } from './modules/tvbox/normalize/urls.js';
import { mergeSites, prepareSource } from './modules/tvbox/merge/sites.js';
import { mergeTopLevel } from './modules/tvbox/merge/top-level.js';

export { isBlockedHostname, isPrivateIp };
export {
  TVBOX_DEFAULT_OPTIONS,
  TVBOX_MAX_SOURCES,
  TVBOX_SPEC_VERSION,
  collectTvboxWarnings,
  normalizeTvboxSpec,
  resolveRelativeTvboxUrls,
};

export const TVBOX_MAX_BYTES = 10 * 1024 * 1024;
export const TVBOX_FETCH_TIMEOUT_MS = 25_000;
export const TVBOX_MAX_EXPANDED_SOURCES = 100;
const MULTI_REPO_CONCURRENCY = 6;

const MAX_REDIRECTS = 4;

export function parseTvboxSpecContent(content) {
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    return normalizeTvboxSpec(content);
  }
  return normalizeTvboxSpec(String(content ?? ''));
}

/** 识别明文 JSON、2423 AES 加密和 Base64 JSON。 */
export function decodeTvboxPayload(input) {
  const text = String(input ?? '')
    .replace(/^\uFEFF/, '')
    .trim();
  if (!text) throw new HttpError(502, '源返回了空内容');

  if (
    text.startsWith('{') ||
    text.startsWith('[') ||
    text.startsWith('//') ||
    text.startsWith('#')
  ) {
    return { kind: 'plain', text };
  }

  const decrypted = tryDecrypt2423(text);
  if (decrypted !== null) return { kind: '2423', text: decrypted };

  const base64 = tryDecodeBase64Json(text);
  if (base64 !== null) return { kind: 'base64', text: base64 };

  throw new HttpError(502, '无法识别的 TVBox 配置格式（支持明文 JSON、2423 加密和 Base64 JSON）');
}

/**
 * 部分第三方 TVBox 配置会在字符串里直接写入换行、制表符等控制字符。
 * 标准 JSON 只允许它们以转义形式出现；这里仅在字符串内部转义，
 * 不改动字符串外的空白与结构。
 */
function repairJsonStringControls(source) {
  let out = '';
  let inString = false;
  let escaped = false;
  let changed = false;

  for (const ch of source) {
    const code = ch.codePointAt(0);
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (escaped) {
      escaped = false;
      out += ch;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }
    if (code < 0x20) {
      changed = true;
      if (code === 0x08) out += '\\b';
      else if (code === 0x09) out += '\\t';
      else if (code === 0x0a) out += '\\n';
      else if (code === 0x0c) out += '\\f';
      else if (code === 0x0d) out += '\\r';
      else out += `\\u${code.toString(16).padStart(4, '0')}`;
      continue;
    }
    out += ch;
  }

  return changed ? out : null;
}

/** 解析影视仓 JSON；允许 2423 解密结果中常见的整行 // 或 # 注释。 */
/** 通用宽松 JSON 解析：允许 BOM、整行注释和字符串内未转义的控制字符。 */
export function parseJsonDocument(text, label = 'JSON') {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const candidates = [];
  const addCandidate = (value) => {
    if (value !== null && value !== undefined && !candidates.includes(value)) {
      candidates.push(value);
    }
  };

  addCandidate(source);
  const cleaned = source
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trimStart();
      return !trimmed.startsWith('//') && !trimmed.startsWith('#');
    })
    .join('\n');
  addCandidate(cleaned);
  for (const candidate of [source, cleaned]) {
    const repaired = repairJsonStringControls(candidate);
    if (repaired !== null) addCandidate(repaired);
  }

  let firstError = null;
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch (err) {
      if (!firstError) firstError = err;
    }
  }
  throw new HttpError(
    502,
    `${label}不是合法 JSON：${firstError ? firstError.message : '无法解析'}`
  );
}

export function parseTvboxJson(text, label = 'TVBox 配置') {
  return parseJsonDocument(text, label);
}

export function isTvboxMultiRepo(config) {
  return Boolean(
    config &&
      typeof config === 'object' &&
      !Array.isArray(config) &&
      Array.isArray(config.urls) &&
      config.urls.length
  );
}

export function validateTvboxConfig(config, label = 'TVBox 配置', { allowMultiRepo = false } = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new HttpError(502, `${label}必须是一个 JSON 对象`);
  }
  if (config.urls !== undefined && !Array.isArray(config.urls)) {
    throw new HttpError(502, `${label}的 urls 必须是数组`);
  }
  if (isTvboxMultiRepo(config)) {
    if (!allowMultiRepo) {
      throw new HttpError(
        502,
        `${label}是多仓配置（urls），请保存为 TVBox 源，再由 TVBox 聚合展开`
      );
    }
    return config;
  }
  for (const field of ['sites', 'lives', 'parses']) {
    if (config[field] !== undefined && !Array.isArray(config[field])) {
      throw new HttpError(502, `${label}的 ${field} 必须是数组`);
    }
  }
  if (!Array.isArray(config.sites) && !Array.isArray(config.lives)) {
    throw new HttpError(502, `${label}中既没有 sites 也没有 lives`);
  }
  return config;
}

/**
 * 多仓索引只保留客户端需要的 name / url。用于 TVBox 聚合输出和资源导入，
 * 不访问子地址，也不要求子资源当前可访问。
 */
export function normalizeTvboxMultiRepoUrls(
  rawUrls,
  { baseUrl = '', label = 'TVBox 多仓', warnings = [] } = {}
) {
  return normalizeMultiRepoChildren(rawUrls, baseUrl, label, {}, warnings).map(
    ({ name, url }) => ({ name, url })
  );
}

async function mapWithConcurrency(items, limit, worker) {
  if (!items.length) return [];
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from(
    { length: Math.min(Math.max(1, limit), items.length) },
    async () => {
      while (true) {
        const index = next;
        next += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index], index);
      }
    }
  );
  await Promise.all(runners);
  return results;
}

/*
 * buildTvboxConfig 实现在 modules/tvbox/config/（S4-7）。本文件的私有依赖以冻结对象注入，
 * 新目录不反向引用本文件；fetchRemoteText 及其 SSRF/超时/重定向/大小上限安全链只在本文件。
 * 归一化/合并域在 modules/tvbox/{normalize,merge}/（S4-11），经上方 import 注入。
 */
const CONFIG_DEPS = Object.freeze({
  normalizeTvboxSpec,
  isTvboxMultiRepo,
  validateTvboxConfig,
  resolveRelativeTvboxUrls,
  normalizeMultiRepoChildren,
  mapWithConcurrency,
  fetchRemoteText,
  decodeTvboxPayload,
  parseTvboxJson,
  uniqueSourceSlug,
  prepareSource,
  mergeSites,
  mergeTopLevel,
  sourceOrigin,
  MULTI_REPO_CONCURRENCY,
  TVBOX_MAX_EXPANDED_SOURCES,
});

/**
 * 拉取并合并所有源。
 * resolveResource 用于读取 Sub-Deck 内已有的 tvbox_json 自定义资源。
 */
export async function buildTvboxConfig(spec, { resolveResource } = {}) {
  return buildConfigFromSpec(spec, resolveResource, CONFIG_DEPS);
}

/*
 * TVBox 渲染期 site key 前缀：复用唯一内核，显式 maxLength=24（既有上限），
 * 空名称回退 src-<index+1>，冲突后缀 -2。结果只用于本次渲染，不落库。
 */
function uniqueSourceSlug(value, index, usedSlugs) {
  const base = buildSlug({ name: value, prefix: 'src', id: index + 1, maxLength: 24 });
  const slug = ensureUnique(base, (candidate) => usedSlugs.has(candidate), { maxLength: 24 });
  usedSlugs.add(slug);
  return slug;
}

function sourceOrigin(value) {
  try {
    return new URL(value).origin;
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------ */
/* 远程源加载                                                          */
/* ------------------------------------------------------------------ */

/**
 * 拉取远程文本。TVBox 聚合和资源导入共用：限制大小、超时、重定向次数，
 * 每跳重新做 SSRF 校验；跨源重定向丢弃自定义请求头且不恢复（shared/redirect-headers 同一口径）。
 */
export async function fetchRemoteText(
  url,
  {
    headers = {},
    userAgent = 'Sub-Deck TVBoxAggregate',
    maxBytes = TVBOX_MAX_BYTES,
    timeoutMs = TVBOX_FETCH_TIMEOUT_MS,
  } = {}
) {
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.round(maxBytes) : TVBOX_MAX_BYTES;
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.round(timeoutMs) : TVBOX_FETCH_TIMEOUT_MS;
  const deadline = Date.now() + timeout;
  let current = await assertSafeUrl(url);
  let requestHeaders = { ...headers };

  for (let attempt = 0; attempt <= MAX_REDIRECTS; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new HttpError(502, '源请求超时');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    let response;
    try {
      response = await fetch(current.href, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'user-agent': userAgent,
          accept: 'application/json,text/plain,*/*',
          ...requestHeaders,
        },
        signal: controller.signal,
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw new HttpError(502, '源请求超时');
      throw new HttpError(502, `源请求失败：${err && err.message ? err.message : '网络错误'}`);
    } finally {
      clearTimeout(timer);
    }

    if (isFollowableRedirect(response.status)) {
      if (response.body) await response.body.cancel().catch(() => {});
      const location = response.headers.get('location');
      if (!location) throw new HttpError(502, '源返回了无效重定向');
      if (attempt >= MAX_REDIRECTS) throw new HttpError(502, '源重定向次数过多');
      const next = await assertSafeUrl(new URL(location, current).href);
      requestHeaders = stripCrossOriginHeaders(current, next, requestHeaders);
      current = next;
      continue;
    }

    if (!response.ok) {
      if (response.body) await response.body.cancel().catch(() => {});
      throw new HttpError(502, `源返回 HTTP ${response.status}`);
    }

    const buffer = await readResponseLimited(response, limit);
    return {
      text: buffer.toString('utf8'),
      bytes: buffer.length,
      finalUrl: current.href,
      contentType: response.headers.get('content-type') || '',
    };
  }

  throw new HttpError(502, '源重定向次数过多');
}

function formatByteLimit(limit) {
  if (limit >= 1024 * 1024) {
    const mb = limit / 1024 / 1024;
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(limit / 1024))} KB`;
}

async function readResponseLimited(response, limit = TVBOX_MAX_BYTES) {
  const maxBytes = Number.isFinite(limit) && limit > 0 ? limit : TVBOX_MAX_BYTES;
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > maxBytes) {
    throw new HttpError(502, `源内容超过 ${formatByteLimit(maxBytes)}`);
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new HttpError(502, `源内容超过 ${formatByteLimit(maxBytes)}`);
    }
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(502, `源内容超过 ${formatByteLimit(maxBytes)}`);
      }
      chunks.push(chunk);
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

export async function assertSafeUrl(value, { allowPrivate = false } = {}) {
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
  // AI 模型允许用户显式放行本机 / 局域网地址（Ollama、LM Studio 等）；
  // 协议与账号密码检查仍然生效。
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
    addresses = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new HttpError(502, `无法解析源域名 ${host}`);
  }
  if (!addresses.length) throw new HttpError(502, `无法解析源域名 ${host}`);
  // Clash/mihomo TUN 的 fake-IP 会解析到 198.18.0.0/15 或 fdfe:dcba:9876::/48。
  // 域名本身仍是公网域名，允许这类地址才能让采用 TUN 代理的部署正常拉取源；
  // 其他私网地址仍会阻止，字面量私网 IP 也无法绕过。
  const blocked = addresses.some(
    (address) => isPrivateIp(address.address) && !(!literalIp && isFakeIp(address.address))
  );
  if (blocked) {
    throw new HttpError(400, `源地址 ${host} 指向内网，已阻止`);
  }

  return parsed;
}

function isFakeIp(address) {
  const value = String(address || '').trim().toLowerCase();
  if (net.isIPv4(value)) {
    const [a, b] = value.split('.').map(Number);
    return a === 198 && (b === 18 || b === 19);
  }
  return net.isIPv6(value) && value.startsWith('fdfe:dcba:9876:');
}

function tryDecrypt2423(text) {
  const compact = text.replace(/\s+/g, '');
  if (compact.length < 64 || compact.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(compact)) {
    return null;
  }

  let raw;
  try {
    raw = Buffer.from(compact, 'hex');
  } catch {
    return null;
  }
  if (raw.length < 32 || raw[0] !== 0x24 || raw[1] !== 0x23) return null; // "$#"

  const marker = raw.indexOf(Buffer.from('#$'), 2);
  if (marker <= 2 || marker + 2 >= raw.length - 13) return null;

  const key = raw.subarray(2, marker).toString('utf8');
  const iv = raw.subarray(raw.length - 13).toString('utf8');
  const ciphertext = raw.subarray(marker + 2, raw.length - 13);
  if (!ciphertext.length || ciphertext.length % 16 !== 0) return null;

  try {
    const keyBuffer = Buffer.from((key + '0'.repeat(16)).slice(0, 16), 'utf8');
    const ivBuffer = Buffer.from((iv + '0'.repeat(16)).slice(0, 16), 'utf8');
    const decipher = crypto.createDecipheriv('aes-128-cbc', keyBuffer, ivBuffer);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return plain.replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
}

function tryDecodeBase64Json(text) {
  const compact = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (compact.length < 16 || compact.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return null;
  const padded = compact.padEnd(compact.length + ((4 - (compact.length % 4)) % 4), '=');
  let decoded;
  try {
    decoded = Buffer.from(padded, 'base64').toString('utf8').replace(/^\uFEFF/, '').trim();
  } catch {
    return null;
  }
  return decoded.startsWith('{') ? decoded : null;
}
