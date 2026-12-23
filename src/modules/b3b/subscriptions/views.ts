/*
 * B3b 订阅视图投影：只按 01 §6.3 白名单输出；列表不返回 url/content/UA/process，
 * 详情返回编辑字段但 no-store；token 只以 hasAccessToken 暴露。
 */
import type { UpstreamRecord } from '../substore-client.js';
import type { SubscriptionLinkRecord, SubscriptionRepository } from './repository.js';
import type { AccessTokenChange } from './input.js';
import { subscriptionIdForName } from '../service.js';

export interface LinkView {
  id: number;
  slug: string;
  name: string;
  publicPath: string;
}

export interface SubscriptionContext {
  enabled: boolean;
  link: SubscriptionLinkRecord | null;
  hasAccessToken: boolean;
}

export interface SubscriptionFields {
  id: string;
  name: string;
  displayName: string;
  remark: string;
  source: string;
  host: string;
  tag: string[];
  noCache: boolean;
  noFlow: boolean;
  mergeSources: string;
  processCount: number;
  enabled: boolean;
  link: LinkView | null;
  hasAccessToken: boolean;
}

export interface SubscriptionDetail extends SubscriptionFields {
  url: string;
  content: string;
  ua: string;
  subUserinfo: string;
  process: unknown[];
}

export interface CollectionView {
  name: string;
  displayName: string;
  remark: string;
  subscriptions: string[];
}

function text(value: unknown): string {
  return String(value ?? '').trim();
}

export function hostOf(value: unknown): string {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function linkView(link: SubscriptionLinkRecord | null): LinkView | null {
  if (!link) return null;
  return {
    id: Number(link.id),
    slug: String(link.slug || ''),
    name: String(link.name || ''),
    publicPath: String(link.publicPath || ''),
  };
}

function baseFields(
  raw: UpstreamRecord,
  { enabled, link, hasAccessToken }: SubscriptionContext,
): SubscriptionFields {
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

export function subscriptionSummary(
  raw: UpstreamRecord,
  context: SubscriptionContext,
): SubscriptionFields {
  return baseFields(raw, context);
}

export function subscriptionDetail(
  raw: UpstreamRecord,
  context: SubscriptionContext,
): SubscriptionDetail {
  return {
    ...baseFields(raw, context),
    url: text(raw?.url),
    content: typeof raw?.content === 'string' ? raw.content : '',
    ua: text(raw?.ua),
    subUserinfo: text(raw?.subUserinfo),
    process: Array.isArray(raw?.process) ? raw.process : [],
  };
}

function searchHost(raw: UpstreamRecord): string {
  return raw?.source === 'local' ? '' : hostOf(raw?.url);
}

function matchesRaw(raw: UpstreamRecord, needle: string): boolean {
  if (!needle) return true;
  return [raw?.name, raw?.displayName, raw?.remark, searchHost(raw)]
    .map((value) => text(value).toLowerCase())
    .some((value) => value.includes(needle));
}

/** 列表过滤 + 固定排序（名称 zh-CN）；只依赖引擎 raw，不查本地库。 */
export function filterSubscriptions(
  raws: UpstreamRecord[],
  query: Record<string, unknown> = {},
): UpstreamRecord[] {
  const needle = text(query.q).slice(0, 100).toLowerCase();
  return raws
    .filter((raw) => matchesRaw(raw, needle))
    .sort((a, b) => text(a?.name).localeCompare(text(b?.name), 'zh-CN'));
}

export function collectionView(raw: UpstreamRecord): CollectionView {
  return {
    name: text(raw?.name),
    displayName: text(raw?.displayName || raw?.['display-name']),
    remark: text(raw?.remark),
    subscriptions: Array.isArray(raw?.subscriptions) ? raw.subscriptions.map(String) : [],
  };
}

export function contextOf(repo: SubscriptionRepository, raw: UpstreamRecord): SubscriptionContext {
  const name = String(raw?.name || '');
  return {
    enabled: repo.isEnabled(name),
    link: repo.findHiddenLink(name),
    hasAccessToken: repo.hasToken(name),
  };
}

export function summaryOf(repo: SubscriptionRepository, raw: UpstreamRecord): SubscriptionFields {
  return subscriptionSummary(raw, contextOf(repo, raw));
}

/** 批量预加载上下文：状态表读一次、隐藏链接读一次、令牌按名称批量查一次。 */
export function subscriptionSummaries(
  repo: SubscriptionRepository,
  raws: UpstreamRecord[],
): SubscriptionFields[] {
  const states = repo.listStates();
  const links = repo.hiddenLinks();
  const tokens = raws.length
    ? repo.hasTokens(raws.map((raw) => String(raw?.name || '')))
    : new Set<string>();
  return raws.map((raw) => {
    const name = String(raw?.name || '');
    return subscriptionSummary(raw, {
      enabled: states.get(name) !== false,
      link: links.get(name) || null,
      hasAccessToken: tokens.has(name),
    });
  });
}

export function applyTokenChange(
  repo: SubscriptionRepository,
  name: string,
  change: AccessTokenChange | null,
): void {
  if (!change) return;
  const token = change.clear ? '' : change.token || '';
  repo.setToken(name, token);
  repo.syncHiddenToken(name, token);
}

export function tokenChangeLabel(before: string, after: string): string {
  if (before === after) return '';
  if (!before) return 'set';
  if (!after) return 'cleared';
  return 'updated';
}

export function localSubscriptions(repo: SubscriptionRepository): SubscriptionFields[] {
  const pending = new Set(repo.pendingCleanup().names);
  const names = [...repo.localSubscriptionNames()]
    .filter((name) => !pending.has(name))
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return subscriptionSummaries(
    repo,
    names.map((name) => ({ name })),
  );
}
