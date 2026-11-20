import { db, findResourceById, listResourcesByKind } from './db.js';
import { HttpError } from './errors.js';
import { randomToken, sha1 } from './infra/crypto.js';
import {
  assertSafeUrl,
  isTvboxMultiRepo,
  normalizeTvboxMultiRepoUrls,
  parseTvboxJson,
} from './tvbox.js';
import {
  detectBookSourceChallenge,
  reasonLabel as bookSourceReasonLabel,
} from './book-source-checks.js';
import { dispatchEvent } from './notifications.js';
import { errText, moduleLogger } from './infra/logger.js';
import {
  normalizeTvboxTemplates,
  previewTvboxChannelRows,
} from './tvbox-templates.js';

/*
 * W2-D4 · TVBox / 直播源体检（1.30.0）
 *
 * 只做 HTTP 层探测：不执行 TVBox 内容中的脚本、不读取 jar 字段、不代理
 * 视频流、不自动删除/停用源。结果只保存 host、状态、原因码、耗时、字节数、
 * 频道名/分组/tvg-id 与目标 host，不保存完整 URL、查询串或响应正文。
 */

export const TVBOX_CHECK_STATUSES = ['pass', 'suspect', 'unknown'];
export const TVBOX_CHECK_MAX_RESOURCES = 50;
export const TVBOX_CHECK_MAX_REQUESTS = 1200;
export const TVBOX_CHECK_MAX_TARGETS = 1000;
export const TVBOX_CHECK_HISTORY_LIMIT = 200;
export const TVBOX_CHECK_RETENTION_DAYS = 90;
export const TVBOX_LIVE_CACHE_TTL_MS = 24 * 3600 * 1000;
export const TVBOX_SAMPLE_PER_LIST = 20;
export const TVBOX_SAMPLE_MAX = 100;
export const TVBOX_CHANNEL_STORE_LIMIT = 100;
export const DEFAULT_TVBOX_UA = 'Sub-Deck-HealthCheck/1.0';

const BODY_LIMIT = 2 * 1024 * 1024;
const SNIFF_LIMIT = 64 * 1024;
const MAX_REDIRECTS = 5;
const MAX_URL_LENGTH = 2048;
const STATUS_LABELS = {
  pass: '通过',
  suspect: '疑似失效',
  unknown: '未知',
  unchecked: '未体检',
  untested: '未抽检',
  disabled: '不参与',
};
const TARGET_TYPE_LABELS = {
  site: '站点接口',
  live: '直播列表',
  multirepo: '多仓子源',
};

export const TVBOX_REASON_META = {
  dns_error: { label: 'DNS 解析失败', status: 'suspect' },
  tls_error: { label: 'TLS 握手失败', status: 'suspect' },
  connect_error: { label: '连接失败', status: 'suspect' },
  connect_timeout: { label: '连接超时', status: 'suspect' },
  redirects: { label: '重定向次数过多', status: 'suspect' },
  http_404: { label: '页面不存在（404）', status: 'suspect' },
  http_410: { label: '页面已删除（410）', status: 'suspect' },
  http_5xx: { label: '服务器错误（5xx）', status: 'suspect' },
  http_401: { label: '需要登录（401）', status: 'unknown' },
  http_403: { label: '拒绝访问（403）', status: 'unknown' },
  rate_limited: { label: '请求过于频繁（429）', status: 'unknown' },
  http_4xx: { label: '其他客户端错误（4xx）', status: 'unknown' },
  http_3xx: { label: '其他重定向（3xx）', status: 'unknown' },
  redirect_error: { label: '重定向地址缺失或无效', status: 'unknown' },
  empty_body: { label: '响应为空', status: 'unknown' },
  login_or_captcha: { label: '登录页 / 验证码', status: 'unknown' },
  js_challenge: { label: 'JS / WAF 挑战', status: 'unknown' },
  blocked_private: { label: '内网 / 本机地址已阻止', status: 'unknown' },
  invalid_url: { label: '地址无效', status: 'unknown' },
  no_channels: { label: '未解析到频道', status: 'unknown' },
  parse_error: { label: '内容解析失败', status: 'unknown' },
  resource_parse_error: { label: '资源内容无法解析', status: 'unknown' },
  cancelled: { label: '已取消', status: 'unknown' },
  incomplete: { label: '未完成（总超时/中断）', status: 'unknown' },
};

export function tvboxReasonLabel(code) {
  return TVBOX_REASON_META[code]?.label || bookSourceReasonLabel(code) || '';
}

export function tvboxStatusLabel(value) {
  return STATUS_LABELS[value] || '未知';
}

export function tvboxTargetTypeLabel(value) {
  return TARGET_TYPE_LABELS[value] || value || '';
}

const DEFAULT_TIMING = {
  requestTimeoutMs: 10 * 1000,
  targetBudgetMs: 30 * 1000,
  runBudgetMs: 5 * 60 * 1000,
  previewBudgetMs: 20 * 1000,
  retryDelayMs: 2000,
  hostIntervalMs: 1000,
  channelTimeoutMs: 10 * 1000,
};
let timing = { ...DEFAULT_TIMING };

export function setTvboxCheckTimingForTest(next = {}) {
  const merged = { ...timing };
  for (const key of Object.keys(DEFAULT_TIMING)) {
    if (Number.isFinite(next[key]) && next[key] >= 0) merged[key] = next[key];
  }
  timing = merged;
}

export function resetTvboxCheckTimingForTest() {
  timing = { ...DEFAULT_TIMING };
}

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function nowIso() {
  return new Date().toISOString();
}

function isoFrom(ms) {
  return new Date(ms).toISOString();
}

function clampText(value, max) {
  // eslint-disable-next-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，替换/拒绝不可见字符
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function safeHost(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function classifySafeUrlError(err) {
  const message = String(err?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('无法解析')) return 'dns_error';
  return 'invalid_url';
}

function classifyFetchError(err) {
  const cause = err?.cause || err;
  const code = String(cause?.code || err?.code || '').toUpperCase();
  if (code.includes('ENOTFOUND') || code.includes('EAI_AGAIN')) return 'dns_error';
  if (
    code.includes('CERT') ||
    code.includes('TLS') ||
    code.includes('SSL') ||
    code === 'EPROTO' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  ) {
    return 'tls_error';
  }
  if (code.includes('TIMEOUT') || code === 'ETIMEDOUT') return 'connect_timeout';
  return 'connect_error';
}

function httpReason(status) {
  const code = Number(status) || 0;
  if (code === 401) return { status: 'unknown', reasonCode: 'http_401' };
  if (code === 403) return { status: 'unknown', reasonCode: 'http_403' };
  if (code === 429) return { status: 'unknown', reasonCode: 'rate_limited' };
  if (code === 404) return { status: 'suspect', reasonCode: 'http_404' };
  if (code === 410) return { status: 'suspect', reasonCode: 'http_410' };
  if (code >= 500 && code <= 599) return { status: 'suspect', reasonCode: 'http_5xx' };
  if (code >= 300 && code <= 399) return { status: 'unknown', reasonCode: 'http_3xx' };
  return { status: 'unknown', reasonCode: 'http_4xx' };
}

function isRetryable(result) {
  if (!result || result.cancelled || result.incomplete) return false;
  return ['dns_error', 'tls_error', 'connect_error', 'connect_timeout', 'http_5xx'].includes(
    result.reasonCode
  );
}

function hashOf(value) {
  return sha1(String(value ?? '').trim());
}

async function reserveHostSlot(host, state, signal, intervalMs = timing.hostIntervalMs) {
  const key = String(host || '').toLowerCase();
  if (!key) return;
  const now = Date.now();
  const next = Math.max(now, state.hostNext?.get(key) || 0);
  if (state.hostNext) state.hostNext.set(key, next + intervalMs);
  const wait = next - now;
  if (wait > 0) await sleep(wait, signal);
}

/** 只读取前 2 MB；保留全文用于解析，前 64 KB 用于挑战特征嗅探。 */
async function readBodyLimitedText(response, { deadlineAt = 0, signal } = {}) {
  if (!response.body) return { bytes: 0, truncated: false, text: '', sample: '' };
  const reader = response.body.getReader();
  const chunks = [];
  let sampleBytes = 0;
  const sampleParts = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (deadlineAt && Date.now() >= deadlineAt) {
        throw Object.assign(new Error('deadline'), { name: 'AbortError', deadline: true });
      }
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (sampleBytes < SNIFF_LIMIT) {
        const part = chunk.subarray(0, SNIFF_LIMIT - sampleBytes);
        sampleParts.push(part);
        sampleBytes += part.length;
      }
      if (total >= BODY_LIMIT) {
        const keep = chunk.subarray(0, Math.max(0, BODY_LIMIT - (total - chunk.length)));
        if (keep.length) chunks.push(keep);
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(chunk);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  return {
    bytes: Math.min(total, BODY_LIMIT),
    truncated,
    text: Buffer.concat(chunks).toString('utf8'),
    sample: Buffer.concat(sampleParts).toString('utf8'),
  };
}

/* ------------------------------------------------------------------ */
/* M3U / TXT 解析                                                      */
/* ------------------------------------------------------------------ */

function hostOf(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isUrlLike(value) {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(String(value || '').trim());
}

function looksLikeHtml(text) {
  const head = String(text || '').trimStart().slice(0, 64).toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

function parseM3u(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const channels = [];
  const groups = new Set();
  let pending = null;
  let badLines = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#EXTM3U/i.test(line)) continue;
    if (/^#EXTINF/i.test(line)) {
      if (pending) badLines += 1;
      const comma = line.lastIndexOf(',');
      const head = comma >= 0 ? line.slice(0, comma) : line;
      const display = comma >= 0 ? line.slice(comma + 1).trim() : '';
      const attrs = {};
      for (const match of head.matchAll(/([A-Za-z0-9_-]+)="([^"]*)"/g)) {
        attrs[match[1].toLowerCase()] = match[2];
      }
      pending = {
        name: display || attrs['tvg-name'] || '',
        tvgId: attrs['tvg-id'] || '',
        group: attrs['group-title'] || '',
      };
      continue;
    }
    if (line.startsWith('#')) continue;
    if (!pending) {
      badLines += 1;
      continue;
    }
    if (!isUrlLike(line)) {
      badLines += 1;
      pending = null;
      continue;
    }
    const group = clampText(pending.group, 120);
    if (group) groups.add(group);
    channels.push({
      name: clampText(pending.name, 120),
      group,
      tvgId: clampText(pending.tvgId, 120),
      host: hostOf(line),
      _url: line,
    });
    pending = null;
  }
  if (pending) badLines += 1;
  return {
    channels,
    groupCount: groups.size,
    badLines,
    parseStatus: channels.length ? 'ok' : 'no_channels',
    format: 'm3u',
  };
}

function parseTxt(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const channels = [];
  const groups = new Set();
  let badLines = 0;
  let group = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const genre = /^(.*?),(?:\s*)#genre#\s*$/i.exec(line);
    if (genre) {
      group = clampText(genre[1], 120);
      if (group) groups.add(group);
      continue;
    }
    const comma = line.indexOf(',');
    if (comma <= 0) {
      badLines += 1;
      continue;
    }
    const name = clampText(line.slice(0, comma), 120);
    const url = line.slice(comma + 1).trim();
    if (!name || !isUrlLike(url)) {
      badLines += 1;
      continue;
    }
    channels.push({
      name,
      group,
      tvgId: '',
      host: hostOf(url),
      _url: url,
    });
  }
  return {
    channels,
    groupCount: groups.size,
    badLines,
    parseStatus: channels.length ? 'ok' : 'no_channels',
    format: 'txt',
  };
}

/**
 * 解析 M3U / TXT 直播列表。坏行只计数并跳过，不影响其余频道。
 * 不保存完整频道 URL；返回的 _url 仅供本次运行的内存抽检使用。
 */
export function parseTvboxLiveList(text) {
  const source = String(text || '');
  const trimmed = source.replace(/^\uFEFF/, '').trimStart();
  if (!trimmed) {
    return { channels: [], groupCount: 0, badLines: 0, parseStatus: 'no_channels', format: '' };
  }
  const isM3u = /^#EXTM3U/i.test(trimmed) || /^#EXTINF/im.test(trimmed);
  return isM3u ? parseM3u(source) : parseTxt(source);
}

/* ------------------------------------------------------------------ */
/* 目标提取                                                            */
/* ------------------------------------------------------------------ */

export function analyzeTvboxTargetUrl(value) {
  const url = String(value ?? '').trim();
  const base = { ok: false, reasonCode: 'invalid_url', url: '', host: '' };
  if (!url || url.length > MAX_URL_LENGTH) return base;
  // eslint-disable-next-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，替换/拒绝不可见字符
  if (/[\u0000-\u001f\u007f]/.test(url)) return base;
  if (url.includes('{{') || /@js|<js/i.test(url)) return base;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return base;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return base;
  if (parsed.username || parsed.password) return base;
  return { ok: true, reasonCode: '', url, host: parsed.hostname.toLowerCase() };
}

function resolveTargetUrl(value, baseUrl) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (!baseUrl) return raw;
  try {
    return new URL(raw, baseUrl).href;
  } catch {
    return raw;
  }
}

/**
 * 提取一个 TVBox 资源中的可探测目标：
 * - 单仓：sites[].api、lives[].url
 * - 多仓：索引 urls[].url（只探测子项 URL，不递归展开子仓内容）
 * 跳过 @js / 非 http(s) / 相对地址无法解析的条目。
 */
export function extractTvboxTargets(resource) {
  const content = resource?.content || '';
  const baseUrl = /^https?:\/\//i.test(resource?.sourceUrl || '') ? resource.sourceUrl : '';
  let config;
  try {
    config = parseTvboxJson(content, 'TVBox 配置');
  } catch {
    return { targets: [], multiRepo: false, parseError: 'resource_parse_error' };
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { targets: [], multiRepo: false, parseError: 'resource_parse_error' };
  }
  const targets = [];
  const seen = new Set();
  const push = (type, name, rawUrl) => {
    const url = resolveTargetUrl(rawUrl, baseUrl);
    const analysis = analyzeTvboxTargetUrl(url);
    if (!analysis.ok) return;
    const hash = hashOf(`${type}\n${analysis.url}`);
    if (seen.has(hash)) return;
    seen.add(hash);
    targets.push({
      type,
      name: clampText(name, 120),
      targetName: clampText(name || analysis.host, 120),
      hash,
      url: analysis.url,
      host: analysis.host,
    });
  };

  if (isTvboxMultiRepo(config)) {
    let children;
    try {
      children = normalizeTvboxMultiRepoUrls(config.urls, {
        baseUrl,
        label: `TVBox 资源「${resource.name || ''}」`,
      });
    } catch {
      children = [];
    }
    for (const child of children) push('multirepo', child.name, child.url);
    return { targets, multiRepo: true, parseError: '' };
  }

  for (const site of Array.isArray(config.sites) ? config.sites : []) {
    if (!site || typeof site !== 'object') continue;
    push('site', site.name || site.key || '', site.api);
  }
  for (const live of Array.isArray(config.lives) ? config.lives : []) {
    if (!live || typeof live !== 'object') continue;
    push('live', live.name || live.group || '', live.url);
  }
  return { targets, multiRepo: false, parseError: '' };
}

/* ------------------------------------------------------------------ */
/* 单目标探测                                                          */
/* ------------------------------------------------------------------ */

function judgeJsonTarget(text) {
  let config;
  try {
    config = parseTvboxJson(text, 'TVBox 接口');
  } catch {
    return { status: 'unknown', reasonCode: 'parse_error', parseStatus: 'parse_error' };
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { status: 'unknown', reasonCode: 'parse_error', parseStatus: 'parse_error' };
  }
  const hasSites = Array.isArray(config.sites);
  const hasLives = Array.isArray(config.lives);
  if (!hasSites && !hasLives) {
    return { status: 'unknown', reasonCode: 'parse_error', parseStatus: 'parse_error' };
  }
  return { status: 'pass', reasonCode: '', parseStatus: 'ok' };
}

function judgeLiveTarget(text) {
  if (looksLikeHtml(text)) {
    return {
      status: 'unknown',
      reasonCode: 'parse_error',
      parseStatus: 'parse_error',
      channels: [],
      groupCount: 0,
      badLines: 0,
    };
  }
  const parsed = parseTvboxLiveList(text);
  if (!parsed.channels.length) {
    return {
      status: 'unknown',
      reasonCode: parsed.parseStatus === 'parse_error' ? 'parse_error' : 'no_channels',
      parseStatus: parsed.parseStatus === 'parse_error' ? 'parse_error' : 'no_channels',
      channels: [],
      groupCount: parsed.groupCount,
      badLines: parsed.badLines,
    };
  }
  return {
    status: 'pass',
    reasonCode: '',
    parseStatus: 'ok',
    channels: parsed.channels,
    groupCount: parsed.groupCount,
    badLines: parsed.badLines,
  };
}

function judgeTvboxBody(target, { text, contentType, finalUrl }) {
  if (!String(text || '').trim()) {
    return { status: 'unknown', reasonCode: 'empty_body', parseStatus: '' };
  }
  const challenge = detectBookSourceChallenge(
    String(text).slice(0, SNIFF_LIMIT),
    finalUrl,
    contentType
  );
  if (challenge) {
    return { status: 'unknown', reasonCode: challenge, parseStatus: '' };
  }
  if (target.type === 'live') return judgeLiveTarget(text);
  return judgeJsonTarget(text);
}

async function fetchTvboxWithRedirects(target, options) {
  const {
    userAgent,
    deadlineAt,
    signal,
    state,
    isCancelled,
    isRunTimedOut,
    isTargetTimedOut,
  } = options;
  let current = target.url;
  let redirects = 0;
  const runDeadlineAt = Number(state?.runDeadlineAt) || 0;
  const deadlineMarksRun = Boolean(runDeadlineAt && deadlineAt && deadlineAt >= runDeadlineAt);
  const markRunDeadline = () => {
    if (deadlineMarksRun && state) state.timedOut = true;
  };

  while (true) {
    if (isCancelled()) return { status: 'unknown', reasonCode: 'cancelled', httpStatus: 0, redirects };
    if (isRunTimedOut() || isTargetTimedOut()) {
      return { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects };
    }
    if (deadlineAt && Date.now() >= deadlineAt) {
      markRunDeadline();
      return { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects };
    }
    if (state && state.requestCount >= state.requestLimit) {
      state.capReached = true;
      return { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects };
    }

    let safe;
    try {
      safe = await assertSafeUrl(current, { allowPrivate: false });
    } catch (err) {
      const reasonCode = classifySafeUrlError(err);
      return {
        status: reasonCode === 'dns_error' ? 'suspect' : 'unknown',
        reasonCode,
        httpStatus: 0,
        redirects,
        host: safeHost(current),
      };
    }

    if (state) state.requestCount += 1;
    try {
      await reserveHostSlot(safe.hostname, state || { hostNext: options.pacing || new Map() }, signal);
    } catch {
      return { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects };
    }

    const remaining = deadlineAt ? deadlineAt - Date.now() : timing.requestTimeoutMs;
    if (remaining <= 0) {
      markRunDeadline();
      return { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects };
    }
    const controller = new AbortController();
    let hopTimedOut = false;
    const timer = setTimeout(() => {
      hopTimedOut = true;
      markRunDeadline();
      controller.abort();
    }, Math.max(1, Math.min(timing.requestTimeoutMs, remaining)));
    const onAbort = () => controller.abort();
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });

    let response;
    try {
      response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': userAgent },
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (hopTimedOut) {
        return {
          status: 'suspect',
          reasonCode: 'connect_timeout',
          httpStatus: 0,
          redirects,
          host: safeHost(current),
        };
      }
      if (isCancelled()) {
        return { status: 'unknown', reasonCode: 'cancelled', httpStatus: 0, redirects };
      }
      if (isRunTimedOut() || isTargetTimedOut()) {
        return { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects };
      }
      return {
        status: 'suspect',
        reasonCode: classifyFetchError(err),
        httpStatus: 0,
        redirects,
        host: safeHost(current),
      };
    }

    try {
      const status = Number(response.status) || 0;
      const contentType = response.headers.get('content-type') || '';
      if ([301, 302, 303, 307, 308].includes(status)) {
        if (response.body) await response.body.cancel().catch(() => {});
        if (redirects >= MAX_REDIRECTS) {
          return {
            status: 'suspect',
            reasonCode: 'redirects',
            httpStatus: status,
            redirects,
            host: safeHost(current),
          };
        }
        const location = response.headers.get('location');
        if (!location) {
          return {
            status: 'unknown',
            reasonCode: 'redirect_error',
            httpStatus: status,
            redirects,
            host: safeHost(current),
          };
        }
        let nextUrl;
        try {
          nextUrl = new URL(location, current).href;
        } catch {
          return {
            status: 'unknown',
            reasonCode: 'redirect_error',
            httpStatus: status,
            redirects,
            host: safeHost(current),
          };
        }
        try {
          await assertSafeUrl(nextUrl, { allowPrivate: false });
        } catch (err) {
          return {
            status: 'unknown',
            reasonCode: classifySafeUrlError(err),
            httpStatus: status,
            redirects,
            host: safeHost(current),
          };
        }
        current = nextUrl;
        redirects += 1;
        continue;
      }

      const body = await readBodyLimitedText(response, {
        deadlineAt,
        signal: controller.signal,
      });
      if (status >= 200 && status < 300) {
        const judged = judgeTvboxBody(target, {
          text: body.text,
          contentType,
          finalUrl: current,
        });
        return {
          ...judged,
          httpStatus: status,
          redirects,
          host: safeHost(current),
          bodyBytes: body.bytes,
          truncated: body.truncated,
        };
      }
      const judged = httpReason(status);
      return {
        status: judged.status,
        reasonCode: judged.reasonCode,
        httpStatus: status,
        redirects,
        host: safeHost(current),
        bodyBytes: body.bytes,
        truncated: body.truncated,
      };
    } catch (err) {
      if (hopTimedOut) {
        return {
          status: 'suspect',
          reasonCode: 'connect_timeout',
          httpStatus: 0,
          redirects,
          host: safeHost(current),
        };
      }
      if (isCancelled()) {
        return { status: 'unknown', reasonCode: 'cancelled', httpStatus: 0, redirects };
      }
      if (isRunTimedOut() || isTargetTimedOut()) {
        return { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects };
      }
      return {
        status: 'suspect',
        reasonCode: classifyFetchError(err),
        httpStatus: 0,
        redirects,
        host: safeHost(current),
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * 探测一个 TVBox 目标；网络/5xx 最多重试一次（间隔 2s）。
 * 返回结果不含完整 URL。
 */
export async function probeTvboxTarget(target, options = {}) {
  const userAgent = options.userAgent || DEFAULT_TVBOX_UA;
  const started = Date.now();
  const deadlineAt = options.deadlineAt || started + timing.targetBudgetMs;
  const signal = options.signal || null;
  const state = options.state || null;
  const isCancelled = () => Boolean(options.isCancelled?.());
  const isRunTimedOut = () => Boolean(options.isRunTimedOut?.());
  const isTargetTimedOut = () => Boolean(options.isTargetTimedOut?.());

  let attempts = 0;
  let last = null;
  while (attempts < 2) {
    attempts += 1;
    last = await fetchTvboxWithRedirects(target, {
      userAgent,
      deadlineAt,
      signal,
      state,
      pacing: options.pacing,
      isCancelled,
      isRunTimedOut,
      isTargetTimedOut,
    });
    last.attempts = attempts;
    if (!isRetryable(last)) break;
    if (attempts >= 2) break;
    if (isCancelled() || isRunTimedOut() || isTargetTimedOut()) break;
    const wait = Math.min(timing.retryDelayMs, Math.max(0, deadlineAt - Date.now()));
    if (wait <= 0) break;
    try {
      await sleep(wait, signal);
    } catch {
      break;
    }
  }
  return last;
}

/* ------------------------------------------------------------------ */
/* 数据库行                                                            */
/* ------------------------------------------------------------------ */

function rowToCheck(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    runId: row.run_id || '',
    resourceId: row.resource_id === null || row.resource_id === undefined
      ? null
      : Number(row.resource_id),
    resourceName: row.resource_name || '',
    targetHash: row.target_hash || '',
    targetType: row.target_type || 'site',
    targetTypeLabel: tvboxTargetTypeLabel(row.target_type),
    targetName: row.target_name || '',
    host: row.host || '',
    status: row.status,
    statusLabel: tvboxStatusLabel(row.status),
    reasonCode: row.reason_code || '',
    reasonLabel: tvboxReasonLabel(row.reason_code),
    httpStatus: Number(row.http_status) || 0,
    redirects: Number(row.redirects) || 0,
    elapsedMs: Number(row.elapsed_ms) || 0,
    bodyBytes: Number(row.body_bytes) || 0,
    attempts: Number(row.attempts) || 0,
    channelCount: Number(row.channel_count) || 0,
    groupCount: Number(row.group_count) || 0,
    badLineCount: Number(row.bad_line_count) || 0,
    parseStatus: row.parse_status || '',
    trigger: row.trigger || '',
    checkedAt: row.checked_at,
  };
}

function rowToChannel(row) {
  if (!row) return null;
  return {
    name: row.channel_name || '',
    group: row.group_name || '',
    tvgId: row.tvg_id || '',
    host: row.host || '',
    reachable: row.reachable || 'untested',
    reachableLabel: STATUS_LABELS[row.reachable] || '未抽检',
  };
}

function insertCheckRow(result) {
  const at = nowIso();
  const info = db
    .prepare(
      `INSERT INTO tvbox_checks
        (run_id, resource_id, resource_name, target_hash, target_type, target_name,
         host, status, reason_code, http_status, redirects, elapsed_ms, body_bytes,
         attempts, channel_count, group_count, bad_line_count, parse_status,
         trigger, checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      result.runId || '',
      result.resourceId ?? null,
      result.resourceName || '',
      result.targetHash || '',
      result.targetType || 'site',
      result.targetName || '',
      result.host || '',
      result.status,
      result.reasonCode || '',
      Number(result.httpStatus) || 0,
      Number(result.redirects) || 0,
      Number(result.elapsedMs) || 0,
      Number(result.bodyBytes) || 0,
      Number(result.attempts) || 1,
      Number(result.channelCount) || 0,
      Number(result.groupCount) || 0,
      Number(result.badLineCount) || 0,
      result.parseStatus || '',
      result.trigger || 'batch',
      at,
      at
    );
  return Number(info.lastInsertRowid);
}

function replaceCachedChannels(resourceId, targetHash, runId, channels, checkedAt) {
  const limited = channels.slice(0, TVBOX_CHANNEL_STORE_LIMIT);
  const stmt = db.prepare(
    `INSERT INTO tvbox_live_channels
      (resource_id, target_hash, run_id, channel_index, channel_name, group_name,
       tvg_id, host, reachable, checked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'untested', ?, ?)`
  );
  const ids = [];
  for (const [index, channel] of limited.entries()) {
    const info = stmt.run(
      Number(resourceId),
      String(targetHash),
      String(runId || ''),
      index,
      clampText(channel.name, 120),
      clampText(channel.group, 120),
      clampText(channel.tvgId, 120),
      channel.host || '',
      checkedAt,
      checkedAt
    );
    ids.push(Number(info.lastInsertRowid));
  }
  return ids;
}

/** 资源内容变更时立即让频道缓存失效。 */
export function invalidateTvboxLiveChannels(resourceId) {
  return db
    .prepare('DELETE FROM tvbox_live_channels WHERE resource_id = ?')
    .run(Number(resourceId)).changes;
}

/* ------------------------------------------------------------------ */
/* 运行状态                                                            */
/* ------------------------------------------------------------------ */

const activeRuns = new Map();
let activeRunId = '';

function getActiveRunState() {
  return activeRunId ? activeRuns.get(activeRunId) || null : null;
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function publicRun(row, state = null) {
  if (!row && !state) return null;
  const checked = Number(row?.checked ?? state?.checked ?? 0) || 0;
  const total = Number(row?.total ?? state?.total ?? 0) || 0;
  return {
    runId: row?.run_id || state?.runId || '',
    trigger: row?.trigger || state?.trigger || 'manual',
    scopeMode: row?.scope_mode || state?.scopeMode || 'all',
    scopeNames: parseJsonArray(row?.scope_names ?? state?.scopeNames),
    startedAt: row?.started_at || state?.startedAt || '',
    finishedAt: row?.finished_at || state?.finishedAt || '',
    finished: Boolean(row?.finished_at || state?.finished),
    total,
    checked,
    done: checked,
    passed: Number(row?.passed ?? state?.passed ?? 0) || 0,
    suspect: Number(row?.suspect ?? state?.suspect ?? 0) || 0,
    unknown: Number(row?.unknown ?? state?.unknown ?? 0) || 0,
    notStarted: Number(row?.not_started ?? Math.max(0, total - checked)) || 0,
    remaining: Math.max(0, total - checked),
    cancelled: Boolean(row?.cancelled ?? state?.cancelled),
    timedOut: Boolean(row?.timed_out ?? state?.timedOut),
    interrupted: Boolean(row?.interrupted),
    requestCount: Number(row?.request_count ?? state?.requestCount ?? 0) || 0,
    durationMs: Number(row?.duration_ms ?? 0) || 0,
    sampleChannels: Boolean(row?.sample_channels ?? state?.sampleChannels),
    liveLists: Number(row?.live_lists ?? state?.liveLists ?? 0) || 0,
    channels: Number(row?.channels ?? state?.channels ?? 0) || 0,
    badLines: Number(row?.bad_lines ?? state?.badLines ?? 0) || 0,
  };
}

/* ------------------------------------------------------------------ */
/* 范围与启动                                                          */
/* ------------------------------------------------------------------ */

function normalizeScopeInput(scope = {}) {
  const mode = scope.mode === 'selected' ? 'selected' : 'all';
  const resourceIds = Array.isArray(scope.resourceIds)
    ? [
        ...new Set(
          scope.resourceIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
        ),
      ]
    : [];
  return { mode, resourceIds };
}

export function buildTvboxUniverse({ scope = {} } = {}) {
  const normalized = normalizeScopeInput(scope);
  const all = listResourcesByKind('tvbox_json').filter((resource) => resource.enabled);
  const wanted = new Set(normalized.resourceIds);
  const matched = normalized.mode === 'selected'
    ? all.filter((resource) => wanted.has(Number(resource.id)))
    : all;
  const selected = matched.slice(0, TVBOX_CHECK_MAX_RESOURCES);
  const targets = [];
  const parseErrors = [];
  let multiRepoResources = 0;
  for (const resource of selected) {
    const extracted = extractTvboxTargets(resource);
    if (extracted.multiRepo) multiRepoResources += 1;
    if (extracted.parseError) {
      parseErrors.push({ id: resource.id, name: resource.name, reason: extracted.parseError });
      continue;
    }
    for (const target of extracted.targets) {
      targets.push({ ...target, resourceId: resource.id, resourceName: resource.name });
    }
  }
  const cappedTargets = targets.slice(0, TVBOX_CHECK_MAX_TARGETS);
  const seen = new Set();
  const deduped = [];
  for (const target of cappedTargets) {
    const key = `${target.resourceId}:${target.hash}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(target);
  }
  return {
    scope: normalized,
    resources: selected,
    targets: deduped,
    totalResources: matched.length,
    truncatedResources: Math.max(0, matched.length - selected.length),
    truncatedTargets: Math.max(0, targets.length - cappedTargets.length),
    multiRepoResources,
    parseErrors,
  };
}

function insertRunRow(state, run) {
  db.prepare(
    `INSERT INTO tvbox_check_runs
      (run_id, trigger, scope_mode, scope_resource_ids, scope_names, started_at,
       total, checked, passed, suspect, unknown, not_started, cancelled, timed_out,
       interrupted, request_count, duration_ms, sample_channels, live_lists,
       channels, bad_lines, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, 0, 0, 0, 0, 0, ?, 0, 0, 0, ?)`
  ).run(
    state.runId,
    state.trigger,
    run.scopeMode,
    JSON.stringify(run.resourceIds || []),
    JSON.stringify(run.scopeNames || []),
    state.startedAt,
    state.total,
    state.total,
    state.sampleChannels ? 1 : 0,
    state.startedAt
  );
}

function setRunCounts(state) {
  db.prepare(
    `UPDATE tvbox_check_runs
     SET total = ?, checked = ?, passed = ?, suspect = ?, unknown = ?,
         not_started = ?, request_count = ?, live_lists = ?, channels = ?, bad_lines = ?
     WHERE run_id = ?`
  ).run(
    state.total,
    state.checked,
    state.passed,
    state.suspect,
    state.unknown,
    Math.max(0, state.total - state.checked),
    state.requestCount,
    state.liveLists,
    state.channels,
    state.badLines,
    state.runId
  );
}

/** 发起一批 TVBox 体检；立即返回，后台执行。 */
export async function startTvboxCheckRun({ scope = {}, sampleChannels = false, trigger = 'manual', logger = checkLogger } = {}) {
  const active = getActiveRunState();
  if (active && !active.finished) {
    throw new HttpError(409, '已有 TVBox 体检批次在运行，请稍后再试');
  }
  const universe = buildTvboxUniverse({ scope });
  if (!universe.targets.length) {
    throw new HttpError(400, '所选 TVBox 资源没有可体检目标');
  }

  const state = {
    runId: `${Date.now().toString(36)}-${randomToken(4)}`,
    trigger,
    logger,
    scopeMode: universe.scope.mode,
    scopeNames: universe.resources.map((resource) => resource.name).slice(0, 50),
    startedAt: nowIso(),
    finishedAt: '',
    finished: false,
    total: universe.targets.length,
    checked: 0,
    passed: 0,
    suspect: 0,
    unknown: 0,
    notStarted: 0,
    cancelled: false,
    timedOut: false,
    capReached: false,
    requestCount: 0,
    requestLimit: Math.max(TVBOX_CHECK_MAX_REQUESTS, universe.targets.length * 2),
    sampleChannels: Boolean(sampleChannels),
    liveLists: 0,
    channels: 0,
    badLines: 0,
    suspectNames: [],
    liveResults: [],
    exceptionCount: 0,
    hostNext: new Map(),
    targetTimers: new Map(),
    controller: new AbortController(),
    queue: universe.targets,
  };

  insertRunRow(state, {
    scopeMode: universe.scope.mode,
    resourceIds: universe.scope.resourceIds,
    scopeNames: state.scopeNames,
  });
  activeRuns.set(state.runId, state);
  activeRunId = state.runId;
  executeRun(state).catch((err) => {
    moduleLogger(LOG_MODULE, logger).error('TVBox 体检批次执行失败', {
      runId: state.runId,
      checked: state.checked,
      error: errText(err, { stripControl: true }),
    });
    state.timedOut = true;
    state.finished = true;
    activeRuns.delete(state.runId);
    if (activeRunId === state.runId) activeRunId = '';
    try {
      db.prepare(
        `UPDATE tvbox_check_runs
         SET finished_at = ?, interrupted = 1, not_started = MAX(0, total - checked),
             duration_ms = ? WHERE run_id = ?`
      ).run(nowIso(), Math.max(0, Date.now() - Date.parse(state.startedAt)), state.runId);
    } catch {
      /* ignore */
    }
  });

  return {
    runId: state.runId,
    total: universe.targets.length,
    resources: universe.resources.length,
    remaining: Math.max(0, universe.totalResources - universe.resources.length),
    truncatedTargets: universe.truncatedTargets,
    startedAt: state.startedAt,
  };
}

/* ------------------------------------------------------------------ */
/* 频道抽检                                                            */
/* ------------------------------------------------------------------ */

async function probeChannel(url, state, signal, deadlineAt) {
  let current = url;
  let redirects = 0;
  while (redirects <= MAX_REDIRECTS) {
    if (signal?.aborted || Date.now() >= deadlineAt) return 'unknown';
    if (state.requestCount >= state.requestLimit) {
      state.capReached = true;
      return 'unknown';
    }
    let safe;
    try {
      safe = await assertSafeUrl(current, { allowPrivate: false });
    } catch {
      return 'unknown';
    }
    state.requestCount += 1;
    try {
      await reserveHostSlot(safe.hostname, state, signal);
    } catch {
      return 'unknown';
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(
      1,
      Math.min(timing.channelTimeoutMs, deadlineAt - Date.now())
    ));
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': DEFAULT_TVBOX_UA, range: 'bytes=0-0' },
        signal: controller.signal,
      });
      // 只取响应头/首段，不下载完整视频。
      if (response.body) await response.body.cancel().catch(() => {});
      const status = Number(response.status) || 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.get('location');
        if (!location) return 'unknown';
        try {
          current = new URL(location, current).href;
        } catch {
          return 'unknown';
        }
        redirects += 1;
        continue;
      }
      if (status >= 200 && status < 300) return 'pass';
      if (status === 401 || status === 403 || status === 429) return 'unknown';
      if (status === 404 || status === 410 || (status >= 500 && status <= 599)) return 'suspect';
      return 'unknown';
    } catch {
      return 'unknown';
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  return 'unknown';
}

async function runChannelSampling(state) {
  const sampled = [];
  let total = 0;
  for (const list of state.liveResults) {
    if (state.cancelled || state.timedOut) break;
    let perList = 0;
    for (const channel of list.channels) {
      if (total >= TVBOX_SAMPLE_MAX || perList >= TVBOX_SAMPLE_PER_LIST) break;
      if (!channel.id || !/^https?:\/\//i.test(channel._url || '')) continue;
      sampled.push({ id: channel.id, url: channel._url, reachable: 'untested' });
      perList += 1;
      total += 1;
    }
  }
  if (!sampled.length) return;
  const deadlineAt = Date.parse(state.startedAt) + timing.runBudgetMs;
  const queue = sampled.slice();
  const workers = Math.min(4, queue.length);
  const worker = async () => {
    while (queue.length) {
      if (state.cancelled || state.timedOut) return;
      const item = queue.shift();
      if (!item) return;
      item.reachable = await probeChannel(item.url, state, state.controller.signal, deadlineAt);
      try {
        db.prepare('UPDATE tvbox_live_channels SET reachable = ? WHERE id = ?').run(
          item.reachable,
          item.id
        );
      } catch {
        /* 结果仅作参考，写缓存失败不影响批次 */
      }
    }
  };
  await Promise.all(Array.from({ length: workers }, () => worker()));
}

/* ------------------------------------------------------------------ */
/* 批次执行                                                            */
/* ------------------------------------------------------------------ */

function shouldNotifyTvboxRun({ passed = 0, suspect = 0 } = {}) {
  const resolved = Number(passed) + Number(suspect);
  if (resolved < 5) return false;
  return Number(suspect) / resolved >= 0.3;
}

export function buildTvboxNotification({ checked, passed, suspect, resourceNames = [] }) {
  const resolved = Number(passed) + Number(suspect);
  const percent = resolved ? Math.round((Number(suspect) / resolved) * 100) : 0;
  const names = resourceNames
    .filter(Boolean)
    .slice(0, 3)
    // eslint-disable-next-line no-control-regex -- 有意把源名中的 C0 控制字符与 DEL 替换为空格
    .map((name) => clampText(String(name).replace(/[\u0000-\u001f\u007f]+/g, ' '), 60));
  return {
    title: 'TVBox 源大面积疑似失效',
    message: [
      `本次体检 ${Number(checked) || 0} 个目标，通过 ${Number(passed) || 0} 个，疑似失效 ${Number(suspect) || 0} 个（${percent}%）。`,
      names.length ? `受影响资源：${names.join('、')}。` : '',
      '请到「TVBox 体检」看板查看。结果只代表网络可达，不代表内容可用。',
    ]
      .filter(Boolean)
      .join(''),
    eventType: 'tvbox_check_failed',
    eventKey: 'tvbox_check',
    objectName: 'TVBox 体检',
  };
}

// 批次/派发日志只记 runId/计数/去 URL 的错误信息，防路径 token 入日志；错误摘要额外把控制字符换空格
const LOG_MODULE = 'tvbox-check';
const checkLogger = moduleLogger(LOG_MODULE);
function notifyCompletedRun(state, { dispatch = dispatchEvent, logger = state.logger || checkLogger } = {}) {
  try {
    if (!shouldNotifyTvboxRun(state)) return;
    dispatch(buildTvboxNotification({ ...state, resourceNames: state.suspectNames }));
  } catch (err) {
    moduleLogger(LOG_MODULE, logger).warn('TVBox 体检通知派发失败', {
      runId: state.runId,
      checked: Number(state.checked) || 0,
      suspect: Number(state.suspect) || 0,
      error: errText(err, { stripControl: true }),
    });
  }
}

async function executeRun(state) {
  const queue = state.queue.slice();
  const workers = Math.min(4, Math.max(1, queue.length));
  const startedAtMs = Date.parse(state.startedAt);
  const runDeadlineAt = startedAtMs + timing.runBudgetMs;
  state.runDeadlineAt = runDeadlineAt;

  const finalize = () => {
    clearTimeout(state.deadlineTimer);
    for (const timer of state.targetTimers.values()) clearTimeout(timer);
    state.targetTimers.clear();
    if (state.finished) return;
    state.finished = true;
    state.finishedAt = nowIso();
    state.notStarted = Math.max(0, state.total - state.checked);
    db.prepare(
      `UPDATE tvbox_check_runs
       SET finished_at = ?, checked = ?, passed = ?, suspect = ?, unknown = ?,
           not_started = ?, cancelled = ?, timed_out = ?, interrupted = 0,
           request_count = ?, duration_ms = ?, sample_channels = ?,
           live_lists = ?, channels = ?, bad_lines = ?
       WHERE run_id = ?`
    ).run(
      state.finishedAt,
      state.checked,
      state.passed,
      state.suspect,
      state.unknown,
      state.notStarted,
      state.cancelled ? 1 : 0,
      state.timedOut ? 1 : 0,
      state.requestCount,
      Math.max(0, Date.now() - startedAtMs),
      state.sampleChannels ? 1 : 0,
      state.liveLists,
      state.channels,
      state.badLines,
      state.runId
    );
    purgeTvboxCheckData();
    if (activeRunId === state.runId) activeRunId = '';
    activeRuns.delete(state.runId);
  };

  state.deadlineTimer = setTimeout(() => {
    if (state.finished) return;
    state.timedOut = true;
    state.controller.abort();
  }, Math.max(0, runDeadlineAt - Date.now()));
  state.deadlineTimer.unref?.();

  const worker = async () => {
    while (queue.length) {
      if (state.finished) return;
      if (state.cancelled || state.timedOut || state.capReached) {
        state.notStarted += queue.length;
        queue.length = 0;
        return;
      }
      const target = queue.shift();
      if (!target) return;

      const targetCtrl = new AbortController();
      let targetTimedOut = false;
      const onGlobalAbort = () => targetCtrl.abort();
      state.controller.signal.addEventListener('abort', onGlobalAbort, { once: true });
      const targetStart = Date.now();
      const targetTimer = setTimeout(() => {
        targetTimedOut = true;
        targetCtrl.abort();
      }, Math.max(1, timing.targetBudgetMs));
      targetTimer.unref?.();
      const targetKey = `${target.resourceId}:${target.hash}`;
      state.targetTimers.set(targetKey, targetTimer);

      try {
        const probe = await probeTvboxTarget(target, {
          trigger: state.trigger === 'auto' ? 'auto' : 'batch',
          state,
          signal: targetCtrl.signal,
          deadlineAt: Math.min(targetStart + timing.targetBudgetMs, runDeadlineAt),
          isCancelled: () => state.cancelled,
          isRunTimedOut: () => state.timedOut,
          isTargetTimedOut: () => targetTimedOut,
        });
        const status = state.cancelled || targetTimedOut || state.timedOut
          ? 'unknown'
          : probe.status;
        const reasonCode = state.cancelled
          ? 'cancelled'
          : targetTimedOut || state.timedOut || probe.incomplete
            ? 'incomplete'
            : probe.reasonCode;
        const channels = Array.isArray(probe.channels) ? probe.channels : [];
        const result = {
          runId: state.runId,
          resourceId: target.resourceId,
          resourceName: target.resourceName,
          targetHash: target.hash,
          targetType: target.type,
          targetName: target.targetName,
          host: target.host || probe.host || '',
          status,
          reasonCode,
          httpStatus: probe.httpStatus,
          redirects: probe.redirects,
          elapsedMs: Date.now() - targetStart,
          bodyBytes: probe.bodyBytes,
          attempts: probe.attempts || 1,
          channelCount: channels.length || Number(probe.channelCount) || 0,
          groupCount: Number(probe.groupCount) || 0,
          badLineCount: Number(probe.badLines) || 0,
          parseStatus: probe.parseStatus || '',
          trigger: state.trigger === 'auto' ? 'auto' : 'batch',
        };
        insertCheckRow(result);
        state.checked += 1;
        if (status === 'pass') state.passed += 1;
        else if (status === 'suspect') state.suspect += 1;
        else state.unknown += 1;
        if (status === 'suspect' && !state.suspectNames.includes(target.resourceName)) {
          state.suspectNames.push(target.resourceName);
        }
        if (target.type === 'live' && channels.length) {
          const checkedAt = result.checkedAt || nowIso();
          const ids = replaceCachedChannels(
            target.resourceId,
            target.hash,
            state.runId,
            channels,
            checkedAt
          );
          state.liveLists += 1;
          state.channels += channels.length;
          state.badLines += result.badLineCount;
          state.liveResults.push({
            channels: channels.map((channel, index) => ({
              ...channel,
              id: ids[index],
            })),
          });
        }
        setRunCounts(state);
      } catch (err) {
        const result = {
          runId: state.runId,
          resourceId: target.resourceId,
          resourceName: target.resourceName,
          targetHash: target.hash,
          targetType: target.type,
          targetName: target.targetName,
          host: target.host,
          status: 'unknown',
          reasonCode: state.cancelled ? 'cancelled' : 'incomplete',
          attempts: 1,
          trigger: state.trigger === 'auto' ? 'auto' : 'batch',
        };
        insertCheckRow(result);
        state.checked += 1;
        state.unknown += 1;
        setRunCounts(state);
        if (state.exceptionCount === 0) {
          moduleLogger(LOG_MODULE, state.logger).warn('TVBox 体检单目标探测异常', {
            runId: state.runId,
            resourceId: target.resourceId,
            error: errText(err, { stripControl: true }),
          });
        }
        state.exceptionCount += 1;
      } finally {
        clearTimeout(targetTimer);
        state.targetTimers.delete(targetKey);
        state.controller.signal.removeEventListener('abort', onGlobalAbort);
      }
    }
  };

  await Promise.all(Array.from({ length: workers }, () => worker()));
  if (
    state.sampleChannels &&
    !state.cancelled &&
    !state.timedOut &&
    !state.capReached &&
    !state.notStarted &&
    Date.now() < runDeadlineAt
  ) {
    try {
      await runChannelSampling(state);
    } catch (err) {
      moduleLogger(LOG_MODULE, state.logger).warn('TVBox 频道抽检失败', {
        runId: state.runId,
        error: errText(err, { stripControl: true }),
      });
    }
  }
  finalize();
  if (!state.cancelled && !state.timedOut && !state.capReached && !state.notStarted) {
    notifyCompletedRun(state);
  }
}

/* ------------------------------------------------------------------ */
/* 查询、取消、保留                                                    */
/* ------------------------------------------------------------------ */

export function getTvboxCheckRun(runId) {
  const id = String(runId || '');
  const state = activeRuns.get(id);
  const row = db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(id);
  if (!row) throw new HttpError(404, 'TVBox 体检批次不存在或已过期');
  return publicRun(row, state || null);
}

export function cancelTvboxCheckRun(runId) {
  const id = String(runId || '');
  const state = activeRuns.get(id);
  if (!state || state.finished) {
    const row = db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(id);
    if (!row) throw new HttpError(404, 'TVBox 体检批次不存在或已过期');
    if (row.finished_at) throw new HttpError(409, 'TVBox 体检批次已结束');
    throw new HttpError(409, 'TVBox 体检批次已中断，请重新发起');
  }
  if (state.cancelled) return { runId: id, cancelled: true };
  state.cancelled = true;
  db.prepare('UPDATE tvbox_check_runs SET cancelled = 1 WHERE run_id = ?').run(id);
  state.controller.abort();
  return { runId: id, cancelled: true };
}

export function listTvboxCheckRuns(limit = TVBOX_CHECK_HISTORY_LIMIT) {
  const size = Math.min(
    TVBOX_CHECK_HISTORY_LIMIT,
    Math.max(1, Number(limit) || TVBOX_CHECK_HISTORY_LIMIT)
  );
  const rows = db
    .prepare('SELECT * FROM tvbox_check_runs ORDER BY started_at DESC, run_id DESC LIMIT ?')
    .all(size);
  return rows.map((row) => publicRun(row, activeRuns.get(row.run_id) || null));
}

function latestRunRow() {
  return db
    .prepare('SELECT * FROM tvbox_check_runs ORDER BY started_at DESC, run_id DESC LIMIT 1')
    .get();
}

function latestCheckRows(now = Date.now()) {
  const cutoff = isoFrom(now - TVBOX_CHECK_RETENTION_DAYS * 24 * 3600 * 1000);
  return db
    .prepare(
      `SELECT c.* FROM tvbox_checks c
       JOIN (
         SELECT resource_id, target_hash, MAX(id) AS id
         FROM tvbox_checks
         WHERE checked_at >= ? AND resource_id IS NOT NULL
         GROUP BY resource_id, target_hash
       ) m ON m.id = c.id`
    )
    .all(cutoff);
}

export function getTvboxCheckSummary({ now = Date.now() } = {}) {
  const universe = buildTvboxUniverse({ scope: { mode: 'all' } });
  const latest = new Map();
  for (const row of latestCheckRows(now)) {
    latest.set(`${row.resource_id}:${row.target_hash}`, row);
  }
  const counts = { pass: 0, suspect: 0, unknown: 0, unchecked: 0 };
  let lastCheckedAt = '';
  for (const target of universe.targets) {
    const row = latest.get(`${target.resourceId}:${target.hash}`);
    if (!row) counts.unchecked += 1;
    else counts[row.status] = (counts[row.status] || 0) + 1;
    if (row?.checked_at && (!lastCheckedAt || row.checked_at > lastCheckedAt)) {
      lastCheckedAt = row.checked_at;
    }
  }
  const active = getActiveRunState();
  const lastRun = latestRunRow();
  let templateResources = 0;
  for (const resource of universe.resources) {
    if (resource.tvbox?.epgTemplate || resource.tvbox?.logoTemplate) templateResources += 1;
  }
  return {
    resources: universe.resources.length,
    totalResources: universe.totalResources,
    multiRepoResources: universe.multiRepoResources,
    targets: universe.targets.length,
    ...counts,
    lastCheckedAt,
    lastRun: lastRun ? publicRun(lastRun) : null,
    activeRun: active && !active.finished ? publicRun(null, active) : null,
    parseErrors: universe.parseErrors,
    autoEnabled: false,
    templateResources,
    limits: {
      maxResources: TVBOX_CHECK_MAX_RESOURCES,
      maxTargets: TVBOX_CHECK_MAX_TARGETS,
      concurrency: 4,
      hostIntervalMs: timing.hostIntervalMs,
      requestTimeoutMs: timing.requestTimeoutMs,
      runBudgetMs: timing.runBudgetMs,
      samplePerList: TVBOX_SAMPLE_PER_LIST,
      sampleMax: TVBOX_SAMPLE_MAX,
    },
  };
}

function getResourceChannels(resourceId, { now = Date.now() } = {}) {
  const cutoff = isoFrom(now - TVBOX_LIVE_CACHE_TTL_MS);
  // 缓存 = 最近一次产出频道的批次；旧批次行保留给历史详情，不参与预览。
  const latest = db
    .prepare(
      `SELECT run_id FROM tvbox_live_channels
       WHERE resource_id = ? AND checked_at >= ?
       ORDER BY checked_at DESC, id DESC LIMIT 1`
    )
    .get(Number(resourceId), cutoff);
  if (!latest) return [];
  return db
    .prepare(
      `SELECT * FROM tvbox_live_channels
       WHERE resource_id = ? AND run_id = ? AND checked_at >= ?
       ORDER BY target_hash ASC, channel_index ASC, id ASC`
    )
    .all(Number(resourceId), latest.run_id || '', cutoff);
}

export function getTvboxCheckDetail(runId) {
  const id = String(runId || '');
  const runRow = db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(id);
  if (!runRow) throw new HttpError(404, 'TVBox 体检批次不存在或已过期');
  const active = activeRuns.get(id);
  const rows = db
    .prepare('SELECT * FROM tvbox_checks WHERE run_id = ? ORDER BY id ASC')
    .all(id);
  const checks = rows.map(rowToCheck);
  const liveLists = [];
  for (const check of checks) {
    if (check.targetType !== 'live') continue;
    const channelRows = db
      .prepare(
        `SELECT * FROM tvbox_live_channels
         WHERE run_id = ? AND resource_id = ? AND target_hash = ?
         ORDER BY channel_index ASC, id ASC LIMIT ?`
      )
      .all(id, check.resourceId, check.targetHash, TVBOX_CHANNEL_STORE_LIMIT);
    liveLists.push({
      ...check,
      channels: channelRows.map(rowToChannel),
    });
  }
  const resourceIds = [...new Set(checks.map((check) => check.resourceId).filter(Boolean))];
  const templates = [];
  for (const resourceId of resourceIds) {
    const resource = findResourceById(resourceId);
    if (!resource || resource.kind !== 'tvbox_json') continue;
    const channelRows = getResourceChannels(resourceId);
    const channels = channelRows.map(rowToChannel);
    templates.push({
      resourceId,
      resourceName: resource.name,
      epgTemplate: resource.tvbox?.epgTemplate || '',
      logoTemplate: resource.tvbox?.logoTemplate || '',
      multiRepo: extractTvboxTargets(resource).multiRepo,
      preview: previewTvboxChannelRows(channels, resource.tvbox || {}, { limit: 20 }),
    });
  }
  return {
    run: publicRun(runRow, active || null),
    checks,
    liveLists,
    templates,
  };
}

/* ------------------------------------------------------------------ */
/* 模板预览                                                            */
/* ------------------------------------------------------------------ */

async function fetchLiveChannelsForPreview(resource, now) {
  const extracted = extractTvboxTargets(resource);
  if (extracted.multiRepo) {
    return {
      channels: [],
      source: 'none',
      multiRepo: true,
      warnings: ['多仓索引只输出子 URL，模板不会修改子仓内容'],
    };
  }
  const targets = extracted.targets.filter((target) => target.type === 'live');
  if (!targets.length) {
    return { channels: [], source: 'none', multiRepo: false, warnings: [] };
  }
  const deadlineAt = Math.min(now + timing.previewBudgetMs, Date.now() + timing.previewBudgetMs);
  const state = {
    requestCount: 0,
    requestLimit: 100,
    hostNext: new Map(),
    timedOut: false,
  };
  const controller = new AbortController();
  const queue = targets.slice();
  const channels = [];
  const warnings = [];
  let fetched = false;
  const worker = async () => {
    while (queue.length) {
      if (Date.now() >= deadlineAt || controller.signal.aborted) return;
      const target = queue.shift();
      if (!target) return;
      try {
        const probe = await probeTvboxTarget(target, {
          state,
          signal: controller.signal,
          deadlineAt,
          isCancelled: () => false,
          isRunTimedOut: () => false,
          isTargetTimedOut: () => false,
        });
        if (probe.channels?.length) {
          fetched = true;
          channels.push(...probe.channels);
        } else if (probe.reasonCode) {
          warnings.push({
            targetName: target.targetName,
            reasonCode: probe.reasonCode,
            reasonLabel: tvboxReasonLabel(probe.reasonCode),
          });
        }
      } catch {
        warnings.push({ targetName: target.targetName, reasonCode: 'incomplete', reasonLabel: '未完成' });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, targets.length) }, () => worker()));
  return {
    channels,
    source: fetched ? 'fetched' : 'none',
    multiRepo: false,
    warnings,
  };
}

/**
 * 预览模板补全结果：优先使用 24h 内的频道缓存，否则抓取该资源的直播列表。
 * 只返回前 20 条，URL 的 query 统一掩码。
 */
export async function previewTvboxTemplates(resource, input = {}, { now = Date.now() } = {}) {
  if (!resource) throw new HttpError(404, '资源不存在');
  if (resource.kind !== 'tvbox_json') {
    throw new HttpError(400, '只有 TVBox 资源支持 EPG / 台标模板');
  }
  const normalized = normalizeTvboxTemplates(input);
  if (!normalized.ok) {
    throw new HttpError(400, normalized.error, { field: normalized.field });
  }
  const templates = normalized.value;

  let channels;
  let source;
  let multiRepo;
  let warnings = [];
  const cached = getResourceChannels(resource.id, { now });
  if (cached.length) {
    channels = cached.map(rowToChannel);
    source = 'cache';
    multiRepo = extractTvboxTargets(resource).multiRepo;
  } else {
    const fetched = await fetchLiveChannelsForPreview(resource, now);
    channels = fetched.channels;
    source = fetched.source;
    multiRepo = fetched.multiRepo;
    warnings = fetched.warnings;
  }
  const rows = previewTvboxChannelRows(channels, templates, { limit: 20 });
  return {
    resourceId: resource.id,
    resourceName: resource.name,
    channels: rows,
    channelCount: channels.length,
    truncated: channels.length > rows.length,
    source,
    multiRepo,
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* 保留与启动                                                          */
/* ------------------------------------------------------------------ */

export function purgeTvboxCheckData(now = Date.now()) {
  const cutoff = isoFrom(now - TVBOX_CHECK_RETENTION_DAYS * 24 * 3600 * 1000);
  let deletedChecks = 0;
  let deletedRuns = 0;
  let deletedChannels = 0;

  const oldRuns = db
    .prepare('SELECT run_id FROM tvbox_check_runs WHERE started_at < ? LIMIT 500')
    .all(cutoff);
  const extraRuns = db
    .prepare(
      `SELECT run_id FROM (
         SELECT run_id, ROW_NUMBER() OVER (ORDER BY started_at DESC, run_id DESC) AS rn
         FROM tvbox_check_runs
       )
       WHERE rn > ?
       LIMIT 500`
    )
    .all(TVBOX_CHECK_HISTORY_LIMIT);
  const runIds = [...new Set([...oldRuns, ...extraRuns].map((row) => row.run_id))];
  for (const runId of runIds) {
    deletedChecks += db
      .prepare('DELETE FROM tvbox_checks WHERE run_id = ?')
      .run(runId).changes;
    deletedChannels += db
      .prepare('DELETE FROM tvbox_live_channels WHERE run_id = ?')
      .run(runId).changes;
    deletedRuns += db
      .prepare('DELETE FROM tvbox_check_runs WHERE run_id = ?')
      .run(runId).changes;
  }

  deletedChecks += db
    .prepare('DELETE FROM tvbox_checks WHERE checked_at < ?')
    .run(cutoff).changes;
  deletedChannels += db
    .prepare('DELETE FROM tvbox_live_channels WHERE checked_at < ?')
    .run(cutoff).changes;
  return { checks: deletedChecks, runs: deletedRuns, channels: deletedChannels };
}

/** 进程重启：把未完成批次标记为中断，不自动续跑。 */
export function markInterruptedTvboxRuns(now = Date.now()) {
  const info = db
    .prepare(
      `UPDATE tvbox_check_runs
       SET interrupted = 1,
           finished_at = ?,
           not_started = MAX(0, total - checked),
           duration_ms = CASE
             WHEN started_at IS NULL THEN 0
             ELSE ? - CAST(strftime('%s', started_at) AS INTEGER) * 1000
           END
       WHERE finished_at IS NULL`
    )
    .run(isoFrom(now), now);
  return Number(info.changes) || 0;
}

export function startTvboxChecks() {
  markInterruptedTvboxRuns();
  purgeTvboxCheckData();
}

export function stopTvboxChecks() {
  for (const state of activeRuns.values()) {
    state.cancelled = true;
    state.controller.abort();
  }
}

export const __test = {
  analyzeTvboxTargetUrl,
  extractTvboxTargets,
  parseM3u,
  parseTxt,
  judgeJsonTarget,
  judgeLiveTarget,
  shouldNotifyTvboxRun,
  probeChannel,
  getResourceChannels,
  notifyCompletedRun,
};
