import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { HttpError } from './errors.js';

export const TVBOX_SPEC_VERSION = 1;
export const TVBOX_MAX_SOURCES = 20;
export const TVBOX_MAX_BYTES = 10 * 1024 * 1024;
export const TVBOX_FETCH_TIMEOUT_MS = 25_000;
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
 * 解析并校验影视仓聚合的源列表 spec。
 * spec 只保存“从哪里取源”，不保存合并后的内容，因此公开链接可以保持不变。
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

    const name = String(item.name ?? '').trim().slice(0, 80) || `源 ${index + 1}`;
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
        errors.push('暂不支持 urls 多仓配置，请直接使用具体 TVBox JSON');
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
    errors.push('请至少添加一个启用中的 TVBox 源或自定义配置');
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
    .replace(/^﻿/, '')
    .trim();
  if (!text) throw new HttpError(502, '源返回了空内容');

  if (text.startsWith('{') || text.startsWith('[') || text.startsWith('//')) {
    return { kind: 'plain', text };
  }

  const decrypted = tryDecrypt2423(text);
  if (decrypted !== null) return { kind: '2423', text: decrypted };

  const base64 = tryDecodeBase64Json(text);
  if (base64 !== null) return { kind: 'base64', text: base64 };

  throw new HttpError(502, '无法识别的 TVBox 配置格式（支持明文 JSON、2423 加密和 Base64 JSON）');
}

/** 解析影视仓 JSON；允许 2423 解密结果中常见的整行 // 注释。 */
export function parseTvboxJson(text, label = 'TVBox 配置') {
  const source = String(text ?? '').replace(/^﻿/, '');
  try {
    return JSON.parse(source);
  } catch (firstError) {
    const cleaned = source
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith('//'))
      .join('\n');
    if (cleaned !== source) {
      try {
        return JSON.parse(cleaned);
      } catch {
        /* 继续使用第一处错误，避免把注释处理错误误报成真正原因 */
      }
    }
    throw new HttpError(502, `${label}不是合法 JSON：${firstError.message}`);
  }
}

export function validateTvboxConfig(config, label = 'TVBox 配置') {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new HttpError(502, `${label}必须是一个 JSON 对象`);
  }
  if (Array.isArray(config.urls) && config.urls.length) {
    throw new HttpError(502, `${label}是多仓配置（urls），暂不支持聚合`);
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
  const configs = [];

  for (const id of value.customResourceIds) {
    if (typeof resolveResource !== 'function') {
      sourceErrors.push({ name: `自定义资源 #${id}`, message: '当前环境无法读取本地资源' });
      continue;
    }
    let resource;
    try {
      resource = resolveResource(id);
    } catch (err) {
      sourceErrors.push({
        name: `自定义资源 #${id}`,
        message: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
    if (!resource) {
      sourceErrors.push({ name: `自定义资源 #${id}`, message: '资源不存在' });
      continue;
    }
    if (resource.kind !== 'tvbox_json') {
      sourceErrors.push({ name: resource.name, message: '引用的资源不是 TVBox 源' });
      continue;
    }
    if (!resource.enabled) {
      sourceErrors.push({ name: resource.name, message: '引用的资源已停用' });
      continue;
    }
    try {
      const config = parseTvboxJson(resource.content, `自定义资源「${resource.name}」`);
      validateTvboxConfig(config, `自定义资源「${resource.name}」`);
      configs.push({
        name: resource.name,
        kind: 'resource',
        resourceId: resource.id,
        slug: resource.slug,
        bytes: Buffer.byteLength(resource.content || '', 'utf8'),
        config,
      });
    } catch (err) {
      sourceErrors.push({
        name: resource.name,
        message: err instanceof Error ? err.message : String(err),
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
      });
    } catch (err) {
      sourceErrors.push({
        name: '自定义配置',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const enabledSources = value.sources.filter((source) => source.enabled);
  if (enabledSources.length) {
    const results = await Promise.allSettled(
      enabledSources.map((source) => fetchRemoteTvboxSource(source))
    );
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        configs.push(result.value);
      } else {
        const source = enabledSources[index];
        sourceErrors.push({
          name: source.name,
          message: result.reason instanceof Error ? result.reason.message : String(result.reason),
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
  }));

  return {
    config: outputConfig,
    stats,
    warnings: uniqueWarnings,
    sourceErrors,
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

function uniqueSourceSlug(value, index, usedSlugs) {
  const base =
    String(value || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || `src${index + 1}`;
  let slug = base;
  let n = 2;
  while (usedSlugs.has(slug)) {
    slug = `${base}${n}`;
    n += 1;
  }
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

async function fetchRemoteTvboxSource(source) {
  try {
    const payload = await fetchRemoteText(source.url, { headers: source.headers });
    const decoded = decodeTvboxPayload(payload.text);
    const config = parseTvboxJson(decoded.text, `源「${source.name}」`);
    validateTvboxConfig(config, `源「${source.name}」`);
    // 相对 jar 应相对于最终响应地址解析；源地址可能经过跨域或跨路径重定向。
    resolveRelativeJarUrls(config, payload.finalUrl || source.url);
    return {
      name: source.name,
      kind: 'remote',
      url: source.url,
      decodedKind: decoded.kind,
      bytes: payload.bytes,
      config,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof HttpError) {
      throw new HttpError(err.status === 400 ? 502 : err.status, `源「${source.name}」加载失败：${message}`);
    }
    throw new HttpError(502, `源「${source.name}」加载失败：${message}`);
  }
}

export function resolveRelativeJarUrls(config, baseUrl) {
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    return;
  }

  const resolve = (value) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (!trimmed || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return value;
    try {
      return new URL(trimmed, base).href;
    } catch {
      return value;
    }
  };

  config.spider = resolve(config.spider);
  for (const site of Array.isArray(config.sites) ? config.sites : []) {
    if (site && typeof site === 'object' && !Array.isArray(site)) {
      site.jar = resolve(site.jar);
    }
  }
}

/**
 * 拉取远程文本。TVBox 聚合和资源导入共用：限制大小、超时、重定向次数，
 * 并在每一次跳转时重新做 SSRF 校验；跨源重定向会丢弃自定义请求头。
 */
export async function fetchRemoteText(
  url,
  { headers = {}, userAgent = 'Sub-Deck TVBoxAggregate' } = {}
) {
  const deadline = Date.now() + TVBOX_FETCH_TIMEOUT_MS;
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

    const buffer = await readResponseLimited(response);
    return { text: buffer.toString('utf8'), bytes: buffer.length, finalUrl: current.href };
  }

  throw new HttpError(502, '源重定向次数过多');
}

async function readResponseLimited(response) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > TVBOX_MAX_BYTES) {
    throw new HttpError(502, `源内容超过 ${Math.round(TVBOX_MAX_BYTES / 1024 / 1024)} MB`);
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > TVBOX_MAX_BYTES) {
      throw new HttpError(502, `源内容超过 ${Math.round(TVBOX_MAX_BYTES / 1024 / 1024)} MB`);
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
      if (total > TVBOX_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        throw new HttpError(502, `源内容超过 ${Math.round(TVBOX_MAX_BYTES / 1024 / 1024)} MB`);
      }
      chunks.push(chunk);
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

async function assertSafeUrl(value) {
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
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan')
  ) {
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

function isPrivateIp(address) {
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
    return plain.replace(/^﻿/, '');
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
    decoded = Buffer.from(padded, 'base64').toString('utf8').replace(/^﻿/, '').trim();
  } catch {
    return null;
  }
  return decoded.startsWith('{') ? decoded : null;
}
