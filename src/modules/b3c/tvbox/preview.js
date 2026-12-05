/* TVBox 多仓预览（复制旧 build 逻辑；只读本地、不写缓存、输出 URL 查询串掩码）。 */
import { HttpError } from '../../../infra/errors.js';
import { aggregateProviderKey } from '../../../shared/aggregate-provider-key.js';
import {
  isTvboxMultiRepo,
  normalizeTvboxMultiRepoUrls,
  normalizeTvboxSpec,
  parseTvboxJson,
  parseTvboxSpecContent,
  validateTvboxConfig,
} from '../../tvbox/core/index.js';
import { findResourceById } from '../repository.js';

const MASK = '?****';

function maskUrl(value) {
  const text = String(value || '');
  const hashIndex = text.indexOf('#');
  const base = hashIndex >= 0 ? text.slice(0, hashIndex) : text;
  const queryIndex = base.indexOf('?');
  return `${queryIndex >= 0 ? base.slice(0, queryIndex) : base}${MASK}`;
}

function sanitizeMessage(value) {
  return String(value ?? '')
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s]*/gi, `$1${MASK}`)
    .replace(/[\u0000-\u001f\u007f]/g, ' ') // eslint-disable-line no-control-regex -- 剥离控制字符
    .trim()
    .slice(0, 200);
}

function aggregateResourceUrl(aggregate, resource, publicBaseUrl) {
  const base = String(publicBaseUrl || '').replace(/\/+$/, '');
  const scope = Number(aggregate?.id) > 0 ? Number(aggregate.id) : String(aggregate?.slug || '');
  const key = aggregateProviderKey(scope, 'resource', resource.id);
  const path = `/tvbox/${encodeURIComponent(String(aggregate?.slug || ''))}/source/${key}.json`;
  const url = base ? `${base}${path}` : path;
  return url;
}

function normalizeEntryUrl(rawUrl, name) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error(`「${name}」的地址不合法`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`「${name}」只支持 http/https 地址`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`「${name}」的地址不能包含账号密码`);
  }
  parsed.hash = '';
  parsed.search = '';
  return parsed.href;
}

function addEntry(ctx, name, rawUrl, meta = {}) {
  const safeName =
    String(name || '')
      .trim()
      .slice(0, 80) || 'TVBox 源';
  let url;
  try {
    url = normalizeEntryUrl(rawUrl, safeName);
  } catch (err) {
    ctx.sourceErrors.push({ name: safeName, message: sanitizeMessage(err.message) });
    return false;
  }
  const dedupeKey = `${url}?${MASK}`;
  if (ctx.seenUrls.has(dedupeKey)) {
    ctx.warnings.push(`「${safeName}」与前面的地址重复，已跳过：${url}${MASK}`);
    return false;
  }
  ctx.seenUrls.add(dedupeKey);
  ctx.entries.push({ name: safeName, url: `${url}${MASK}`, ...meta });
  return true;
}

function resolveIndexResource(ctx, id) {
  const resolved = ctx.resolveResource(id);
  if (!resolved) {
    ctx.sourceErrors.push({ name: `TVBox 源 #${id}`, message: '资源不存在' });
    return undefined;
  }
  if (resolved.kind !== 'tvbox_json') {
    ctx.sourceErrors.push({ name: resolved.name, message: '引用的资源不是 TVBox 源' });
    return undefined;
  }
  if (!resolved.enabled) {
    ctx.warnings.push(`「${resolved.name}」已停用，已跳过`);
    ctx.sources.push({
      name: resolved.name,
      kind: 'resource',
      enabled: false,
      multiRepo: false,
      urls: 0,
      bytes: Buffer.byteLength(resolved.content || '', 'utf8'),
    });
    return undefined;
  }
  return resolved;
}

function addMultiRepoResource(ctx, resource, parsed, bytes) {
  ctx.counts.multiRepoResources += 1;
  const childWarnings = [];
  const children = normalizeTvboxMultiRepoUrls(parsed.urls, {
    baseUrl: resource.sourceUrl || '',
    label: `TVBox 源「${resource.name}」`,
    warnings: childWarnings,
  });
  ctx.warnings.push(...childWarnings.map(sanitizeMessage));
  let added = 0;
  for (const child of children) {
    if (
      addEntry(ctx, child.name, child.url, {
        kind: 'resource',
        resourceId: resource.id,
        resourceName: resource.name,
        multiRepo: true,
      })
    ) {
      added += 1;
    }
  }
  ctx.counts.multiRepoChildren += added;
  if (!added) {
    ctx.sourceErrors.push({ name: resource.name, message: '多仓中没有可用的单资源地址' });
  }
  ctx.sources.push({
    name: resource.name,
    kind: 'resource',
    enabled: true,
    multiRepo: true,
    urls: added,
    bytes,
  });
}

function addSingleResource(ctx, resource, parsed, bytes) {
  try {
    validateTvboxConfig(parsed, `TVBox 源「${resource.name}」`);
  } catch (err) {
    ctx.sourceErrors.push({
      name: resource.name,
      message: sanitizeMessage(err instanceof Error ? err.message : String(err)),
    });
    return;
  }
  ctx.counts.singleResources += 1;
  if (!ctx.aggregate?.slug) {
    ctx.sourceErrors.push({
      name: resource.name,
      message: '无法生成聚合内地址，请先保存聚合',
    });
    return;
  }
  const url = aggregateResourceUrl(ctx.aggregate, resource, ctx.publicBaseUrl);
  if (!/^https?:\/\//i.test(url)) {
    ctx.sourceErrors.push({
      name: resource.name,
      message: '无法生成公开地址，请先配置公开访问地址',
    });
    return;
  }
  addEntry(ctx, resource.name, url, {
    kind: 'resource',
    resourceId: resource.id,
    resourceName: resource.name,
    multiRepo: false,
  });
  ctx.sources.push({
    name: resource.name,
    kind: 'resource',
    enabled: true,
    multiRepo: false,
    urls: 1,
    bytes,
  });
}

function addIndexResource(ctx, id) {
  ctx.counts.selectedResources += 1;
  const resource = resolveIndexResource(ctx, id);
  if (!resource) return;
  ctx.counts.enabledResources += 1;
  let parsed;
  try {
    parsed = parseTvboxJson(resource.content, `TVBox 源「${resource.name}」`);
  } catch (err) {
    ctx.sourceErrors.push({
      name: resource.name,
      message: sanitizeMessage(err instanceof Error ? err.message : String(err)),
    });
    return;
  }
  const bytes = Buffer.byteLength(resource.content || '', 'utf8');
  if (isTvboxMultiRepo(parsed)) addMultiRepoResource(ctx, resource, parsed, bytes);
  else addSingleResource(ctx, resource, parsed, bytes);
}

function addLegacySources(ctx) {
  for (const source of ctx.value.sources) {
    if (!source.enabled) continue;
    if (
      addEntry(ctx, source.name, source.url, {
        kind: 'remote',
        resourceName: '',
        multiRepo: false,
      })
    ) {
      ctx.sources.push({
        name: source.name,
        kind: 'remote',
        enabled: true,
        multiRepo: false,
        urls: 1,
        bytes: 0,
      });
    }
  }
}

function finishIndex(ctx) {
  if (!ctx.entries.length) {
    const message = ctx.sourceErrors.length ? '没有可用的 TVBox 多仓地址' : '没有启用中的 TVBox 源';
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      details: {
        reasons: [
          message,
          ...ctx.sourceErrors.map((error) => sanitizeMessage(error.message)),
        ].slice(0, 10),
      },
    });
  }
  const config = { urls: ctx.entries.map((entry) => ({ name: entry.name, url: entry.url })) };
  const body = JSON.stringify(config);
  const stats = {
    sources: ctx.sources.length,
    resources: ctx.counts.selectedResources,
    enabledResources: ctx.counts.enabledResources,
    singleResources: ctx.counts.singleResources,
    multiRepoResources: ctx.counts.multiRepoResources,
    multiRepoChildren: ctx.counts.multiRepoChildren,
    urls: ctx.entries.length,
    bytes: Buffer.byteLength(body, 'utf8'),
    sourceErrors: ctx.sourceErrors.length,
  };
  return {
    config,
    urls: ctx.entries.map((entry) => ({
      name: entry.name,
      url: entry.url,
      resourceName: entry.resourceName || '',
      multiRepo: Boolean(entry.multiRepo),
    })),
    stats,
    warnings: ctx.warnings.map(sanitizeMessage).slice(0, 50),
    sourceErrors: ctx.sourceErrors.map((error) => ({
      name: sanitizeMessage(error.name),
      message: sanitizeMessage(error.message),
    })),
    sources: ctx.sources,
    bytes: stats.bytes,
  };
}

export function previewTvboxAggregate(db, input, { publicBaseUrl = '', aggregate = null } = {}) {
  let parsed;
  try {
    parsed =
      typeof input === 'string' ? parseTvboxSpecContent(input) : normalizeTvboxSpec(input || {});
  } catch {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      details: { reasons: ['预览配置无法解析'] },
    });
  }
  if (parsed.errors.length) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      details: { reasons: parsed.errors.slice(0, 10).map(sanitizeMessage) },
    });
  }
  const ctx = {
    value: parsed.value,
    warnings: [...parsed.warnings.map(sanitizeMessage)],
    sourceErrors: [],
    entries: [],
    sources: [],
    seenUrls: new Set(),
    counts: {
      selectedResources: 0,
      enabledResources: 0,
      singleResources: 0,
      multiRepoResources: 0,
      multiRepoChildren: 0,
    },
    resolveResource: (id) => findResourceById(db, id),
    publicBaseUrl,
    aggregate,
  };
  for (const id of ctx.value.customResourceIds) addIndexResource(ctx, id);
  addLegacySources(ctx);
  if (ctx.value.custom) ctx.warnings.push('内联自定义配置无法转换为多仓地址，已跳过');
  for (const error of ctx.sourceErrors) {
    ctx.warnings.push(`${sanitizeMessage(error.name)}：${sanitizeMessage(error.message)}`);
  }
  return finishIndex(ctx);
}

export { maskUrl };
