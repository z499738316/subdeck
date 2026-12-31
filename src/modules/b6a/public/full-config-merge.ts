/*
 * 完整配置合并（纯函数）：把订阅引擎按客户端输出的节点注入通用模板。
 * - mihomo：YAML 解析后合并 proxies（模板静态节点优先、同名跳过；其它键保留）；
 * - sing-box：JSON 解析后合并 outbounds/endpoints（按 tag 去重，模板优先），
 *   仅替换 selector/urltest 的 outbounds 中精确 `__PROXIES__` 元素；
 * - Loon / Surge / Quantumult X / Shadowrocket：INI 注入对应节点段。
 * 模板非法/结构不符抛 FullConfigMergeError（对外固定 502）；不执行模板内任何指令。
 */
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { FullConfigClient } from '../../b3b/aggregates/full-config.js';
import {
  FullConfigMergeError,
  collectIniNodeLines,
  mergeIniSection,
  sanitizeNodeText,
  type IniNodeLine,
} from './full-config-ini.js';
import { convertShadowrocketNodes } from './full-config-shadowrocket.js';

export { FullConfigMergeError } from './full-config-ini.js';

const MAX_DEPTH = 64;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// eslint-disable-next-line no-control-regex -- 清洗注入节点文本中的控制字符
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasUnsafeStructure(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return true;
  if (Array.isArray(value)) return value.some((item) => hasUnsafeStructure(item, depth + 1));
  if (!isRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasUnsafeStructure(value[key], depth + 1)) return true;
  }
  return false;
}

/** 注入节点递归清洗：剥离控制字符，复制普通对象，跳过危险键。 */
function sanitizeDeep(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new FullConfigMergeError();
  if (typeof value === 'string') return value.replace(CONTROL_CHARS, ' ');
  if (Array.isArray(value)) return value.map((item) => sanitizeDeep(item, depth + 1));
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = sanitizeDeep(value[key], depth + 1);
  }
  return out;
}

function parseYamlMapping(text: unknown): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = parseYaml(String(text ?? ''), { maxAliasCount: 10 });
  } catch {
    throw new FullConfigMergeError();
  }
  if (!isRecord(parsed) || hasUnsafeStructure(parsed)) throw new FullConfigMergeError();
  return parsed;
}

function parseEngineProxies(engineOutput: unknown): Array<Record<string, unknown>> {
  const parsed = parseYamlMapping(engineOutput);
  if (!Array.isArray(parsed.proxies) || !parsed.proxies.length) throw new FullConfigMergeError();
  const nodes: Array<Record<string, unknown>> = [];
  for (const raw of parsed.proxies) {
    if (!isRecord(raw)) throw new FullConfigMergeError();
    const cleaned = sanitizeDeep(raw) as Record<string, unknown>;
    const name = typeof cleaned.name === 'string' ? cleaned.name.trim() : '';
    if (!name) throw new FullConfigMergeError();
    cleaned.name = name;
    nodes.push(cleaned);
  }
  return nodes;
}

function mergeMihomo(template: unknown, engineOutput: unknown): string {
  const doc = parseYamlMapping(template);
  if (doc.proxies !== undefined && !Array.isArray(doc.proxies)) throw new FullConfigMergeError();
  const templateProxies = Array.isArray(doc.proxies) ? [...doc.proxies] : [];
  const seen = new Set<string>();
  for (const entry of templateProxies) {
    if (isRecord(entry) && typeof entry.name === 'string' && entry.name.trim()) {
      seen.add(entry.name.trim());
    }
  }
  const engineNodes = parseEngineProxies(engineOutput);
  const merged = [...templateProxies];
  for (const node of engineNodes) {
    const name = String(node.name);
    if (seen.has(name)) continue;
    seen.add(name);
    merged.push(node);
  }
  doc.proxies = merged;
  const output = stringifyYaml(doc, { lineWidth: 0, aliasDuplicateObjects: false });
  return output.endsWith('\n') ? output : `${output}\n`;
}

function parseJsonObject(text: unknown): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(text ?? ''));
  } catch {
    throw new FullConfigMergeError();
  }
  if (!isRecord(parsed) || hasUnsafeStructure(parsed)) throw new FullConfigMergeError();
  return parsed;
}

interface SingboxNodes {
  outbounds: Array<Record<string, unknown>>;
  endpoints: Array<Record<string, unknown>>;
}

function readTaggedNodes(value: unknown): Array<Record<string, unknown>> {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new FullConfigMergeError();
  const nodes: Array<Record<string, unknown>> = [];
  for (const raw of value) {
    if (!isRecord(raw)) throw new FullConfigMergeError();
    const cleaned = sanitizeDeep(raw) as Record<string, unknown>;
    const tag = typeof cleaned.tag === 'string' ? cleaned.tag.trim() : '';
    if (!tag) throw new FullConfigMergeError();
    cleaned.tag = tag;
    nodes.push(cleaned);
  }
  return nodes;
}

function parseEngineSingbox(engineOutput: unknown): SingboxNodes {
  const doc = parseJsonObject(engineOutput);
  const outbounds = readTaggedNodes(doc.outbounds);
  const endpoints = readTaggedNodes(doc.endpoints);
  if (!outbounds.length && !endpoints.length) throw new FullConfigMergeError();
  return { outbounds, endpoints };
}

function collectTemplateTags(doc: Record<string, unknown>): Set<string> {
  const tags = new Set<string>();
  for (const field of ['outbounds', 'endpoints']) {
    const list = doc[field];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (isRecord(entry) && typeof entry.tag === 'string' && entry.tag.trim()) {
        tags.add(entry.tag.trim());
      }
    }
  }
  return tags;
}

function appendInjected(
  target: Array<Record<string, unknown>>,
  nodes: Array<Record<string, unknown>>,
  seen: Set<string>,
  injectedTags: string[],
): number {
  let added = 0;
  for (const node of nodes) {
    const tag = String(node.tag);
    if (seen.has(tag)) continue;
    seen.add(tag);
    target.push(node);
    if (!injectedTags.includes(tag)) injectedTags.push(tag);
    added += 1;
  }
  return added;
}

function replaceProxyPlaceholder(outbounds: unknown[], tags: string[]): unknown[] {
  return outbounds.map((entry) => {
    if (!isRecord(entry)) return entry;
    if (entry.type !== 'selector' && entry.type !== 'urltest') return entry;
    if (!Array.isArray(entry.outbounds)) return entry;
    const next: unknown[] = [];
    const seen = new Set<string>();
    const pushString = (value: string) => {
      if (seen.has(value)) return;
      seen.add(value);
      next.push(value);
    };
    for (const item of entry.outbounds) {
      if (item === '__PROXIES__') {
        for (const tag of tags) pushString(tag);
        continue;
      }
      if (typeof item === 'string') pushString(item);
      else next.push(item);
    }
    return { ...entry, outbounds: next };
  });
}

function mergeSingbox(template: unknown, engineOutput: unknown): string {
  const doc = parseJsonObject(template);
  const templateOutbounds = readTaggedNodes(doc.outbounds);
  const templateEndpoints = readTaggedNodes(doc.endpoints);
  const engine = parseEngineSingbox(engineOutput);
  const seen = collectTemplateTags(doc);
  const injectedTags: string[] = [];
  const injectedOutbounds: Array<Record<string, unknown>> = [];
  const injectedEndpoints: Array<Record<string, unknown>> = [];
  appendInjected(injectedOutbounds, engine.outbounds, seen, injectedTags);
  appendInjected(injectedEndpoints, engine.endpoints, seen, injectedTags);
  const mergedOutbounds = replaceProxyPlaceholder(templateOutbounds, injectedTags);
  if (doc.outbounds !== undefined || injectedOutbounds.length) {
    doc.outbounds = [...mergedOutbounds, ...injectedOutbounds];
  }
  if (doc.endpoints !== undefined) doc.endpoints = [...templateEndpoints, ...injectedEndpoints];
  else if (injectedEndpoints.length) doc.endpoints = injectedEndpoints;
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function mergeIniClient(
  client: 'loon' | 'surge' | 'quantumultx' | 'shadowrocket',
  template: unknown,
  engineOutput: unknown,
): string {
  if (client === 'shadowrocket') {
    const nodes: IniNodeLine[] = convertShadowrocketNodes(engineOutput);
    return mergeIniSection(template, 'Proxy', nodes);
  }
  const section = client === 'quantumultx' ? 'server_local' : 'Proxy';
  const nodes = collectIniNodeLines(engineOutput, client);
  if (!nodes.length) throw new FullConfigMergeError();
  return mergeIniSection(template, section, nodes);
}

/** 按客户端合并模板与引擎节点输出；失败统一抛 FullConfigMergeError。 */
export function mergeFullConfig(
  client: FullConfigClient,
  template: unknown,
  engineOutput: unknown,
): string {
  if (typeof template !== 'string' || !template.trim()) throw new FullConfigMergeError();
  if (client === 'mihomo') return mergeMihomo(template, engineOutput);
  if (client === 'singbox') return mergeSingbox(template, engineOutput);
  return mergeIniClient(client, template, engineOutput);
}

export { sanitizeNodeText };
