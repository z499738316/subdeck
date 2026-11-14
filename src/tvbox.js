import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { HttpError } from './errors.js';
import { buildSlug, ensureUnique } from './shared/slug.js';
import { applyTvboxTemplates } from './tvbox-templates.js';

export const TVBOX_SPEC_VERSION = 1;
export const TVBOX_MAX_SOURCES = 20;
export const TVBOX_MAX_BYTES = 10 * 1024 * 1024;
export const TVBOX_FETCH_TIMEOUT_MS = 25_000;
export const TVBOX_MAX_EXPANDED_SOURCES = 100;
const MULTI_REPO_CONCURRENCY = 6;
export const TVBOX_DEFAULT_OPTIONS = Object.freeze({
  cacheTtl: 300,
  dedupe: 'smart',
  tagNames: false,
});

const MAX_REDIRECTS = 4;
const BLOCKED_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
]);

/**
 * 解析并校验 TVBox 多仓聚合的 spec。
 * spec 只保存所选 TVBox 源与旧版远程地址，不保存生成后的 urls 内容。
 */
export function normalizeTvboxSpec(input = {}) {
  const errors = [];
  const warnings = [];
  let raw = input;

  if (typeof raw === 'string') {
    if (!raw.trim()) {
      return { errors: ['聚合配置不能为空'], warnings, value: null };
    }
    try {
      raw = JSON.parse(raw);
    } catch (err) {
      return {
        errors: [`聚合配置不是合法 JSON：${err.message}`],
        warnings,
        value: null,
      };
    }
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { errors: ['聚合配置必须是一个 JSON 对象'], warnings, value: null };
  }

  const rawSources = raw.sources === undefined ? [] : raw.sources;
  if (!Array.isArray(rawSources)) errors.push('sources 必须是数组');
  const sourceItems = Array.isArray(rawSources) ? rawSources : [];

  const sources = [];
  const seenUrls = new Set();
  for (const [index, item] of sourceItems.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`sources[${index}] 格式不正确`);
      continue;
    }

    const providedName = String(item.name ?? '').trim().slice(0, 80);
    let name = providedName || `源 ${index + 1}`;
    const enabled = item.enabled === undefined ? true : Boolean(item.enabled);
    const rawUrl = String(item.url ?? '').trim();
    const fail = (message) => {
      if (enabled) errors.push(message);
      else warnings.push(message);
    };

    if (!rawUrl) {
      fail(`源「${name}」缺少 URL`);
      continue;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      fail(`源「${name}」的 URL 不合法`);
      continue;
    }
    if (!providedName) name = parsedUrl.hostname || name;
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      fail(`源「${name}」只支持 http/https 地址`);
      continue;
    }
    if (parsedUrl.username || parsedUrl.password) {
      fail(`源「${name}」的 URL 不能包含账号密码`);
      continue;
    }

    const normalizedUrl = parsedUrl.href.replace(/#.*$/, '');
    if (seenUrls.has(normalizedUrl)) {
      warnings.push(`源「${name}」与前面的 URL 重复，已忽略`);
      continue;
    }
    seenUrls.add(normalizedUrl);

    let headers = {};
    if (item.headers !== undefined) {
      if (!item.headers || typeof item.headers !== 'object' || Array.isArray(item.headers)) {
        fail(`源「${name}」的 headers 必须是对象`);
      } else {
        for (const [headerName, headerValue] of Object.entries(item.headers)) {
          const key = String(headerName).trim();
          if (!key || BLOCKED_HEADERS.has(key.toLowerCase())) {
            warnings.push(`源「${name}」的请求头「${key || '(空)'}」已被忽略`);
            continue;
          }
          if (typeof headerValue === 'string') headers[key] = headerValue;
        }
      }
    }

    sources.push({ name, url: normalizedUrl, enabled, headers });
  }

  if (sources.length > TVBOX_MAX_SOURCES) {
    errors.push(`最多支持 ${TVBOX_MAX_SOURCES} 个远程源`);
  }

  const customResourceIds = [];
  const rawIds = raw.customResourceIds === undefined ? [] : raw.customResourceIds;
  if (!Array.isArray(rawIds)) errors.push('customResourceIds 必须是数组');
  for (const value of Array.isArray(rawIds) ? rawIds : []) {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) {
      warnings.push(`自定义资源 ID「${value}」不合法，已忽略`);
      continue;
    }
    if (!customResourceIds.includes(id)) customResourceIds.push(id);
  }

  let custom = null;
  if (raw.custom !== undefined && raw.custom !== null) {
    if (!raw.custom || typeof raw.custom !== 'object' || Array.isArray(raw.custom)) {
      errors.push('custom 必须是 JSON 对象');
    } else {
      const candidate = structuredClone(raw.custom);
      if (Array.isArray(candidate.urls) && candidate.urls.length) {
        errors.push('自定义配置不支持 urls 多仓，请把多仓索引保存为 TVBox 源');
      }
      for (const field of ['sites', 'lives', 'parses']) {
        if (candidate[field] !== undefined && !Array.isArray(candidate[field])) {
          errors.push(`custom.${field} 必须是数组`);
        }
      }
      if (
        !Array.isArray(candidate.sites) &&
        !Array.isArray(candidate.lives) &&
        !Array.isArray(candidate.parses)
      ) {
        warnings.push('custom 中没有 sites、lives 或 parses，已忽略');
      } else {
        custom = candidate;
      }
    }
  }

  const rawOptions =
    raw.options && typeof raw.options === 'object' && !Array.isArray(raw.options)
      ? raw.options
      : {};
  if (raw.options !== undefined && rawOptions !== raw.options) {
    warnings.push('options 必须是对象，已使用默认配置');
  }

  let cacheTtl = TVBOX_DEFAULT_OPTIONS.cacheTtl;
  if (rawOptions.cacheTtl !== undefined) {
    const parsedTtl = Number(rawOptions.cacheTtl);
    if (!Number.isFinite(parsedTtl) || parsedTtl < 30 || parsedTtl > 86_400) {
      warnings.push('cacheTtl 需在 30–86400 秒之间，已使用默认 300 秒');
    } else {
      cacheTtl = Math.round(parsedTtl);
    }
  }

  let dedupe = TVBOX_DEFAULT_OPTIONS.dedupe;
  if (rawOptions.dedupe !== undefined) {
    if (rawOptions.dedupe === 'keep' || rawOptions.dedupe === 'smart') {
      dedupe = rawOptions.dedupe;
    } else {
      warnings.push('dedupe 只能是 smart 或 keep，已使用 smart');
    }
  }

  const tagNames = Boolean(rawOptions.tagNames);
  const enabledSources = sources.filter((source) => source.enabled);
  if (!enabledSources.length && !customResourceIds.length && !custom) {
    errors.push('请至少勾选一个启用中的 TVBox 源');
  }

  const value = {
    version: TVBOX_SPEC_VERSION,
    sources,
    customResourceIds,
    options: { cacheTtl, dedupe, tagNames },
  };
  if (custom) value.custom = custom;

  return { errors, warnings, value };
}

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

function warningExamples(values, limit = 5) {
  const shown = values.slice(0, limit);
  return shown.length ? `，例如 ${shown.join('、')}${values.length > shown.length ? ' 等' : ''}` : '';
}

/**
 * 收集 TVBox 单仓配置的结构性警告。
 *
 * 只返回 warning：这些字段缺失通常仍能被客户端加载，但会导致站点被覆盖、
 * 播放失败或显示为空白；保存与导入共用同一套规则，避免两处提示不一致。
 */
export function collectTvboxWarnings(config, label = 'TVBox 配置', warnings = []) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return warnings;

  const sites = Array.isArray(config.sites) ? config.sites : [];
  if (Array.isArray(config.sites)) {
    const notObjects = [];
    const missingKey = [];
    const missingName = [];
    const missingApi = [];
    const invalidFields = [];
    const keyFirstIndex = new Map();
    const duplicateKeys = new Map();

    sites.forEach((site, index) => {
      const where = `sites[${index}]`;
      if (!site || typeof site !== 'object' || Array.isArray(site)) {
        notObjects.push(where);
        return;
      }
      const key = typeof site.key === 'string' ? site.key.trim() : '';
      if (!key) missingKey.push(where);
      else if (keyFirstIndex.has(key)) {
        const first = keyFirstIndex.get(key);
        if (!duplicateKeys.has(key)) duplicateKeys.set(key, [first, index]);
        else duplicateKeys.get(key).push(index);
      } else {
        keyFirstIndex.set(key, index);
      }

      if (!site.name) missingName.push(where);
      if (!site.api) missingApi.push(where);
      if (site.api !== undefined && typeof site.api !== 'string') {
        invalidFields.push(`${where}.api`);
      }
      if (site.type !== undefined && typeof site.type !== 'number') {
        invalidFields.push(`${where}.type`);
      }
      if (
        site.ext !== undefined &&
        typeof site.ext !== 'string' &&
        (typeof site.ext !== 'object' || site.ext === null || Array.isArray(site.ext))
      ) {
        invalidFields.push(`${where}.ext`);
      }
      if (site.jar !== undefined && typeof site.jar !== 'string') {
        invalidFields.push(`${where}.jar`);
      }
      for (const flag of ['searchable', 'quickSearch', 'filterable', 'changeable']) {
        if (site[flag] !== undefined && typeof site[flag] !== 'boolean' && typeof site[flag] !== 'number') {
          invalidFields.push(`${where}.${flag}`);
        }
      }
    });

    if (notObjects.length) {
      warnings.push(`有 ${notObjects.length} 个站点不是对象${warningExamples(notObjects)}`);
    }
    if (missingKey.length) {
      warnings.push(`有 ${missingKey.length} 个站点缺少 key${warningExamples(missingKey)}`);
    }
    if (missingName.length) {
      warnings.push(`有 ${missingName.length} 个站点缺少 name${warningExamples(missingName)}`);
    }
    if (missingApi.length) {
      warnings.push(`有 ${missingApi.length} 个站点缺少 api${warningExamples(missingApi)}`);
    }
    if (duplicateKeys.size) {
      const sample = [...duplicateKeys.entries()].slice(0, 3).map(([key, indexes]) =>
        `「${key}」${indexes.map((index) => `sites[${index}]`).join(' / ')}`
      );
      warnings.push(
        `有 ${duplicateKeys.size} 个站点 key 重复${sample.length ? `（${sample.join('；')}）` : ''}；TVBox 会以后出现的站点覆盖前者`
      );
    }
    if (invalidFields.length) {
      warnings.push(
        `有 ${invalidFields.length} 处站点字段类型不符合预期${warningExamples(invalidFields)}`
      );
    }
  }

  const lives = Array.isArray(config.lives) ? config.lives : [];
  if (Array.isArray(config.lives)) {
    const notObjects = [];
    const missingName = [];
    const missingUrl = [];
    const invalidFields = [];

    lives.forEach((live, index) => {
      const where = `lives[${index}]`;
      if (!live || typeof live !== 'object' || Array.isArray(live)) {
        notObjects.push(where);
        return;
      }
      if (!live.name) missingName.push(where);
      const hasUrl = Boolean(live.url);
      const hasUrls = Array.isArray(live.urls) && live.urls.length > 0;
      if (!hasUrl && !hasUrls) missingUrl.push(where);
      if (live.url !== undefined && typeof live.url !== 'string') {
        invalidFields.push(`${where}.url`);
      }
      if (live.urls !== undefined) {
        if (!Array.isArray(live.urls)) invalidFields.push(`${where}.urls`);
        else {
          live.urls.forEach((item, urlIndex) => {
            if (typeof item === 'string') return;
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              invalidFields.push(`${where}.urls[${urlIndex}]`);
            } else if (item.url !== undefined && typeof item.url !== 'string') {
              invalidFields.push(`${where}.urls[${urlIndex}].url`);
            }
          });
        }
      }
      if (live.channels !== undefined && !Array.isArray(live.channels)) {
        invalidFields.push(`${where}.channels`);
      }
    });

    if (notObjects.length) {
      warnings.push(`有 ${notObjects.length} 个直播源不是对象${warningExamples(notObjects)}`);
    }
    if (missingName.length) {
      warnings.push(`有 ${missingName.length} 个直播源缺少 name${warningExamples(missingName)}`);
    }
    if (missingUrl.length) {
      warnings.push(`有 ${missingUrl.length} 个直播源缺少 url / urls${warningExamples(missingUrl)}`);
    }
    if (invalidFields.length) {
      warnings.push(
        `有 ${invalidFields.length} 处直播源字段类型不符合预期${warningExamples(invalidFields)}`
      );
    }
  }

  const parses = Array.isArray(config.parses) ? config.parses : [];
  if (Array.isArray(config.parses)) {
    const notObjects = [];
    const missingFields = [];
    const invalidFields = [];
    parses.forEach((parse, index) => {
      const where = `parses[${index}]`;
      if (!parse || typeof parse !== 'object' || Array.isArray(parse)) {
        notObjects.push(where);
        return;
      }
      for (const field of ['name', 'url']) {
        if (!parse[field]) missingFields.push(`${where}.${field}`);
      }
      if (
        parse.type !== undefined &&
        typeof parse.type !== 'number' &&
        typeof parse.type !== 'string'
      ) {
        invalidFields.push(`${where}.type`);
      }
    });
    if (notObjects.length) {
      warnings.push(`有 ${notObjects.length} 个解析器不是对象${warningExamples(notObjects)}`);
    }
    if (missingFields.length) {
      warnings.push(`有 ${missingFields.length} 个解析器缺少 name / url${warningExamples(missingFields)}`);
    }
    if (invalidFields.length) {
      warnings.push(
        `有 ${invalidFields.length} 处解析器字段类型不符合预期${warningExamples(invalidFields)}`
      );
    }
  }

  if (Array.isArray(config.sites) && Array.isArray(config.lives) && !sites.length && !lives.length) {
    warnings.push(`${label} 的 sites 与 lives 都为空，客户端加载后不会显示任何内容`);
  }

  for (const field of ['spider', 'jar', 'logo', 'wallpaper']) {
    if (config[field] !== undefined && typeof config[field] !== 'string') {
      warnings.push(`${label} 的 ${field} 应为字符串`);
    }
  }

  return warnings;
}

function sourceErrorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

function childSourceName(rawName, urlValue, index) {
  const provided = String(rawName ?? '').trim().slice(0, 80);
  if (provided) return provided;
  try {
    const parsed = new URL(urlValue);
    const last = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
    const base = last
      .replace(/\.(json|txt|ya?ml)$/i, '')
      .replace(/[._-]+/g, ' ')
      .trim();
    if (base) return base.slice(0, 80);
    if (parsed.hostname) return parsed.hostname.slice(0, 80);
  } catch {
    /* 使用下面的兜底名称 */
  }
  return `子源 ${index + 1}`;
}

/**
 * 多仓（urls）的子项在不同站点上有两种常见写法：字符串或 { name, url }。
 * name 是 TVBox 单资源的名称，url 是 TVBox 单资源地址；子地址支持相对路径，
 * 按多仓 JSON 的最终响应地址解析。
 */
function normalizeMultiRepoChildren(rawUrls, baseUrl, parentName, parentHeaders, warnings) {
  const children = [];
  const seen = new Set();
  let base;
  try {
    base = baseUrl ? new URL(baseUrl) : null;
  } catch {
    base = null;
  }

  for (const [index, item] of rawUrls.entries()) {
    let rawUrl;
    let rawName = '';
    if (typeof item === 'string') {
      rawUrl = item;
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      rawUrl = item.url;
      rawName = item.name ?? item.title ?? '';
    } else {
      warnings.push(`多仓「${parentName}」第 ${index + 1} 项格式无效，已跳过`);
      continue;
    }

    if (!rawUrl) {
      warnings.push(`多仓「${parentName}」第 ${index + 1} 项缺少 URL，已跳过`);
      continue;
    }

    let parsed;
    try {
      parsed = new URL(String(rawUrl).trim(), base || undefined);
    } catch {
      warnings.push(`多仓「${parentName}」第 ${index + 1} 项 URL 不合法，已跳过`);
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      warnings.push(`多仓「${parentName}」第 ${index + 1} 项只支持 http/https，已跳过`);
      continue;
    }
    if (parsed.username || parsed.password) {
      warnings.push(`多仓「${parentName}」第 ${index + 1} 项 URL 不能包含账号密码，已跳过`);
      continue;
    }
    parsed.hash = '';
    const url = parsed.href;
    if (seen.has(url)) {
      warnings.push(`多仓「${parentName}」第 ${index + 1} 项与前面的子源地址重复，已跳过`);
      continue;
    }
    seen.add(url);

    // 同源单资源继承父级请求头；跨源时不继承，避免把鉴权信息发给其他站点。
    const headers = base && parsed.origin === base.origin ? { ...parentHeaders } : {};
    children.push({
      name: childSourceName(rawName, url, index),
      url,
      headers,
    });
  }
  return children;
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

/**
 * 拉取并合并所有源。
 * resolveResource 用于读取 Sub-Deck 内已有的 tvbox_json 自定义资源。
 */
export async function buildTvboxConfig(spec, { resolveResource } = {}) {
  const normalized = normalizeTvboxSpec(spec);
  if (normalized.errors.length) {
    throw new HttpError(400, normalized.errors[0], {
      errors: normalized.errors,
      warnings: normalized.warnings,
    });
  }

  const value = normalized.value;
  const warnings = [...normalized.warnings];
  const sourceErrors = [];
  // 子源部分失败仍可发布最新结果；只有整个配置源没有任何可用线路时才计入关键错误，
  // 用于决定是否回退旧缓存，避免多仓中少量死链导致缓存永远无法刷新。
  const criticalErrors = [];
  const configs = [];
  const seenRemoteUrls = new Set();
  const budget = { remaining: TVBOX_MAX_EXPANDED_SOURCES };

  const pushCriticalError = (error) => {
    sourceErrors.push(error);
    criticalErrors.push(error);
  };

  const addBranchResult = (branch) => {
    configs.push(...branch.configs);
    if (branch.configs.length) {
      sourceErrors.push(...branch.errors);
      return;
    }
    for (const error of branch.errors) pushCriticalError(error);
  };

  const claimRemoteUrl = (urlValue, label) => {
    let key;
    try {
      const parsed = new URL(urlValue);
      parsed.hash = '';
      key = parsed.href;
    } catch {
      return true;
    }
    if (seenRemoteUrls.has(key)) {
      warnings.push(`${label}地址重复，已跳过`);
      return false;
    }
    seenRemoteUrls.add(key);
    return true;
  };

  /** 将一个配置作为 TVBox 单资源加入合并结果。 */
  const loadSingleConfig = (loaded) => {
    if (isTvboxMultiRepo(loaded.config)) {
      const label = loaded.multiRepo ? `多仓单资源「${loaded.name}」` : `源「${loaded.name}」`;
      throw new HttpError(
        502,
        `${label}返回了 urls 多仓；多仓 urls 中的 url 必须是 TVBox 单资源地址`
      );
    }

    validateTvboxConfig(loaded.config, `源「${loaded.name}」`);
    if (loaded.baseUrl) resolveRelativeTvboxUrls(loaded.config, loaded.baseUrl);
    if (loaded.kind === 'remote') {
      if (budget.remaining <= 0) {
        throw new HttpError(502, `多仓展开后的 TVBox 单资源超过 ${TVBOX_MAX_EXPANDED_SOURCES} 个`);
      }
      budget.remaining -= 1;
    }
    return {
      configs: [
        {
          name: loaded.name,
          kind: loaded.kind,
          url: loaded.url,
          resourceId: loaded.resourceId,
          slug: loaded.slug,
          decodedKind: loaded.decodedKind || '',
          bytes: loaded.bytes,
          config: loaded.config,
          multiRepo: Boolean(loaded.multiRepo),
          parentName: loaded.parentName || '',
        },
      ],
      errors: [],
    };
  };

  /**
   * 返回一个分支内的配置和错误。多仓索引本身不进入输出，只展开一层：
   * urls[].url 是 TVBox 单资源地址，urls[].name 是该单资源的名称。
   * 单个子源失败不会中断其他子源，最终由 buildTvboxConfig 决定是否部分成功。
   */
  const loadConfigTree = async (loaded) => {
    if (!isTvboxMultiRepo(loaded.config)) return loadSingleConfig(loaded);

    const children = normalizeMultiRepoChildren(
      loaded.config.urls,
      loaded.baseUrl,
      loaded.name,
      loaded.headers || {},
      warnings
    );
    if (!children.length) {
      throw new HttpError(502, `多仓「${loaded.name}」中没有可用的 TVBox 单资源`);
    }

    const branches = await mapWithConcurrency(
      children,
      MULTI_REPO_CONCURRENCY,
      async (child) => {
        if (!claimRemoteUrl(child.url, `TVBox 单资源「${child.name}」`)) {
          return { configs: [], errors: [] };
        }
        try {
          const payload = await fetchRemoteText(child.url, { headers: child.headers });
          const decoded = decodeTvboxPayload(payload.text);
          const childConfig = parseTvboxJson(decoded.text, `TVBox 单资源「${child.name}」`);
          return loadSingleConfig({
            name: child.name,
            kind: 'remote',
            url: child.url,
            headers: child.headers,
            config: childConfig,
            baseUrl: payload.finalUrl || child.url,
            bytes: payload.bytes,
            decodedKind: decoded.kind,
            multiRepo: true,
            parentName: loaded.name,
          });
        } catch (err) {
          return {
            configs: [],
            errors: [{ name: child.name, message: sourceErrorMessage(err) }],
          };
        }
      }
    );

    const childConfigs = [];
    const childErrors = [];
    for (const branch of branches) {
      if (!branch) continue;
      childConfigs.push(...branch.configs);
      childErrors.push(...branch.errors);
    }
    return { configs: childConfigs, errors: childErrors };
  };

  for (const id of value.customResourceIds) {
    if (typeof resolveResource !== 'function') {
      pushCriticalError({ name: `自定义资源 #${id}`, message: '当前环境无法读取本地资源' });
      continue;
    }
    let resource;
    try {
      resource = resolveResource(id);
    } catch (err) {
      pushCriticalError({
        name: `自定义资源 #${id}`,
        message: sourceErrorMessage(err),
      });
      continue;
    }
    if (!resource) {
      pushCriticalError({ name: `自定义资源 #${id}`, message: '资源不存在' });
      continue;
    }
    if (resource.kind !== 'tvbox_json') {
      pushCriticalError({ name: resource.name, message: '引用的资源不是 TVBox 源' });
      continue;
    }
    if (!resource.enabled) {
      pushCriticalError({ name: resource.name, message: '引用的资源已停用' });
      continue;
    }
    try {
      const config = parseTvboxJson(resource.content, `自定义资源「${resource.name}」`);
      // W2-D4：单配置聚合同样应用资源级 EPG / 台标模板；多仓不修改子内容。
      if (!isTvboxMultiRepo(config)) {
        applyTvboxTemplates(config, resource.tvbox || {});
      }
      const branch = await loadConfigTree({
        name: resource.name,
        kind: 'resource',
        resourceId: resource.id,
        slug: resource.slug,
        bytes: Buffer.byteLength(resource.content || '', 'utf8'),
        config,
        // 本机资源可能由第三方链接导入，保留来源地址用于解析多仓中的相对子地址。
        baseUrl: resource.sourceUrl || '',
        multiRepo: false,
        parentName: '',
      });
      addBranchResult(branch);
    } catch (err) {
      pushCriticalError({
        name: resource.name,
        message: sourceErrorMessage(err),
      });
    }
  }

  if (value.custom) {
    try {
      validateTvboxConfig(value.custom, '自定义配置 custom');
      configs.push({
        name: '自定义配置',
        kind: 'inline',
        bytes: Buffer.byteLength(JSON.stringify(value.custom), 'utf8'),
        config: structuredClone(value.custom),
        multiRepo: false,
        parentName: '',
      });
    } catch (err) {
      pushCriticalError({
        name: '自定义配置',
        message: sourceErrorMessage(err),
      });
    }
  }

  const enabledSources = value.sources.filter((source) => source.enabled);
  if (enabledSources.length) {
    const results = await Promise.allSettled(
      enabledSources.map(async (source) => {
        if (!claimRemoteUrl(source.url, `源「${source.name}」`)) {
          return { configs: [], errors: [] };
        }
        try {
          const payload = await fetchRemoteText(source.url, { headers: source.headers });
          const decoded = decodeTvboxPayload(payload.text);
          const config = parseTvboxJson(decoded.text, `源「${source.name}」`);
          return await loadConfigTree({
            name: source.name,
            kind: 'remote',
            url: source.url,
            headers: source.headers,
            config,
            baseUrl: payload.finalUrl || source.url,
            bytes: payload.bytes,
            decodedKind: decoded.kind,
            multiRepo: false,
            parentName: '',
          });
        } catch (err) {
          throw new HttpError(
            502,
            `源「${source.name}」加载失败：${sourceErrorMessage(err)}`
          );
        }
      })
    );
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        addBranchResult(result.value);
      } else {
        const source = enabledSources[index];
        pushCriticalError({
          name: source.name,
          message: sourceErrorMessage(result.reason),
        });
      }
    }
  }

  for (const error of sourceErrors) {
    warnings.push(`${error.name}：${error.message}`);
  }

  if (!configs.length) {
    const message = sourceErrors.length ? '所有 TVBox 源都加载失败' : '没有启用的 TVBox 源';
    throw new HttpError(502, message, {
      errors: [message],
      warnings,
      sourceErrors,
    });
  }

  const usedSlugs = new Set();
  const prepared = configs.map((source, index) => {
    const slug = uniqueSourceSlug(source.slug || source.name, index, usedSlugs);
    return prepareSource({ ...source, slug }, index, warnings);
  });

  const siteResult = mergeSites(prepared, value.options, warnings);
  const topResult = mergeTopLevel(prepared, siteResult.sites, value.options, warnings);
  const outputConfig = topResult.config;
  const uniqueWarnings = [...new Set(warnings)];

  const stats = {
    configuredSources: value.sources.length,
    sources: prepared.length,
    remoteSources: prepared.filter((source) => source.kind === 'remote').length,
    multiRepoChildren: prepared.filter((source) => source.multiRepo).length,
    customResources: prepared.filter((source) => source.kind === 'resource').length,
    inlineCustom: prepared.filter((source) => source.kind === 'inline').length,
    sitesInput: siteResult.stats.input,
    sites: Array.isArray(outputConfig.sites) ? outputConfig.sites.length : 0,
    duplicatesMerged: siteResult.stats.duplicatesMerged,
    duplicatesKept: siteResult.stats.duplicatesKept,
    keyCollisionsRenamed: siteResult.stats.keyCollisionsRenamed,
    jarInjected: prepared.reduce((sum, source) => sum + source.stats.jarInjected, 0),
    jarFilledFromDuplicate:
      siteResult.stats.jarFilledFromDuplicate + siteResult.stats.jarPreferredFromDuplicate,
    jarPreferredFromDuplicate: siteResult.stats.jarPreferredFromDuplicate,
    jarConflicts: siteResult.stats.jarConflicts,
    sitesWithoutJar: siteResult.stats.sitesWithoutJar,
    lives: topResult.stats.lives,
    parses: topResult.stats.parses,
    rules: topResult.stats.rules,
    doh: topResult.stats.doh,
    ads: topResult.stats.ads,
    proxy: topResult.stats.proxy,
    bytes: Buffer.byteLength(JSON.stringify(outputConfig), 'utf8'),
    warnings: uniqueWarnings.length,
    sourceErrors: sourceErrors.length,
    criticalErrors: criticalErrors.length,
    renamed: siteResult.stats.renamed,
    conflicts: topResult.conflicts,
  };

  const sources = prepared.map((source) => ({
    name: source.name,
    kind: source.kind,
    origin: source.url ? sourceOrigin(source.url) : '',
    resourceId: source.resourceId,
    decodedKind: source.decodedKind || '',
    bytes: source.bytes,
    sites: source.stats.validSites,
    lives: Array.isArray(source.config.lives) ? source.config.lives.length : 0,
    parses: Array.isArray(source.config.parses) ? source.config.parses.length : 0,
    jarInjected: source.stats.jarInjected,
    multiRepo: Boolean(source.multiRepo),
    parentName: source.parentName || '',
  }));

  return {
    config: outputConfig,
    stats,
    warnings: uniqueWarnings,
    sourceErrors,
    criticalErrors,
    sources,
  };
}

/* ------------------------------------------------------------------ */
/* 合并实现                                                            */
/* ------------------------------------------------------------------ */

function prepareSource(source, index, warnings) {
  const config = source.config;
  const rawSites = Array.isArray(config.sites) ? config.sites : [];
  const sites = [];
  let skipped = 0;
  let missingKey = 0;
  let missingApi = 0;
  let jarInjected = 0;
  let missingJar = 0;

  for (const raw of rawSites) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      skipped += 1;
      continue;
    }
    const site = structuredClone(raw);
    if (!site.key || typeof site.key !== 'string') {
      missingKey += 1;
      continue;
    }
    if (!site.api) {
      missingApi += 1;
      continue;
    }
    if (!site.name) site.name = site.key;

    const hadJar = Boolean(site.jar);
    if (!hadJar && needsJar(site)) {
      if (config.spider) {
        site.jar = config.spider;
        jarInjected += 1;
      } else {
        missingJar += 1;
      }
    }

    sites.push({
      site,
      sourceName: source.name,
      sourceKind: source.kind,
      sourceIndex: index,
      sourceSlug: source.slug,
      jarInjected: !hadJar && Boolean(site.jar),
      hadJar,
    });
  }

  if (skipped) warnings.push(`${source.name}：${skipped} 条线路格式无效，已跳过`);
  if (missingKey) warnings.push(`${source.name}：${missingKey} 条线路缺少 key，已跳过`);
  if (missingApi) warnings.push(`${source.name}：${missingApi} 条线路缺少 api，已跳过`);
  if (missingJar) {
    warnings.push(`${source.name}：${missingJar} 条线路需要 jar，但源中没有可用的 spider`);
  }

  return {
    ...source,
    sites,
    stats: {
      rawSites: rawSites.length,
      validSites: sites.length,
      skipped,
      jarInjected,
    },
  };
}

function mergeSites(preparedSources, options, warnings) {
  const allOriginalKeys = new Set();
  for (const source of preparedSources) {
    for (const item of source.sites) allOriginalKeys.add(item.site.key);
  }

  const byIdentity = new Map();
  const usedKeys = new Set();
  const records = [];
  const stats = {
    input: 0,
    duplicatesMerged: 0,
    duplicatesKept: 0,
    keyCollisionsRenamed: 0,
    jarFilledFromDuplicate: 0,
    jarPreferredFromDuplicate: 0,
    jarConflicts: 0,
    renamed: [],
  };

  for (const source of preparedSources) {
    for (const item of source.sites) {
      stats.input += 1;
      const site = item.site;
      const identity = siteIdentity(site);
      const existing = byIdentity.get(identity);

      if (existing && options.dedupe === 'smart') {
        mergeDuplicateSite(existing, item, stats);
        continue;
      }

      if (usedKeys.has(site.key)) {
        const originalKey = site.key;
        const newKey = makeUniqueKey(originalKey, source.slug, allOriginalKeys, usedKeys);
        site.key = newKey;
        stats.keyCollisionsRenamed += 1;
        if (stats.renamed.length < 100) {
          stats.renamed.push({ from: originalKey, to: newKey, source: source.name });
        }
      }

      if (existing && options.dedupe === 'keep') stats.duplicatesKept += 1;

      usedKeys.add(site.key);
      const record = { ...item, site };
      if (!byIdentity.has(identity)) byIdentity.set(identity, record);
      records.push(record);
    }
  }

  if (options.tagNames) {
    for (const record of records) {
      const suffix = ` · ${record.sourceName}`;
      if (record.site.name && !record.site.name.endsWith(suffix)) {
        record.site.name = `${record.site.name}${suffix}`;
      }
    }
  }

  const sitesWithoutJar = records.filter(
    (record) => needsJar(record.site) && !record.site.jar
  ).length;
  if (sitesWithoutJar) {
    warnings.push(`合并后有 ${sitesWithoutJar} 条需要 jar 的线路没有 jar`);
  }

  return {
    sites: records.map((record) => record.site),
    stats: { ...stats, sitesWithoutJar },
  };
}

function mergeDuplicateSite(existing, incoming, stats) {
  stats.duplicatesMerged += 1;
  const target = existing.site;
  const source = incoming.site;

  if (!target.jar && source.jar) {
    target.jar = source.jar;
    existing.jarInjected = incoming.jarInjected;
    stats.jarFilledFromDuplicate += 1;
  } else if (target.jar && source.jar && target.jar !== source.jar) {
    if (existing.jarInjected && !incoming.jarInjected) {
      // 站点自带的 jar 比从全局 spider 注入的更精确，优先保留。
      target.jar = source.jar;
      existing.jarInjected = false;
      stats.jarPreferredFromDuplicate += 1;
    } else if (!existing.jarInjected && !incoming.jarInjected) {
      stats.jarConflicts += 1;
    }
  }

  fillMissing(target, source);
}

function mergeTopLevel(preparedSources, mergedSites, options, warnings) {
  const primary = preparedSources[0].config;
  const output = structuredClone(primary);
  output.sites = mergedSites;

  const collect = (field, keyOf) => {
    const values = [];
    const seen = new Map();
    let conflicts = 0;
    let invalid = 0;
    for (const source of preparedSources) {
      const list = source.config[field];
      if (list === undefined) continue;
      if (!Array.isArray(list)) {
        invalid += 1;
        continue;
      }
      for (const item of list) {
        const key = keyOf(item);
        if (seen.has(key)) {
          if (stableStringify(seen.get(key)) !== stableStringify(item)) conflicts += 1;
          continue;
        }
        seen.set(key, item);
        values.push(structuredClone(item));
      }
    }
    if (invalid) warnings.push(`${field} 中有 ${invalid} 个源使用了非数组值，已跳过`);
    if (conflicts) {
      warnings.push(`${field} 中有 ${conflicts} 条同名或同 URL 但内容不同的条目，已保留第一个`);
    }
    return { values, conflicts };
  };

  const fields = {
    lives: collect('lives', (item) => stableStringify(item)),
    parses: collect('parses', urlOrValue),
    rules: collect('rules', (item) =>
      item && typeof item === 'object' && item.name ? `name:${item.name}` : `value:${stableStringify(item)}`
    ),
    doh: collect('doh', urlOrValue),
    ads: collect('ads', (item) => stableStringify(item)),
    proxy: collect('proxy', (item) => stableStringify(item)),
    flags: collect('flags', (item) => stableStringify(item)),
  };

  const fieldCounts = {};
  const conflicts = {};
  for (const [field, result] of Object.entries(fields)) {
    fieldCounts[field] = result.values.length;
    if (result.conflicts) conflicts[field] = result.conflicts;
    if (result.values.length || primary[field] !== undefined) {
      output[field] = result.values;
    }
  }

  const skipFields = new Set([
    'sites',
    'lives',
    'parses',
    'rules',
    'doh',
    'ads',
    'proxy',
    'flags',
    'urls',
  ]);
  for (const source of preparedSources.slice(1)) {
    for (const [key, value] of Object.entries(source.config)) {
      if (skipFields.has(key)) continue;
      if (output[key] === undefined || output[key] === null || output[key] === '') {
        output[key] = structuredClone(value);
      }
    }
  }

  if (!output.spider) {
    for (const source of preparedSources) {
      if (source.config.spider) {
        output.spider = source.config.spider;
        break;
      }
    }
  }

  return { config: output, stats: fieldCounts, conflicts };
}

function fillMissing(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const current = target[key];
    if (current === undefined || current === null || current === '') {
      target[key] = structuredClone(value);
    }
  }
}

function siteIdentity(site) {
  return stableStringify({
    key: site.key,
    api: site.api,
    type: site.type ?? null,
    ext: site.ext ?? null,
  });
}

function needsJar(site) {
  if (Number(site.type) === 3) return true;
  if (typeof site.api === 'string' && /^csp_/i.test(site.api.trim())) return true;
  if (typeof site.ext === 'string' && site.ext.includes('jar')) return true;
  return false;
}

function makeUniqueKey(original, sourceSlug, allOriginalKeys, usedKeys) {
  const base = String(original || 'site');
  const taken = (key) => allOriginalKeys.has(key) || usedKeys.has(key);
  let candidate = `${base}__${sourceSlug}`;
  let n = 2;
  while (taken(candidate)) {
    candidate = `${base}__${sourceSlug}_${n}`;
    n += 1;
  }
  return candidate;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function urlOrValue(item) {
  if (item && typeof item === 'object' && item.url) return `url:${item.url}`;
  return `value:${stableStringify(item)}`;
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

const TVBOX_URL_FIELDS = new Set([
  'spider',
  'jar',
  'logo',
  'wallpaper',
  'url',
  'urls',
  'playUrl',
  'detailUrl',
  'searchUrl',
  'homeUrl',
  'categoryUrl',
  'siteUrl',
  'liveUrl',
  'epg',
  'icon',
  'img',
  'image',
  'pic',
  'picture',
  'poster',
  'background',
  'bg',
]);
const TVBOX_PATH_FIELDS = new Set(['api', 'ext', 'json', 'js', 'py', 'm3u8', 'txt', 'wasm']);
const TVBOX_RELATIVE_EXTENSION_RE =
  /\.(?:js|mjs|py|json|jar|txt|m3u8?|wasm|zip|css|html?|xml|png|jpe?g|gif|webp|svg|ico|bmp)(?:[?#].*)?$/i;

function isRelativePathValue(value) {
  // ext 字段常被用来存 base64/hex 等内联数据，不能因为包含“/”就当成路径。
  if (value !== value.trim() || value.length > 2048) return false;
  return (
    value.startsWith('./') ||
    value.startsWith('../') ||
    value.startsWith('/') ||
    TVBOX_RELATIVE_EXTENSION_RE.test(value)
  );
}

/**
 * TVBox 配置文件被 Sub-Deck 重新托管后，客户端会把相对路径按 Sub-Deck 的地址
 * 解析；原站的 py/js/json/jar/logo 等文件并不存在。导入时和公开输出时都要把
 * 这些字段还原为来源站点的绝对地址，否则配置能在客户端加载，但站点解析失败。
 */
export function resolveRelativeTvboxUrls(config, baseUrl) {
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    return 0;
  }

  let resolved = 0;
  const resolve = (value, { requirePath = false } = {}) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (!trimmed || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return value;
    if (requirePath && !isRelativePathValue(trimmed)) return value;
    try {
      const absolute = new URL(trimmed, base).href;
      if (absolute !== value) resolved += 1;
      return absolute;
    } catch {
      return value;
    }
  };

  const visit = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== 'object') return;

    for (const [key, raw] of Object.entries(value)) {
      if (typeof raw === 'string') {
        if (TVBOX_URL_FIELDS.has(key)) {
          value[key] = resolve(raw);
        } else if (TVBOX_PATH_FIELDS.has(key)) {
          value[key] = resolve(raw, { requirePath: true });
        }
        continue;
      }
      if (Array.isArray(raw) && TVBOX_URL_FIELDS.has(key)) {
        value[key] = raw.map((item) =>
          typeof item === 'string' ? resolve(item) : item
        );
        for (const item of value[key]) visit(item);
        continue;
      }
      visit(raw);
    }
  };

  visit(config);
  return resolved;
}

/**
 * 拉取远程文本。TVBox 聚合和资源导入共用：限制大小、超时、重定向次数，
 * 并在每一次跳转时重新做 SSRF 校验；跨源重定向会丢弃自定义请求头。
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

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (response.body) await response.body.cancel().catch(() => {});
      const location = response.headers.get('location');
      if (!location) throw new HttpError(502, '源返回了无效重定向');
      if (attempt >= MAX_REDIRECTS) throw new HttpError(502, '源重定向次数过多');
      const next = await assertSafeUrl(new URL(location, current).href);
      // 自定义请求头可能含鉴权信息；跨源重定向时全部丢弃，避免泄露给第三方。
      if (next.origin !== current.origin) requestHeaders = {};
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

export function isBlockedHostname(value) {
  const host = String(value || '').replace(/^\[|\]$/g, '').toLowerCase();
  return (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan')
  );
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

export function isPrivateIp(address) {
  const value = String(address || '').trim().toLowerCase();
  if (!value) return true;

  if (net.isIPv4(value)) {
    const [a, b, c] = value.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true;
    return false;
  }

  if (net.isIPv6(value)) {
    if (value === '::' || value === '::1') return true;
    if (value.startsWith('::ffff:')) {
      const mapped = value.slice('::ffff:'.length);
      const dotted = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (dotted) {
        const hi = Number.parseInt(dotted[1], 16);
        const lo = Number.parseInt(dotted[2], 16);
        return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
      }
      return isPrivateIp(mapped);
    }
    if (value.startsWith('fc') || value.startsWith('fd')) return true;
    if (
      value.startsWith('fe8') ||
      value.startsWith('fe9') ||
      value.startsWith('fea') ||
      value.startsWith('feb')
    ) {
      return true;
    }
    if (value.startsWith('ff')) return true;
    if (value.startsWith('2001:db8')) return true;
    return false;
  }

  return true;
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
