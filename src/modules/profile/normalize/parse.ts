/* 整包配置输入的基础解析：名称长度/禁用字符、布尔、端口、测试地址与各类条目。 */
import { normalizeInterval } from '../interval.js';
import { subscriptionMemberName } from '../../b3b/subscription-id.js';
import { PROFILE_BUILTIN_POLICIES, PROFILE_DEFAULT_TEST_URL } from '../constants.js';

export interface ParsedSubscriptionEntry {
  name: string;
  interval: number;
}

export interface ParsedRuleEntry {
  type: 'resource' | 'aggregate';
  id: number;
  interval: number;
  name: string;
}

export interface ParsedMemberEntry {
  type: string;
  name: string;
}

export interface NormalizedTestUrl {
  value: string;
  valid: boolean;
}

export function textLength(value: unknown): number {
  return Array.from(String(value ?? '')).length;
}

export function hasForbiddenNameChar(value: unknown): boolean {
  return /[\u0000-\u001f\u007f,]/.test(String(value ?? '')); // eslint-disable-line no-control-regex -- 有意拒绝名称中的 C0 控制字符、DEL 和逗号
}

export function normalizeBoolean(value: unknown, fallback: boolean | null): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return Boolean(value);
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === '1') return true;
    if (text === 'false' || text === '0') return false;
  }
  return fallback;
}

export function normalizePort(value: unknown): number | null {
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 65535) return null;
  return number;
}

export function normalizeTestUrl(value: unknown): NormalizedTestUrl {
  const text = String(value ?? '').trim();
  if (!text) return { value: PROFILE_DEFAULT_TEST_URL, valid: true };
  if (text.length > 500) return { value: text, valid: false };
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { value: text, valid: false };
    }
    if (url.username || url.password) return { value: text, valid: false };
    return { value: text, valid: true };
  } catch {
    return { value: text, valid: false };
  }
}

function ownValue(raw: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(raw, key) ? raw[key] : undefined;
}

export function parseSubscriptionEntry(raw: unknown): ParsedSubscriptionEntry {
  if (typeof raw === 'string') return { name: raw.trim(), interval: 3600 };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    return {
      name: subscriptionMemberName(record),
      interval: normalizeInterval(ownValue(record, 'interval'), 3600),
    };
  }
  return { name: '', interval: 3600 };
}

export function parseRuleEntry(raw: unknown): ParsedRuleEntry {
  if (typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw.trim()))) {
    return { type: 'resource', id: Number(raw), interval: 86400, name: '' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'resource', id: 0, interval: 86400, name: '' };
  }
  const record = raw as Record<string, unknown>;
  const type = ownValue(record, 'type') === 'aggregate' ? 'aggregate' : 'resource';
  return {
    type,
    id: Number(ownValue(record, 'id')),
    interval: normalizeInterval(ownValue(record, 'interval'), 86400),
    name: subscriptionMemberName(record),
  };
}

export function parseMemberEntry(raw: unknown): ParsedMemberEntry {
  if (typeof raw === 'string') {
    const name = raw.trim();
    if (PROFILE_BUILTIN_POLICIES.includes(name)) return { type: 'builtin', name };
    return { type: '', name };
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    const rawType = ownValue(record, 'type');
    const type =
      typeof rawType === 'string' && ['subscription', 'group', 'builtin'].includes(rawType)
        ? rawType
        : '';
    return { type, name: subscriptionMemberName(record) };
  }
  return { type: '', name: '' };
}
