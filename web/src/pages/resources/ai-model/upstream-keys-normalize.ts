import type { UpstreamKeyItem, UpstreamKeysData } from './types';
import { UPSTREAM_KEY_MAX } from './constants';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function number(value: unknown, fallback = 0): number {
  const result = Number(value);
  return Number.isFinite(result) ? result : fallback;
}

export function normalizeUpstreamKey(raw: unknown): UpstreamKeyItem | null {
  const item = record(raw);
  if (!item || item.id === undefined || item.id === null) return null;
  return {
    id: item.id as number | string,
    name: text(item.name, '未命名密钥'),
    mask: text(item.mask),
    enabled: item.enabled !== false,
    weight: number(item.weight, 100),
    isDefault: Boolean(item.isDefault),
    createdAt: text(item.createdAt),
    lastUsedAt: text(item.lastUsedAt),
    cooldownUntil: text(item.cooldownUntil),
    cooling: Boolean(item.cooling),
    failureCount: Math.max(0, number(item.failureCount)),
    lastErrorCode: text(item.lastErrorCode),
    set: item.set === undefined ? undefined : Boolean(item.set),
  };
}

export function normalizeUpstreamKeysResponse(raw: unknown, hasKey: boolean): UpstreamKeysData {
  const data = record(raw) ?? {};
  const items = Array.isArray(data.items)
    ? data.items.map(normalizeUpstreamKey).filter((item): item is UpstreamKeyItem => Boolean(item))
    : [];
  const explicitDefault = normalizeUpstreamKey(data.defaultKey);
  const defaultKey: UpstreamKeyItem = explicitDefault ?? {
    id: 'default',
    name: '默认密钥（原 AI Key）',
    mask: hasKey ? '****' : '',
    enabled: true,
    weight: 100,
    isDefault: true,
    createdAt: '',
    lastUsedAt: '',
    cooldownUntil: '',
    cooling: false,
    failureCount: 0,
    lastErrorCode: '',
    set: hasKey,
  };
  return {
    strategy: data.strategy === 'first' ? 'first' : 'rotate',
    max: Math.max(1, number(data.max, UPSTREAM_KEY_MAX)),
    count: Math.max(0, number(data.count, items.length + (hasKey ? 1 : 0))),
    defaultKey,
    items,
  };
}
