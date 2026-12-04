/*
 * B3b 订阅视图投影：只按 01 §6.3 白名单输出；列表不返回 url/content/UA/process，
 * 详情返回编辑字段但 no-store；token 只以 hasAccessToken 暴露。
 */
import { subscriptionIdForName } from '../service.js';

function text(value) {
  return String(value ?? '').trim();
}

export function hostOf(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function linkView(link) {
  if (!link) return null;
  return {
    id: Number(link.id),
    slug: String(link.slug || ''),
    name: String(link.name || ''),
    publicPath: String(link.publicPath || ''),
  };
}

function baseFields(raw, { enabled, link, hasAccessToken }) {
  const name = text(raw?.name);
  const source = raw?.source === 'local' ? 'local' : 'remote';
  const mergeSources =
    raw?.mergeSources === 'localFirst' || raw?.mergeSources === 'remoteFirst'
      ? raw.mergeSources
      : '';
  return {
    id: subscriptionIdForName(name),
    name,
    displayName: text(raw?.displayName || raw?.['display-name']),
    remark: text(raw?.remark),
    source,
    host: source === 'remote' ? hostOf(raw?.url) : '',
    tag: Array.isArray(raw?.tag) ? raw.tag.map(String) : [],
    noCache: Boolean(raw?.noCache),
    noFlow: Boolean(raw?.noFlow),
    mergeSources,
    processCount: Array.isArray(raw?.process) ? raw.process.length : 0,
    enabled: Boolean(enabled),
    link: linkView(link),
    hasAccessToken: Boolean(hasAccessToken),
  };
}

export function subscriptionSummary(raw, context) {
  return baseFields(raw, context);
}

export function subscriptionDetail(raw, context) {
  return {
    ...baseFields(raw, context),
    url: text(raw?.url),
    content: typeof raw?.content === 'string' ? raw.content : '',
    ua: text(raw?.ua),
    subUserinfo: text(raw?.subUserinfo),
    process: Array.isArray(raw?.process) ? raw.process : [],
  };
}

function matches(raw, view, needle) {
  if (!needle) return true;
  return [raw?.name, raw?.displayName, raw?.remark, view.host]
    .map((value) => text(value).toLowerCase())
    .some((value) => value.includes(needle));
}

/** 列表过滤 + 固定排序（名称 zh-CN）。 */
export function filterSubscriptions(items, query = {}) {
  const needle = text(query.q).slice(0, 100).toLowerCase();
  return items
    .map(({ raw, view }) => ({ raw, view }))
    .filter(({ raw, view }) => matches(raw, view, needle))
    .sort((a, b) => a.view.name.localeCompare(b.view.name, 'zh-CN'));
}

export function collectionView(raw) {
  return {
    name: text(raw?.name),
    displayName: text(raw?.displayName || raw?.['display-name']),
    remark: text(raw?.remark),
    subscriptions: Array.isArray(raw?.subscriptions) ? raw.subscriptions.map(String) : [],
  };
}
