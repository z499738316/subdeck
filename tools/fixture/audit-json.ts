// C1：递归审计 S 标记 JSON 列。只产出表/列/id/键名/计数/长度，不产出任何原值。
import crypto from 'node:crypto';
import { isPublicModelName } from './deterministic.ts';
import { isQueryObjectKey, isFixedPreservedScalar, SAFE_ENUM_VALUES } from './json-sanitize.ts';
import { isSensitiveKey, normalizeKey } from './key-policy.ts';
import { SENSITIVE_KEY_RE } from './sensitive-equality.mjs';
import { isStrictSentinel } from './sentinel.mjs';
import {
  isKnownJsonKey,
  isModelKey,
  isSafeAuditValue,
  isSafePreservedValue,
} from './audit-whitelist.ts';

export interface AuditMeta {
  table: string;
  column: string;
  id?: unknown;
}

export interface AuditViolation {
  table: string;
  column: string;
  id?: unknown;
  category?: string;
  key?: string;
  length?: number;
  count?: number;
  [key: string]: unknown;
}

export interface AuditKey {
  table: string;
  column: string;
  id?: unknown;
  key: string;
  length: number;
  hash_prefix: string;
}

interface Auditor {
  violations: AuditViolation[];
  keys: AuditKey[];
  add(category: string, key: string, extra?: Record<string, unknown>): void;
  addKey(key: string): void;
}

const FIXTURE_SUBSTRING_RE = /fixture|sdtest_|SubDeckFixture/i;

export function hashPrefix(value: unknown): string {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 8);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isModelIdsShape(value: unknown): boolean {
  return Array.isArray(value) && value.every(isFiniteNumber);
}

export function isModelWeightsShape(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  return Object.entries(value).every(([key, item]) => /^\d+$/.test(key) && isFiniteNumber(item));
}

function isModelShapeKey(key: string): boolean {
  const name = normalizeKey(key);
  return name === 'modelids' || name === 'modelweights';
}

function createAuditor(meta: AuditMeta): Auditor {
  const violations: AuditViolation[] = [];
  const keys: AuditKey[] = [];
  const add = (category: string, key: string, extra: Record<string, unknown> = {}) =>
    violations.push({
      table: meta.table,
      column: meta.column,
      id: meta.id,
      category,
      key,
      ...extra,
    });
  const addKey = (key: string) =>
    keys.push({
      table: meta.table,
      column: meta.column,
      id: meta.id,
      key,
      length: key.length,
      hash_prefix: hashPrefix(key),
    });
  return { violations, keys, add, addKey };
}

function checkString(value: string, key: string, parentKey: string, auditor: Auditor): void {
  const length = value.length;
  // 根/空键字符串没有语义键可依：只允许严格哨兵、公开枚举、允许的 host/路径/
  // fixture URL 与固定安全标量；其余自由文本（含英文/拼音成语）记违规。
  if (
    !key &&
    !isStrictSentinel(value) &&
    !SAFE_ENUM_VALUES.has(value.toLowerCase()) &&
    !isSafeAuditValue(value, key) &&
    !isFixedPreservedScalar(value)
  ) {
    auditor.add('json_root_string', key, { length });
  }
  const sensitive = isSensitiveKey(key) || SENSITIVE_KEY_RE.test(String(key));
  if (sensitive && !isSafeAuditValue(value, key)) {
    auditor.add('json_sensitive_value', key, { length });
  }
  if (isModelKey(key) && !isModelShapeKey(key)) {
    if (
      !isStrictSentinel(value) &&
      !isPublicModelName(value) &&
      !SAFE_ENUM_VALUES.has(value.toLowerCase())
    ) {
      auditor.add('json_model_name', key, { length });
    }
  }
  if (FIXTURE_SUBSTRING_RE.test(value) && !isStrictSentinel(value)) {
    auditor.add('json_fixture_substring', key, { length });
  }
  const known = isKnownJsonKey(key, parentKey);
  if (
    known &&
    !sensitive &&
    !isModelKey(key) &&
    !FIXTURE_SUBSTRING_RE.test(value) &&
    !isSafePreservedValue(value)
  ) {
    auditor.add('json_preserved_value', key, { length });
  }
  if (key && !known && !isStrictSentinel(value) && !SAFE_ENUM_VALUES.has(value.toLowerCase())) {
    auditor.add('json_unknown_value', key, { length });
  }
}

function checkObject(
  value: Record<string, unknown>,
  key: string,
  depth: number,
  auditor: Auditor,
): void {
  if (isQueryObjectKey(key) && Object.keys(value).length) {
    auditor.add('json_query_not_empty', key);
  }
  for (const [childKey, child] of Object.entries(value)) {
    if (isQueryObjectKey(childKey)) {
      if (!isPlainObject(child) || Object.keys(child).length) {
        auditor.add('json_query_not_empty', childKey);
      }
      continue;
    }
    if (isModelShapeKey(childKey)) {
      const shape =
        normalizeKey(childKey) === 'modelids' ? isModelIdsShape(child) : isModelWeightsShape(child);
      if (!shape) auditor.add(`json_${normalizeKey(childKey)}_invalid`, childKey);
      continue;
    }
    if (!isKnownJsonKey(childKey, key)) auditor.addKey(childKey);
    walk(child, childKey, key, depth + 1, auditor);
  }
}

function walk(
  value: unknown,
  key: string,
  parentKey: string,
  depth: number,
  auditor: Auditor,
): void {
  if (depth > 16) return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, key, parentKey, depth + 1, auditor);
    return;
  }
  if (isPlainObject(value)) {
    checkObject(value, key, depth, auditor);
    return;
  }
  if (typeof value === 'string') {
    checkString(value, key, parentKey, auditor);
    return;
  }
  if (typeof value === 'number' && key && !isKnownJsonKey(key, parentKey) && value !== 0) {
    auditor.add('json_unknown_number', key);
  }
}

export function auditJsonValue(
  root: unknown,
  meta: AuditMeta,
): { violations: AuditViolation[]; keys: AuditKey[] } {
  const auditor = createAuditor(meta);
  if (typeof root === 'string') checkString(root, '', '', auditor);
  else walk(root, '', '', 0, auditor);
  return { violations: auditor.violations, keys: auditor.keys };
}
