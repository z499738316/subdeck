/*
 * 自然语言指定角色解析（Phase 4 批 5，01 §4.1-d；纯字符串确定性处理，不调用模型）：
 * - 只解析当前用户消息原文（调用方只传 input.input）；不做 Unicode 归一化 / 不可见字符剥离；
 * - 规则 A（句首 / 分句首）：引导词 + 可选空白 / 成对引号 + 角色名 + 可选「的」+ 边界；
 * - 规则 B（句中）：用|以|从|拿 … 视角|身份（跨度内可出现多个角色名，用于多角色冲突判定）；
 *   或 切换到|切换成|换成|换到 + 角色名 + 边界；
 * - 否定守卫：引导词之前紧邻否定词（中间仅空白）或「不 / 别 / 不想」+ 用 连用 → 不计入；
 * - 候选名按名称长度降序精确匹配，不使用库内名称构造 RegExp。
 */

export interface RoleNameEntry {
  name: string;
  enabled: boolean;
}

const RULE_A_GUIDES = Object.freeze([
  '切换到',
  '切换成',
  '换成',
  '换到',
  '使用',
  '用',
  '以',
  '请',
  '让',
  '换',
]);
const SWITCH_GUIDES = Object.freeze(['切换到', '切换成', '换成', '换到']);
const SPAN_GUIDES = Object.freeze(['用', '以', '从', '拿']);
const ROLE_SUFFIXES = Object.freeze([
  '视角',
  '身份',
  '角色',
  '模式',
  '来',
  '去',
  '帮我',
  '看看',
  '看一下',
  '看下',
  '检查',
  '分析',
  '回答',
  '处理',
  '审一下',
  '过一遍',
  // AC-03 正例「让翻译助手翻译这段话」需要动作后缀（冻结词表外的补充，见 03-dev.md）。
  '翻译',
]);
const SPAN_SUFFIXES = Object.freeze(['视角', '身份']);
const NEGATION_WORDS = Object.freeze(['不要', '别', '不用', '不想', '禁止', '停止', '取消']);
/** 「别」作为复合词尾（分别 / 特别 / 识别等）时不算否定词。 */
const BI_COMPOUND_PREFIX = new Set([
  '分',
  '特',
  '识',
  '区',
  '类',
  '性',
  '个',
  '告',
  '差',
  '级',
  '派',
  '鉴',
  '辨',
  '离',
  '别',
  '惜',
  '诀',
  '永',
  '送',
  '道',
  '判',
]);
const PUNCTUATION = new Set([
  '，',
  ',',
  '。',
  '.',
  '；',
  ';',
  '！',
  '!',
  '？',
  '?',
  '、',
  '：',
  ':',
  '（',
  '(',
  '）',
  ')',
  '【',
  '】',
  '—',
  '…',
  '\n',
  '\r',
]);
const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['「', '」'],
  ['“', '”'],
  ['"', '"'],
];

function isSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\u3000' || ch === '\r' || ch === '\n';
}

function isPunct(ch: string | undefined): boolean {
  return ch !== undefined && PUNCTUATION.has(ch);
}

/** 去掉首尾成对引号（仅一层；用于规则 A 的从句/整句开头）。 */
function stripPairedQuotes(text: string): string {
  const trimmed = text.trim();
  for (const [open, close] of QUOTE_PAIRS) {
    if (
      trimmed.length >= 2 &&
      trimmed.startsWith(open) &&
      trimmed.endsWith(close) &&
      trimmed.indexOf(close, open.length) === trimmed.length - close.length
    ) {
      return trimmed.slice(open.length, trimmed.length - close.length);
    }
  }
  return trimmed;
}

/** 在 pos 处尝试读取成对引号包裹的角色名；返回匹配后的位置与名称。 */
function matchNameAt(
  text: string,
  pos: number,
  namesDesc: readonly string[],
): { name: string; end: number } | null {
  for (let quoteIndex = -1; quoteIndex < QUOTE_PAIRS.length; quoteIndex += 1) {
    let cursor = pos;
    let closing = '';
    if (quoteIndex >= 0) {
      const [open, close] = QUOTE_PAIRS[quoteIndex];
      if (text[cursor] !== open) continue;
      cursor += 1;
      closing = close;
    }
    for (const name of namesDesc) {
      if (!text.startsWith(name, cursor)) continue;
      let end = cursor + name.length;
      if (closing) {
        if (text[end] !== closing) continue;
        end += 1;
      }
      return { name, end };
    }
  }
  return null;
}

function skipSpaces(text: string, pos: number): number {
  let cursor = pos;
  while (cursor < text.length && isSpace(text[cursor])) cursor += 1;
  return cursor;
}

/** 边界：结束、标点 / 空白、或后缀词之一。 */
function validBoundary(text: string, pos: number): boolean {
  if (pos >= text.length) return true;
  const ch = text[pos];
  if (isSpace(ch) || isPunct(ch)) return true;
  const rest = text.slice(pos);
  return ROLE_SUFFIXES.some((suffix) => rest.startsWith(suffix));
}

function endsWithNegation(prefix: string): boolean {
  for (const word of NEGATION_WORDS) {
    if (!prefix.endsWith(word)) continue;
    if (word === '别') {
      const prev = prefix.length > 1 ? prefix[prefix.length - 2] : '';
      if (prev && BI_COMPOUND_PREFIX.has(prev)) continue;
    }
    return true;
  }
  return false;
}

const QUESTION_TAILS = Object.freeze(['能不能', '是不是', '要不要', '可不可以', '能否', '是否']);
const USE_NEGATION_PREFIXES = Object.freeze(['不能', '无需', '无须', '不必', '别再', '不是']);

function isQuestionPrefix(prefix: string): boolean {
  return QUESTION_TAILS.some((tail) => prefix.endsWith(tail));
}

function isNegated(text: string, guideStart: number, guide: string): boolean {
  let end = guideStart;
  while (end > 0 && isSpace(text[end - 1])) end -= 1;
  if (end === 0) return false;
  const prefix = text.slice(0, end);
  // 先归一「使用」形态：guide 为 用 且前缀末尾为 使 时剥去，再判断疑问/否定，
  // 避免「能不能使用…」「是不是使用…」在剥 使 前被疑问判断漏过或被误判。
  const effective = guide === '用' && prefix.endsWith('使') ? prefix.slice(0, -1) : prefix;
  // 疑问结构「能不能 / 是不是 / 要不要 / 可不可以」不是否定（避免误伤指定）。
  if (isQuestionPrefix(effective)) return false;
  if (endsWithNegation(effective)) return true;
  // 引导词与否定组合（「不用」「别用」「不想用」「不能用」「无需用」「无须用」「不必用」
  // 「别再用」「不是用」；使用 中 用 前的 使 已纳入 effective）。
  if (guide === '用' || guide === '使用') {
    if (USE_NEGATION_PREFIXES.some((word) => effective.endsWith(word))) return true;
    if (effective.endsWith('不') || effective.endsWith('不想')) return true;
    if (effective.endsWith('别')) {
      const prev = effective.length > 1 ? effective[effective.length - 2] : '';
      if (!prev || !BI_COMPOUND_PREFIX.has(prev)) return true;
    }
  }
  return false;
}

interface Match {
  name: string;
  guideStart: number;
  guide: string;
}

/** 规则 A：分句首（按标点分句）尝试引导词 + 角色名 + 边界。 */
function collectRuleA(text: string, namesDesc: readonly string[], out: Match[]): void {
  let clauseStart = 0;
  for (let index = 0; index <= text.length; index += 1) {
    const atEnd = index === text.length;
    if (!atEnd && !isPunct(text[index])) continue;
    const clause = text.slice(clauseStart, index);
    const leading = clause.length - clause.trimStart().length;
    const trimmed = stripPairedQuotes(clause);
    if (trimmed) {
      for (const guide of RULE_A_GUIDES) {
        if (!trimmed.startsWith(guide)) continue;
        let pos = guide.length;
        while (pos < trimmed.length && isSpace(trimmed[pos])) pos += 1;
        const matched = matchNameAt(trimmed, pos, namesDesc);
        if (!matched) continue;
        let after = matched.end;
        if (trimmed[after] === '的') after += 1;
        if (!validBoundary(trimmed, after)) continue;
        out.push({ name: matched.name, guideStart: clauseStart + leading, guide });
        break;
      }
    }
    clauseStart = index + 1;
  }
}

/** 规则 B 第一式：引导词 … 视角 / 身份 的跨度内出现的全部角色名。 */
function collectSpanMatches(text: string, namesDesc: readonly string[], out: Match[]): void {
  for (let index = 0; index < text.length; index += 1) {
    for (const guide of SPAN_GUIDES) {
      if (!text.startsWith(guide, index)) continue;
      // 避免「使用」「不用」等误定位：若前一个字符与本引导词可构成更长词（如 使+用），
      // 仍按字面扫描引导词；否定守卫会处理否定连用。
      let cursor = skipSpaces(text, index + guide.length);
      // 可选成对引号起始
      let closing = '';
      for (const [open, close] of QUOTE_PAIRS) {
        if (text[cursor] === open) {
          closing = close;
          cursor += 1;
          break;
        }
      }
      // 在同一分句内寻找最近的 视角 / 身份 结束位置（跨度有界，避免长文本二次扫描）
      let spanEnd = -1;
      const scanLimit = Math.min(text.length, cursor + 200);
      for (let scan = cursor; scan < scanLimit; scan += 1) {
        if (isPunct(text[scan])) break;
        if (SPAN_SUFFIXES.some((suffix) => text.startsWith(suffix, scan))) {
          spanEnd = scan;
          break;
        }
      }
      if (spanEnd < 0) continue;
      const span = text.slice(cursor, spanEnd);
      const names = extractNames(span, namesDesc);
      if (names.length === 0) continue;
      if (closing && !span.includes(closing)) {
        // 引号未闭合则不视为指定短语
        continue;
      }
      for (const name of names) out.push({ name, guideStart: index, guide });
      index += guide.length - 1;
      break;
    }
  }
}

function extractNames(span: string, namesDesc: readonly string[]): string[] {
  const names: string[] = [];
  let index = 0;
  while (index < span.length) {
    let matched = '';
    for (const name of namesDesc) {
      if (span.startsWith(name, index)) {
        matched = name;
        break;
      }
    }
    if (matched) {
      if (!names.includes(matched)) names.push(matched);
      index += matched.length;
    } else {
      index += 1;
    }
  }
  return names;
}

/** 规则 B 第二式：切换类引导词 + 角色名 + 边界（任意位置）。 */
function collectSwitchMatches(text: string, namesDesc: readonly string[], out: Match[]): void {
  for (let index = 0; index < text.length; index += 1) {
    for (const guide of SWITCH_GUIDES) {
      if (!text.startsWith(guide, index)) continue;
      const pos = skipSpaces(text, index + guide.length);
      const matched = matchNameAt(text, pos, namesDesc);
      if (!matched) continue;
      let after = matched.end;
      // 引号包裹时 matchNameAt 已消费闭合引号；否则处理可选「的」
      const quoted = matched.end > pos + matched.name.length;
      if (!quoted && text[after] === '的') after += 1;
      if (!validBoundary(text, after)) continue;
      out.push({ name: matched.name, guideStart: index, guide });
      index += guide.length - 1;
      break;
    }
  }
}

export type SpecifiedResult =
  { kind: 'none' } | { kind: 'ambiguous' } | { kind: 'role'; name: string; enabled: boolean };

/** 解析当前用户消息中的自然语言指定角色（纯函数）。 */
export function parseSpecifiedAgent(
  input: string,
  roles: readonly RoleNameEntry[],
): SpecifiedResult {
  if (typeof input !== 'string' || !input.trim() || roles.length === 0) return { kind: 'none' };
  const namesDesc = roles
    .map((role) => role.name)
    .filter((name) => typeof name === 'string' && name.length > 0)
    .sort((a, b) => b.length - a.length);
  const matches: Match[] = [];
  collectRuleA(input, namesDesc, matches);
  collectSpanMatches(input, namesDesc, matches);
  collectSwitchMatches(input, namesDesc, matches);
  const candidates = new Set<string>();
  for (const match of matches) {
    if (isNegated(input, match.guideStart, match.guide)) continue;
    candidates.add(match.name);
  }
  if (candidates.size === 0) return { kind: 'none' };
  if (candidates.size > 1) return { kind: 'ambiguous' };
  const [name] = [...candidates];
  const role = roles.find((item) => item.name === name);
  return role ? { kind: 'role', name, enabled: role.enabled === true } : { kind: 'none' };
}
