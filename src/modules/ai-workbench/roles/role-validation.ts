/*
 * 角色字段校验（Phase 4 批 5，01 §4.2-e / R-15…R-18）：
 * - 名称：trim 后 2–64 码点、字符集（\p{L}\p{N} 空格 _ - ·）、至少一个字母/数字、
 *   纯数字（^[1-9][0-9]{0,11}$）拒绝、凭据样式 / 敏感残留拒绝；
 * - 提示词：1–8000 码点、允许换行 / 制表、其余不可见字符拒绝、凭据样式拒绝；
 * - 模型名：null 或 1–200 且 ^[A-Za-z0-9][A-Za-z0-9_.:/-]*$、不含 :// 与空白、凭据样式拒绝；
 * - 工具策略：编译期 TOOL_NAMES ∩ 非写工具，去重、≤100；
 * - 预算：键白名单、整数 / null、范围引用共享常量、{} 拒绝。
 * 全部返回固定文案（不回显提交值）。
 */
import { CREDENTIAL_PATTERN } from '../knowledge/builder.js';
import {
  hasSensitiveResidue,
  isInvisibleCodePoint,
  sanitizeValue,
} from '../../../shared/version-redaction.js';
import { isPlainObject } from '../../../shared/object.js';
import { TOOL_NAMES } from '../tools/schemas.js';
import { isWriteToolName } from '../tools/write-schemas.js';
import {
  BUDGET_POLICY_KEYS,
  ROLE_MESSAGES,
  budgetKeyRange,
  type BudgetPolicyKey,
} from './role-constants.js';

export type FieldCheck<T> = { ok: true; value: T } | { ok: false; message: string };

function pointLength(text: string): number {
  return Array.from(text).length;
}

function hasCredentialLike(text: string): boolean {
  return (
    CREDENTIAL_PATTERN.test(text) ||
    hasSensitiveResidue(text) ||
    hasSensitiveResidue(String(sanitizeValue(text)))
  );
}

function hasDisallowedInvisible(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x0a || code === 0x09) continue;
    if (isInvisibleCodePoint(code)) return true;
  }
  return false;
}

const NAME_CHARSET = /^[\p{L}\p{N} _\-\u00B7]+$/u;
const HAS_ALNUM = /[\p{L}\p{N}]/u;
const PURE_NUMERIC = /^[1-9][0-9]{0,11}$/;
const MODEL_CHARSET = /^[A-Za-z0-9][A-Za-z0-9_.:/-]*$/;

export function validateRoleName(raw: unknown): FieldCheck<string> {
  if (typeof raw !== 'string') return { ok: false, message: ROLE_MESSAGES.nameLength };
  const value = raw.trim();
  const length = pointLength(value);
  if (length < 2 || length > 64) return { ok: false, message: ROLE_MESSAGES.nameLength };
  if (!NAME_CHARSET.test(value)) return { ok: false, message: ROLE_MESSAGES.nameCharset };
  if (!HAS_ALNUM.test(value)) return { ok: false, message: ROLE_MESSAGES.nameNeedAlnum };
  if (PURE_NUMERIC.test(value)) return { ok: false, message: ROLE_MESSAGES.nameNumeric };
  if (hasCredentialLike(value)) return { ok: false, message: ROLE_MESSAGES.nameCredential };
  return { ok: true, value };
}

export function validateSystemPrompt(raw: unknown): FieldCheck<string> {
  if (typeof raw !== 'string') return { ok: false, message: ROLE_MESSAGES.promptLength };
  const length = pointLength(raw);
  if (length < 1 || length > 8000) return { ok: false, message: ROLE_MESSAGES.promptLength };
  if (hasDisallowedInvisible(raw)) return { ok: false, message: ROLE_MESSAGES.promptChars };
  if (hasCredentialLike(raw)) return { ok: false, message: ROLE_MESSAGES.promptCredential };
  return { ok: true, value: raw };
}

export function validateModelOverride(raw: unknown): FieldCheck<string | null> {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, message: ROLE_MESSAGES.modelFormat };
  const length = pointLength(raw);
  if (length < 1 || length > 200) return { ok: false, message: ROLE_MESSAGES.modelFormat };
  if (raw.includes('://') || !MODEL_CHARSET.test(raw)) {
    return { ok: false, message: ROLE_MESSAGES.modelFormat };
  }
  if (hasCredentialLike(raw)) return { ok: false, message: ROLE_MESSAGES.modelCredential };
  return { ok: true, value: raw };
}

const READONLY_TOOL_SET = new Set<string>(TOOL_NAMES);

export function validateToolPolicy(raw: unknown): FieldCheck<string[]> {
  if (!Array.isArray(raw)) return { ok: false, message: ROLE_MESSAGES.toolOnlyReadonly };
  if (raw.length > 100) return { ok: false, message: ROLE_MESSAGES.toolTooMany };
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return { ok: false, message: ROLE_MESSAGES.toolOnlyReadonly };
    if (isWriteToolName(item)) return { ok: false, message: ROLE_MESSAGES.toolOnlyReadonly };
    if (!READONLY_TOOL_SET.has(item)) return { ok: false, message: ROLE_MESSAGES.toolUnknown };
    if (!out.includes(item)) out.push(item);
  }
  return { ok: true, value: out };
}

export function validateBudgetPolicy(raw: unknown): FieldCheck<Record<string, number | null>> {
  if (!isPlainObject(raw)) return { ok: false, message: ROLE_MESSAGES.budgetRange };
  const keys = Object.keys(raw);
  if (keys.length === 0) return { ok: false, message: ROLE_MESSAGES.budgetAtLeastOne };
  const allowed = new Set<string>(BUDGET_POLICY_KEYS);
  for (const key of keys) {
    if (!allowed.has(key)) return { ok: false, message: ROLE_MESSAGES.budgetUnknownKey };
  }
  const out: Record<string, number | null> = {};
  for (const key of keys) {
    const value = raw[key];
    if (value === null) {
      out[key] = null;
      continue;
    }
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
      return { ok: false, message: ROLE_MESSAGES.budgetRange };
    }
    const range = budgetKeyRange(key as BudgetPolicyKey);
    if (value < range.min || value > range.max) {
      return { ok: false, message: ROLE_MESSAGES.budgetRange };
    }
    out[key] = value;
  }
  return { ok: true, value: out };
}

export { hasCredentialLike };
