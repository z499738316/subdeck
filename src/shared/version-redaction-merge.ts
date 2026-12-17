/*
 * 版本快照脱敏标记恢复合并（普通聚合与 MCP 共用）：结构化回填、稳定身份与跨 host 保护。
 * 文本层合并见 version-redaction-merge-text.ts；共享常量与脱敏在 version-redaction.ts。
 */
import {
  hostOfParsed,
  isRecord,
  REDACTION_MARKER,
  sanitizeString,
  scanUrlTokens,
} from './version-redaction.js';
import { mergeRedactedTextWith } from './version-redaction-merge-text.js';
import type { MergeOutcome } from './version-redaction-merge-text.js';

const MAX_MERGE_DEPTH = 32;

export type { MergeOutcome } from './version-redaction-merge-text.js';

function findUrlTokens(text: string) {
  return scanUrlTokens(text);
}

export function mergeRedactedText(snapshot: string, current: unknown, depth = 0): string {
  return mergeRedactedTextWith(snapshot, current, mergeValue, depth);
}

function identityKeyOf(item: unknown): string | null {
  if (!isRecord(item)) return null;
  const id = item.id;
  if (typeof id === 'number' && Number.isFinite(id)) return `id:${id}`;
  if (typeof id === 'string' && id.trim()) return `id:${id}`;
  if (item.resourceId !== undefined && item.resourceId !== null) {
    return `target:${String(item.resourceId)}:${String(item.model ?? '')}:${String(item.type ?? '')}`;
  }
  for (const key of ['key', 'slug', 'name']) {
    const value = item[key];
    if (typeof value === 'string' && value.trim()) return `${key}:${value}`;
  }
  return null;
}

function collectHosts(value: unknown, into: Set<string>, depth = 0): void {
  if (depth > 8) return;
  if (typeof value === 'string') {
    for (const token of findUrlTokens(value)) {
      if (token.parsed) into.add(hostOfParsed(token.parsed));
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectHosts(item, into, depth + 1);
    return;
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) collectHosts(item, into, depth + 1);
  }
}

function hostsCompatible(snapshot: unknown, current: unknown): boolean {
  const snapshotHosts = new Set<string>();
  const currentHosts = new Set<string>();
  collectHosts(snapshot, snapshotHosts);
  collectHosts(current, currentHosts);
  if (!snapshotHosts.size) return true;
  if (!currentHosts.size) return false;
  if (snapshotHosts.size !== currentHosts.size) return false;
  for (const host of snapshotHosts) {
    if (!currentHosts.has(host)) return false;
  }
  return true;
}

function mergeArray(snapshot: unknown[], current: unknown, depth: number): MergeOutcome {
  const currentList = Array.isArray(current) ? current : [];
  const used = new Set<number>();
  const identityIndex = new Map<string, number[]>();
  currentList.forEach((item, index) => {
    const identity = identityKeyOf(item);
    if (!identity) return;
    const list = identityIndex.get(identity);
    if (list) list.push(index);
    else identityIndex.set(identity, [index]);
  });
  const out: unknown[] = [];
  snapshot.forEach((item, index) => {
    const identity = identityKeyOf(item);
    let matchIndex = -1;
    if (identity) {
      const candidates = identityIndex.get(identity) || [];
      for (const candidate of candidates) {
        if (!used.has(candidate)) {
          matchIndex = candidate;
          break;
        }
      }
    } else if (
      index < currentList.length &&
      !used.has(index) &&
      hostsCompatible(item, currentList[index])
    ) {
      matchIndex = index;
    }
    let currentItem: unknown;
    if (matchIndex >= 0) {
      used.add(matchIndex);
      currentItem = currentList[matchIndex];
    }
    const merged = mergeValue(item, currentItem, depth + 1);
    if (merged.keep) out.push(merged.value);
  });
  return { keep: true, value: out };
}

function mergeRecord(
  snapshot: Record<string, unknown>,
  current: unknown,
  depth: number,
): MergeOutcome {
  const currentRecord = isRecord(current) ? current : {};
  const currentKeyBySafe = new Map<string, string>();
  for (const currentKey of Object.keys(currentRecord)) {
    const safeKey = sanitizeString(currentKey, 0);
    if (!currentKeyBySafe.has(safeKey)) currentKeyBySafe.set(safeKey, currentKey);
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(snapshot).sort()) {
    let targetKey = key;
    let childCurrent: unknown;
    if (key.includes(REDACTION_MARKER)) {
      const matched = currentKeyBySafe.get(key);
      if (matched === undefined) continue;
      targetKey = matched;
      childCurrent = currentRecord[matched];
    } else {
      childCurrent = Object.hasOwn(currentRecord, key) ? currentRecord[key] : undefined;
    }
    const merged = mergeValue(snapshot[key], childCurrent, depth + 1);
    if (merged.keep) out[targetKey] = merged.value;
  }
  return { keep: true, value: out };
}

function mergeValue(snapshot: unknown, current: unknown, depth = 0): MergeOutcome {
  if (depth > MAX_MERGE_DEPTH) return { keep: false };
  if (snapshot === REDACTION_MARKER) {
    if (current === undefined || current === null || current === REDACTION_MARKER) {
      return { keep: false };
    }
    return { keep: true, value: current };
  }
  if (typeof snapshot === 'string') {
    if (!snapshot.includes(REDACTION_MARKER)) return { keep: true, value: snapshot };
    const merged = mergeRedactedText(snapshot, current, depth);
    if (merged === '') return { keep: false };
    return { keep: true, value: merged };
  }
  if (Array.isArray(snapshot)) return mergeArray(snapshot, current, depth);
  if (isRecord(snapshot)) return mergeRecord(snapshot, current, depth);
  return { keep: true, value: snapshot };
}

/** 结构化合并：标记值按路径/稳定身份回填当前值，无法匹配或跨 host 时省略，不写回标记。 */
export function mergeRedactedValue(snapshot: unknown, current: unknown): MergeOutcome {
  return mergeValue(snapshot, current);
}
