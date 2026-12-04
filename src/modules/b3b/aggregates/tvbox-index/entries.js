/*
 * buildTvboxIndex 的单次调用状态与多仓条目（S4-7 从 src/tvbox-aggregates.js 搬移）。
 * 原函数内的闭包变量与计数器改为每次调用新建的 ctx；本目录没有模块级可变状态，
 * 不访问任何上游地址。
 */

import { aggregateProviderKey } from '../../../../shared/aggregate-provider-key.js';

/**
 * 聚合内单配置子地址：只使用 TVBox 聚合自身 slug/token，key 不暴露资源
 * slug/id。预览态（未保存）用 slug 作为 scope。
 */
export function aggregateResourceUrl(aggregate, resource, publicBaseUrl) {
  const base = String(publicBaseUrl || '').replace(/\/+$/, '');
  const scope = Number(aggregate?.id) > 0 ? Number(aggregate.id) : String(aggregate?.slug || '');
  const key = aggregateProviderKey(scope, 'resource', resource.id);
  const path = `/tvbox/${encodeURIComponent(String(aggregate?.slug || ''))}/source/${key}.json`;
  const url = base ? `${base}${path}` : path;
  if (!aggregate?.accessToken) return url;
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(aggregate.accessToken)}`;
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
  return parsed.href;
}

export function createIndexContext(normalized, resolveResource, publicBaseUrl, aggregate) {
  const value = normalized.value;
  const warnings = [...normalized.warnings];
  const sourceErrors = [];
  const entries = [];
  const sources = [];
  const seenUrls = new Set();
  const counts = {
    selectedResources: 0,
    enabledResources: 0,
    singleResources: 0,
    multiRepoResources: 0,
    multiRepoChildren: 0,
  };
  return {
    value,
    warnings,
    sourceErrors,
    entries,
    sources,
    seenUrls,
    counts,
    resolveResource,
    publicBaseUrl,
    aggregate,
  };
}

export function addEntry(ctx, name, rawUrl, meta = {}) {
  const safeName =
    String(name || '')
      .trim()
      .slice(0, 80) || 'TVBox 源';
  let url;
  try {
    url = normalizeEntryUrl(rawUrl, safeName);
  } catch (err) {
    ctx.sourceErrors.push({ name: safeName, message: err.message });
    return false;
  }
  if (ctx.seenUrls.has(url)) {
    ctx.warnings.push(`「${safeName}」与前面的地址重复，已跳过：${url}`);
    return false;
  }
  ctx.seenUrls.add(url);
  ctx.entries.push({ name: safeName, url, ...meta });
  return true;
}
