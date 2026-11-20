/*
 * TVBox 多仓聚合 spec 的解析与校验（S4-11 自 src/tvbox.js 原样移出）。
 * 校验面：协议白名单（http/https）、URL 凭据拒绝、TVBOX_MAX_SOURCES 源数上限、
 * BLOCKED_HEADERS 出站请求头黑名单、cacheTtl 30–86400、name 截 80——
 * 拉取侧的 SSRF 校验（src/tvbox.js 安全链）是第二道防线，本域不得收窄纵深。
 */
export const TVBOX_SPEC_VERSION = 1;
export const TVBOX_MAX_SOURCES = 20;
export const TVBOX_DEFAULT_OPTIONS = Object.freeze({
  cacheTtl: 300,
  dedupe: 'smart',
  tagNames: false,
});

const BLOCKED_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
]);

/* 源级请求头归一化：屏蔽键与空键忽略并告警，非字符串值静默忽略。 */
function normalizeSourceHeaders(item, name, fail, warnings) {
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
  return headers;
}

function normalizeSpecSource(item, index, seenUrls, errors, warnings) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    errors.push(`sources[${index}] 格式不正确`);
    return;
  }

  const providedName = String(item.name ?? '')
    .trim()
    .slice(0, 80);
  let name = providedName || `源 ${index + 1}`;
  const enabled = item.enabled === undefined ? true : Boolean(item.enabled);
  const rawUrl = String(item.url ?? '').trim();
  const fail = (message) => {
    if (enabled) errors.push(message);
    else warnings.push(message);
  };

  if (!rawUrl) {
    fail(`源「${name}」缺少 URL`);
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    fail(`源「${name}」的 URL 不合法`);
    return;
  }
  if (!providedName) name = parsedUrl.hostname || name;
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    fail(`源「${name}」只支持 http/https 地址`);
    return;
  }
  if (parsedUrl.username || parsedUrl.password) {
    fail(`源「${name}」的 URL 不能包含账号密码`);
    return;
  }

  const normalizedUrl = parsedUrl.href.replace(/#.*$/, '');
  if (seenUrls.has(normalizedUrl)) {
    warnings.push(`源「${name}」与前面的 URL 重复，已忽略`);
    return;
  }
  seenUrls.add(normalizedUrl);

  const headers = normalizeSourceHeaders(item, name, fail, warnings);

  return { name, url: normalizedUrl, enabled, headers };
}

function normalizeSpecSources(sourceItems, errors, warnings) {
  const sources = [];
  const seenUrls = new Set();
  for (const [index, item] of sourceItems.entries()) {
    const source = normalizeSpecSource(item, index, seenUrls, errors, warnings);
    if (source) sources.push(source);
  }
  return sources;
}

function normalizeSpecCustomIds(raw, errors, warnings) {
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
  return customResourceIds;
}

function normalizeSpecCustom(raw, errors, warnings) {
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
  return custom;
}

function normalizeSpecOptions(raw, warnings) {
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

  return { cacheTtl, dedupe, tagNames: Boolean(rawOptions.tagNames) };
}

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
  const sources = normalizeSpecSources(
    Array.isArray(rawSources) ? rawSources : [],
    errors,
    warnings,
  );

  if (sources.length > TVBOX_MAX_SOURCES) {
    errors.push(`最多支持 ${TVBOX_MAX_SOURCES} 个远程源`);
  }

  const customResourceIds = normalizeSpecCustomIds(raw, errors, warnings);
  const custom = normalizeSpecCustom(raw, errors, warnings);
  const options = normalizeSpecOptions(raw, warnings);

  const enabledSources = sources.filter((source) => source.enabled);
  if (!enabledSources.length && !customResourceIds.length && !custom) {
    errors.push('请至少勾选一个启用中的 TVBox 源');
  }

  const value = {
    version: TVBOX_SPEC_VERSION,
    sources,
    customResourceIds,
    options,
  };
  if (custom) value.custom = custom;

  return { errors, warnings, value };
}
