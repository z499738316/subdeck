import {
  isToolUnavailable,
  readOnlyHintOf,
  toolKey,
  type EnabledMap,
  type ToolEntry,
} from './tools-model';

/*
 * 只读判定与只读预设（2.5.0）。
 *
 * 判定顺序（与 02-ui §2.4 一致）：
 * 1. annotations.readOnlyHint 为布尔值即权威：true=declared，false=none；
 * 2. 无注解但 riskKind 为内置风险类：read=declared，network/write=none；
 * 3. 其余按名称分段推断，精确词元匹配，避免 target/widget 等子串误判；
 * 4. 未命中=none。
 *
 * 预设只改草稿，不改变调用权限，也不用于试调用免确认。
 */

export type ReadOnlyState = 'declared' | 'inferred' | 'none';

const READ_TOKENS = new Set([
  'get',
  'list',
  'search',
  'read',
  'fetch',
  'inspect',
  'query',
  'describe',
  'status',
  'find',
  'lookup',
]);

const WRITE_TOKENS = new Set([
  'create',
  'add',
  'update',
  'set',
  'delete',
  'remove',
  'write',
  'exec',
  'execute',
  'run',
  'apply',
  'publish',
  'send',
  'upload',
  'import',
  'merge',
  'reset',
  'restart',
  'stop',
  'start',
  'rename',
  'install',
  'drop',
  'clear',
]);

/** 名称按 `_`、`-`、`.` 与驼峰拆分；只用于精确词元匹配。 */
export function nameTokens(name: string): string[] {
  return String(name || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .split(/[_\-.]/)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
}

function destructiveHintIsTrue(annotations: unknown): boolean {
  if (!annotations || typeof annotations !== 'object' || Array.isArray(annotations)) return false;
  return (annotations as Record<string, unknown>).destructiveHint === true;
}

export function readOnlyState(tool: ToolEntry): ReadOnlyState {
  const hint = readOnlyHintOf(tool.annotations);
  // Phase 4 批 7（R-3）：严格双条件——readOnlyHint===true 且 destructiveHint!==true 才「上游只读」；
  // readOnlyHint===true 且 destructiveHint===true 降为无声明（不回退名称推断）；非布尔行为不变。
  if (hint === true) return destructiveHintIsTrue(tool.annotations) ? 'none' : 'declared';
  if (hint === false) return 'none';
  if (tool.riskKind === 'read') return 'declared';
  if (tool.riskKind === 'network' || tool.riskKind === 'write') return 'none';
  const tokens = nameTokens(tool.toolName || tool.name);
  const hasRead = tokens.some((token) => READ_TOKENS.has(token));
  const hasWrite = tokens.some((token) => WRITE_TOKENS.has(token));
  return hasRead && !hasWrite ? 'inferred' : 'none';
}

export interface ReadOnlyPreset {
  draft: EnabledMap;
  declared: number;
  inferred: number;
  selected: number;
  unavailable: number;
}

/** 整个草稿重置：declared + inferred 选中；显式 false 与未识别一律关闭。 */
export function buildReadOnlyPreset(tools: ToolEntry[]): ReadOnlyPreset {
  const draft: EnabledMap = {};
  let declared = 0;
  let inferred = 0;
  let unavailable = 0;
  for (const tool of tools) {
    const state = readOnlyState(tool);
    const selected = state !== 'none';
    draft[toolKey(tool)] = selected;
    if (!selected) continue;
    if (state === 'declared') declared += 1;
    else inferred += 1;
    if (isToolUnavailable(tool)) unavailable += 1;
  }
  return { draft, declared, inferred, selected: declared + inferred, unavailable };
}
