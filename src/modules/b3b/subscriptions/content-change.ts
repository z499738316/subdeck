/*
 * B3b 订阅内容快照失效判定（R21）：仅当订阅内容相关字段的有效值实际变化时，
 * 清空引用该订阅的 substore 聚合（含隐藏链接聚合）内容快照；失败逐聚合吞错告警。
 */
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';
import { moduleLogger, errText } from '../../../infra/logger.js';
import { normalizeSubscriptionNames } from '../subscription-id.js';

export interface ClearContentCachesOptions {
  includeHidden?: boolean;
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
      // 单聚合失败不回滚调用方；只记录聚合 id 与错误摘要，不写快照/签名。
      moduleLogger('subscriptions').warn('清空引用聚合内容快照失败', {
        aggregateId: Number(aggregateId),
        error: errText(err as { message?: unknown } | null | undefined),
      });
    }
  }
  return cleared;
}
