import { htmlToText } from './text.js';

export function parseHtmlAttributes(text) {
  const attrs = {};
  const re = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match;
  while ((match = re.exec(String(text ?? '')))) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attrs;
}

export function parseCompoundSelector(selector) {
  let rest = String(selector ?? '').trim();
  const attrs = [];
  rest = rest.replace(
    /\[([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\]/g,
    (_all, name, a, b, c) => {
      attrs.push({ name: String(name).toLowerCase(), value: a ?? b ?? c ?? null });
      return '';
    },
  );
  const classes = [];
  rest = rest.replace(/\.([\w-]+)/g, (_all, name) => {
    classes.push(name);
    return '';
  });
  let id = '';
  rest = rest.replace(/#([\w-]+)/g, (_all, name) => {
    id = name;
    return '';
  });
  const tag = (rest.match(/^[a-zA-Z][\w-]*/) || [''])[0].toLowerCase();
  return { tag, id, classes, attrs };
}

export function htmlNodeMatches(node, compound) {
  if (compound.tag && compound.tag !== '*' && node.tag !== compound.tag) return false;
  if (compound.id && node.attrs.id !== compound.id) return false;
  const classValue = String(node.attrs.class || '');
  const classSet = new Set(classValue.split(/\s+/).filter(Boolean));
  for (const name of compound.classes) {
    if (!classSet.has(name)) return false;
  }
  for (const attr of compound.attrs) {
    if (!(attr.name in node.attrs)) return false;
    if (attr.value !== null && node.attrs[attr.name] !== attr.value) return false;
  }
  return true;
}

export function parseHtmlNodes(html, depth = 0, budget = { count: 0 }) {
  const nodes = [];
  if (depth > 20 || budget.count > 5000) return nodes;
  const re = /<\s*([a-zA-Z][\w:-]*)((?:\s+[^<>]*?)?)>([\s\S]*?)<\s*\/\s*\1\s*>/g;
  let match;
  while ((match = re.exec(String(html ?? '')))) {
    if (budget.count >= 5000) break;
    budget.count += 1;
    const node = {
      tag: match[1].toLowerCase(),
      attrs: parseHtmlAttributes(match[2]),
      inner: match[3],
      raw: match[0],
    };
    nodes.push(node);
    // 简单选择器（如 .title）也应命中嵌套元素；递归解析内层但设深度与总量上限。
    nodes.push(...parseHtmlNodes(node.inner, depth + 1, budget));
  }
  return nodes;
}

export function splitSelectorAlternatives(selector) {
  const parts = [];
  let current = '';
  let bracketDepth = 0;
  for (const ch of String(selector ?? '')) {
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

/** 轻量 CSS 选择器：支持 tag/.class/#id/[attr=value]、空格后代链与逗号并列。 */
export function extractHtmlNodes(html, selector) {
  const alternatives = splitSelectorAlternatives(selector);
  if (alternatives.length > 1) {
    const seen = new Set();
    const merged = [];
    for (const alternative of alternatives) {
      for (const node of extractHtmlNodes(html, alternative)) {
        const key = `${node.tag}\u0000${node.raw}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(node);
      }
    }
    return merged;
  }
  const chain = (alternatives[0] || '').split(/\s+/).filter(Boolean).map(parseCompoundSelector);
  if (!chain.length) return [];
  let containers = [{ tag: '', attrs: {}, inner: String(html ?? ''), raw: String(html ?? '') }];
  let matches = [];
  for (const compound of chain) {
    matches = [];
    for (const container of containers) {
      for (const node of parseHtmlNodes(container.inner)) {
        if (htmlNodeMatches(node, compound)) matches.push(node);
      }
    }
    containers = matches;
  }
  return matches;
}

export function nodeText(node) {
  return htmlToText(node.inner).trim();
}

export function nodeValue(node, mode) {
  const key = String(mode || 'text').toLowerCase();
  if (!key || key === 'text') return nodeText(node);
  if (key === 'html') return node.inner;
  return node.attrs[key] ?? '';
}

export function evalJsonPath(data, path) {
  let current = [data];
  const tokens = String(path || '')
    .replace(/^\$\.?/, '')
    .split('.')
    .filter(Boolean);
  for (const token of tokens) {
    const next = [];
    for (const value of current) {
      if (value === null || value === undefined) continue;
      const match = token.match(/^([^[\]]*)((?:\[[^\]]*\])*)$/);
      const key = match ? match[1] : token;
      const indexes = [...(match ? match[2] : '').matchAll(/\[([^\]]*)\]/g)].map((m) => m[1]);
      let base = value;
      if (key) {
        if (key === '*') {
          if (Array.isArray(base)) next.push(...base);
          else if (base && typeof base === 'object') next.push(...Object.values(base));
          continue;
        }
        base = base[key];
      }
      if (!indexes.length) {
        next.push(base);
        continue;
      }
      let list = base;
      if (!Array.isArray(list)) list = list === undefined || list === null ? [] : [list];
      for (const index of indexes) {
        if (index === '*') {
          next.push(...list);
        } else {
          const number = Number(index);
          if (Number.isInteger(number)) next.push(list[number]);
        }
      }
    }
    current = next;
  }
  return current;
}

export function applyLegadoFilter(value, filters) {
  let text = value;
  for (const filter of filters) {
    try {
      text = String(text).replace(new RegExp(filter.regex, 'g'), filter.replacement);
    } catch {
      /* 无效正则忽略，不把整个工具打成异常 */
    }
  }
  return text;
}

export function legadoRuleUnsupported(rule) {
  const text = String(rule ?? '');
  return /@js:|<js|javascript:/i.test(text) || /@xpath:|^\s*\/\//i.test(text);
}

export class LegadoUnsupportedRule extends Error {
  constructor(rule) {
    super(`不支持的 Legado 规则：${String(rule).slice(0, 80)}`);
    this.name = 'LegadoUnsupportedRule';
    this.rule = rule;
  }
}

/** 替换 {{key}} / {{page}} / {{baseUrl}}；仍有未知变量时抛不支持。 */
function substituteLegadoVars(rawRule, vars) {
  let rule = String(rawRule ?? '').trim();
  if (!rule) return '';
  if (legadoRuleUnsupported(rule)) throw new LegadoUnsupportedRule(rule);
  for (const [key, value] of Object.entries(vars)) {
    rule = rule.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), String(value ?? ''));
  }
  rule = rule.replace(/\{\{page\}\}/g, String(vars.page ?? 1));
  rule = rule.replace(/\{\{baseUrl\}\}/g, String(vars.baseUrl ?? ''));
  if (/\{\{[^}]+\}\}/.test(rule)) {
    throw new LegadoUnsupportedRule(rule);
  }
  return rule;
}

/** 拆分 `##正则##替换` 过滤链，返回规则主体与过滤器。 */
function splitLegadoFilters(rule) {
  const filterParts = rule.split('##');
  const filters = [];
  for (let i = 1; i < filterParts.length; i += 2) {
    filters.push({ regex: filterParts[i], replacement: filterParts[i + 1] ?? '' });
  }
  return { body: filterParts[0], filters };
}

function runJsonLegadoRule(scope, rule, filters) {
  const path = rule.slice('@json:'.length);
  if (typeof scope === 'string') {
    let data;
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

function runObjectLegadoRule(scope, rule, filters) {
  // JSON 书源列表项：支持纯字段名或 @json 子规则。
  const key = rule.replace(/^@/, '');
  if (key && key in scope) {
    const value = scope[key];
    return { values: [applyLegadoFilter(value, filters)], matched: rule };
  }
  return { values: [], matched: rule };
}

/** 解析选择器末尾的 @mode 与 [index]。 */
function resolveLegadoSelector(rule) {
  let selector = rule;
  if (selector.startsWith('@css:')) selector = selector.slice('@css:'.length);
  let mode = 'text';
  const modeMatch = selector.match(/@([\w-]+)$/);
  if (modeMatch) {
    mode = modeMatch[1];
    selector = selector.slice(0, -modeMatch[0].length);
  }
  let index = null;
  const indexMatch = selector.match(/\[(\d+)\]$/);
  if (indexMatch) {
    index = Number(indexMatch[1]);
    selector = selector.slice(0, -indexMatch[0].length);
  }
  return { selector, mode, index };
}

function runDomLegadoRule(scope, rule, filters) {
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
export function runLegadoRule(scope, rawRule, vars = {}) {
  const rule = substituteLegadoVars(rawRule, vars);
  if (!rule) return { values: [], matched: '' };
  const { body, filters } = splitLegadoFilters(rule);
  if (body.startsWith('@json:')) return runJsonLegadoRule(scope, body, filters);
  if (typeof scope === 'object' && scope !== null) {
    return runObjectLegadoRule(scope, body, filters);
  }
  return runDomLegadoRule(scope, body, filters);
}

export function resolveLegadoVars(value, vars) {
  return String(value ?? '').replace(/\{\{([^}]+)\}\}/g, (all, key) => {
    const name = String(key).trim();
    if (name in vars) return String(vars[name] ?? '');
    return all;
  });
}
