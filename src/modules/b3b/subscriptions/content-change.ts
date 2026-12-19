/*
 * B3b 订阅内容快照失效判定（R21）：仅当订阅内容相关字段的有效值实际变化时，
 * 清空引用该订阅的 substore 聚合（含隐藏链接聚合）内容快照；失败逐聚合吞错告警。
 */
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';
import { moduleLogger } from '../../../infra/logger.js';
import { normalizeSubscriptionNames } from '../subscription-id.js';

export interface ClearContentCachesOptions {
  includeHidden?: boolean;
}

/** 清理失败日志只记录固定错误码/名称，不输出底层消息（可能含正文/URL/触发器文本）。 */
export function clearFailureSummary(err: unknown): string {
  const record = err as { code?: unknown; name?: unknown } | null | undefined;
  const code =
    typeof record?.code === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(record.code)
      ? record.code
      : '';
  if (code) return code;
  const name =
    typeof record?.name === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(record.name)
      ? record.name
      : '';
  return name || 'error';
}

interface AggregateConfigRow extends SqlRow {
  id: number;
  config: string | null;
}

type RawRecord = Record<string, unknown>;

function textValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeContentUrl(value: unknown): string {
  return textValue(value).trim().replace(/\r\n?/g, '\n');
}

function mergeSourcesValue(value: unknown): string {
  return value === 'localFirst' || value === 'remoteFirst' ? value : '';
}

function subUserinfoValue(record: RawRecord): string {
  const value = record.subUserinfo ?? record.subUserInfo;
  return textValue(value).trim();
}

/** 规范化对象键顺序、数组元素与 undefined/非有限数，保证等价 JSON 序列化稳定。 */
function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalValue(item === undefined ? null : item));
  }
  if (value && typeof value === 'object') {
    const record = value as RawRecord;
    const out: RawRecord = {};
    for (const key of Object.keys(record).sort()) {
      const item = record[key];
      if (item === undefined) continue;
      out[key] = canonicalValue(item);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value)) ?? '';
}

/** 订阅内容相关字段的有效值指纹；不含显示名/备注/标签/访问密钥等非内容字段。 */
export function subscriptionContentFingerprint(raw: unknown): string {
  const record =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as RawRecord) : ({} as RawRecord);
  return canonicalJson({
    source: record.source === 'local' ? 'local' : 'remote',
    mergeSources: mergeSourcesValue(record.mergeSources),
    url: normalizeContentUrl(record.url),
    content: textValue(record.content),
    ua: textValue(record.ua).trim(),
    subUserinfo: subUserinfoValue(record),
    noCache: Boolean(record.noCache),
    noFlow: Boolean(record.noFlow),
    process: Array.isArray(record.process) ? record.process : [],
  });
}

export function hasSubscriptionContentChanged(before: unknown, after: unknown): boolean {
  return subscriptionContentFingerprint(before) !== subscriptionContentFingerprint(after);
}

function subscriptionNamesOf(config: string | null): string[] {
  try {
    const parsed = JSON.parse(config || '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    return normalizeSubscriptionNames((parsed as RawRecord).subscriptions);
  } catch {
    return [];
  }
}

/** 清空仍引用该订阅名的聚合内容快照；默认仅普通聚合，includeHidden 时含隐藏链接聚合。 */
export function clearReferencedContentCacheRows(
  db: PlatformDatabase,
  name: string,
  { includeHidden = false }: ClearContentCachesOptions = {},
): number {
  const sql = includeHidden
    ? `SELECT id, config FROM aggregates WHERE kind = 'substore'`
    : `SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 0`;
  const rows = db.prepare(sql).all() as AggregateConfigRow[];
  const target = String(name);
  const ids = rows
    .filter((row) => subscriptionNamesOf(row.config).includes(target))
    .map((row) => Number(row.id));
  if (!ids.length) return 0;
  // 逐个清空：单个失败只减少计数，不让调用方失败（删除/更新均 best-effort）。
  let cleared = 0;
  for (const aggregateId of ids) {
    try {
      db.prepare('DELETE FROM subscription_content_cache WHERE aggregate_id = ?').run(
        Number(aggregateId),
      );
      cleared += 1;
    } catch (err) {
      // 单聚合失败不回滚调用方；只记录聚合 id 与固定错误摘要，不写快照/签名/原始消息。
      moduleLogger('subscriptions').warn('清空引用聚合内容快照失败', {
        aggregateId: Number(aggregateId),
        error: clearFailureSummary(err),
      });
    }
  }
  return cleared;
}

function nowIso(clock: () => number): string {
  return new Date(Number(clock())).toISOString();
}

interface ProfileConfigRow extends SqlRow {
  id: number;
  config: string | null;
}

function profileMemberName(item: unknown): string {
  if (typeof item === 'string') return item.trim();
  if (!item || typeof item !== 'object' || Array.isArray(item)) return '';
  const record = item as Record<string, unknown>;
  if (!Object.hasOwn(record, 'name')) return '';
  return typeof record.name === 'string' ? record.name.trim() : '';
}

function memberReferencesSubscription(
  member: unknown,
  name: string,
  groupNames: Set<string>,
  builtins: readonly string[],
): boolean {
  if (typeof member === 'string') {
    const text = member.trim();
    return text === name && !groupNames.has(text) && !builtins.includes(text);
  }
  if (!member || typeof member !== 'object' || Array.isArray(member)) return false;
  const record = member as Record<string, unknown>;
  const memberName = typeof record.name === 'string' ? record.name.trim() : '';
  if (memberName !== name) return false;
  const type = typeof record.type === 'string' ? record.type.trim() : '';
  if (type === 'subscription') return true;
  if (!type) return !groupNames.has(name) && !builtins.includes(name);
  return false;
}

/** 删除订阅时清理 profile 的 subscriptions 条目与策略组成员引用；损坏配置保持原样。 */
function profileGroupNameSet(groups: unknown[]): Set<string> {
  const names = new Set<string>();
  for (const group of groups) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
    const key = (group as Record<string, unknown>).name;
    if (typeof key === 'string' && key.trim()) names.add(key.trim());
  }
  return names;
}

function stripProfileSubscriptionRefs(config: Record<string, unknown>, target: string): boolean {
  let changed = false;
  if (Array.isArray(config.subscriptions)) {
    const before = config.subscriptions;
    const after = before.filter((item) => profileMemberName(item) !== target);
    if (after.length !== before.length) {
      config.subscriptions = after;
      changed = true;
    }
  }
  if (!Array.isArray(config.groups)) return changed;
  const groupNames = profileGroupNameSet(config.groups);
  const builtins = ['DIRECT', 'REJECT'];
  for (const group of config.groups) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
    const record = group as Record<string, unknown>;
    if (!Array.isArray(record.members)) continue;
    const before = record.members;
    const after = before.filter(
      (member) => !memberReferencesSubscription(member, target, groupNames, builtins),
    );
    if (after.length !== before.length) {
      record.members = after;
      changed = true;
    }
  }
  return changed;
}

export function cleanProfileReferences(
  db: PlatformDatabase,
  clock: () => number,
  name: string,
): number {
  const target = String(name);
  let updated = 0;
  const rows = db
    .prepare("SELECT id, config FROM aggregates WHERE kind = 'profile'")
    .all() as ProfileConfigRow[];
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.config || '');
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const config = parsed as Record<string, unknown>;
    if (!stripProfileSubscriptionRefs(config, target)) continue;
    try {
      const result = db
        .prepare(
          'UPDATE aggregates SET config = ?, revision = revision + 1, updated_at = ? WHERE id = ?',
        )
        .run(JSON.stringify(config), nowIso(clock), Number(row.id));
      if (Number(result.changes || 0) > 0) updated += 1;
    } catch (err) {
      moduleLogger('subscriptions').warn('清理整包配置订阅引用失败', {
        aggregateId: Number(row.id),
        error: clearFailureSummary(err),
      });
    }
  }
  return updated;
}
