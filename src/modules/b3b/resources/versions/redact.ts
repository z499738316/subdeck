/*
 * 资源版本脱敏域（S6-2 自 src/versions.js 原样移出）。
 * 键集合、URL/JSON/header 掩码与 sensitiveKeys 比较顺序逐字保留；
 * 本文件只 import 共享 leaf，不读 DB/文件/网络，也不反向 import 根门面。
 */
import { splitLines, stableStringify } from './shared.js';
import type { VersionPayload } from './payload.js';

const SENSITIVE_JSON_KEYS = new Set(
  [
    'header',
    'headers',
    'authorization',
    'cookie',
    'set-cookie',
    'token',
    'access_token',
    'refresh_token',
    'id_token',
    'auth_token',
    'apiKey',
    'x-api-key',
    'accessKey',
    'secret',
    'client_secret',
    'private_key',
    'password',
    'passwd',
    'session',
    'sessionId',
    'csrf_token',
    'source_url',
    'loginUrl',
  ].map((key) => key.toLowerCase().replace(/[-_]/g, '')),
);

const SENSITIVE_URL_PARAMS = new Set(
  [
    'token',
    'access_token',
    'api_key',
    'apikey',
    'key',
    'auth',
    'password',
    'secret',
    'sig',
    'signature',
  ].map((key) => key.toLowerCase().replace(/[-_]/g, '')),
);

/** 逐行展示结果：text 已脱敏，sensitive 标记本行是否命中敏感信息。 */
export type DisplayLine = {
  text: string;
  sensitive: boolean;
};

/** 敏感键收集结果：只返回键名与是否变化，绝不返回原值。 */
export type SensitiveKeyChange = {
  key: string;
  changed: boolean;
};

function normalizeKey(key: unknown) {
  return String(key ?? '')
    .toLowerCase()
    .replace(/[-_]/g, '');
}

function isSensitiveJsonKey(key: unknown) {
  return SENSITIVE_JSON_KEYS.has(normalizeKey(key));
}

function isSensitiveUrlParam(key: unknown) {
  return SENSITIVE_URL_PARAMS.has(normalizeKey(key));
}

function replaceTrailingComma(value: string) {
  return value.endsWith(',') ? '••••,' : '••••';
}

/**
 * 替换文本中的 URL 用户信息与敏感查询参数；返回脱敏后的文本与是否变化。
 *
 * 文本可能是整段 JSON 中的一行（前缀有空格、引号），也可能一行包含多个 URL，
 * 因此 userinfo 必须在每个 URL 内部处理，不能锚定字符串开头。
 */
export function redactUrlsInText(text: unknown) {
  let changed = false;
  const source = String(text ?? '');
  const out = source.replace(/https?:\/\/[^\s"'<>]+/gi, (url) => {
    let masked = url;
    const userinfo = masked.match(/^(https?:\/\/)([^/@\s]+)@/i);
    if (userinfo) {
      changed = true;
      masked = `${userinfo[1]}••••@${masked.slice(userinfo[0].length)}`;
    }
    const hashIndex = masked.indexOf('#');
    const hash = hashIndex >= 0 ? masked.slice(hashIndex) : '';
    const base = hashIndex >= 0 ? masked.slice(0, hashIndex) : masked;
    const queryIndex = base.indexOf('?');
    if (queryIndex < 0) return masked;
    const query = base.slice(queryIndex + 1);
    const params = query.split('&').map((part) => {
      const eq = part.indexOf('=');
      if (eq < 0) return part;
      const name = part.slice(0, eq);
      let decoded = name;
      try {
        decoded = decodeURIComponent(name);
      } catch {
        /* 保留原参数名 */
      }
      if (!isSensitiveUrlParam(decoded)) return part;
      changed = true;
      return `${name}=••••`;
    });
    return `${base.slice(0, queryIndex + 1)}${params.join('&')}${hash}`;
  });
  return { text: out, changed };
}

function replaceJsonPairs(line: unknown, shouldMask: (key: string) => boolean) {
  let changed = false;
  const out = String(line ?? '').replace(
    /("((?:[^"\\]|\\.)*)"\s*:\s*)("(?:[^"\\]|\\.)*"|[^,}\r\n]+)/g,
    (match, prefix, key, value) => {
      if (!shouldMask(key)) return match;
      changed = true;
      return `${prefix}${replaceTrailingComma(value.trim())}`;
    },
  );
  return { text: out, changed };
}

function braceBalance(line: unknown) {
  let balance = 0;
  let quote = '';
  let escaped = false;
  for (const char of String(line ?? '')) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\' && quote) {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '{' || char === '[') balance += 1;
    else if (char === '}' || char === ']') balance -= 1;
  }
  return balance;
}

function headerStart(line: unknown) {
  const match = String(line ?? '').match(/"((?:[^"\\]|\\.)*)"\s*:\s*(\{|\[)/);
  if (!match || (normalizeKey(match[1]) !== 'header' && normalizeKey(match[1]) !== 'headers')) {
    return null;
  }
  return {
    prefix: match[0].slice(0, match[0].length - 1),
    suffix: String(line ?? '').slice((match.index ?? NaN) + match[0].length),
    balance: braceBalance(String(line ?? '')),
  };
}

/** 逐行生成展示文本与 sensitive 标记；header 对象内的所有值都隐藏。 */
export function buildLineDisplay(text: unknown): DisplayLine[] {
  const lines = splitLines(text);
  const out: DisplayLine[] = [];
  let headerDepth = 0;

  for (const line of lines) {
    let display: string, sensitive: boolean;

    if (headerDepth > 0) {
      sensitive = true;
      const masked = replaceJsonPairs(line, () => true);
      display = masked.text;
      headerDepth = Math.max(0, headerDepth + braceBalance(line));
      const urls = redactUrlsInText(display);
      display = urls.text;
      out.push({ text: display, sensitive });
      continue;
    }

    const header = headerStart(line);
    if (header) {
      sensitive = true;
      display = `${header.prefix}${replaceTrailingComma(header.suffix.trim())}`;
      headerDepth = Math.max(0, header.balance);
      const urls = redactUrlsInText(display);
      display = urls.text;
      out.push({ text: display, sensitive });
      continue;
    }

    const masked = replaceJsonPairs(line, (key) => isSensitiveJsonKey(key));
    display = masked.text;
    const urls = redactUrlsInText(display);
    display = urls.text;
    sensitive = masked.changed || urls.changed;
    out.push({ text: display, sensitive });
  }

  return out;
}

/** header 叶值对象：任意 JSON 形状；递归只用于把对象/数组整体掩码。 */
interface JsonRecord {
  [key: string]: JsonValue;
}

type JsonValue = JsonRecord | JsonValue[] | string | number | boolean | null | undefined;

function deepMaskHeaderValue(value: JsonValue): unknown {
  if (value === null || value === undefined) return '••••';
  if (typeof value !== 'object') return '••••';
  if (Array.isArray(value)) return value.map(() => '••••');
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) out[key] = deepMaskHeaderValue(value[key]);
  return out;
}

export type RedactResult = {
  value: unknown;
  changed: boolean;
};

export function redactDeepWithFlag(value: unknown, inHeader = false): RedactResult {
  if (typeof value === 'string') {
    const urls = redactUrlsInText(value);
    return { value: urls.text, changed: urls.changed };
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const result = redactDeepWithFlag(item, inHeader);
      changed = changed || result.changed;
      return result.value;
    });
    return { value: out, changed };
  }
  if (value && typeof value === 'object') {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (inHeader) {
        out[key] = deepMaskHeaderValue(item);
        changed = true;
        continue;
      }
      if (normalizeKey(key) === 'header' || normalizeKey(key) === 'headers') {
        out[key] = typeof item === 'string' ? '••••' : deepMaskHeaderValue(item);
        changed = true;
        continue;
      }
      if (isSensitiveJsonKey(key)) {
        out[key] = '••••';
        changed = true;
        continue;
      }
      const result = redactDeepWithFlag(item, false);
      out[key] = result.value;
      changed = changed || result.changed;
    }
    return { value: out, changed };
  }
  return { value, changed: false };
}

class SensitiveKeySink {
  declare map: Map<string, { key: string; values: string[] }>;

  constructor() {
    this.map = new Map();
  }

  record(key: unknown, value: unknown) {
    const normalized = normalizeKey(key);
    if (!normalized) return;
    if (!this.map.has(normalized)) {
      this.map.set(normalized, { key: String(key), values: [] });
    }
    const sink = this.map.get(normalized);
    if (!sink) return;
    sink.values.push(typeof value === 'string' ? value : JSON.stringify(value ?? null));
  }
}

function collectUrlParamKeys(text: unknown, sink: SensitiveKeySink) {
  for (const match of String(text ?? '').matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
    const url = match[0];
    const hashIndex = url.indexOf('#');
    const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
    const queryIndex = base.indexOf('?');
    if (queryIndex < 0) continue;
    for (const part of base.slice(queryIndex + 1).split('&')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      const rawName = part.slice(0, eq);
      let name = rawName;
      try {
        name = decodeURIComponent(rawName);
      } catch {
        /* 保留原参数名 */
      }
      if (isSensitiveUrlParam(name)) sink.record(name, part.slice(eq + 1));
    }
  }
}

function collectSensitiveFromValue(value: unknown, sink: SensitiveKeySink) {
  if (typeof value === 'string') {
    collectUrlParamKeys(value, sink);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectSensitiveFromValue(item, sink);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (normalizeKey(key) === 'header' || normalizeKey(key) === 'headers') {
      sink.record(key, item);
      continue;
    }
    if (isSensitiveJsonKey(key)) {
      sink.record(key, item);
      continue;
    }
    collectSensitiveFromValue(item, sink);
  }
}

function collectSensitiveFromText(text: unknown, sink: SensitiveKeySink) {
  for (const line of splitLines(text)) {
    const pair = String(line).match(/"((?:[^"\\]|\\.)*)"\s*:\s*(.+)$/);
    if (pair && isSensitiveJsonKey(pair[1])) {
      sink.record(pair[1], pair[2]);
    }
    collectUrlParamKeys(line, sink);
  }
}

export function collectSensitiveKeys(
  fromPayload: VersionPayload | null | undefined,
  toPayload: VersionPayload | null | undefined,
): SensitiveKeyChange[] {
  const fromSink = new SensitiveKeySink();
  const toSink = new SensitiveKeySink();
  for (const [payload, sink] of [
    [fromPayload, fromSink],
    [toPayload, toSink],
  ] as const) {
    if (!payload) continue;
    if (payload.kind === 'ai_model') {
      collectSensitiveFromValue(payload.ai || {}, sink);
    } else {
      const content = String(payload.content ?? '');
      try {
        collectSensitiveFromValue(JSON.parse(content), sink);
      } catch {
        collectSensitiveFromText(content, sink);
      }
    }
  }

  const keys: SensitiveKeyChange[] = [];
  const seen = new Set<string>();
  for (const [normalized, entry] of fromSink.map) {
    seen.add(normalized);
    const other = toSink.map.get(normalized);
    keys.push({
      key: entry.key,
      changed: stableStringify(entry.values) !== stableStringify(other?.values || []),
    });
  }
  for (const [normalized, entry] of toSink.map) {
    if (seen.has(normalized)) continue;
    keys.push({ key: entry.key, changed: true });
  }
  return keys;
}
