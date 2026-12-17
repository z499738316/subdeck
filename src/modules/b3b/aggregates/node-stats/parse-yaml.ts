/*
 * 受限 YAML 解析（4.9.0）：只读取顶层 proxies 数组，覆盖 Sub-Store 常见输出。
 * 支持：块式/流式、单双引号、行内/整行注释、CRLF/BOM、中文/emoji 名称。
 * 不支持（一律 parse_failed，不返回部分计数）：锚点/别名/合并键、多文档、
 * 标签、块标量、制表符缩进、非数组 proxies、数组项非映射或缺 type。
 * 解析按步让出事件循环，配合 deadline 实现超时；不修改输入正文。
 */

export class NodeStatsParseError extends Error {
  declare name: string;
  declare code: string;
  constructor(message: string, code = 'parse_failed') {
    super(message);
    this.name = 'NodeStatsParseError';
    this.code = code;
  }
}

const MAX_DEPTH = 32;
const YIELD_EVERY = 256;
export const MAX_YAML_INPUT_BYTES = 5 * 1024 * 1024;

type Checkpoint = () => unknown | Promise<unknown>;

interface ValueState {
  steps: number;
  checkpoint?: Checkpoint;
}

interface FlowState {
  text: string;
  pos: number;
  steps: number;
  checkpoint?: Checkpoint;
}

interface YamlLine {
  indent: number;
  content: string;
}

interface KeyValuePair {
  key: string;
  value: string;
}

function fail(message: string): never {
  throw new NodeStatsParseError(message);
}

function assertSafeKey(key: string): void {
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') fail('非法键名');
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function isQuote(char: string): boolean {
  return char === "'" || char === '"';
}

/** 去掉引号外的行内注释：`#` 必须是行首或前一个字符是空白。 */
function stripComment(line: string): string {
  let quote = '';
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote) {
      if (quote === '"' && char === '\\') index += 1;
      else if (char === quote) {
        if (quote === "'" && line[index + 1] === "'") index += 1;
        else quote = '';
      }
      continue;
    }
    if (isQuote(char)) quote = char;
    else if (char === '#' && (index === 0 || /\s/.test(line[index - 1]))) {
      return line.slice(0, index);
    }
  }
  return line;
}

function toLines(text: unknown): YamlLine[] {
  const normalized = stripBom(String(text ?? '')).replace(/\r\n?/g, '\n');
  const lines: YamlLine[] = [];
  for (const raw of normalized.split('\n')) {
    const leading = raw.match(/^[ \t]*/)?.[0] ?? '';
    if (leading.includes('\t')) fail('制表符缩进');
    const content = stripComment(raw.slice(leading.length)).trim();
    if (!content) continue;
    if (content === '---' || content.startsWith('--- ') || content === '...') {
      fail('多文档');
    }
    lines.push({ indent: leading.length, content });
  }
  return lines;
}

function unquote(text: string): string | null {
  const trimmed = text.trim();
  const quote = trimmed[0];
  if (!isQuote(quote)) return null;
  if (trimmed.length < 2 || trimmed[trimmed.length - 1] !== quote) return null;
  const inner = trimmed.slice(1, -1);
  if (quote === "'") return inner.replace(/''/g, "'");
  try {
    return JSON.parse(trimmed);
  } catch {
    return fail('双引号字符串无法解析');
  }
}

function parsePlain(text: string): string | boolean | null {
  const value = text.trim();
  if (!value) return null;
  if (value === '~' || /^null$/i.test(value)) return null;
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  return value;
}

function assertSupportedScalar(text: unknown): void {
  const first = String(text).trim()[0] || '';
  if (first === '&' || first === '*') fail('锚点/别名');
  if (first === '!') fail('标签');
  if (first === '|' || first === '>') fail('块标量');
}

function parseScalar(text: string): string | boolean | null {
  assertSupportedScalar(text);
  const quoted = unquote(text);
  return quoted === null ? parsePlain(text) : quoted;
}

async function tick(state: ValueState): Promise<void> {
  state.steps += 1;
  if (state.steps % YIELD_EVERY !== 0) return;
  if (typeof state.checkpoint === 'function') await state.checkpoint();
}

function skipSpaces(state: FlowState): void {
  while (state.pos < state.text.length && /\s/.test(state.text[state.pos])) state.pos += 1;
}

function parseFlowQuoted(state: FlowState): string {
  const quote = state.text[state.pos];
  const start = state.pos;
  let end = state.pos + 1;
  let result = '';
  while (end < state.text.length) {
    const char = state.text[end];
    if (quote === "'" && char === "'" && state.text[end + 1] === "'") {
      result += "'";
      end += 2;
      continue;
    }
    if (quote === '"' && char === '\\') {
      end += 2;
      continue;
    }
    if (char === quote) {
      state.pos = end + 1;
      if (quote === "'") return result;
      try {
        return JSON.parse(state.text.slice(start, end + 1));
      } catch {
        return fail('双引号字符串无法解析');
      }
    }
    result += char;
    end += 1;
  }
  fail('引号未闭合');
  return '';
}

async function parseFlowValue(state: FlowState, depth = 0): Promise<unknown> {
  if (depth > MAX_DEPTH) fail('嵌套过深');
  skipSpaces(state);
  await tick(state);
  const char = state.text[state.pos];
  if (char === '[') return parseFlowSequence(state, depth + 1);
  if (char === '{') return parseFlowMapping(state, depth + 1);
  if (isQuote(char)) return parseFlowQuoted(state);
  if (char === undefined) fail('流式值缺失');
  if (char === '&' || char === '*' || char === '!' || char === '|' || char === '>') {
    fail('不支持的流式标量');
  }
  let end = state.pos;
  while (end < state.text.length && !',]}'.includes(state.text[end])) end += 1;
  const raw = state.text.slice(state.pos, end);
  state.pos = end;
  return parseScalar(raw);
}

async function parseFlowSequence(state: FlowState, depth: number): Promise<unknown[]> {
  state.pos += 1;
  const items: unknown[] = [];
  for (;;) {
    skipSpaces(state);
    await tick(state);
    if (state.text[state.pos] === ']') {
      state.pos += 1;
      return items;
    }
    items.push(await parseFlowValue(state, depth));
    skipSpaces(state);
    if (state.text[state.pos] === ',') {
      state.pos += 1;
      continue;
    }
    if (state.text[state.pos] === ']') {
      state.pos += 1;
      return items;
    }
    fail('流式数组分隔符异常');
  }
}

async function parseFlowKey(state: FlowState): Promise<string> {
  skipSpaces(state);
  const char = state.text[state.pos];
  if (isQuote(char)) return String(parseFlowQuoted(state));
  let end = state.pos;
  while (end < state.text.length && !':,}'.includes(state.text[end])) end += 1;
  const key = state.text.slice(state.pos, end).trim();
  state.pos = end;
  if (!key) fail('流式映射键为空');
  return key;
}

async function parseFlowMapping(state: FlowState, depth: number): Promise<Record<string, unknown>> {
  state.pos += 1;
  const result: Record<string, unknown> = {};
  const seen = new Set<string>();
  for (;;) {
    skipSpaces(state);
    await tick(state);
    if (state.text[state.pos] === '}') {
      state.pos += 1;
      return result;
    }
    const key = await parseFlowKey(state);
    assertSafeKey(key);
    if (seen.has(key)) fail('映射键重复');
    seen.add(key);
    skipSpaces(state);
    if (state.text[state.pos] !== ':') fail('流式映射缺少冒号');
    state.pos += 1;
    if (key === '<<') fail('合并键');
    result[key] = await parseFlowValue(state, depth);
    skipSpaces(state);
    if (state.text[state.pos] === ',') {
      state.pos += 1;
      continue;
    }
    if (state.text[state.pos] === '}') {
      state.pos += 1;
      return result;
    }
    fail('流式映射分隔符异常');
  }
}

async function parseFlow(text: unknown, checkpoint?: Checkpoint): Promise<unknown> {
  const state: FlowState = { text: String(text).trim(), pos: 0, steps: 0, checkpoint };
  const value = await parseFlowValue(state);
  skipSpaces(state);
  if (state.pos < state.text.length) fail('流式值后存在多余内容');
  return value;
}

/** 找到引号外的第一个 `: `（键值分隔）。 */
function splitKeyValue(content: string): KeyValuePair | null {
  let quote = '';
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    if (quote) {
      if (quote === '"' && char === '\\') index += 1;
      else if (char === quote) {
        if (quote === "'" && content[index + 1] === "'") index += 1;
        else quote = '';
      }
      continue;
    }
    if (isQuote(char)) quote = char;
    else if (char === ':' && (index + 1 === content.length || /\s/.test(content[index + 1]))) {
      const key = content
        .slice(0, index)
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2');
      if (!key) fail('空键');
      return { key, value: content.slice(index + 1).trim() };
    }
  }
  return null;
}

function isItem(content: string): boolean {
  return content === '-' || content.startsWith('- ');
}

function skipBlanks(lines: YamlLine[], index: number): number {
  let next = index;
  while (next < lines.length && !lines[next].content) next += 1;
  return next;
}

async function assignPair(
  result: Record<string, unknown>,
  pair: KeyValuePair,
  lines: YamlLine[],
  index: number,
  indent: number,
  state: ValueState,
  depth: number,
): Promise<number> {
  if (pair.key === '<<') fail('合并键');
  if (pair.value !== '') {
    result[pair.key] = await parseValue(pair.value, state);
    return index;
  }
  const next = skipBlanks(lines, index);
  if (next < lines.length && lines[next].indent > indent) {
    const parsed = await parseNode(lines, next, lines[next].indent, state, depth + 1);
    result[pair.key] = parsed.value;
    return parsed.next;
  }
  result[pair.key] = null;
  return index;
}

async function parseMappingItem(
  lines: YamlLine[],
  index: number,
  indent: number,
  firstPair: KeyValuePair,
  state: ValueState,
  depth: number,
): Promise<{ value: Record<string, unknown>; next: number }> {
  const result: Record<string, unknown> = {};
  assertSafeKey(firstPair.key);
  const seen = new Set<string>([firstPair.key]);
  const current = await assignPair(result, firstPair, lines, index, indent, state, depth);
  return parseMappingInto(result, lines, current, indent, state, seen, depth);
}

async function parseMappingInto(
  result: Record<string, unknown>,
  lines: YamlLine[],
  index: number,
  indent: number,
  state: ValueState,
  seen: Set<string> = new Set<string>(),
  depth = 0,
): Promise<{ value: Record<string, unknown>; next: number }> {
  let current = index;
  while (current < lines.length) {
    const line = lines[current];
    if (line.indent < indent) break;
    if (line.indent > indent) fail('缩进异常');
    if (isItem(line.content)) fail('映射中出现数组项');
    const pair = splitKeyValue(line.content);
    if (!pair) fail('映射行缺少键值');
    assertSafeKey(pair.key);
    if (seen.has(pair.key)) fail('映射键重复');
    seen.add(pair.key);
    current = await assignPair(result, pair, lines, current + 1, indent, state, depth);
  }
  return { value: result, next: current };
}

async function parseSequence(
  lines: YamlLine[],
  index: number,
  indent: number,
  state: ValueState,
  depth: number,
): Promise<{ value: unknown[]; next: number }> {
  if (depth > MAX_DEPTH) fail('嵌套过深');
  const items: unknown[] = [];
  let current = index;
  while (current < lines.length) {
    const line = lines[current];
    if (line.indent !== indent || !isItem(line.content)) break;
    const rest = line.content.slice(1).trimStart();
    if (!rest) {
      current += 1;
      const next = skipBlanks(lines, current);
      if (next < lines.length && lines[next].indent > indent) {
        const parsed = await parseNode(lines, next, lines[next].indent, state, depth + 1);
        items.push(parsed.value);
        current = parsed.next;
      } else items.push(null);
      continue;
    }
    if (rest.startsWith('{') || rest.startsWith('[')) {
      items.push(await parseFlow(rest, state.checkpoint));
      current += 1;
      if (current < lines.length && lines[current].indent > indent) fail('流式项后存在嵌套内容');
      continue;
    }
    const pair = splitKeyValue(rest);
    if (!pair) fail('数组项不是映射');
    const virtualIndent = indent + (line.content.length - rest.length);
    const parsed = await parseMappingItem(
      lines,
      current + 1,
      virtualIndent,
      pair,
      state,
      depth + 1,
    );
    items.push(parsed.value);
    current = parsed.next;
  }
  return { value: items, next: current };
}

async function parseNode(
  lines: YamlLine[],
  index: number,
  indent: number,
  state: ValueState,
  depth: number,
): Promise<{ value: unknown; next: number }> {
  if (depth > MAX_DEPTH) fail('嵌套过深');
  await tick(state);
  return isItem(lines[index].content)
    ? parseSequence(lines, index, indent, state, depth)
    : parseMappingInto({}, lines, index, indent, state, new Set<string>(), depth);
}

async function parseValue(text: unknown, state: ValueState): Promise<unknown> {
  const trimmed = String(text).trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseFlow(trimmed, state.checkpoint);
  }
  return parseScalar(trimmed);
}

/** 读取顶层 proxies 数组；无法安全解析时抛出 NodeStatsParseError。 */
export async function parseYamlProxies(
  text: unknown,
  { checkpoint }: { checkpoint?: Checkpoint } = {},
): Promise<unknown[]> {
  const source = String(text ?? '');
  if (Buffer.byteLength(source, 'utf8') > MAX_YAML_INPUT_BYTES) fail('输入过大');
  const lines = toLines(source);
  const state: ValueState = { steps: 0, checkpoint };
  let keyIndex = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].indent !== 0) continue;
    if (isItem(lines[index].content)) fail('顶层不是映射');
    const pair = splitKeyValue(lines[index].content);
    if (!pair) fail('顶层行缺少键值');
    if (pair.key !== 'proxies') continue;
    if (keyIndex >= 0) fail('proxies 重复');
    keyIndex = index;
  }
  if (keyIndex < 0) fail('缺少 proxies');
  const pair = splitKeyValue(lines[keyIndex].content);
  if (!pair) fail('顶层行缺少键值');
  let value: unknown;
  if (pair.value !== '') {
    value = await parseValue(pair.value, state);
    if (!Array.isArray(value)) fail('proxies 不是数组');
  } else {
    const next = skipBlanks(lines, keyIndex + 1);
    if (next >= lines.length || lines[next].indent === 0) fail('proxies 不是数组');
    const parsed = await parseNode(lines, next, lines[next].indent, state, 0);
    value = parsed.value;
    if (!Array.isArray(value)) fail('proxies 不是数组');
  }
  return validateNodes(value);
}

function validateNodes(items: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('节点不是映射');
    const type = item.type;
    if (typeof type !== 'string' || !type.trim()) fail('节点缺少 type');
  }
  return items;
}
