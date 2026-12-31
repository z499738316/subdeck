/*
 * 外部 MCP 工具身份、归一化与映射名（Phase 4 批 7 / F9，Q-02 / R-4 / Q-18）：
 * - 授权键 / prefs 键 / 映射输入统一使用缓存清洗后的 name；上游实际调用名 = originalName || name；
 * - name / callName 均须字符串、非空、长度受限（name ≤128、callName ≤200 码点）、
 *   无控制/不可见/空白字符，任一不满足 → name_invalid；
 * - 映射名 = ext_<serverId>_<normalized>（serverId 正整数无前导零；小写 ASCII，仅 [a-z0-9_]，
 *   折叠连续 _、去首尾 _，不截断、不加哈希后缀，总长 ≤64 且匹配 ^[a-z][a-z0-9_]{1,63}$）；
 *   归一为空/超长 → name_invalid；命中保留内置工具名 → name_conflict。
 */
import {
  EXTERNAL_CACHE_NAME_MAX,
  EXTERNAL_TOOL_NAME_MAX,
  EXTERNAL_TOOL_PREFIX,
  EXTERNAL_WORKBENCH_NAME_MAX,
} from './constants.js';
import { codePointLength, hasControlInvisibleOrWhitespace } from './text.js';

export type ExternalNameIssue = 'name_invalid' | 'name_conflict';

export function isExternalPrefixed(toolName: unknown): boolean {
  return typeof toolName === 'string' && toolName.startsWith(EXTERNAL_TOOL_PREFIX);
}

/** 单个身份名称合法性（Q-02/Q-18）：字符串、1–max 码点、无控制/不可见/空白。 */
export function isValidExternalIdentityName(value: unknown, max: number): boolean {
  if (typeof value !== 'string') return false;
  if (value.length === 0) return false;
  if (codePointLength(value) > max) return false;
  return !hasControlInvisibleOrWhitespace(value);
}

/** 缓存工具标识检查：name（≤128）与 callName=originalName||name（≤200）均合法。 */
export function externalToolNameIssue(name: unknown, callName: unknown): 'name_invalid' | null {
  if (!isValidExternalIdentityName(name, EXTERNAL_CACHE_NAME_MAX)) return 'name_invalid';
  if (!isValidExternalIdentityName(callName, EXTERNAL_TOOL_NAME_MAX)) return 'name_invalid';
  return null;
}

/** 归一化片段：小写 ASCII；非 [a-z0-9_] 转 _；折叠连续 _；去首尾 _。 */
export function normalizeWorkbenchPart(name: string): string {
  const lowered = name.toLowerCase();
  let out = '';
  let lastUnderscore = false;
  for (const ch of lowered) {
    const mapped = /[a-z0-9_]/.test(ch) ? ch : '_';
    if (mapped === '_') {
      if (!lastUnderscore) out += '_';
      lastUnderscore = true;
      continue;
    }
    out += mapped;
    lastUnderscore = false;
  }
  return out.replace(/^_+/, '').replace(/_+$/, '');
}

export type WorkbenchNameResult =
  { ok: true; workbenchName: string } | { ok: false; issue: ExternalNameIssue };

/** 映射名 ext_<serverId>_<normalized>（含名称合法性与内置保留名冲突检查）。 */
export function workbenchToolName(
  serverId: number,
  name: unknown,
  callName?: unknown,
  reservedNames?: ReadonlySet<string>,
): WorkbenchNameResult {
  if (!Number.isInteger(serverId) || serverId <= 0) return { ok: false, issue: 'name_invalid' };
  const effectiveCallName = callName === undefined ? name : callName;
  if (externalToolNameIssue(name, effectiveCallName) !== null) {
    return { ok: false, issue: 'name_invalid' };
  }
  const normalized = normalizeWorkbenchPart(name as string);
  if (!normalized) return { ok: false, issue: 'name_invalid' };
  const full = `${EXTERNAL_TOOL_PREFIX}${serverId}_${normalized}`;
  if (codePointLength(full) > EXTERNAL_WORKBENCH_NAME_MAX) {
    return { ok: false, issue: 'name_invalid' };
  }
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(full)) return { ok: false, issue: 'name_invalid' };
  if (!new RegExp(`^${EXTERNAL_TOOL_PREFIX}[1-9][0-9]*_`).test(full)) {
    return { ok: false, issue: 'name_invalid' };
  }
  if (reservedNames?.has(full)) return { ok: false, issue: 'name_conflict' };
  return { ok: true, workbenchName: full };
}

export interface ParsedWorkbenchName {
  serverId: number;
  part: string;
}

/** 解析映射名（仅形态解析；能否解析到唯一工具由调用方结合缓存/授权判定）。 */
export function parseWorkbenchToolName(toolName: unknown): ParsedWorkbenchName | null {
  if (typeof toolName !== 'string') return null;
  const match = /^ext_([1-9][0-9]*)_([a-z0-9_]+)$/.exec(toolName);
  if (!match) return null;
  const serverId = Number(match[1]);
  if (!Number.isSafeInteger(serverId) || serverId <= 0) return null;
  if (toolName.length > EXTERNAL_WORKBENCH_NAME_MAX) return null;
  return { serverId, part: match[2] };
}
