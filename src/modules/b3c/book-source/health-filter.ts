/*
 * 书源健康过滤纯函数（P0-4）：公开输出与聚合预览共用。
 * 只排除「最近 30 天内最新检查为 suspect 且未过期、且条目 enabled !== false」的书源；
 * unknown / unchecked / expired / disabled 保留；按 hashOf(bookSourceUrl ?? url) 去重保序。
 */
import { hashOf } from './universe.js';

export interface BookSourceHealthLike {
  status: string;
  expired: boolean;
}

export interface BookSourceHealthLookup {
  get(hash: string): BookSourceHealthLike | undefined;
}

export interface BookSourceHealthStats {
  merged: number;
  excluded: number;
  retained: number;
  unknown: number;
  unchecked: number;
  expired: number;
}

export interface BookSourceHealthFilterResult<T> {
  items: T[];
  stats: BookSourceHealthStats;
}

interface BookSourceEntryLike {
  bookSourceUrl?: unknown;
  url?: unknown;
  enabled?: unknown;
}

function entryUrl(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  const entry = value as BookSourceEntryLike;
  return entry.bookSourceUrl ?? entry.url;
}

function entryDisabled(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  return (value as BookSourceEntryLike).enabled === false;
}

export function filterBookSourcesByHealth<T = unknown>(
  entries: unknown,
  health: BookSourceHealthLookup,
): BookSourceHealthFilterResult<T> {
  const items: T[] = [];
  const seen = new Set<string>();
  let excluded = 0;
  let unknown = 0;
  let unchecked = 0;
  let expired = 0;
  for (const value of Array.isArray(entries) ? entries : []) {
    const hash = hashOf(entryUrl(value));
    if (seen.has(hash)) continue;
    seen.add(hash);
    const itemHealth = health.get(hash);
    if (!itemHealth) {
      unchecked += 1;
      items.push(value as T);
      continue;
    }
    if (itemHealth.expired) expired += 1;
    if (itemHealth.status === 'unknown' || itemHealth.expired) unknown += 1;
    if (!entryDisabled(value) && itemHealth.status === 'suspect' && !itemHealth.expired) {
      excluded += 1;
      continue;
    }
    items.push(value as T);
  }
  return {
    items,
    stats: {
      merged: seen.size,
      excluded,
      retained: seen.size - excluded,
      unknown,
      unchecked,
      expired,
    },
  };
}
