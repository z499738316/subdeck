/*
 * 受限 YAML 解析（4.9.0，DEP-P1）：通用词法/语法/组合由 yaml 库承担，
 * 本层只做顶层 proxies 投影与安全策略限制。
 * 支持：块式/流式、单双引号、行内/整行注释、CRLF/BOM、中文/emoji 名称。
 * 不支持（一律 parse_failed，不返回部分计数）：锚点/别名/合并键、多文档、
 * 标签、块标量、制表符缩进、危险键/重复键、非字符串键、嵌套 >32、非数组 proxies 等。
 * 解析按词法 lexeme 定期让出事件循环并检查 deadline；解析中限制 lexeme/流式集合条目/
 * 嵌套深度，组合前限制 CST 节点/条目，投影时限制 walk 节点与 proxies 条目，超限一律
 * parse_failed 固定中文文案（不回显正文）。不修改输入正文。
 */
import { Composer, Lexer, Parser, isMap, isScalar, isSeq } from 'yaml';
import type { CST, Scalar, YAMLMap, YAMLSeq } from 'yaml';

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
// 资源上限（B1）：词法/语法 token、CST 节点与数组条目、集合条目、proxies 条目和 walk 节点。
export const MAX_YAML_LEXEMES = 2_000_000;
export const MAX_YAML_FLOW_ENTRIES = 50_000;
export const MAX_YAML_CST_NODES = 3_000_000;
export const MAX_YAML_CST_ENTRIES = 1_500_000;
export const MAX_YAML_COLLECTION_ENTRIES = 50_000;
export const MAX_YAML_WALK_NODES = 1_000_000;
export const MAX_PROXIES_ENTRIES = 20_000;
const MAX_YAML_TOP_TOKENS = 100_000;
const CHECKPOINT_CHARS = 64 * 1024;

type Checkpoint = () => unknown | Promise<unknown>;

interface ParseState {
  steps: number;
  checkpoint?: Checkpoint;
  lexemes: number;
  walkNodes: number;
  chars: number;
}

interface CstFrame {
  value: unknown;
  depth: number;
}

interface InspectCounters {
  nodes: number;
  entries: number;
}

const COMPOSER_OPTIONS = {
  schema: 'failsafe',
  uniqueKeys: false,
  merge: false,
  logLevel: 'silent',
  prettyErrors: false,
} as const;

const FORBIDDEN_TOKENS: Readonly<Record<string, string>> = Object.freeze({
  anchor: '不支持的流式标量：锚点/别名',
  alias: '不支持的流式标量：锚点/别名',
  tag: '标签',
  'block-scalar': '块标量',
  'block-scalar-header': '块标量',
  'doc-start': '多文档',
  'doc-end': '多文档',
  error: 'YAML 语法错误',
});

function fail(message: string): never {
  throw new NodeStatsParseError(message);
}

function tick(state: ParseState): unknown {
  state.steps += 1;
  if (state.steps % YIELD_EVERY !== 0) return undefined;
  if (typeof state.checkpoint !== 'function') return undefined;
  return state.checkpoint();
}

async function runCheckpoint(state: ParseState): Promise<void> {
  if (typeof state.checkpoint === 'function') await state.checkpoint();
}

async function checkpointNow(state: ParseState): Promise<void> {
  if (state.steps < YIELD_EVERY) return;
  await runCheckpoint(state);
}

function isSpaceToken(lexeme: string): boolean {
  if (!lexeme) return false;
  for (let index = 0; index < lexeme.length; index += 1) {
    const char = lexeme[index];
    if (char !== ' ' && char !== '\t') return false;
  }
  return true;
}

/** 追踪行首缩进：行首空白 token 含制表符时按旧口径拒绝。 */
function trackLineStart(lexeme: string, atLineStart: boolean): boolean {
  if (lexeme === '\n' || lexeme === '\r\n' || lexeme === '\r') return true;
  if (!atLineStart) return false;
  if (isSpaceToken(lexeme)) {
    if (lexeme.includes('\t')) fail('制表符缩进');
    return true;
  }
  if (lexeme === '\u0002' || lexeme === '\u001f' || lexeme === String.fromCharCode(0xfeff)) {
    return true;
  }
  return false;
}

/** 逐词法 lexeme 驱动 yaml 解析器：限制 lexeme/流式集合条目，并按 256 步让出事件循环。 */
async function parseStream(source: string, state: ParseState): Promise<CST.Token[]> {
  const lexer = new Lexer();
  const parser = new Parser();
  const tokens: CST.Token[] = [];
  const flowStack: number[] = [];
  let atLineStart = true;
  for (const lexeme of lexer.lex(source)) {
    const wait = tick(state);
    if (wait) await wait;
    state.chars += lexeme.length;
    if (state.chars >= CHECKPOINT_CHARS) {
      state.chars = 0;
      await runCheckpoint(state);
    }
    state.lexemes += 1;
    if (state.lexemes > MAX_YAML_LEXEMES) fail('YAML 结构过于复杂');
    if (lexeme === '[' || lexeme === '{') {
      flowStack.push(0);
      if (flowStack.length > MAX_DEPTH) fail('嵌套过深');
    } else if (lexeme === ']' || lexeme === '}') flowStack.pop();
    else if (lexeme === ',' && flowStack.length > 0) {
      const top = flowStack.length - 1;
      flowStack[top] += 1;
      if (flowStack[top] > MAX_YAML_FLOW_ENTRIES) fail('流式集合过大');
    }
    atLineStart = trackLineStart(lexeme, atLineStart);
    for (const token of parser.next(lexeme)) {
      if (token.type === 'error') fail('YAML 语法错误');
      tokens.push(token);
      if (tokens.length > MAX_YAML_TOP_TOKENS) fail('YAML 结构过于复杂');
    }
  }
  const waitEnd = tick(state);
  if (waitEnd) await waitEnd;
  for (const token of parser.end()) {
    if (token.type === 'error') fail('YAML 语法错误');
    tokens.push(token);
    if (tokens.length > MAX_YAML_TOP_TOKENS) fail('YAML 结构过于复杂');
  }
  return tokens;
}

function forbiddenTokenMessage(node: Record<string, unknown>): string | null {
  const type = node.type;
  if (typeof type !== 'string') return null;
  if (type === 'directive' || type === 'directive-line') {
    const source = String(node.source ?? '');
    return /^%TAG\b/i.test(source) ? '标签' : '不支持的 YAML 指令';
  }
  if (!Object.hasOwn(FORBIDDEN_TOKENS, type)) return null;
  return FORBIDDEN_TOKENS[type];
}

function pushObjectValues(record: Record<string, unknown>, depth: number, stack: CstFrame[]): void {
  for (const [key, value] of Object.entries(record)) {
    if (key === 'type' || !value || typeof value !== 'object') continue;
    stack.push({ value, depth });
  }
}

function inspectToken(
  node: unknown,
  depth: number,
  stack: CstFrame[],
  counters: InspectCounters,
): void {
  if (node == null) return;
  if (Array.isArray(node)) {
    counters.entries += node.length;
    if (counters.entries > MAX_YAML_CST_ENTRIES) fail('YAML 结构过于复杂');
    for (let index = node.length - 1; index >= 0; index -= 1) {
      stack.push({ value: node[index], depth });
    }
    return;
  }
  if (typeof node !== 'object') return;
  const record = node as Record<string, unknown>;
  const forbidden = forbiddenTokenMessage(record);
  if (forbidden) fail(forbidden);
  const type = record.type;
  if (type === 'block-map' || type === 'block-seq' || type === 'flow-collection') {
    const items = record.items;
    if (Array.isArray(items) && items.length > MAX_YAML_COLLECTION_ENTRIES) {
      fail('集合条目过多');
    }
    const next = depth + 1;
    if (next > MAX_DEPTH) fail('嵌套过深');
    pushObjectValues(record, next, stack);
    return;
  }
  if (type === 'document') {
    // 根映射是第 0 层，深度上限按文档内容中的集合嵌套计。
    pushObjectValues(record, -1, stack);
    return;
  }
  pushObjectValues(record, depth, stack);
}

/** CST 预检（异步）：禁用锚点/标签/块标量/多文档/指令，限制节点/条目并在每步让出。 */
async function inspectCst(tokens: CST.Token[], state: ParseState): Promise<void> {
  let documents = 0;
  const counters: InspectCounters = { nodes: 0, entries: 0 };
  const stack: CstFrame[] = [];
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (token.type === 'document') documents += 1;
    stack.push({ value: token, depth: 0 });
  }
  for (let frame = stack.pop(); frame; frame = stack.pop()) {
    counters.nodes += 1;
    if (counters.nodes > MAX_YAML_CST_NODES) fail('YAML 结构过于复杂');
    if (counters.nodes % 1024 === 0 && typeof state.checkpoint === 'function') {
      await state.checkpoint();
    }
    inspectToken(frame.value, frame.depth, stack, counters);
  }
  if (documents > 1) fail('多文档');
  if (documents === 0) fail('缺少 proxies');
  const doc = tokens.find((token): token is CST.Document => token.type === 'document');
  const kind = doc?.value?.type;
  if (kind === undefined) fail('缺少 proxies');
  if (kind !== 'block-map') fail('顶层不是映射');
}

async function composeDocument(tokens: CST.Token[], state: ParseState): Promise<unknown> {
  await checkpointNow(state);
  let docs;
  try {
    const composer = new Composer(COMPOSER_OPTIONS);
    docs = [...composer.compose(tokens)];
  } catch {
    fail('YAML 语法错误');
  }
  await checkpointNow(state);
  if (docs.length === 0) fail('缺少 proxies');
  if (docs.length > 1) fail('多文档');
  const doc = docs[0];
  if (!doc) fail('缺少 proxies');
  if (doc.errors.length > 0) fail('YAML 语法错误');
  return doc.contents;
}

function plainValue(text: string): string | boolean | null {
  const value = text.trim();
  if (!value || value === '~' || /^null$/i.test(value)) return null;
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  return value;
}

/** 保持旧口径：普通标量保持字符串，~ / null → null，true/false → 布尔，引号字符串已由库解码。 */
function scalarValue(node: Scalar): string | boolean | null {
  const raw = node.value;
  const text = typeof raw === 'string' ? raw : String(raw ?? '');
  if (node.type !== 'PLAIN' && node.type !== undefined) return text;
  return plainValue(text);
}

function readKey(node: unknown): string {
  if (!isScalar(node) || typeof node.value !== 'string') fail('非法键名');
  const key = node.value;
  if (!key) fail('非法键名');
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') fail('非法键名');
  if (key === '<<') fail('合并键');
  return key;
}

async function walkNode(
  node: unknown,
  depth: number,
  state: ParseState,
  build: boolean,
): Promise<unknown> {
  state.walkNodes += 1;
  if (state.walkNodes > MAX_YAML_WALK_NODES) fail('YAML 结构过于复杂');
  const wait = tick(state);
  if (wait) await wait;
  if (node == null) return build ? null : undefined;
  if (isScalar(node)) return build ? scalarValue(node) : undefined;
  if (isMap(node)) return walkMap(node, depth, state, build);
  if (isSeq(node)) return walkSeq(node, depth, state, build);
  fail('YAML 语法错误');
}

async function walkMap(
  map: YAMLMap,
  depth: number,
  state: ParseState,
  build: boolean,
): Promise<Record<string, unknown> | undefined> {
  if (depth > MAX_DEPTH) fail('嵌套过深');
  const result: Record<string, unknown> | undefined = build ? {} : undefined;
  const seen = new Set<string>();
  for (const pair of map.items) {
    const wait = tick(state);
    if (wait) await wait;
    const key = readKey(pair.key);
    if (seen.has(key)) fail('映射键重复');
    seen.add(key);
    const value = await walkNode(pair.value, depth + 1, state, build);
    if (result) result[key] = value;
  }
  return result;
}

async function walkSeq(
  seq: YAMLSeq,
  depth: number,
  state: ParseState,
  build: boolean,
): Promise<unknown[] | undefined> {
  if (depth > MAX_DEPTH) fail('嵌套过深');
  if (!build) {
    for (const item of seq.items) await walkNode(item, depth + 1, state, false);
    return undefined;
  }
  const items: unknown[] = [];
  for (const item of seq.items) items.push(await walkNode(item, depth + 1, state, true));
  return items;
}

function validateNodes(items: unknown[]): Array<Record<string, unknown>> {
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('节点不是映射');
    const record = item as Record<string, unknown>;
    const type = Object.hasOwn(record, 'type') ? record.type : undefined;
    if (typeof type !== 'string' || !type.trim()) fail('节点缺少 type');
  }
  return items as Array<Record<string, unknown>>;
}

async function selectProxies(contents: unknown, state: ParseState): Promise<unknown[]> {
  if (contents == null) fail('缺少 proxies');
  if (!isMap(contents)) fail('顶层不是映射');
  const root = contents;
  let proxiesValue: unknown;
  let found = false;
  const seen = new Set<string>();
  for (const pair of root.items) {
    const wait = tick(state);
    if (wait) await wait;
    const key = readKey(pair.key);
    if (seen.has(key)) fail(key === 'proxies' ? 'proxies 重复' : '映射键重复');
    seen.add(key);
    if (key === 'proxies') {
      proxiesValue = pair.value;
      found = true;
    }
  }
  for (const pair of root.items) {
    if (readKey(pair.key) === 'proxies') continue;
    const wait = tick(state);
    if (wait) await wait;
    await walkNode(pair.value, 1, state, false);
  }
  if (!found) fail('缺少 proxies');
  if (isSeq(proxiesValue) && proxiesValue.items.length > MAX_PROXIES_ENTRIES) {
    fail('proxies 条目过多');
  }
  const proxies = await walkNode(proxiesValue, 1, state, true);
  if (!Array.isArray(proxies)) fail('proxies 不是数组');
  return validateNodes(proxies);
}

/** 读取顶层 proxies 数组；无法安全解析时抛出 NodeStatsParseError。 */
export async function parseYamlProxies(
  text: unknown,
  { checkpoint }: { checkpoint?: Checkpoint } = {},
): Promise<unknown[]> {
  const source = String(text ?? '');
  if (Buffer.byteLength(source, 'utf8') > MAX_YAML_INPUT_BYTES) fail('输入过大');
  const state: ParseState = { steps: 0, checkpoint, lexemes: 0, walkNodes: 0, chars: 0 };
  const tokens = await parseStream(source, state);
  await checkpointNow(state);
  await inspectCst(tokens, state);
  const contents = await composeDocument(tokens, state);
  await checkpointNow(state);
  return selectProxies(contents, state);
}
