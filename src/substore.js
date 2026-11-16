import { HttpError } from './errors.js';
import {
  db,
  deleteSubscriptionAccessToken,
  deleteSubscriptionState,
  getSubscriptionAccessToken,
  listSubscriptionStates,
  renameSubscriptionAccessToken,
  renameSubscriptionState,
  setSubscriptionAccessToken,
  setSubscriptionEnabled as persistSubscriptionEnabled,
} from './db.js';
import { maskSecret } from './crypto.js';
import { createLogger } from './infra/logger.js';
// 只记聚合 id 与去 URL 的错误摘要；可注入 logger，默认 module=substore。
const scoped = (logger) => logger.child({ module: 'substore' }); const substoreLogger = scoped(createLogger()); const errText = (err) => String(err?.message ?? err).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]').slice(0, 200);

export const SUBSCRIPTION_ACCESS_TOKEN_MIN = 6;
export const SUBSCRIPTION_ACCESS_TOKEN_MAX = 128;

/* ------------------------------------------------------------------ */
/* 内置订阅引擎连接                                                    */
/*                                                                     */
/* 转换核心（sub-store.bundle.js）作为 Deck 容器内的 127.0.0.1 子进程运行。 */
/* 这里只和内部 API 通信，不对外暴露引擎端口。                          */
/* ------------------------------------------------------------------ */

const DEFAULT_TIMEOUT = 20 * 1000;
const DOWNLOAD_TIMEOUT = 90 * 1000;

function trimBase(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

// 内置引擎启动后由 server.js 写入实际监听地址，优先于环境变量。
let apiUrlOverride = '';

export function setSubStoreApiUrl(url) {
  apiUrlOverride = trimBase(url);
}

export function getSubStoreApiUrl() {
  return apiUrlOverride || trimBase(process.env.SUBSTORE_API_URL);
}

export function isSubStoreConfigured() {
  return Boolean(getSubStoreApiUrl());
}

async function request(
  path,
  { method = 'GET', body, timeout = DEFAULT_TIMEOUT, headers: extraHeaders } = {}
) {
  const base = getSubStoreApiUrl();
  if (!base) throw new HttpError(503, '订阅引擎尚未启动');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const headers = { Accept: 'application/json', ...(extraHeaders || {}) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  try {
    const response = await fetch(`${base}${path.startsWith('/') ? path : `/${path}`}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      let detail = '';
      let upstreamStatus = 0;
      try {
        const parsed = JSON.parse(text);
        detail = parsed?.error?.message || parsed?.message || '';
        const details = Number(parsed?.error?.details);
        if (Number.isInteger(details) && details >= 400 && details < 500) {
          upstreamStatus = details;
        }
      } catch {
        /* 非 JSON 错误体 */
      }
      // 上游的 4xx 是用户可修正的输入错误，保留语义；其余统一视为引擎异常。
      const statusMap = { 400: 400, 404: 404, 409: 409, 413: 413, 422: 400 };
      throw new HttpError(
        statusMap[response.status] || statusMap[upstreamStatus] || 502,
        detail || `订阅引擎返回 ${response.status}`
      );
    }
    return text;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err.name === 'AbortError') throw new HttpError(504, '订阅引擎请求超时');
    throw new HttpError(502, `无法连接订阅引擎：${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

function parseEnvelope(text, label) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(502, `${label}返回格式异常`);
  }
  if (!parsed || parsed.status !== 'success') {
    throw new HttpError(502, parsed?.error?.message || `${label}读取失败`);
  }
  return parsed.data;
}

async function requestJson(path, options = {}, label = '订阅引擎') {
  return parseEnvelope(await request(path, options), label);
}

async function subscriptionNames() {
  const data = parseList(await request('/api/subs'), '订阅');
  return new Set(
    data.map((item) => String(item?.name || '').trim()).filter(Boolean)
  );
}

async function collectionNames() {
  const data = parseList(await request('/api/collections'), '组合订阅');
  return new Set(
    data.map((item) => String(item?.name || '').trim()).filter(Boolean)
  );
}

function parseList(text, label) {
  const data = parseEnvelope(text, label);
  return Array.isArray(data) ? data : [];
}

/* ------------------------------------------------------------------ */
/* 输入校验                                                            */
/* ------------------------------------------------------------------ */

function readName(value, label = '名称') {
  const name = String(value ?? '').trim();
  if (!name) throw new HttpError(400, `${label}不能为空`);
  if (name.includes('/')) throw new HttpError(400, `${label}不能包含 /`);
  if (name.length > 128) throw new HttpError(400, `${label}不能超过 128 个字符`);
  return name;
}

function readText(value, maxLength = 2000) {
  if (value === undefined) return undefined;
  const text = String(value ?? '');
  if (text.length > maxLength) {
    throw new HttpError(400, `字段内容过长（最多 ${maxLength} 个字符）`);
  }
  return text;
}

function readStringArray(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new HttpError(400, '标签必须是数组');
  return value
    .map((item) => String(item ?? '').trim())
    .filter(Boolean)
    .slice(0, 100);
}

function readProcess(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new HttpError(400, '处理流程必须是 JSON 数组');
  return value;
}

/**
 * 订阅地址可以是单行 URL，也可以是 Sub-Store 支持的多行 URL。
 * 这里只做语法与协议校验，不阻止局域网地址（自建订阅常见）。
 */
export function assertSubscriptionUrls(value) {
  const lines = String(value ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const [index, line] of lines.entries()) {
    if (line.length > 2048) {
      throw new HttpError(400, `订阅地址第 ${index + 1} 行不能超过 2048 个字符`);
    }
    let parsed;
    try {
      parsed = new URL(line);
    } catch {
      throw new HttpError(400, `订阅地址第 ${index + 1} 行不是合法的 URL`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new HttpError(400, `订阅地址第 ${index + 1} 行只支持 http/https`);
    }
    if (parsed.username || parsed.password) {
      throw new HttpError(400, `订阅地址第 ${index + 1} 行不能包含账号密码`);
    }
    if (!parsed.hostname) {
      throw new HttpError(400, `订阅地址第 ${index + 1} 行缺少域名`);
    }
  }
  return lines;
}

function normalizeSubscriptionInput(input, { create = false } = {}) {
  const source = input.source === 'local' ? 'local' : 'remote';
  const data = {};

  if (create || input.name !== undefined) data.name = readName(input.name, '订阅名称');
  if (create || input.displayName !== undefined) {
    data.displayName = readText(input.displayName, 200)?.trim() || '';
  }
  if (create || input.remark !== undefined) {
    data.remark = readText(input.remark, 2000)?.trim() || '';
  }
  if (create || input.source !== undefined) {
    const rawSource = String(input.source ?? '').trim();
    if (rawSource && rawSource !== 'local' && rawSource !== 'remote') {
      throw new HttpError(400, '未知的订阅来源类型');
    }
    data.source = source;
  }
  if (create || input.url !== undefined) {
    data.url = readText(input.url, 64 * 1024)?.trim() || '';
    if (data.url) assertSubscriptionUrls(data.url);
  }
  if (create || input.content !== undefined) {
    data.content = readText(input.content, 4 * 1024 * 1024) ?? '';
  }
  if (create || input.ua !== undefined) data.ua = readText(input.ua, 2000)?.trim() || '';
  if (create || input.subUserinfo !== undefined) {
    data.subUserinfo = readText(input.subUserinfo, 4000)?.trim() || '';
  }
  if (create || input.noCache !== undefined) data.noCache = Boolean(input.noCache);
  if (create || input.noFlow !== undefined) data.noFlow = Boolean(input.noFlow);
  if (create || input.mergeSources !== undefined) {
    const merge = String(input.mergeSources || '').trim();
    if (merge && !['localFirst', 'remoteFirst'].includes(merge)) {
      throw new HttpError(400, '未知的合并来源方式');
    }
    data.mergeSources = merge;
  }
  if (create || input.tag !== undefined) data.tag = readStringArray(input.tag) || [];
  if (create || input.process !== undefined) data.process = readProcess(input.process) || [];

  if (create && data.source === 'remote' && !data.url && !data.mergeSources) {
    throw new HttpError(400, '远程订阅必须填写订阅地址');
  }
  return data;
}

function normalizeCollectionInput(input, { create = false } = {}) {
  const data = {};

  if (create || input.name !== undefined) data.name = readName(input.name, '组合订阅名称');
  if (create || input.displayName !== undefined) {
    data.displayName = readText(input.displayName, 200)?.trim() || '';
  }
  if (create || input.remark !== undefined) {
    data.remark = readText(input.remark, 2000)?.trim() || '';
  }
  if (create || input.subscriptions !== undefined) {
    const names = readStringArray(input.subscriptions);
    if (!names) throw new HttpError(400, '订阅列表必须是数组');
    data.subscriptions = names;
  }
  if (create || input.process !== undefined) data.process = readProcess(input.process) || [];
  if (create || input.firstSubFlow !== undefined) {
    data.firstSubFlow = Boolean(input.firstSubFlow);
  }
  if (create || input.noFlow !== undefined) data.noFlow = Boolean(input.noFlow);
  if (create || input.tag !== undefined) data.tag = readStringArray(input.tag) || [];

  return data;
}

/* ------------------------------------------------------------------ */
/* 订阅与组合订阅                                                      */
/* ------------------------------------------------------------------ */

function hostOf(url) {
  const first = String(url || '')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!first) return '';
  try {
    return new URL(first).host;
  } catch {
    return '';
  }
}

/** 单订阅链接复用隐藏聚合存储，这里按订阅名汇总给列表接口使用。 */
function hiddenSubscriptionLinks() {
  const rows = db
    .prepare(
      `SELECT id, name, slug, config, access_token, enabled
         FROM aggregates
        WHERE kind = 'substore' AND hidden = 1`
    )
    .all();
  const links = new Map();
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const names = Array.isArray(config?.subscriptions)
      ? config.subscriptions.map(String)
      : [];
    if (names.length !== 1) continue;
    const token = row.access_token || '';
    links.set(names[0], {
      id: Number(row.id),
      kind: 'substore',
      name: row.name,
      slug: row.slug,
      // 读取接口只暴露状态与掩码，绝不返回明文 token。
      hasAccessToken: Boolean(token),
      accessTokenMask: maskSecret(token),
      enabled: Boolean(row.enabled),
      hidden: true,
      publicPath: `/sub/${row.slug}.yaml`,
    });
  }
  return links;
}

/**
 * 解析订阅当前生效的访问密钥：优先使用 1.26.0 加密表；
 * 兼容旧隐藏聚合上可能已设置的 access_token。
 * 仅供服务端鉴权/复制接口使用，不得直接透传给前端。
 */
function resolveSubscriptionAccessToken(name) {
  const key = String(name);
  const stored = getSubscriptionAccessToken(key);
  if (stored) return stored;
  const rows = db
    .prepare(
      `SELECT config, access_token FROM aggregates
        WHERE kind = 'substore' AND hidden = 1 AND access_token IS NOT NULL AND access_token != ''`
    )
    .all();
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const names = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
    if (names.length === 1 && String(names[0]) === key) return row.access_token || '';
  }
  return '';
}

export function subscriptionAccessInfo(name) {
  const token = resolveSubscriptionAccessToken(name);
  return {
    hasAccessToken: Boolean(token),
    accessTokenMask: maskSecret(token),
  };
}

/** 供复制链接接口在服务端拼一次完整链接；绝不写日志或响应缓存。 */
export function subscriptionAccessTokenForLink(name) {
  return resolveSubscriptionAccessToken(name);
}

export function findHiddenSubscriptionLink(name) {
  return hiddenSubscriptionLinks().get(String(name)) || null;
}

/** 把订阅密钥镜像到已存在的隐藏聚合，公开 /sub 路由沿用现有 access_token 校验。 */
export function syncHiddenLinkAccessToken(name, token) {
  const target = String(name);
  const rows = db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 1`)
    .all();
  const update = db.prepare(
    'UPDATE aggregates SET access_token = ?, updated_at = ? WHERE id = ?'
  );
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const names = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
    if (names.length !== 1 || String(names[0]) !== target) continue;
    update.run(token || null, new Date().toISOString(), row.id);
  }
}

function readAccessTokenChange(input = {}) {
  if (input.clearAccessToken) return { clear: true };
  if (input.accessToken === undefined || input.accessToken === null) return null;
  const token = String(input.accessToken).trim();
  if (!token) return null;
  if (token.length < SUBSCRIPTION_ACCESS_TOKEN_MIN || token.length > SUBSCRIPTION_ACCESS_TOKEN_MAX) {
    throw new HttpError(
      400,
      `访问密钥需为 ${SUBSCRIPTION_ACCESS_TOKEN_MIN}–${SUBSCRIPTION_ACCESS_TOKEN_MAX} 个字符`
    );
  }
  return { token };
}

function applyAccessTokenChange(name, change) {
  if (!change) return;
  const token = change.clear ? '' : change.token || '';
  setSubscriptionAccessToken(name, token);
  syncHiddenLinkAccessToken(name, token);
}

function updateHiddenLinkSubscriptionName(oldName, newName) {
  const from = String(oldName);
  const to = String(newName);
  if (!from || !to || from === to) return;
  const rows = db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 1`)
    .all();
  const update = db.prepare('UPDATE aggregates SET config = ? WHERE id = ?');
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const names = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
    if (names.length !== 1 || names[0] !== from) continue;
    update.run(JSON.stringify({ ...config, subscriptions: [to] }), row.id);
  }
}

async function deleteHiddenLinkAggregates(name, logger = substoreLogger) {
  const target = String(name);
  const rows = db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 1`)
    .all();
  const remove = db.prepare('DELETE FROM aggregates WHERE id = ?');
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const names = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
    if (!names.includes(target)) continue;
    remove.run(row.id);
    // 集合只是生成链接时的内部缓存；清理失败不影响订阅删除本身。
    await deleteAggregateCollection(aggregateCollectionName(row.id)).catch((err) => scoped(logger).warn('清理隐藏订阅链接集合失败', { aggregateId: row.id, error: errText(err) }));
  }
}

export async function listSubscriptions() {
  const data = parseList(await request('/api/subs'), '订阅');
  const states = listSubscriptionStates();
  const links = hiddenSubscriptionLinks();
  return data
    .map((item) => {
      const name = String(item?.name || '').trim();
      return {
        name,
        displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
        remark: String(item?.remark || '').trim(),
        source: item?.source === 'local' ? 'local' : 'remote',
        tag: Array.isArray(item?.tag) ? item.tag.map(String) : [],
        enabled: states.get(name) !== false,
        link: links.get(name) || null,
        ...subscriptionAccessInfo(name),
      };
    })
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

/**
 * 列表页只需要摘要，不把订阅地址和本地内容送到前端，减少敏感信息暴露面。
 */
export async function listSubscriptionSummaries() {
  const data = parseList(await request('/api/subs'), '订阅');
  const states = listSubscriptionStates();
  const links = hiddenSubscriptionLinks();
  return data
    .map((item) => {
      const source = item?.source === 'local' ? 'local' : 'remote';
      const name = String(item?.name || '').trim();
      return {
        name,
        displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
        remark: String(item?.remark || '').trim(),
        source,
        host: source === 'remote' ? hostOf(item?.url) : '',
        tag: Array.isArray(item?.tag) ? item.tag.map(String) : [],
        noCache: Boolean(item?.noCache),
        noFlow: Boolean(item?.noFlow),
        mergeSources: ['localFirst', 'remoteFirst'].includes(item?.mergeSources)
          ? item.mergeSources
          : '',
        processCount: Array.isArray(item?.process) ? item.process.length : 0,
        enabled: states.get(name) !== false,
        link: links.get(name) || null,
        ...subscriptionAccessInfo(name),
      };
    })
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

/**
 * 内部使用：一次性返回订阅的探测元信息（含上游地址与 UA）。
 * 仅供服务端体检调度使用，绝不能直接透传给前端或公开响应。
 */
export async function listSubscriptionDetails() {
  const data = parseList(await request('/api/subs'), '订阅');
  const states = listSubscriptionStates();
  return data
    .map((item) => {
      const name = String(item?.name || '').trim();
      const url = String(item?.url || '').trim();
      // 体检按「有无远程地址」判断本地/远程，避免把含远程地址的合并订阅
      // 误当成纯本地内容；纯本地订阅不发起探测。
      return {
        name,
        displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
        remark: String(item?.remark || '').trim(),
        source: url ? 'remote' : 'local',
        url,
        ua: String(item?.ua || '').trim(),
        noFlow: Boolean(item?.noFlow),
        mergeSources: ['localFirst', 'remoteFirst'].includes(item?.mergeSources)
          ? item.mergeSources
          : '',
        enabled: states.get(name) !== false,
      };
    })
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export async function getSubscription(name) {
  const key = readName(name, '订阅名称');
  // 上游 GET /api/sub/:name 在订阅不存在时返回 HTML 500，这里改用列表查找，
  // 既能稳定区分 404，也避免把引擎错误页透传给前端。
  const data = parseList(await request('/api/subs'), '订阅');
  const found = data.find((item) => String(item?.name || '').trim() === key);
  if (!found) throw new HttpError(404, `订阅「${key}」不存在`);
  return {
    ...found,
    link: hiddenSubscriptionLinks().get(key) || null,
    ...subscriptionAccessInfo(key),
  };
}

/** 审计专用：订阅完整状态 + 本地启停状态；只在服务端内存中使用。 */
export async function getSubscriptionAuditSnapshot(name) {
  const key = readName(name, '订阅名称');
  const subscription = await getSubscription(key);
  const states = listSubscriptionStates();
  return { ...subscription, enabled: states.get(key) !== false };
}

export async function createSubscription(input) {
  const body = normalizeSubscriptionInput(input, { create: true });
  const accessChange = readAccessTokenChange(input);
  // 上游对同名写入是覆盖语义，这里显式拒绝，避免误改已有订阅。
  if ((await subscriptionNames()).has(body.name)) {
    throw new HttpError(409, `订阅「${body.name}」已存在`);
  }
  const data = await requestJson(
    '/api/subs',
    { method: 'POST', body },
    '订阅'
  );
  // 链接尚未创建时只保存密钥，不主动创建隐藏聚合。
  applyAccessTokenChange(body.name, accessChange);
  return {
    ...(data && typeof data === 'object' ? data : body),
    ...subscriptionAccessInfo(body.name),
  };
}

export async function updateSubscription(name, input) {
  const key = readName(name, '订阅名称');
  const body = normalizeSubscriptionInput(input);
  const accessChange = readAccessTokenChange(input);
  // 上游允许改名为已有名称并产生重复记录，这里显式拦截。
  if (body.name && body.name !== key && (await subscriptionNames()).has(body.name)) {
    throw new HttpError(409, `订阅「${body.name}」已存在`);
  }
  const data = await requestJson(
    `/api/sub/${encodeURIComponent(key)}`,
    { method: 'PATCH', body },
    '订阅'
  );
  const nextName =
    (data && typeof data === 'object' && String(data.name || '').trim()) ||
    body.name ||
    key;
  if (nextName !== key) {
    renameSubscriptionState(key, nextName);
    renameSubscriptionAccessToken(key, nextName);
    updateHiddenLinkSubscriptionName(key, nextName);
  }
  applyAccessTokenChange(nextName, accessChange);
  return {
    ...(data && typeof data === 'object' ? data : body),
    link: hiddenSubscriptionLinks().get(nextName) || null,
    ...subscriptionAccessInfo(nextName),
  };
}

export async function deleteSubscription(name, { logger } = {}) {
  const key = readName(name, '订阅名称');
  await requestJson(`/api/sub/${encodeURIComponent(key)}`, { method: 'DELETE' }, '订阅');
  deleteSubscriptionState(key);
  deleteSubscriptionAccessToken(key);
  await deleteHiddenLinkAggregates(key, logger);
}

/** 停用/启用订阅；停用后该订阅不参与任何聚合输出。 */
export async function setSubscriptionEnabled(name, enabled) {
  const key = readName(name, '订阅名称');
  if (!(await subscriptionNames()).has(key)) {
    throw new HttpError(404, `订阅「${key}」不存在`);
  }
  const next = Boolean(enabled);
  persistSubscriptionEnabled(key, next);
  return { name: key, enabled: next };
}

export async function previewSubscription(input) {
  const body = {
    name: 'preview',
    source: 'remote',
    process: [],
    ...normalizeSubscriptionInput(input),
  };
  const data = await requestJson(
    '/api/preview/sub?target=JSON',
    { method: 'POST', body, timeout: DOWNLOAD_TIMEOUT },
    '订阅预览'
  );
  const original = Array.isArray(data?.original) ? data.original : [];
  const processed = Array.isArray(data?.processed) ? data.processed : [];
  return { originalCount: original.length, processedCount: processed.length };
}

export async function listCollections() {
  const data = parseList(await request('/api/collections'), '组合订阅');
  return data
    .map((item) => ({
      name: String(item?.name || '').trim(),
      displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
      remark: String(item?.remark || '').trim(),
      subscriptions: Array.isArray(item?.subscriptions) ? item.subscriptions.map(String) : [],
    }))
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export async function listCollectionSummaries() {
  const data = parseList(await request('/api/collections'), '组合订阅');
  return data
    .map((item) => ({
      name: String(item?.name || '').trim(),
      displayName: String(item?.displayName || item?.['display-name'] || '').trim(),
      remark: String(item?.remark || '').trim(),
      subscriptions: Array.isArray(item?.subscriptions) ? item.subscriptions.map(String) : [],
      tag: Array.isArray(item?.tag) ? item.tag.map(String) : [],
      processCount: Array.isArray(item?.process) ? item.process.length : 0,
      firstSubFlow: Boolean(item?.firstSubFlow),
      noFlow: Boolean(item?.noFlow),
    }))
    .filter((item) => item.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export async function createCollection(input) {
  const body = normalizeCollectionInput(input, { create: true });
  // 与订阅相同：避免同名覆盖已有组合订阅。
  if ((await collectionNames()).has(body.name)) {
    throw new HttpError(409, `组合订阅「${body.name}」已存在`);
  }
  const data = await requestJson(
    '/api/collections',
    { method: 'POST', body },
    '组合订阅'
  );
  return data && typeof data === 'object' ? data : body;
}

export async function updateCollection(name, input) {
  const key = readName(name, '组合订阅名称');
  const body = normalizeCollectionInput(input);
  if (body.name && body.name !== key && (await collectionNames()).has(body.name)) {
    throw new HttpError(409, `组合订阅「${body.name}」已存在`);
  }
  const data = await requestJson(
    `/api/collection/${encodeURIComponent(key)}`,
    { method: 'PATCH', body },
    '组合订阅'
  );
  return data && typeof data === 'object' ? data : body;
}

export async function deleteCollection(name) {
  const key = readName(name, '组合订阅名称');
  await requestJson(
    `/api/collection/${encodeURIComponent(key)}`,
    { method: 'DELETE' },
    '组合订阅'
  );
}

/* ------------------------------------------------------------------ */
/* 聚合内部组合                                                        */
/*                                                                     */
/* 订阅聚合直接在界面里选择单条订阅。Sub-Store 只提供按组合订阅下载，   */
/* 因此每个聚合使用一个隐藏的内部组合，由聚合配置自动维护成员。         */
/* ------------------------------------------------------------------ */

const aggregateCollectionSync = new Map();
const aggregateCollectionInflight = new Map();

export function aggregateCollectionName(aggregateId) {
  const id = Number(aggregateId);
  return Number.isInteger(id) && id > 0 ? `__subdeck_agg_${id}` : '__subdeck_preview';
}

export async function ensureAggregateCollection(
  name,
  subscriptions,
  { displayName = '', force = false } = {}
) {
  const key = readName(name, '聚合内部集合名称');
  const names = [];
  for (const item of Array.isArray(subscriptions) ? subscriptions : []) {
    const value = String(item ?? '').trim();
    if (!value) continue;
    if (value.includes('/')) throw new HttpError(400, '代理订阅名称不能包含 /');
    if (value.length > 128) throw new HttpError(400, '代理订阅名称不能超过 128 个字符');
    if (!names.includes(value)) names.push(value);
  }
  if (!names.length) throw new HttpError(400, '请至少选择一个代理订阅');

  const signature = JSON.stringify(names);
  if (!force && aggregateCollectionSync.get(key) === signature) return key;

  const pending = aggregateCollectionInflight.get(key);
  if (pending) return pending;

  const task = (async () => {
    const collections = await listCollectionSummaries();
    const existing = collections.find((item) => item.name === key);
    if (!existing) {
      try {
        await createCollection({
          name: key,
          displayName: String(displayName || '').slice(0, 200),
          subscriptions: names,
        });
      } catch (err) {
        // 并发请求可能同时创建；已存在时改为更新成员。
        if (err.status !== 409) throw err;
        await updateCollection(key, { subscriptions: names });
      }
    } else {
      const current = Array.isArray(existing.subscriptions) ? existing.subscriptions : [];
      const same =
        current.length === names.length && current.every((value, index) => value === names[index]);
      if (!same) await updateCollection(key, { subscriptions: names });
    }
    aggregateCollectionSync.set(key, signature);
    return key;
  })().finally(() => {
    aggregateCollectionInflight.delete(key);
  });

  aggregateCollectionInflight.set(key, task);
  return task;
}

export async function deleteAggregateCollection(name) {
  const key = String(name || '').trim();
  if (!key) return;
  aggregateCollectionSync.delete(key);
  try {
    await deleteCollection(key);
  } catch (err) {
    if (err.status !== 404) throw err;
  }
}

/* ------------------------------------------------------------------ */
/* 聚合输出                                                            */
/* ------------------------------------------------------------------ */

/**
 * 读取组合订阅在指定 Sub-Store target 下的原始输出。
 * target 为空时使用 Sub-Store 的默认输出（通常是 Base64 通用订阅）。
 */
export async function fetchCollectionContent(name, target = '', options = {}) {
  const collection = String(name || '').trim();
  if (!collection) throw new HttpError(400, '组合订阅名称不能为空');

  const params = new URLSearchParams();
  if (target) params.set('target', String(target));
  if (options.includeUnsupportedProxy) params.set('includeUnsupportedProxy', 'true');
  if (options.prettyYaml) params.set('prettyYaml', 'true');
  if (options.noFlow) params.set('noFlow', 'true');
  const query = params.toString();

  return request(
    `/download/collection/${encodeURIComponent(collection)}${query ? `?${query}` : ''}`,
    { timeout: DOWNLOAD_TIMEOUT, headers: { Accept: '*/*' } }
  );
}

/**
 * 读取组合订阅的节点。使用 ClashMeta 输出可以拿到已经按 mihomo 规范
 * 清洗过的节点对象，避免把 Sub-Store 的内部字段写进最终配置。
 */
export async function fetchCollectionProxies(name) {
  const collection = String(name || '').trim();
  if (!collection) throw new HttpError(400, '组合订阅名称不能为空');

  const text = await fetchCollectionContent(collection, 'ClashMeta');

  const proxies = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('- ')) continue;
    try {
      const proxy = JSON.parse(trimmed.slice(2).trim());
      if (
        proxy &&
        typeof proxy === 'object' &&
        !Array.isArray(proxy) &&
        typeof proxy.name === 'string' &&
        proxy.name.trim()
      ) {
        proxies.push(proxy);
      }
    } catch {
      /* 忽略无法解析的行 */
    }
  }

  // 兼容 Sub-Store 后续把 ClashMeta 输出改成纯 JSON 数组的情况。
  if (!proxies.length) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        for (const proxy of parsed) {
          if (
            proxy &&
            typeof proxy === 'object' &&
            typeof proxy.name === 'string' &&
            proxy.name.trim()
          ) {
            proxies.push(proxy);
          }
        }
      }
    } catch {
      /* 保持为空，由调用方给出可读错误 */
    }
  }

  return proxies;
}

export async function getSubStoreOverview() {
  if (!isSubStoreConfigured()) {
    return {
      configured: false,
      reachable: false,
      collections: [],
      subscriptions: [],
      error: '',
    };
  }

  const [collectionsResult, subscriptionsResult] = await Promise.allSettled([
    listCollections(),
    listSubscriptions(),
  ]);

  const collections =
    collectionsResult.status === 'fulfilled' ? collectionsResult.value : [];
  const subscriptions =
    subscriptionsResult.status === 'fulfilled' ? subscriptionsResult.value : [];
  const error =
    collectionsResult.status === 'rejected'
      ? collectionsResult.reason?.message || '无法连接订阅引擎'
      : '';

  return {
    configured: true,
    reachable: collectionsResult.status === 'fulfilled',
    collections,
    subscriptions,
    error,
  };
}
