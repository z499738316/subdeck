/*
 * 计划输入解析与引用封闭校验（Phase 4 批 6；从 plan-create.ts 拆出守文件/函数行数上限）：
 * argsJson / refsJson 封闭 JSON、原型键与深度封闭、槽位与来源白名单、记号一一对应、
 * 顶层键集合 = 能力 input_schema.properties、参数保真检查。
 */
import { CREDENTIAL_PATTERN } from '../knowledge/builder.js';
import {
  hasSensitiveResidue,
  isInvisibleCodePoint,
  sanitizeValue,
} from '../../../shared/version-redaction.js';
import { stableStringify } from '../proposals/audit.js';
import { isPlainArgs } from '../tools/validate.js';
import { ToolDispatchError } from '../tools/types.js';
import {
  PLAN_ARGS_JSON_MAX,
  PLAN_MAX_STEPS,
  PLAN_MESSAGES,
  PLAN_MIN_STEPS,
  PLAN_REFS_JSON_MAX,
  refSlotOf,
} from './constants.js';
import { ProposalValidationError } from '../proposals/proposal-create.js';
import { FAILURE_VALIDATION } from '../proposals/state.js';

export interface ParsedStep {
  toolName: string;
  argsJson: string;
  refsJson?: string;
}

interface RefsInfo {
  entries: Array<{ path: string; step: number }>;
  hasRefs: boolean;
}

export function hasInvisibleText(value: string): boolean {
  for (const ch of value) {
    if (isInvisibleCodePoint(ch.codePointAt(0) ?? 0)) return true;
  }
  return false;
}

function isSafeJsonTree(node: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (node === null) return true;
  if (typeof node === 'string' || typeof node === 'boolean') return true;
  if (typeof node === 'number') return Number.isFinite(node);
  if (Array.isArray(node)) return node.every((item) => isSafeJsonTree(item, depth + 1));
  if (typeof node !== 'object') return false;
  for (const key of Object.keys(node as Record<string, unknown>)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return false;
    if (!isSafeJsonTree((node as Record<string, unknown>)[key], depth + 1)) return false;
  }
  return true;
}

export function parseJsonObjectText(text: string, invalidMessage: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ToolDispatchError('invalid_args', invalidMessage);
  }
  if (!isPlainArgs(parsed) || !isSafeJsonTree(parsed)) {
    throw new ToolDispatchError('invalid_args', invalidMessage);
  }
  return parsed;
}

function isTokenObject(value: unknown): value is Record<string, unknown> {
  return isPlainArgs(value) && Object.hasOwn(value, '$step');
}

function collectTokens(
  node: unknown,
  path: string,
  out: Array<{ path: string; value: Record<string, unknown> }>,
): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => collectTokens(item, `${path}[${index}]`, out));
    return;
  }
  if (!isPlainArgs(node)) return;
  if (isTokenObject(node)) {
    out.push({ path, value: node });
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    collectTokens(child, path === '' ? key : `${path}.${key}`, out);
  }
}

export function readPath(root: Record<string, unknown>, path: string): unknown {
  const segments = path.split('.');
  let cursor: unknown = root;
  for (const segment of segments) {
    if (segment === '') return undefined;
    if (!isPlainArgs(cursor)) return undefined;
    cursor = cursor[segment];
  }
  return cursor;
}

export function cloneWithPath(
  root: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const segments = path.split('.');
  const clone: Record<string, unknown> = { ...root };
  let target: Record<string, unknown> = clone;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    const next = target[segment];
    const nextClone = isPlainArgs(next) ? { ...next } : {};
    target[segment] = nextClone;
    target = nextClone;
  }
  target[segments[segments.length - 1]] = value;
  return clone;
}

function parseOneRef(
  step: ParsedStep,
  stepNo: number,
  allSteps: ParsedStep[],
  args: Record<string, unknown>,
  path: string,
  rawValue: unknown,
): { path: string; step: number } {
  const slot = refSlotOf(step.toolName, path);
  if (!slot) throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidRefs);
  if (!isPlainArgs(rawValue))
    throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidRefs);
  const keys = Object.keys(rawValue);
  const target = rawValue.$step;
  if (keys.length !== 1 || keys[0] !== '$step') {
    throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidRefs);
  }
  if (typeof target !== 'number' || !Number.isInteger(target) || target < 1) {
    throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidRefs);
  }
  if (target >= stepNo) throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidRefs);
  const sourceStep = allSteps[target - 1];
  if (!sourceStep || !slot.sources.includes(sourceStep.toolName)) {
    throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidRefs);
  }
  const argsValue = readPath(args, path);
  if (
    !isPlainArgs(argsValue) ||
    Object.keys(argsValue).length !== 1 ||
    argsValue.$step !== target
  ) {
    throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidRefs);
  }
  return { path, step: target };
}

export function parseRefsForStep(
  step: ParsedStep,
  stepNo: number,
  allSteps: ParsedStep[],
  args: Record<string, unknown>,
): RefsInfo {
  let refsObject: Record<string, unknown> = {};
  if (step.refsJson !== undefined) {
    if (step.refsJson.length > PLAN_REFS_JSON_MAX) {
      throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.refsTooLarge);
    }
    refsObject = parseJsonObjectText(step.refsJson, PLAN_MESSAGES.invalidRefs);
  }
  const entries: Array<{ path: string; step: number }> = [];
  for (const [path, rawValue] of Object.entries(refsObject)) {
    entries.push(parseOneRef(step, stepNo, allSteps, args, path, rawValue));
  }
  const tokens: Array<{ path: string; value: Record<string, unknown> }> = [];
  collectTokens(args, '', tokens);
  for (const token of tokens) {
    const keys = Object.keys(token.value);
    const entry = entries.find((item) => item.path === token.path);
    if (!entry || keys.length !== 1 || keys[0] !== '$step' || token.value.$step !== entry.step) {
      throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidRefs);
    }
  }
  return { entries, hasRefs: entries.length > 0 };
}

export function argsFidelityViolated(args: Record<string, unknown>): boolean {
  const serialized = stableStringify(args);
  if (CREDENTIAL_PATTERN.test(serialized)) return true;
  if (hasSensitiveResidue(serialized)) return true;
  return stableStringify(sanitizeValue(args)) !== serialized;
}

export function assertTopLevelShape(args: Record<string, unknown>, inputSchemaJson: string): void {
  let schema: Record<string, unknown>;
  try {
    schema = JSON.parse(inputSchemaJson || '{}') as Record<string, unknown>;
  } catch {
    return;
  }
  const properties = isPlainArgs(schema.properties) ? Object.keys(schema.properties) : null;
  if (properties === null) return;
  if (Object.keys(args).sort().join(',') !== [...properties].sort().join(',')) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.stepPayloadShape);
  }
}

function parseOneStep(raw: unknown): ParsedStep {
  if (!isPlainArgs(raw)) throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidArgs);
  if (
    Object.keys(raw).some((key) => key !== 'toolName' && key !== 'argsJson' && key !== 'refsJson')
  ) {
    throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidArgs);
  }
  if (typeof raw.toolName !== 'string' || typeof raw.argsJson !== 'string') {
    throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidArgs);
  }
  if (raw.refsJson !== undefined && typeof raw.refsJson !== 'string') {
    throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidRefs);
  }
  if (raw.argsJson.length > PLAN_ARGS_JSON_MAX) {
    throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.argsTooLarge);
  }
  if (raw.refsJson !== undefined && raw.refsJson.length > PLAN_REFS_JSON_MAX) {
    throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.refsTooLarge);
  }
  return {
    toolName: raw.toolName,
    argsJson: raw.argsJson,
    ...(raw.refsJson === undefined ? {} : { refsJson: raw.refsJson }),
  };
}

function parseGoalInput(body: Record<string, unknown>): string {
  if (Object.keys(body).some((key) => key !== 'goal' && key !== 'steps')) {
    throw new ToolDispatchError('invalid_args', PLAN_MESSAGES.invalidArgs);
  }
  const goalRaw = body.goal;
  if (typeof goalRaw !== 'string') {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.invalidGoal);
  }
  const goal = goalRaw.trim();
  if (goal.length < 1 || Array.from(goal).length > 200 || hasInvisibleText(goalRaw)) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.invalidGoal);
  }
  return goal;
}

export function parseStepsInput(body: Record<string, unknown>): {
  goal: string;
  steps: ParsedStep[];
} {
  const goal = parseGoalInput(body);
  if (!Array.isArray(body.steps)) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.stepCount);
  }
  if (body.steps.length < PLAN_MIN_STEPS || body.steps.length > PLAN_MAX_STEPS) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.stepCount);
  }
  return { goal, steps: body.steps.map(parseOneStep) };
}
