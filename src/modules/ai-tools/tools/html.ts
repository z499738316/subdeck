import { Parser } from 'htmlparser2';
import { createHtmlGuard, decodeHtmlEntities, HtmlGuardError, htmlToText } from './text.js';

/** 解析后的 HTML 节点视图：attrs 只含字符串属性，inner/raw 为原文切片。 */
type HtmlNode = {
  tag: string;
  attrs: Record<string, string>;
  inner: string;
  raw: string;
};

/** 复合选择器：[attr=value] 过滤项 value 为 null 时只要求属性存在。 */
type HtmlAttrFilter = { name: string; value: string | null };

type CompoundSelector = {
  tag: string;
  id: string;
  classes: string[];
  attrs: HtmlAttrFilter[];
};

/** `##正则##替换` 过滤项。 */
type LegadoFilter = { regex: string; replacement: string };

type ParsedElement = {
  tag: string;
  attrs: Record<string, string>;
  openStart: number;
  openEnd: number;
  innerEnd: number;
  rawEnd: number;
  parent: number;
};

type OpenEntry = {
  tag: string;
  nodeIndex: number;
  openStart: number;
  openEndIndex: number;
};

const HTML_OPTIONS = {
  decodeEntities: false,
  lowerCaseTags: true,
  lowerCaseAttributeNames: true,
  recognizeSelfClosing: true,
};
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_HTML_NODES = 5000;
const MAX_HTML_DEPTH = 20;
const ATTR_SELECTOR_RE = /\[([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\]/g;
const ATTR_NAME_RE = /^[\w:-]+$/;

function setAttribute(attrs: Record<string, string>, name: string, value: string): void {
  const key = name.toLowerCase();
  // 危险键与畸形属性名不写入属性表，避免原型污染、非自有属性读取与意外键扩张（R-04）。
  if (DANGEROUS_KEYS.has(key) || !ATTR_NAME_RE.test(key)) return;
  attrs[key] = value;
}

/** 用 htmlparser2 解析属性片段：属性值保持原文（不解码实体），布尔属性为空串，重名后者生效。 */
export function parseHtmlAttributes(text: unknown): Record<string, string> {
  const attrs: Record<string, string> = {};
  const guard = createHtmlGuard();
  const parser = new Parser(
    {
      onattribute(name, value) {
        guard.attr();
        setAttribute(attrs, name, value);
      },
    },
    HTML_OPTIONS,
  );
  try {
    parser.write(`<x ${String(text ?? '')}>`);
    parser.end();
  } catch (err) {
    if (!(err instanceof HtmlGuardError)) throw err;
  }
  return attrs;
}

function clampIndex(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * 单次流式解析文档为带原文起止索引的元素记录（预算：5000 节点/20 层祖先）。
 * void/自闭合元素 inner 为空；显式成对标签 raw 含开闭标签；未闭合/隐式闭合按解析器
 * 给出的边界切片（raw 不伪造结束标签）。
 */
type ElementCollector = {
  records: ParsedElement[];
  tracked: OpenEntry[];
  overflowTags: string[];
  currentAttrs: Record<string, string>;
  htmlLength: number;
  parser: Parser | null;
  guard: ReturnType<typeof createHtmlGuard>;
  tagStart: number;
  guarded: boolean;
};

function finalizeElement(state: ElementCollector, entry: OpenEntry, isImplied: boolean): void {
  if (entry.nodeIndex < 0 || !state.parser) return;
  const record = state.records[entry.nodeIndex];
  const { startIndex, endIndex } = state.parser;
  if (isImplied && startIndex === entry.openStart && endIndex === entry.openEndIndex) {
    record.innerEnd = record.openEnd;
    record.rawEnd = record.openEnd;
    return;
  }
  const innerEnd = clampIndex(startIndex, record.openEnd, state.htmlLength);
  record.innerEnd = innerEnd;
  record.rawEnd = isImplied ? innerEnd : clampIndex(endIndex + 1, innerEnd, state.htmlLength);
}

function openElement(state: ElementCollector, name: string): void {
  const parser = state.parser;
  if (!parser) return;
  if (state.guarded) state.guard.open();
  const openStart = clampIndex(parser.startIndex, 0, state.htmlLength);
  const openEndIndex = clampIndex(parser.endIndex, openStart, state.htmlLength);
  const openEnd = clampIndex(openEndIndex + 1, openStart, state.htmlLength);
  const tag = name.toLowerCase();
  const depth = state.tracked.length + state.overflowTags.length;
  let nodeIndex = -1;
  if (depth <= MAX_HTML_DEPTH && state.records.length < MAX_HTML_NODES) {
    nodeIndex = state.records.length;
    state.records.push({
      tag,
      attrs: state.currentAttrs,
      openStart,
      openEnd,
      innerEnd: state.htmlLength,
      rawEnd: state.htmlLength,
      parent: state.tracked.length ? state.tracked[state.tracked.length - 1].nodeIndex : -1,
    });
  }
  if (depth > MAX_HTML_DEPTH) state.overflowTags.push(tag);
  else state.tracked.push({ tag, nodeIndex, openStart, openEndIndex });
}

function closeElement(state: ElementCollector, name: string, isImplied: boolean): void {
  if (state.guarded) state.guard.close();
  const tag = name.toLowerCase();
  const overflow = state.overflowTags;
  if (overflow.length > 0 && overflow[overflow.length - 1] === tag) {
    overflow.pop();
    return;
  }
  const top = state.tracked[state.tracked.length - 1];
  if (!top || top.tag !== tag) return;
  state.tracked.pop();
  finalizeElement(state, top, isImplied);
}

function parseHtmlElements(html: string, guarded = true): ParsedElement[] {
  const state: ElementCollector = {
    records: [],
    tracked: [],
    overflowTags: [],
    currentAttrs: {},
    htmlLength: html.length,
    parser: null,
    guard: createHtmlGuard(),
    tagStart: 0,
    guarded,
  };
  const parser = new Parser(
    {
      onopentagname() {
        state.currentAttrs = {};
        state.tagStart = clampIndex(state.parser?.startIndex ?? 0, 0, state.htmlLength);
      },
      onattribute(name, value) {
        if (state.guarded) state.guard.attr();
        setAttribute(state.currentAttrs, name, value);
      },
      onopentag(name) {
        openElement(state, name);
      },
      onclosetag(name, isImplied) {
        closeElement(state, name, isImplied);
      },
    },
    HTML_OPTIONS,
  );
  state.parser = parser;
  try {
    parser.write(html);
    parser.end();
  } catch (err) {
    if (!guarded || !(err instanceof HtmlGuardError)) throw err;
    const cutoff = clampIndex(state.tagStart, 0, html.length);
    return parseHtmlElements(html.slice(0, cutoff), false);
  }
  return state.records;
}

function parseCompoundSelector(selector: unknown): CompoundSelector | null {
  let rest = String(selector ?? '').trim();
  if (!rest) return null;
  const attrs: HtmlAttrFilter[] = [];
  rest = rest.replace(ATTR_SELECTOR_RE, (_all, name, a, b, c) => {
    attrs.push({ name: String(name).toLowerCase(), value: a ?? b ?? c ?? null });
    return '';
  });
  const classes: string[] = [];
  rest = rest.replace(/\.([\w-]+)/g, (_all, name) => {
    classes.push(name);
    return '';
  });
  let id = '';
  rest = rest.replace(/#([\w-]+)/g, (_all, name) => {
    id = name;
    return '';
  });
  let tag = '';
  const tagMatch = rest.match(/^([a-zA-Z][\w-]*|\*)/);
  if (tagMatch) {
    tag = tagMatch[0].toLowerCase();
    rest = rest.slice(tagMatch[0].length);
  }
  // 仅支持受限选择器；伪类/属性操作符/组合符等超集语法返回不匹配（不交给 CSS 引擎）。
  if (rest.trim()) return null;
  return { tag, id, classes, attrs };
}

function htmlNodeMatches(
  node: { tag: string; attrs: Record<string, string> },
  compound: CompoundSelector,
): boolean {
  if (compound.tag && compound.tag !== '*' && node.tag !== compound.tag) return false;
  if (compound.id && (!Object.hasOwn(node.attrs, 'id') || node.attrs.id !== compound.id)) {
    return false;
  }
  const classValue = Object.hasOwn(node.attrs, 'class') ? String(node.attrs.class || '') : '';
  const classSet = new Set(classValue.split(/\s+/).filter(Boolean));
  for (const name of compound.classes) {
    if (!classSet.has(name)) return false;
  }
  for (const attr of compound.attrs) {
    if (DANGEROUS_KEYS.has(attr.name) || !Object.hasOwn(node.attrs, attr.name)) return false;
    if (attr.value !== null && node.attrs[attr.name] !== attr.value) return false;
  }
  return true;
}

function splitSelectorAlternatives(selector: unknown): string[] {
  const parts: string[] = [];
  let current = '';
  let bracketDepth = 0;
  let quote = '';
  for (const ch of String(selector ?? '')) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    if (ch === ',' && bracketDepth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map((item) => item.trim()).filter(Boolean);
}

function splitSelectorChain(selector: string): string[] {
  const parts: string[] = [];
  let current = '';
  let bracketDepth = 0;
  let quote = '';
  for (const ch of selector) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    if (/\s/.test(ch) && bracketDepth === 0) {
      if (current) parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current) parts.push(current);
  return parts;
}

function matchesAncestorChain(
  records: ParsedElement[],
  index: number,
  chain: CompoundSelector[],
): boolean {
  let compoundIndex = chain.length - 2;
  let ancestor = records[index].parent;
  while (compoundIndex >= 0) {
    while (ancestor >= 0 && !htmlNodeMatches(records[ancestor], chain[compoundIndex])) {
      ancestor = records[ancestor].parent;
    }
    if (ancestor < 0) return false;
    ancestor = records[ancestor].parent;
    compoundIndex -= 1;
  }
  return true;
}

function matchSelectorAlternative(records: ParsedElement[], alternative: string): ParsedElement[] {
  const chain = splitSelectorChain(alternative).map(parseCompoundSelector);
  if (!chain.length || chain.some((item) => item === null)) return [];
  const compounds = chain as CompoundSelector[];
  const last = compounds[compounds.length - 1];
  const matched: ParsedElement[] = [];
  for (let index = 0; index < records.length; index += 1) {
    if (!htmlNodeMatches(records[index], last)) continue;
    if (compounds.length === 1 || matchesAncestorChain(records, index, compounds)) {
      matched.push(records[index]);
    }
  }
  return matched;
}

/** 轻量 CSS 选择器：支持 tag/.class/#id/[attr=value]、空格后代链与逗号并列。 */
export function extractHtmlNodes(html: unknown, selector: unknown): HtmlNode[] {
  const source = String(html ?? '');
  const alternatives = splitSelectorAlternatives(selector);
  if (!alternatives.length) return [];
  const records = parseHtmlElements(source);
  const toNode = (record: ParsedElement): HtmlNode => ({
    tag: record.tag,
    attrs: record.attrs,
    inner: source.slice(record.openEnd, record.innerEnd),
    raw: source.slice(record.openStart, record.rawEnd),
  });
  if (alternatives.length === 1) {
    return matchSelectorAlternative(records, alternatives[0]).map(toNode);
  }
  const seen = new Set<string>();
  const merged: HtmlNode[] = [];
  for (const alternative of alternatives) {
    for (const record of matchSelectorAlternative(records, alternative)) {
      const node = toNode(record);
      const key = `${node.tag}\u0000${node.raw}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(node);
    }
  }
  return merged;
}

export function nodeText(node: HtmlNode): string {
  return htmlToText(node.inner).trim();
}

function nodeValue(node: HtmlNode, mode: string | undefined): string {
  const key = String(mode || 'text').toLowerCase();
  if (!key || key === 'text') return nodeText(node);
  if (key === 'html') return node.inner;
  if (DANGEROUS_KEYS.has(key) || !Object.hasOwn(node.attrs, key)) return '';
  return node.attrs[key] ?? '';
}

function readOwnProperty(base: unknown, key: string): unknown {
  if (base === null || base === undefined || DANGEROUS_KEYS.has(key)) return undefined;
  const boxed = Object(base) as object;
  if (!Object.hasOwn(boxed, key)) return undefined;
  return (base as Record<string, unknown>)[key];
}

function readListIndex(list: unknown[], index: number): unknown {
  if (index < 0 || index >= list.length || !Object.hasOwn(list, String(index))) return undefined;
  return list[index];
}

function evalJsonPath(data: unknown, path: unknown): unknown[] {
  let current: unknown[] = [data];
  const tokens = String(path || '')
    .replace(/^\$\.?/, '')
    .split('.')
    .filter(Boolean);
  for (const token of tokens) {
    const match = token.match(/^([^[\]]*)((?:\[[^\]]*\])*)$/);
    const key = match ? match[1] : token;
    if (DANGEROUS_KEYS.has(key)) return [];
    const indexes = [...(match ? match[2] : '').matchAll(/\[([^\]]*)\]/g)].map((m) => m[1]);
    const next: unknown[] = [];
    for (const value of current) {
      if (value === null || value === undefined) continue;
      let base: unknown = value;
      if (key) {
        if (key === '*') {
          if (Array.isArray(base)) next.push(...base);
          else if (base && typeof base === 'object') next.push(...Object.values(base));
          continue;
        }
        base = readOwnProperty(base, key);
      }
      if (!indexes.length) {
        next.push(base);
        continue;
      }
      const list: unknown[] = Array.isArray(base)
        ? base
        : base === undefined || base === null
          ? []
          : [base];
      for (const index of indexes) {
        if (index === '*') {
          next.push(...list);
        } else {
          const number = Number(index);
          if (Number.isInteger(number)) next.push(readListIndex(list, number));
        }
      }
    }
    current = next;
  }
  return current;
}

function applyLegadoFilter(value: string, filters: LegadoFilter[]): string;
function applyLegadoFilter(value: unknown, filters: LegadoFilter[]): unknown;
function applyLegadoFilter(value: unknown, filters: LegadoFilter[]): unknown {
  let text: unknown = value;
  for (const filter of filters) {
    try {
      text = String(text).replace(new RegExp(filter.regex, 'g'), filter.replacement);
    } catch {
      /* 无效正则忽略，不把整个工具打成异常 */
    }
  }
  return text;
}

function matchesUnsupportedRule(text: string): boolean {
  return /@js:|<js|javascript:/i.test(text) || /@xpath:|^\s*\/\//i.test(text);
}

export function legadoRuleUnsupported(rule: unknown): boolean {
  const text = String(rule ?? '');
  if (matchesUnsupportedRule(text)) return true;
  if (!text.includes('&')) return false;
  // 实体伪装的危险协议/脚本规则同样 fail-closed 拒绝（不执行，仅静态拒绝）。
  return matchesUnsupportedRule(decodeHtmlEntities(text));
}

export class LegadoUnsupportedRule extends Error {
  rule: string;

  constructor(rule: string) {
    super(`不支持的 Legado 规则：${String(rule).slice(0, 80)}`);
    this.name = 'LegadoUnsupportedRule';
    this.rule = rule;
  }
}

/** 替换 {{key}} / {{page}} / {{baseUrl}}；仍有未知变量时抛不支持。 */
function substituteLegadoVars(rawRule: unknown, vars: Record<string, unknown>): string {
  let rule = String(rawRule ?? '').trim();
  if (!rule) return '';
  if (legadoRuleUnsupported(rule)) throw new LegadoUnsupportedRule(rule);
  for (const [key, value] of Object.entries(vars)) {
    rule = rule.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), String(value ?? ''));
  }
  const page = Object.hasOwn(vars, 'page') ? vars.page : 1;
  const baseUrl = Object.hasOwn(vars, 'baseUrl') ? vars.baseUrl : '';
  rule = rule.replace(/\{\{page\}\}/g, String(page ?? 1));
  rule = rule.replace(/\{\{baseUrl\}\}/g, String(baseUrl ?? ''));
  if (/\{\{[^}]+\}\}/.test(rule)) {
    throw new LegadoUnsupportedRule(rule);
  }
  return rule;
}

/** 拆分 `##正则##替换` 过滤链，返回规则主体与过滤器。 */
function splitLegadoFilters(rule: string): { body: string; filters: LegadoFilter[] } {
  const filterParts = rule.split('##');
  const filters: LegadoFilter[] = [];
  for (let i = 1; i < filterParts.length; i += 2) {
    filters.push({ regex: filterParts[i], replacement: filterParts[i + 1] ?? '' });
  }
  return { body: filterParts[0], filters };
}

function runJsonLegadoRule(scope: unknown, rule: string, filters: LegadoFilter[]) {
  const path = rule.slice('@json:'.length);
  if (typeof scope === 'string') {
    let data: unknown;
    try {
      data = JSON.parse(scope);
    } catch {
      return { values: [], matched: rule };
    }
    scope = data;
  }
  const values = evalJsonPath(scope, path)
    .flatMap((item) => (Array.isArray(item) ? item : [item]))
    .filter((item) => item !== undefined && item !== null)
    .map((item) => (typeof item === 'object' ? item : applyLegadoFilter(item, filters)));
  return { values, matched: rule };
}

function runObjectLegadoRule(scope: object, rule: string, filters: LegadoFilter[]) {
  // JSON 书源列表项：支持纯字段名或 @json 子规则；只读自有属性并拒绝危险键。
  const key = rule.replace(/^@/, '');
  if (!key || DANGEROUS_KEYS.has(key) || !Object.hasOwn(scope, key)) {
    return { values: [], matched: rule };
  }
  const value = (scope as Record<string, unknown>)[key];
  return { values: [applyLegadoFilter(value, filters)], matched: rule };
}

/** 解析选择器末尾的 @mode 与 [index]。 */
function resolveLegadoSelector(rule: string): {
  selector: string;
  mode: string;
  index: number | null;
} {
  let selector = rule;
  if (selector.startsWith('@css:')) selector = selector.slice('@css:'.length);
  let mode = 'text';
  const modeMatch = selector.match(/@([\w-]+)$/);
  if (modeMatch) {
    mode = modeMatch[1];
    selector = selector.slice(0, -modeMatch[0].length);
  }
  let index: number | null = null;
  const indexMatch = selector.match(/\[(\d+)\]$/);
  if (indexMatch) {
    index = Number(indexMatch[1]);
    selector = selector.slice(0, -indexMatch[0].length);
  }
  return { selector, mode, index };
}

function runDomLegadoRule(scope: unknown, rule: string, filters: LegadoFilter[]) {
  const { selector, mode, index } = resolveLegadoSelector(rule);
  const nodes = extractHtmlNodes(scope, selector);
  const selected = index === null ? nodes : nodes[index] ? [nodes[index]] : [];
  const values = selected
    .map((node) => applyLegadoFilter(nodeValue(node, mode), filters).trim())
    .filter(Boolean);
  return { values, matched: rule };
}

/**
 * 执行一条 Legado 规则（P0 轻量实现）。
 * scope 可以是 HTML 字符串，也可以是 JSON 对象（书源列表项）。
 */
export function runLegadoRule(
  scope: unknown,
  rawRule: unknown,
  vars: Record<string, unknown> = {},
): { values: unknown[]; matched: string } {
  const rule = substituteLegadoVars(rawRule, vars);
  if (!rule) return { values: [], matched: '' };
  const { body, filters } = splitLegadoFilters(rule);
  if (body.startsWith('@json:')) return runJsonLegadoRule(scope, body, filters);
  if (typeof scope === 'object' && scope !== null) {
    return runObjectLegadoRule(scope, body, filters);
  }
  return runDomLegadoRule(scope, body, filters);
}

export function resolveLegadoVars(value: unknown, vars: Record<string, unknown>): string {
  return String(value ?? '').replace(/\{\{([^}]+)\}\}/g, (all, key) => {
    const name = String(key).trim();
    if (Object.hasOwn(vars, name)) return String(vars[name] ?? '');
    return all;
  });
}
