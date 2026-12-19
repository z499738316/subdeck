/* L2 manifest 校验公共常量与 configSchema.pattern 安全策略（RE2JS 线性执行 + 安全子集）。 */
import { RE2JS } from 're2js';

export const ID_PATTERN = /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/;
export const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
export const CONFIG_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
// eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
export const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;
export const ALLOWED_PERMISSIONS = new Set([
  'network',
  'allowPrivateNetwork',
  'hostApi',
  'publicHttp',
]);
export const ALLOWED_CONFIG_KEYS = new Set([
  'key',
  'label',
  'type',
  'required',
  'default',
  'placeholder',
  'help',
  'pattern',
  'min',
  'max',
  'options',
]);
export const NETWORK_HOST_PATTERN =
  /^(?:\*|(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)$/i;
export const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;
export const IPV6_PATTERN = /^\[[0-9a-f:.]+\]$/i;

/*
 * configSchema.pattern 安全策略（线性引擎 + 结构白名单）：
 * - 执行引擎固定为 re2js（RE2 线性时间，无回溯）；不使用 JS RegExp 执行；
 * - 结构策略只放行可证明安全、无语义的子集：字面量、正字符类 `[...]`（不含 `^` 取反）、
 *   精确简写 `\d`/`\w`/`\s`、白名单转义、未量化的 `.` 与顶层锚点 `^`/`$`；
 * - 拒绝分组/分支/环视/反向引用/取反字符类/大写简写/未知转义、叠加或惰性量词、
 *   非法/空字符类、`?` 之外的量词修饰、长度 >200 与非法边界（>200 / min>max / 0,0）；
 * - 任一变长量词后只能是结尾、锚点或字符集精确不相交的固定宽度原子；
 * - 限制长度 200、输入 1000、token 128、变长量词 10。任何未知构造 fail-closed。
 */
interface CharRange {
  lo: number;
  hi: number;
}
type CharSet = CharRange[];

const MAX_CHAR = 0xffff;
const DIGIT_SET: CharSet = [{ lo: 0x30, hi: 0x39 }];
const WORD_SET: CharSet = normalizeSet([
  DIGIT_SET[0],
  { lo: 0x41, hi: 0x5a },
  { lo: 0x5f, hi: 0x5f },
  { lo: 0x61, hi: 0x7a },
]);
// ECMAScript WhiteSpace + LineTerminator（无 u 标志、单代码单元匹配的精确集合）。
const SPACE_SET: CharSet = normalizeSet([
  { lo: 0x09, hi: 0x0d },
  { lo: 0x20, hi: 0x20 },
  { lo: 0xa0, hi: 0xa0 },
  { lo: 0x1680, hi: 0x1680 },
  { lo: 0x2000, hi: 0x200a },
  { lo: 0x2028, hi: 0x2029 },
  { lo: 0x202f, hi: 0x202f },
  { lo: 0x205f, hi: 0x205f },
  { lo: 0x3000, hi: 0x3000 },
  { lo: 0xfeff, hi: 0xfeff },
]);
// 无 s 标志的 `.` 精确匹配集合：BMP 除 LF/CR/LS/PS（U+000A/U+000D/U+2028/U+2029）外。
const DOT_SET: CharSet = normalizeSet([
  { lo: 0x00, hi: 0x09 },
  { lo: 0x0b, hi: 0x0c },
  { lo: 0x0e, hi: 0x2027 },
  { lo: 0x202a, hi: MAX_CHAR },
]);

interface PatternToken {
  kind: 'anchor' | 'atom';
  variadic: boolean;
  charSet: CharSet;
}
interface PatternState {
  index: number;
  tokens: number;
  variadic: number;
}
const MAX_PATTERN_LENGTH = 200;
const MAX_PATTERN_INPUT = 1000;
const MAX_PATTERN_TOKENS = 128;
const MAX_PATTERN_VARIADIC = 10;
const MAX_QUANTIFIER_BOUND = 200;
const LITERAL_ESCAPES = new Set('.\\-+*?^$()[]{}|/');
const CONTROL_ESCAPES: Readonly<Record<string, number>> = Object.freeze({
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  f: 0x0c,
});
const COMPILED_CACHE = new Map<string, RE2JS>();
const MAX_COMPILED_CACHE = 64;

function normalizeSet(ranges: CharRange[]): CharSet {
  const sorted = ranges
    .filter((item) => item.lo <= item.hi)
    .map((item) => ({ lo: Math.max(0, item.lo), hi: Math.min(MAX_CHAR, item.hi) }))
    .sort((a, b) => a.lo - b.lo || a.hi - b.hi);
  const out: CharSet = [];
  for (const item of sorted) {
    const last = out[out.length - 1];
    if (last && item.lo <= last.hi + 1) last.hi = Math.max(last.hi, item.hi);
    else out.push({ ...item });
  }
  return out;
}

function setsOverlap(left: CharSet, right: CharSet): boolean {
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const a = left[i];
    const b = right[j];
    if (a.hi < b.lo) i += 1;
    else if (b.hi < a.lo) j += 1;
    else return true;
  }
  return false;
}

function failPattern(): never {
  throw new Error('unsafe pattern');
}

function shorthandSet(letter: string): CharSet {
  if (letter === 'd') return DIGIT_SET;
  if (letter === 'w') return WORD_SET;
  if (letter === 's') return SPACE_SET;
  return failPattern();
}

function isForbiddenUnit(code: number): boolean {
  return code <= 0x1f || code === 0x7f || (code >= 0xd800 && code <= 0xdfff);
}

interface ClassUnit {
  code?: number;
  set?: CharSet;
}

function readEscapeUnit(pattern: string, state: PatternState): ClassUnit {
  const next = pattern[state.index + 1];
  if (!next) failPattern();
  if (next === 'd' || next === 'w' || next === 's') {
    state.index += 2;
    return { set: shorthandSet(next) };
  }
  if (next === 'D' || next === 'W' || next === 'S') failPattern();
  const controlCode = CONTROL_ESCAPES[next];
  if (controlCode !== undefined) {
    state.index += 2;
    return { code: controlCode };
  }
  if (!LITERAL_ESCAPES.has(next)) failPattern();
  state.index += 2;
  return { code: next.charCodeAt(0) };
}

function parseClass(pattern: string, state: PatternState): PatternToken {
  state.index += 1; // [
  if (pattern[state.index] === '^') failPattern();
  const ranges: CharRange[] = [];
  let count = 0;
  let closed = false;
  while (state.index < pattern.length) {
    const ch = pattern[state.index];
    if (ch === ']') {
      state.index += 1;
      closed = true;
      break;
    }
    if (ch === '[' || ch === '&') failPattern();
    const start = ch === '\\' ? readEscapeUnit(pattern, state) : readClassChar(pattern, state);
    if (start.set) {
      if (pattern[state.index] === '-' && pattern[state.index + 1] !== ']') failPattern();
      ranges.push(...start.set);
      count += 1;
      continue;
    }
    const code = start.code as number;
    const nextChar = pattern[state.index];
    const afterNext = pattern[state.index + 1];
    if (nextChar === '-' && afterNext !== ']' && afterNext !== undefined) {
      state.index += 1;
      const end =
        pattern[state.index] === '\\'
          ? readEscapeUnit(pattern, state)
          : readClassChar(pattern, state);
      if (end.code === undefined || end.code < code) failPattern();
      ranges.push({ lo: code, hi: end.code });
    } else {
      ranges.push({ lo: code, hi: code });
    }
    count += 1;
  }
  if (!closed || count === 0) failPattern();
  const set = normalizeSet(ranges);
  if (set.length === 0) failPattern();
  return { kind: 'atom', variadic: false, charSet: set };
}

function readClassChar(pattern: string, state: PatternState): ClassUnit {
  const ch = pattern[state.index];
  if (ch === undefined) failPattern();
  const code = ch.charCodeAt(0);
  if (isForbiddenUnit(code)) failPattern();
  state.index += 1;
  return { code };
}

function parseEscape(pattern: string, state: PatternState): PatternToken {
  const unit = readEscapeUnit(pattern, state);
  if (unit.set) return { kind: 'atom', variadic: false, charSet: unit.set };
  const code = unit.code as number;
  return { kind: 'atom', variadic: false, charSet: [{ lo: code, hi: code }] };
}

function parseAtom(pattern: string, state: PatternState): PatternToken {
  const ch = pattern[state.index];
  if (ch === undefined) failPattern();
  if (ch === '^' || ch === '$') {
    state.index += 1;
    return { kind: 'anchor', variadic: false, charSet: [] };
  }
  if (ch === '[') return parseClass(pattern, state);
  if (ch === '\\') return parseEscape(pattern, state);
  if (ch === '.') {
    state.index += 1;
    return { kind: 'atom', variadic: false, charSet: DOT_SET };
  }
  if ('()|*+?{}]'.includes(ch)) failPattern();
  const code = ch.charCodeAt(0);
  if (isForbiddenUnit(code)) failPattern();
  state.index += 1;
  return { kind: 'atom', variadic: false, charSet: [{ lo: code, hi: code }] };
}

function parseQuantifier(pattern: string, state: PatternState, atom: PatternToken): boolean {
  const ch = pattern[state.index];
  if (ch === undefined) return false;
  if ('*+?{'.includes(ch) && atom.kind === 'anchor') failPattern();
  let variadic = true;
  if (ch === '*' || ch === '+' || ch === '?') {
    state.index += 1;
    if (pattern[state.index] === '?') failPattern();
  } else if (ch === '{') {
    const match = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(state.index));
    if (!match) failPattern();
    const min = Number(match[1]);
    const hasComma = match[0].includes(',');
    const max = hasComma ? (match[2] === '' ? Infinity : Number(match[2])) : min;
    if (
      !Number.isInteger(min) ||
      min < 0 ||
      min > MAX_QUANTIFIER_BOUND ||
      (max !== Infinity && (!Number.isInteger(max) || max < min || max > MAX_QUANTIFIER_BOUND)) ||
      (min === 0 && max === 0)
    ) {
      failPattern();
    }
    state.index += match[0].length;
    if (pattern[state.index] === '?') failPattern();
    variadic = max === Infinity || max > min;
  } else {
    return false;
  }
  const next = pattern[state.index];
  if (next === '*' || next === '+' || next === '?' || next === '{') failPattern();
  if (variadic) {
    atom.variadic = true;
    state.variadic += 1;
    if (state.variadic > MAX_PATTERN_VARIADIC) failPattern();
  }
  return true;
}

function parseTokens(pattern: string): PatternToken[] {
  const state: PatternState = { index: 0, tokens: 0, variadic: 0 };
  const tokens: PatternToken[] = [];
  while (state.index < pattern.length) {
    const ch = pattern[state.index];
    if (ch === ')' || ch === '|') failPattern();
    const token = parseAtom(pattern, state);
    parseQuantifier(pattern, state, token);
    state.tokens += 1;
    if (state.tokens > MAX_PATTERN_TOKENS) failPattern();
    tokens.push(token);
  }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.variadic) continue;
    const next = tokens[index + 1];
    if (!next || next.kind === 'anchor') continue;
    if (next.variadic || setsOverlap(token.charSet, next.charSet)) failPattern();
  }
  return tokens;
}

function compileSafePattern(pattern: string): RE2JS | null {
  if (typeof pattern !== 'string' || pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) {
    return null;
  }
  const cached = COMPILED_CACHE.get(pattern);
  if (cached) return cached;
  try {
    const tokens = parseTokens(pattern);
    if (tokens.length === 0) return null;
    const compiled = RE2JS.compile(pattern);
    if (COMPILED_CACHE.size >= MAX_COMPILED_CACHE) {
      const oldest = COMPILED_CACHE.keys().next().value;
      if (oldest !== undefined) COMPILED_CACHE.delete(oldest);
    }
    COMPILED_CACHE.set(pattern, compiled);
    return compiled;
  } catch {
    return null;
  }
}

export function isSafeConfigPattern(pattern: string): boolean {
  return compileSafePattern(pattern) !== null;
}

export function configPatternMatches(pattern: string, value: string): boolean {
  if (typeof value !== 'string' || value.length > MAX_PATTERN_INPUT) return false;
  const compiled = compileSafePattern(pattern);
  if (!compiled) return false;
  try {
    return compiled.test(value);
  } catch {
    return false;
  }
}
