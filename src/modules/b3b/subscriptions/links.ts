/*
 * B3b 订阅独立公开链接：首次创建隐藏聚合（kind=substore, hidden=1），重复调用复用；
 * 完整 URL 只在响应体返回，审计/日志不写 token/URL。格式与旧 /sub 路径保持一致。
 */
import { HttpError } from '../../../infra/errors.js';
import type { SubscriptionEngine } from './engine.js';
import type { SubscriptionLinkRecord, SubscriptionRepository } from './repository.js';
import type { PlatformDatabase } from '../../../types/db.js';

export interface SubscriptionFormat {
  id: string;
  label: string;
  target: string;
}

export interface LinkOptions {
  includeUnsupportedProxy?: boolean;
  prettyYaml?: boolean;
  noFlow?: boolean;
}

export interface EnsureSubscriptionLinkOptions {
  repo: SubscriptionRepository;
  engine: SubscriptionEngine;
  name: string;
  token: string;
  displayName: unknown;
}

const OPTION_KEYS: Array<keyof LinkOptions> = ['includeUnsupportedProxy', 'prettyYaml', 'noFlow'];

/** 与聚合格式表一致的 target 映射（S9 只接受这些 id）。 */
const FORMATS: Array<[string, string, string]> = [
  ['json', 'Plain JSON', 'JSON'],
  ['stash', 'Stash', 'Stash'],
  ['mihomo', 'Clash.Meta (mihomo)', 'ClashMeta'],
  ['surfboard', 'Surfboard', 'Surfboard'],
  ['surge', 'Surge', 'Surge'],
  ['surgemac', 'SurgeMac', 'SurgeMac'],
  ['loon', 'Loon', 'Loon'],
  ['egern', 'Egern', 'Egern'],
  ['shadowrocket', 'Shadowrocket', 'V2Ray'],
  ['quantumultx', 'QX (Quantumult X)', 'QuantumultX'],
  ['singbox', 'sing-box', 'singbox'],
  ['v2ray', 'V2Ray', 'V2Ray'],
  ['uri', 'V2Ray URI', 'URI'],
  ['default', '通用订阅', ''],
];
const FORMAT_BY_ID = new Map<string, SubscriptionFormat>(
  FORMATS.map(([id, label, target]): [string, SubscriptionFormat] => [id, { id, label, target }]),
);
const FORMAT_ALIASES = new Map([
  ['', 'mihomo'],
  ['mihomo', 'mihomo'],
  ['meta', 'mihomo'],
  ['clash', 'mihomo'],
  ['clashmeta', 'mihomo'],
  ['base64', 'default'],
  ['general', 'default'],
  ['通用', 'default'],
  ['qx', 'quantumultx'],
  ['v2', 'v2ray'],
]);
const DEFAULT_FORMAT: SubscriptionFormat = FORMAT_BY_ID.get('mihomo') || {
  id: 'mihomo',
  label: 'Clash.Meta (mihomo)',
  target: 'ClashMeta',
};

function formatKey(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9一-鿿]+/g, '');
}

export function resolveSubscriptionFormat(value: unknown): SubscriptionFormat | null {
  const key = formatKey(value);
  const id = FORMAT_ALIASES.get(key) || key;
  return FORMAT_BY_ID.get(id) || null;
}

export function readFormatOptions(input: Record<string, unknown> = {}): LinkOptions {
  const options: LinkOptions = {};
  for (const key of OPTION_KEYS) {
    const value = input[key];
    if (value === undefined) {
      options[key] = false;
      continue;
    }
    if (typeof value !== 'boolean') {
      throw new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [{ path: `body.${key}`, message: '必须是布尔值' }],
      });
    }
    options[key] = value;
  }
  return options;
}

export function resolveLinkFormat(input: Record<string, unknown> = {}): SubscriptionFormat {
  const target = input.target;
  if (target === undefined || target === null || target === '') return DEFAULT_FORMAT;
  if (typeof target !== 'string') {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.target', message: '不支持的订阅格式' }],
    });
  }
  const format = resolveSubscriptionFormat(target);
  if (!format) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.target', message: '不支持的订阅格式' }],
    });
  }
  return format;
}

/** 公开路径：默认 mihomo 无 target；其他格式 `?target=<target>`。 */
export function subscriptionLinkPath(
  link: SubscriptionLinkRecord,
  format: SubscriptionFormat,
  options: LinkOptions = {},
): string {
  const slug = String(link?.slug || '');
  const query: string[] = [];
  if (format.id !== 'mihomo') query.push(`target=${encodeURIComponent(format.id)}`);
  for (const key of OPTION_KEYS) {
    if (options[key]) query.push(`${key}=true`);
  }
  const path = slug ? `/sub/${slug}` : String(link?.publicPath || '/sub/');
  return query.length ? `${path}?${query.join('&')}` : path;
}

export function subscriptionLinkUrl(
  base: string,
  link: SubscriptionLinkRecord,
  token: string,
  format: SubscriptionFormat,
  options: LinkOptions = {},
): string {
  const root = String(base || '').replace(/\/+$/, '');
  const path = subscriptionLinkPath(link, format, options);
  const separator = path.includes('?') ? '&' : '?';
  return `${root}${path}${token ? `${separator}token=${encodeURIComponent(token)}` : ''}`;
}

/**
 * 首次创建隐藏链接；建引擎集合失败会回滚本地行，避免半写。
 * 已存在的链接直接复用（token 由调用方 sync）。
 */
export async function ensureSubscriptionLink({
  repo,
  engine,
  name,
  token,
  displayName,
}: EnsureSubscriptionLinkOptions): Promise<{ link: SubscriptionLinkRecord; created: boolean }> {
  const existing = repo.findHiddenLink(name);
  if (existing) return { link: existing, created: false };
  const link = repo.createHiddenLink(name, token);
  const collectionName = `__subdeck_agg_${link.id}`;
  try {
    await engine.ensureCollection(collectionName, [name], displayName || link.name);
  } catch (err) {
    repo.deleteHiddenLink(link.id);
    throw err;
  }
  return { link, created: true };
}

export function isSubscriptionDisabled(repo: SubscriptionRepository, name: string): boolean {
  return repo.isEnabled(name) === false;
}

export { OPTION_KEYS };

export interface LocalRemoveResult {
  hiddenIds: number[];
  referencedAggregateIds: number[];
  clearedAggregates: number;
  profilesUpdated: number;
}

/** 本地删除订阅数据与引用（事务原子）；引擎待清理标记随本地删除一起写入。 */
export function removeLocalSubscriptionData(
  db: PlatformDatabase,
  repo: SubscriptionRepository,
  name: string,
): LocalRemoveResult {
  const result: LocalRemoveResult = {
    hiddenIds: [],
    referencedAggregateIds: [],
    clearedAggregates: 0,
    profilesUpdated: 0,
  };
  db.exec('BEGIN IMMEDIATE');
  try {
    repo.deleteState(name);
    repo.setToken(name, '');
    repo.deleteCheckData(name);
    result.hiddenIds = repo.deleteHiddenLinks(name);
    const pending = repo.pendingCleanup();
    repo.savePendingCleanup({
      names: [...pending.names, name],
      hiddenIds: [...pending.hiddenIds, ...result.hiddenIds],
    });
    result.referencedAggregateIds = repo.listReferencedAggregateIds(name);
    result.clearedAggregates = repo.clearReferencedContentCaches(name);
    result.profilesUpdated = repo.cleanProfileReferences(name);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 忽略回滚失败 */
    }
    throw err;
  }
}
