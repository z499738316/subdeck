import crypto from 'node:crypto';
import {
  aiBillingUnitCompatible,
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
  normalizeAiAuthMode,
  normalizeAiBillingUnit,
  normalizeAiModelType,
} from './shared/ai/protocol/index.js';
import {
  db,
  findResourceById,
  findResourceRowById,
  rowToResource,
} from './db.js';
import { decryptSecret, encryptSecret } from './infra/crypto.js';
import { HttpError } from './errors.js';
import { createLogger } from './infra/logger.js';
import { readVersionRetention } from './settings.js';

/*
 * D6 资源配置版本历史（1.27.0）。
 *
 * 设计要点：
 * - 只有 6 类资源进入版本历史：规则、TVBox、书源合集、订阅清单、AI 模型、
 *   通用文件；聚合、代理订阅、设置、通知渠道不记录。
 * - payload 只包含版本化字段，整体 AES-256-GCM 加密后落库；表的其他列
 *   仅保存计数、哈希、来源与中文无关的摘要，任何列表/日志接口都不返回密文。
 * - 版本写入失败不影响已经成功的保存/同步主流程，调用方只拿到 warning。
 * - 恢复在一个 SQLite 事务内完成内容更新 + 新版本写入，失败整体回滚。
 */

export const VERSION_PAYLOAD_VERSION = 1;
const versionLogger = createLogger({ base: { module: 'versions' } }); // 只记资源 id/动作/错误类型名，不记 message/内容
export const VERSIONED_KINDS = new Set([
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'ai_model',
  'raw',
]);

export const VERSION_SOURCES = ['manual', 'sync', 'ai', 'restore'];
export const VERSION_SOURCE_LABELS = {
  manual: '手动保存',
  sync: '自动同步',
  ai: 'AI 应用',
  restore: '版本恢复',
};

export const VERSION_NOTE =
  '版本只记录内容与 AI 连接配置；名称、启停、访问密钥、来源链接与自动更新设置不记录，恢复也不会改变它们。';

const FIELD_LABELS = {
  behavior: '规则行为',
  format: '输出格式',
  protocol: '协议',
  endpoints: '端点',
  modelType: '模型类型',
  capabilities: '能力',
  typeConfig: '类型专属配置',
  limits: '通用限制',
  baseUrl: '接口地址',
  model: '模型',
  auth: '鉴权方式',
  thinkingPolicy: 'thinking 策略',
  allowPrivate: '允许局域网',
  pricing: '计费',
  'pricing.mode': '计费方式',
  'pricing.expression': '计费表达式',
  'pricing.unit': '计费单位',
  'pricing.unitSize': '单位数量',
  'pricing.unitPrice': '单位单价',
};

const AI_FIELD_KEYS = [
  'protocol',
  'endpoints',
  'modelType',
  'capabilities',
  'typeConfig',
  'limits',
  'baseUrl',
  'model',
  'auth',
  'thinkingPolicy',
  'allowPrivate',
  'pricing',
];
const RULE_FIELD_KEYS = ['behavior', 'format'];

const MAX_DIFF_ROWS = 600;
const MAX_LCS_CELLS = 4_000_000;

/* ------------------------------------------------------------------ */
/* payload、哈希与摘要                                                 */
/* ------------------------------------------------------------------ */

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function normalizePayloadKind(resource) {
  return resource?.kind === 'mihomo_rules' ? 'rules' : String(resource?.kind || '');
}

/** 版本 payload 里的 JSON 对象字段：只保留可序列化的普通对象，其余按空对象处理。 */
function clonePlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  try {
    const cloned = JSON.parse(JSON.stringify(value));
    return cloned && typeof cloned === 'object' && !Array.isArray(cloned) ? cloned : {};
  } catch {
    return {};
  }
}

function normalizeAiForPayload(ai = {}) {
  const pricing = ai.pricing || {};
  const payloadPricing = {
    mode:
      pricing.mode === 'per_request' ||
      pricing.mode === 'per_unit' ||
      pricing.mode === 'expression'
        ? pricing.mode
        : 'usage',
    expression: typeof pricing.expression === 'string' ? pricing.expression : '',
    input: Number(pricing.input) || 0,
    output: Number(pricing.output) || 0,
    cacheWrite: Number(pricing.cacheWrite) || 0,
    cacheRead: Number(pricing.cacheRead) || 0,
    request: Number(pricing.request) || 0,
    multiplier:
      pricing.multiplier === undefined || pricing.multiplier === null
        ? 1
        : Number(pricing.multiplier) || 0,
    configured: Boolean(pricing.configured),
  };
  // P2 的按单位计费字段（unit / unitSize / unitPrice）：旧快照没有时按缺省处理，
  // 新快照只在资源实际带值时才写，避免给旧资源制造无意义 diff。
  if (typeof pricing.unit === 'string' && pricing.unit) payloadPricing.unit = pricing.unit;
  if (Number.isFinite(Number(pricing.unitSize))) payloadPricing.unitSize = Number(pricing.unitSize);
  if (Number.isFinite(Number(pricing.unitPrice))) payloadPricing.unitPrice = Number(pricing.unitPrice);
  return {
    protocol: String(ai.protocol || 'anthropic'),
    endpoints: Array.isArray(ai.endpoints)
      ? ai.endpoints.map((item) => ({
          type: String(item?.type || ''),
          path: String(item?.path || ''),
          method: String(item?.method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST',
        }))
      : [],
    modelType: normalizeAiModelType(ai.modelType),
    // 非法/未知能力原样保留（D-02：旧数据展示不静默过滤，保存时再拒绝）。
    capabilities: Array.isArray(ai.capabilities)
      ? ai.capabilities.map((item) => String(item)).filter(Boolean)
      : [],
    typeConfig: clonePlainObject(ai.typeConfig),
    limits: clonePlainObject(ai.limits),
    baseUrl: String(ai.baseUrl || ''),
    model: String(ai.model || ''),
    // 新快照只写 auto / none；历史旧值在写入前归一，旧版本行保持原样。
    auth: normalizeAiAuthMode(ai.auth),
    thinkingPolicy: String(ai.thinkingPolicy || 'auto'),
    allowPrivate: Boolean(ai.allowPrivate),
    pricing: payloadPricing,
  };
}

/** 规范化版本 payload；只包含 §3.2 允许的字段，绝不包含密钥/访问密钥/来源 URL。 */
export function buildVersionPayload(resource) {
  const kind = normalizePayloadKind(resource);
  const payload = { v: VERSION_PAYLOAD_VERSION, kind };
  if (kind === 'ai_model') {
    payload.ai = normalizeAiForPayload(resource.ai || {});
    return payload;
  }
  if (kind === 'rules') {
    payload.ruleType = String(resource.ruleType || 'proxy');
    payload.behavior = String(resource.behavior || 'classical');
    payload.format = String(resource.format || 'text');
  }
  payload.content = String(resource.content ?? '');
  return payload;
}

export function versionPayloadHash(payload) {
  return sha256(stableStringify(payload));
}

export function versionContentBytes(payload) {
  if (!payload) return 0;
  if (payload.kind === 'ai_model') {
    return Buffer.byteLength(stableStringify(payload.ai || {}), 'utf8');
  }
  return Buffer.byteLength(String(payload.content ?? ''), 'utf8');
}

export function aiFlagsForPayload(payload) {
  if (!payload || payload.kind !== 'ai_model') return null;
  const ai = payload.ai || {};
  return {
    allowPrivate: Boolean(ai.allowPrivate),
    // 历史快照里的 x-api-key / bearer / 缺失同样视为需要鉴权。
    requiresAuth: normalizeAiAuthMode(ai.auth) !== 'none',
  };
}

/*
 * 版本 diff 的计费字段拆分：
 * - mode / expression 单独成行，方便看懂“计费方式/计费表达式”的变化；
 * - 其余价格字段仍合成一行“计费”，保持 1.27 的展示习惯；
 * - 旧快照缺少 mode/expression 时按 usage/空串比较，避免无意义的默认值 diff。
 */
function pricingRemainder(pricing) {
  if (!pricing || typeof pricing !== 'object') return {};
  const rest = { ...pricing };
  for (const key of ['mode', 'expression']) delete rest[key];
  return rest;
}

function payloadFieldValue(payload, key) {
  if (payload?.kind !== 'ai_model') return payload?.[key];
  const ai = payload.ai || {};
  if (key === 'pricing') return pricingRemainder(ai.pricing);
  if (key === 'pricing.mode') {
    return ai.pricing?.mode === 'per_request' ||
      ai.pricing?.mode === 'per_unit' ||
      ai.pricing?.mode === 'expression'
      ? ai.pricing.mode
      : 'usage';
  }
  if (key === 'pricing.expression') {
    return typeof ai.pricing?.expression === 'string' ? ai.pricing.expression : '';
  }
  // 1.32.2 及更早快照没有这 4 个字段：按 chat / 空能力 / 空配置比较，
  // 避免与新版默认值产生无意义 diff，恢复时也沿用同样的默认值。
  if (key === 'modelType') return normalizeAiModelType(ai.modelType);
  if (key === 'capabilities') {
    return Array.isArray(ai.capabilities) ? ai.capabilities.map((item) => String(item)) : [];
  }
  if (key === 'typeConfig' || key === 'limits') return clonePlainObject(ai[key]);
  return ai[key];
}

function changedFieldKeys(fromPayload, toPayload) {
  if (!fromPayload || !toPayload || fromPayload.kind !== toPayload.kind) return [];
  const keys =
    toPayload.kind === 'ai_model'
      ? [...AI_FIELD_KEYS.filter((key) => key !== 'pricing'), 'pricing.mode', 'pricing.expression', 'pricing']
      : toPayload.kind === 'rules'
        ? RULE_FIELD_KEYS
        : [];
  const changed = [];
  for (const key of keys) {
    const from = payloadFieldValue(fromPayload, key);
    const to = payloadFieldValue(toPayload, key);
    if (stableStringify(from ?? null) !== stableStringify(to ?? null)) changed.push(key);
  }
  return changed;
}

function splitLines(text) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  if (!normalized) return [];
  const lines = normalized.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function lcsOps(a, b, maxCells = MAX_LCS_CELLS) {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const ops = [];
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ type: 'equal', line: a[i], oldIndex: i, newIndex: i });
  }

  let adds = 0;
  let dels = 0;
  let truncated = false;

  if (aMid.length * bMid.length <= maxCells) {
    const n = aMid.length;
    const m = bMid.length;
    const width = m + 1;
    const dp = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i * width + j] =
          aMid[i] === bMid[j]
            ? dp[(i + 1) * width + (j + 1)] + 1
            : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) {
        ops.push({
          type: 'equal',
          line: aMid[i],
          oldIndex: prefix + i,
          newIndex: prefix + j,
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
        ops.push({ type: 'del', line: aMid[i], oldIndex: prefix + i, newIndex: null });
        dels += 1;
        i += 1;
      } else {
        ops.push({ type: 'add', line: bMid[j], oldIndex: null, newIndex: prefix + j });
        adds += 1;
        j += 1;
      }
    }
    while (i < n) {
      ops.push({ type: 'del', line: aMid[i], oldIndex: prefix + i, newIndex: null });
      dels += 1;
      i += 1;
    }
    while (j < m) {
      ops.push({ type: 'add', line: bMid[j], oldIndex: null, newIndex: prefix + j });
      adds += 1;
      j += 1;
    }
  } else {
    truncated = true;
    for (let i = 0; i < aMid.length; i += 1) {
      ops.push({ type: 'del', line: aMid[i], oldIndex: prefix + i, newIndex: null });
      dels += 1;
    }
    for (let j = 0; j < bMid.length; j += 1) {
      ops.push({ type: 'add', line: bMid[j], oldIndex: null, newIndex: prefix + j });
      adds += 1;
    }
  }

  for (let i = a.length - suffix; i < a.length; i += 1) {
    ops.push({ type: 'equal', line: a[i], oldIndex: i, newIndex: b.length - (a.length - i) });
  }

  return { ops, adds, dels, truncated, changed: adds + dels > 0 };
}

function collapseOps(ops) {
  const rows = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i].type !== 'equal') {
      rows.push(ops[i]);
      i += 1;
      continue;
    }
    let j = i;
    while (j < ops.length && ops[j].type === 'equal') j += 1;
    const run = ops.slice(i, j);
    if (run.length > 8) {
      rows.push(run[0], run[1]);
      rows.push({ type: 'gap', count: run.length - 4 });
      rows.push(run[run.length - 2], run[run.length - 1]);
    } else {
      rows.push(...run);
    }
    i = j;
  }
  return rows;
}

/* ------------------------------------------------------------------ */
/* 脱敏                                                                */
/* ------------------------------------------------------------------ */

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
  ].map((key) => key.toLowerCase().replace(/[-_]/g, ''))
);

const SENSITIVE_URL_PARAMS = new Set(
  ['token', 'access_token', 'api_key', 'apikey', 'key', 'auth', 'password', 'secret', 'sig', 'signature']
    .map((key) => key.toLowerCase().replace(/[-_]/g, ''))
);

function normalizeKey(key) {
  return String(key ?? '').toLowerCase().replace(/[-_]/g, '');
}

function isSensitiveJsonKey(key) {
  return SENSITIVE_JSON_KEYS.has(normalizeKey(key));
}

function isSensitiveUrlParam(key) {
  return SENSITIVE_URL_PARAMS.has(normalizeKey(key));
}

function replaceTrailingComma(value) {
  return value.endsWith(',') ? '••••,' : '••••';
}

/**
 * 替换文本中的 URL 用户信息与敏感查询参数；返回脱敏后的文本与是否变化。
 *
 * 文本可能是整段 JSON 中的一行（前缀有空格、引号），也可能一行包含多个 URL，
 * 因此 userinfo 必须在每个 URL 内部处理，不能锚定字符串开头。
 */
export function redactUrlsInText(text) {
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

function replaceJsonPairs(line, shouldMask) {
  let changed = false;
  const out = String(line ?? '').replace(
    /("((?:[^"\\]|\\.)*)"\s*:\s*)("(?:[^"\\]|\\.)*"|[^,}\r\n]+)/g,
    (match, prefix, key, value) => {
      if (!shouldMask(key)) return match;
      changed = true;
      return `${prefix}${replaceTrailingComma(value.trim())}`;
    }
  );
  return { text: out, changed };
}

function braceBalance(line) {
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

function headerStart(line) {
  const match = String(line ?? '').match(/"((?:[^"\\]|\\.)*)"\s*:\s*(\{|\[)/);
  if (!match || normalizeKey(match[1]) !== 'header' && normalizeKey(match[1]) !== 'headers') {
    return null;
  }
  return {
    prefix: match[0].slice(0, match[0].length - 1),
    suffix: String(line ?? '').slice(match.index + match[0].length),
    balance: braceBalance(String(line ?? '')),
  };
}

/** 逐行生成展示文本与 sensitive 标记；header 对象内的所有值都隐藏。 */
function buildLineDisplay(text) {
  const lines = splitLines(text);
  const out = [];
  let headerDepth = 0;

  for (const line of lines) {
    let display, sensitive;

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

function deepMaskHeaderValue(value) {
  if (value === null || value === undefined) return '••••';
  if (typeof value !== 'object') return '••••';
  if (Array.isArray(value)) return value.map(() => '••••');
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepMaskHeaderValue(value[key]);
  return out;
}

function redactDeepWithFlag(value, inHeader = false) {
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
    const out = {};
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
  constructor() {
    this.map = new Map();
  }

  record(key, value) {
    const normalized = normalizeKey(key);
    if (!normalized) return;
    if (!this.map.has(normalized)) {
      this.map.set(normalized, { key: String(key), values: [] });
    }
    this.map.get(normalized).values.push(
      typeof value === 'string' ? value : JSON.stringify(value ?? null)
    );
  }
}

function collectUrlParamKeys(text, sink) {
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

function collectSensitiveFromValue(value, sink) {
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

function collectSensitiveFromText(text, sink) {
  for (const line of splitLines(text)) {
    const pair = String(line).match(/"((?:[^"\\]|\\.)*)"\s*:\s*(.+)$/);
    if (pair && isSensitiveJsonKey(pair[1])) {
      sink.record(pair[1], pair[2]);
    }
    collectUrlParamKeys(line, sink);
  }
}

function collectSensitiveKeys(fromPayload, toPayload) {
  const fromSink = new SensitiveKeySink();
  const toSink = new SensitiveKeySink();
  for (const [payload, sink] of [
    [fromPayload, fromSink],
    [toPayload, toSink],
  ]) {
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

  const keys = [];
  const seen = new Set();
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

/* ------------------------------------------------------------------ */
/* 集合身份与摘要                                                      */
/* ------------------------------------------------------------------ */

function identityOf(value, identityKeys) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of identityKeys) {
      const item = value[key];
      if (item !== undefined && item !== null && String(item) !== '') return `k:${key}:${String(item)}`;
    }
    return `j:${stableStringify(value)}`;
  }
  return `v:${stableStringify(value)}`;
}

function multisetDiff(fromItems, toItems, identityKeys = []) {
  const group = (items) => {
    const map = new Map();
    for (const item of items) {
      const identity = identityOf(item, identityKeys);
      if (!map.has(identity)) map.set(identity, []);
      map.get(identity).push(item);
    }
    return map;
  };
  const fromMap = group(fromItems);
  const toMap = group(toItems);
  let added = 0;
  let removed = 0;
  let modified = 0;
  const identities = new Set([...fromMap.keys(), ...toMap.keys()]);
  for (const identity of identities) {
    const fromList = fromMap.get(identity) || [];
    const toList = toMap.get(identity) || [];
    const pairs = Math.min(fromList.length, toList.length);
    for (let i = 0; i < pairs; i += 1) {
      const fromValue = identityKeys.length ? fromList[i] : fromList[i];
      if (stableStringify(fromValue) !== stableStringify(toList[i])) modified += 1;
    }
    if (fromList.length > pairs) removed += fromList.length - pairs;
    if (toList.length > pairs) added += toList.length - pairs;
  }
  return { added, removed, modified };
}

function parseJsonSafe(text) {
  try {
    return { ok: true, value: JSON.parse(String(text ?? '')) };
  } catch {
    return { ok: false, value: null };
  }
}

function itemStatsBetween(fromPayload, toPayload) {
  if (!fromPayload || !toPayload) {
    return { supported: false, added: 0, removed: 0, modified: 0 };
  }
  const kind = toPayload.kind;
  if (kind === 'legado_book_source') {
    const from = parseJsonSafe(fromPayload.content || '');
    const to = parseJsonSafe(toPayload.content || '');
    if (!from.ok || !Array.isArray(from.value) || !to.ok || !Array.isArray(to.value)) {
      return { supported: false, added: 0, removed: 0, modified: 0 };
    }
    return { supported: true, ...multisetDiff(from.value, to.value, ['bookSourceUrl']) };
  }
  if (kind === 'rules' && toPayload.ruleType !== 'proxy') {
    const from = parseJsonSafe(fromPayload.content || '');
    const to = parseJsonSafe(toPayload.content || '');
    if (!from.ok || !Array.isArray(from.value) || !to.ok || !Array.isArray(to.value)) {
      return { supported: false, added: 0, removed: 0, modified: 0 };
    }
    return { supported: true, ...multisetDiff(from.value, to.value, ['id']) };
  }
  if (kind === 'tvbox_json') {
    const from = parseJsonSafe(fromPayload.content || '');
    const to = parseJsonSafe(toPayload.content || '');
    if (!from.ok || !to.ok || !from.value || !to.value || typeof from.value !== 'object' || typeof to.value !== 'object') {
      return { supported: false, added: 0, removed: 0, modified: 0 };
    }
    let supported = false;
    const totals = { added: 0, removed: 0, modified: 0 };
    const addStats = (stats) => {
      totals.added += stats.added;
      totals.removed += stats.removed;
      totals.modified += stats.modified;
    };
    if (Array.isArray(from.value.urls) || Array.isArray(to.value.urls)) {
      supported = true;
      addStats(multisetDiff(from.value.urls || [], to.value.urls || []));
    }
    for (const field of ['sites', 'lives']) {
      const fromList = Array.isArray(from.value[field]) ? from.value[field] : [];
      const toList = Array.isArray(to.value[field]) ? to.value[field] : [];
      if (!Array.isArray(from.value[field]) && !Array.isArray(to.value[field])) continue;
      supported = true;
      const identity = field === 'sites' ? 'key' : 'name';
      const mapList = (list) =>
        list
          .filter((item) => item && typeof item === 'object')
          .map((item) => ({
            [identity]: item[identity],
            value: field === 'sites' ? item.name : item.url,
          }));
      addStats(multisetDiff(mapList(fromList), mapList(toList), [identity]));
    }
    return { supported, ...totals };
  }
  return { supported: false, added: 0, removed: 0, modified: 0 };
}

function lineStatsBetween(fromPayload, toPayload) {
  const fromLines = splitLines(fromPayload?.content || '');
  const toLines = splitLines(toPayload?.content || '');
  const diff = lcsOps(fromLines, toLines);
  return { addedLines: diff.adds, removedLines: diff.dels, truncated: diff.truncated };
}

/** 计算版本摘要；只保存计数/字段名，不保存任何字段值或内容片段。 */
export function computeVersionSummary(fromPayload, toPayload) {
  if (!toPayload) {
    return {
      mode: 'initial',
      charsDelta: 0,
      bytesDelta: 0,
      truncated: false,
    };
  }
  const toBytes = versionContentBytes(toPayload);
  const fromBytes = fromPayload ? versionContentBytes(fromPayload) : 0;
  const bytesDelta = toBytes - fromBytes;
  const isAi = toPayload.kind === 'ai_model';
  const charsDelta = isAi
    ? 0
    : String(toPayload.content ?? '').length - String(fromPayload?.content ?? '').length;

  if (!fromPayload) {
    return {
      mode: 'initial',
      charsDelta,
      bytesDelta,
      truncated: false,
    };
  }

  if (isAi) {
    return {
      mode: 'fields',
      changedFields: changedFieldKeys(fromPayload, toPayload),
      charsDelta: 0,
      bytesDelta,
      truncated: false,
    };
  }

  const fields = changedFieldKeys(fromPayload, toPayload);
  const lineStats = lineStatsBetween(fromPayload, toPayload);
  const items = itemStatsBetween(fromPayload, toPayload);
  const collectionKind =
    toPayload.kind === 'legado_book_source' ||
    toPayload.kind === 'tvbox_json' ||
    (toPayload.kind === 'rules' && toPayload.ruleType !== 'proxy');

  if (collectionKind && items.supported) {
    return {
      mode: fields.length ? 'mixed' : 'items',
      ...(fields.length ? { changedFields: fields } : {}),
      added: items.added,
      removed: items.removed,
      modified: items.modified,
      charsDelta,
      bytesDelta,
      truncated: false,
    };
  }

  const mode =
    toPayload.kind === 'rules' && fields.length
      ? lineStats.addedLines + lineStats.removedLines > 0
        ? 'mixed'
        : 'fields'
      : 'lines';
  return {
    mode,
    ...(mode === 'lines' || mode === 'mixed'
      ? { addedLines: lineStats.addedLines, removedLines: lineStats.removedLines }
      : {}),
    ...(fields.length ? { changedFields: fields } : {}),
    charsDelta,
    bytesDelta,
    truncated: lineStats.truncated || (collectionKind && !items.supported),
  };
}

/* ------------------------------------------------------------------ */
/* 版本行与写入                                                        */
/* ------------------------------------------------------------------ */

function versionError(status, code, message) {
  return new HttpError(status, message, { code });
}

function parseSummary(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseAiFlags(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      allowPrivate: Boolean(parsed.allowPrivate),
      requiresAuth: Boolean(parsed.requiresAuth),
    };
  } catch {
    return null;
  }
}

function rowToVersionMeta(row) {
  return {
    id: Number(row.id),
    resourceId: Number(row.resource_id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source,
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: row.content_hash,
    summary: parseSummary(row.summary),
    restoredFromVersionNo:
      row.restored_from_version_no === null || row.restored_from_version_no === undefined
        ? null
        : Number(row.restored_from_version_no),
    payloadVersion: Number(row.payload_version) || 1,
    isCurrent: Boolean(row.is_current),
    aiFlags: parseAiFlags(row.ai_flags),
  };
}

function decryptVersionPayload(row) {
  if (!row || Number(row.payload_version) !== VERSION_PAYLOAD_VERSION) return null;
  const plain = decryptSecret(row.payload_encrypted);
  if (plain === null) return null;
  let payload;
  try {
    payload = JSON.parse(plain);
  } catch {
    return null;
  }
  if (!payload || payload.v !== VERSION_PAYLOAD_VERSION) return null;
  if (versionPayloadHash(payload) !== row.content_hash) return null;
  return payload;
}

function latestVersionRow(resourceId) {
  return db
    .prepare(
      `SELECT * FROM resource_versions
        WHERE resource_id = ?
        ORDER BY version_no DESC
        LIMIT 1`
    )
    .get(Number(resourceId));
}

function buildVersionRow({
  resourceId,
  versionNo,
  createdAt,
  actor,
  source,
  payload,
  summary,
  restoredFromVersionNo = null,
}) {
  return {
    resource_id: Number(resourceId),
    version_no: versionNo,
    created_at: createdAt,
    actor: String(actor || ''),
    source: VERSION_SOURCES.includes(source) ? source : 'manual',
    content_bytes: versionContentBytes(payload),
    content_hash: versionPayloadHash(payload),
    summary: JSON.stringify(summary || {}),
    restored_from_version_no: restoredFromVersionNo,
    payload_version: VERSION_PAYLOAD_VERSION,
    ai_flags: payload.kind === 'ai_model' ? JSON.stringify(aiFlagsForPayload(payload)) : null,
    payload_encrypted: encryptSecret(JSON.stringify(payload)),
  };
}

function insertVersionRow(row) {
  const result = db
    .prepare(
      `INSERT INTO resource_versions
        (resource_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, restored_from_version_no, payload_version, ai_flags, payload_encrypted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.resource_id,
      row.version_no,
      row.created_at,
      row.actor,
      row.source,
      row.content_bytes,
      row.content_hash,
      row.summary,
      row.restored_from_version_no,
      row.payload_version,
      row.ai_flags,
      row.payload_encrypted
    );
  return Number(result.lastInsertRowid);
}

/**
 * 为资源生成一个新版本。只有“相对更新前内容”没有变化时才跳过。
 *
 * 不能只和最新已记录版本的哈希比较：如果上一次写入版本失败，内容 B 已生效但
 * 没有版本，随后内容又改回 A，最新已记录版本仍是 A，仅比较历史会误判“无变化”
 * 而漏记 B→A。调用方传入 previousResource（更新前的资源）时以它为准；
 * 没有 previousResource（创建/复制等）才退化为与最新版本比较。
 */
export function recordResourceVersion(resource, {
  source = 'manual',
  actor = 'admin',
  previousResource = null,
  restoredFromVersionNo = null,
  now = new Date().toISOString(),
} = {}) {
  const kind = normalizePayloadKind(resource);
  if (!VERSIONED_KINDS.has(kind)) {
    return { created: false, skipped: 'unsupported' };
  }
  const payload = buildVersionPayload(resource);
  const contentHash = versionPayloadHash(payload);
  const previousPayload = previousResource ? buildVersionPayload(previousResource) : null;
  if (previousPayload && versionPayloadHash(previousPayload) === contentHash) {
    return { created: false, skipped: 'unchanged' };
  }
  const latest = latestVersionRow(resource.id);
  if (!previousPayload && latest && latest.content_hash === contentHash) {
    return { created: false, skipped: 'unchanged' };
  }

  const summary = computeVersionSummary(
    previousPayload || decryptVersionPayload(latest),
    payload
  );
  const versionNo = latest ? Number(latest.version_no) + 1 : 1;
  const row = buildVersionRow({
    resourceId: resource.id,
    versionNo,
    createdAt: now,
    actor,
    source,
    payload,
    summary,
    restoredFromVersionNo: source === 'restore' ? restoredFromVersionNo : null,
  });
  const id = insertVersionRow(row);
  const meta = rowToVersionMeta({
    ...row,
    id,
    is_current: true,
  });
  return { created: true, skipped: '', version: meta };
}

/** 保存主流程使用：版本写入/清理失败只记录日志并返回 warning，不抛异常。 */
export function recordVersionSafe(resource, { logger = versionLogger, ...options } = {}) {
  try {
    const result = recordResourceVersion(resource, options);
    if (result.created) {
      try {
        cleanupResourceVersions(resource.id);
      } catch (err) {
        logVersionError('清理失败', resource.id, err, logger);
      }
    }
    return result;
  } catch (err) {
    logVersionError('写入失败', resource.id, err, logger);
    return {
      created: false,
      skipped: 'failed',
      warning: '本次保存未生成版本',
    };
  }
}

function logVersionError(action, resourceId, err, logger = versionLogger) {
  const ctx = { resourceId: Number(resourceId) || 0, action, error: err?.name || 'Error' };
  logger.warn(`[versions] 资源 #${ctx.resourceId} 版本${action}（${ctx.error}）`, ctx);
}

/* ------------------------------------------------------------------ */
/* 列表                                                                */
/* ------------------------------------------------------------------ */

function parsePositiveInt(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function currentVersionForResource(resource) {
  if (!resource || !VERSIONED_KINDS.has(normalizePayloadKind(resource))) return null;
  const hash = versionPayloadHash(buildVersionPayload(resource));
  return (
    db
      .prepare(
        `SELECT id, version_no FROM resource_versions
          WHERE resource_id = ? AND content_hash = ? AND payload_version = ?
          ORDER BY version_no DESC
          LIMIT 1`
      )
      .get(resource.id, hash, VERSION_PAYLOAD_VERSION) || null
  );
}

function requireResource(resourceId) {
  const id = parsePositiveInt(resourceId);
  if (id === null) throw versionError(400, 'invalid_parameter', '请求参数无效');
  const resource = findResourceById(id);
  if (!resource) throw versionError(404, 'resource_not_found', '资源不存在或已删除');
  return resource;
}

export function listResourceVersions(resourceId, { page, pageSize } = {}) {
  const resource = requireResource(resourceId);
  const pageValue = parsePositiveInt(page, 1);
  const sizeValue = parsePositiveInt(pageSize, 20);
  if (pageValue === null || sizeValue === null || sizeValue > 200) {
    throw versionError(400, 'invalid_parameter', '请求参数无效');
  }

  const total = Number(
    db
      .prepare('SELECT COUNT(*) AS count FROM resource_versions WHERE resource_id = ?')
      .get(resource.id).count
  ) || 0;
  const rows = db
    .prepare(
      `SELECT * FROM resource_versions
        WHERE resource_id = ?
        ORDER BY version_no DESC
        LIMIT ? OFFSET ?`
    )
    .all(resource.id, sizeValue, (pageValue - 1) * sizeValue);
  const current = currentVersionForResource(resource);
  const currentVersionNo = current ? Number(current.version_no) : null;
  const items = rows.map((row) => {
    const meta = rowToVersionMeta({
      ...row,
      is_current: currentVersionNo !== null && Number(row.version_no) === currentVersionNo,
    });
    return meta;
  });
  const retention = readVersionRetention();

  return {
    items,
    page: pageValue,
    pageSize: sizeValue,
    total,
    hasMore: pageValue * sizeValue < total,
    currentVersionId: current ? Number(current.id) : null,
    currentVersionNo,
    retention,
    note: VERSION_NOTE,
  };
}

/* ------------------------------------------------------------------ */
/* Diff                                                                */
/* ------------------------------------------------------------------ */

function versionMetaForDiff(row) {
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    source: row.source,
    actor: row.actor || '',
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: row.content_hash,
  };
}

function buildFieldDiff(fromPayload, toPayload) {
  const keys = changedFieldKeys(fromPayload, toPayload);
  const fields = [];
  let redacted = false;
  for (const key of keys) {
    const fromValue = payloadFieldValue(fromPayload, key);
    const toValue = payloadFieldValue(toPayload, key);
    const oldResult = redactDeepWithFlag(fromValue ?? null);
    const newResult = redactDeepWithFlag(toValue ?? null);
    redacted = redacted || oldResult.changed || newResult.changed;
    fields.push({
      key,
      label: FIELD_LABELS[key] || key,
      oldValue: oldResult.value,
      newValue: newResult.value,
    });
  }
  return { fields, redacted };
}

function diffLinesForPayload(fromPayload, toPayload) {
  const fromLines = splitLines(fromPayload?.content || '');
  const toLines = splitLines(toPayload?.content || '');
  const diff = lcsOps(fromLines, toLines);
  if (!diff.changed) {
    return {
      lines: [],
      addedLines: 0,
      removedLines: 0,
      truncated: diff.truncated,
      sensitive: false,
    };
  }

  const fromDisplay = buildLineDisplay(fromPayload?.content || '');
  const toDisplay = buildLineDisplay(toPayload?.content || '');
  const rows = collapseOps(diff.ops);
  const lines = [];
  let oldNo = 1;
  let newNo = 1;
  let shown = 0;
  let limited = false;
  let sensitive = false;

  for (const row of rows) {
    if (row.type === 'gap') {
      oldNo += row.count;
      newNo += row.count;
      lines.push({ type: 'gap', count: row.count });
      continue;
    }
    if (shown >= MAX_DIFF_ROWS) {
      limited = true;
      break;
    }
    if (row.type === 'equal') {
      const display = toDisplay[row.newIndex] || { text: row.line, sensitive: false };
      sensitive = sensitive || display.sensitive;
      lines.push({
        type: 'equal',
        oldNo,
        newNo,
        text: display.text,
        sensitive: display.sensitive,
      });
      oldNo += 1;
      newNo += 1;
    } else if (row.type === 'del') {
      const display = fromDisplay[row.oldIndex] || { text: row.line, sensitive: false };
      sensitive = sensitive || display.sensitive;
      lines.push({
        type: 'del',
        oldNo,
        newNo: null,
        text: display.text,
        sensitive: display.sensitive,
      });
      oldNo += 1;
    } else {
      const display = toDisplay[row.newIndex] || { text: row.line, sensitive: false };
      sensitive = sensitive || display.sensitive;
      lines.push({
        type: 'add',
        oldNo: null,
        newNo,
        text: display.text,
        sensitive: display.sensitive,
      });
      newNo += 1;
    }
    shown += 1;
  }

  const truncated = diff.truncated || limited;
  if (truncated) lines.push({ type: 'gap', count: 0 });

  return {
    lines,
    addedLines: diff.adds,
    removedLines: diff.dels,
    truncated,
    sensitive,
  };
}

export function diffResourceVersions(resourceId, fromId, toId) {
  const resource = requireResource(resourceId);
  const fromValue = parsePositiveInt(fromId);
  const toValue = parsePositiveInt(toId);
  if (fromValue === null || toValue === null) {
    throw versionError(400, 'invalid_parameter', '请求参数无效');
  }

  const select = db.prepare(
    'SELECT * FROM resource_versions WHERE id = ? AND resource_id = ?'
  );
  const fromRow = select.get(fromValue, resource.id);
  const toRow = select.get(toValue, resource.id);
  if (!fromRow || !toRow) {
    throw versionError(404, 'version_not_found', '该版本不存在或已被保留策略清理');
  }
  if (Number(fromRow.version_no) >= Number(toRow.version_no)) {
    throw versionError(400, 'invalid_range', '请选择两个不同版本，且旧版本在前');
  }

  const fromPayload = decryptVersionPayload(fromRow);
  const toPayload = decryptVersionPayload(toRow);
  if (!fromPayload || !toPayload || fromPayload.kind !== toPayload.kind) {
    throw versionError(422, 'payload_invalid', '版本内容校验失败，当前内容未改变');
  }

  const fromHash = versionPayloadHash(fromPayload);
  const toHash = versionPayloadHash(toPayload);
  const identical = fromHash === toHash;
  const fieldResult = identical
    ? { fields: [], redacted: false }
    : buildFieldDiff(fromPayload, toPayload);
  const lineResult = identical
    ? { lines: [], addedLines: 0, removedLines: 0, truncated: false, sensitive: false }
    : diffLinesForPayload(fromPayload, toPayload);
  const sensitiveKeys = identical ? [] : collectSensitiveKeys(fromPayload, toPayload);
  const redactionApplied =
    !identical &&
    (sensitiveKeys.length > 0 || lineResult.sensitive || fieldResult.redacted);

  return {
    from: versionMetaForDiff(fromRow),
    to: versionMetaForDiff(toRow),
    identical,
    truncated: lineResult.truncated,
    fields: fieldResult.fields,
    lines: lineResult.lines,
    counts: {
      addedLines: lineResult.addedLines,
      removedLines: lineResult.removedLines,
      changedFields: fieldResult.fields.length,
    },
    redaction: {
      applied: redactionApplied,
      sensitiveKeys,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 恢复                                                                */
/* ------------------------------------------------------------------ */

function restoreWarnings(targetPayload, currentResource) {
  const warnings = [];
  if (!targetPayload || targetPayload.kind !== 'ai_model') return warnings;
  const flags = aiFlagsForPayload(targetPayload);
  const currentAi = currentResource?.ai || {};
  if (flags.requiresAuth && !currentAi.hasKey) {
    warnings.push('当前没有 API Key，恢复后需重新填写才能调用');
  }
  if (flags.allowPrivate && !currentAi.allowPrivate) {
    warnings.push('该版本允许访问本机/局域网，恢复后会重新开启');
  }
  const pricing = targetPayload.ai?.pricing;
  if (
    !pricing ||
    typeof pricing !== 'object' ||
    pricing.mode === undefined ||
    pricing.expression === undefined
  ) {
    warnings.push('该版本早于表达式计费，计费方式已恢复为按量，表达式已清空');
  }
  return warnings;
}

function restoreNonAiResource(resource, payload, now) {
  if (payload.kind === 'rules') {
    db.prepare(
      `UPDATE resources
          SET content = ?, behavior = ?, format = ?,
              revision = revision + 1, updated_at = ?
        WHERE id = ?`
    ).run(
      String(payload.content ?? ''),
      String(payload.behavior || 'classical'),
      String(payload.format || 'text'),
      now,
      resource.id
    );
    return;
  }
  db.prepare(
    `UPDATE resources
        SET content = ?, revision = revision + 1, updated_at = ?
      WHERE id = ?`
  ).run(String(payload.content ?? ''), now, resource.id);
}

/**
 * 恢复旧快照时归一 AI 鉴权方式：旧值 / 缺失 / 空 / 未知值 → auto，none 保持。
 * 只作用于本次恢复写入的资源行与新建快照，不修改被恢复的旧版本行。
 */
function normalizeRestorePayload(payload) {
  if (!payload || payload.kind !== 'ai_model' || !payload.ai) return payload;
  const auth = normalizeAiAuthMode(payload.ai.auth);
  if (payload.ai.auth === auth) return payload;
  return { ...payload, ai: { ...payload.ai, auth } };
}

function restoreAiResource(resource, payload, now) {
  const ai = payload.ai || {};
  const pricing = ai.pricing || {};
  const modelType = normalizeAiModelType(ai.modelType);
  const defaultUnit = aiDefaultBillingUnit(modelType);
  const restoredUnit = normalizeAiBillingUnit(pricing.unit, defaultUnit);
  const billingUnit = aiBillingUnitCompatible(modelType, restoredUnit)
    ? restoredUnit
    : defaultUnit;
  const restoredSize = Number(pricing.unitSize);
  const billingUnitSize =
    Number.isSafeInteger(restoredSize) && restoredSize > 0
      ? restoredSize
      : aiDefaultBillingUnitSize(modelType, billingUnit);
  db.prepare(
    `UPDATE resources SET
       ai_protocol = ?, ai_endpoints = ?, ai_base_url = ?, ai_model = ?, ai_auth = ?,
       ai_model_type = ?, ai_capabilities = ?, ai_type_config = ?, ai_limits = ?,
       ai_allow_private = ?, ai_thinking_policy = ?,
       ai_price_input = ?, ai_price_output = ?, ai_price_cache_write = ?, ai_price_cache_read = ?,
       ai_price_request = ?, ai_multiplier = ?, ai_pricing_configured = ?,
       ai_billing_mode = ?, ai_billing_expression = ?,
       ai_billing_unit = ?, ai_billing_unit_size = ?, ai_billing_unit_price = ?,
       revision = revision + 1, updated_at = ?
     WHERE id = ?`
  ).run(
    String(ai.protocol || 'anthropic'),
    JSON.stringify(Array.isArray(ai.endpoints) ? ai.endpoints : []),
    String(ai.baseUrl || ''),
    String(ai.model || ''),
    normalizeAiAuthMode(ai.auth),
    // 1.32.2 及更早快照没有这 4 个字段：按 chat / 空能力 / 空配置恢复。
    modelType,
    JSON.stringify(Array.isArray(ai.capabilities) ? ai.capabilities : []),
    JSON.stringify(clonePlainObject(ai.typeConfig)),
    JSON.stringify(clonePlainObject(ai.limits)),
    ai.allowPrivate ? 1 : 0,
    String(ai.thinkingPolicy || 'auto'),
    Number(pricing.input) || 0,
    Number(pricing.output) || 0,
    Number(pricing.cacheWrite) || 0,
    Number(pricing.cacheRead) || 0,
    Number(pricing.request) || 0,
    pricing.multiplier === undefined ? 1 : Number(pricing.multiplier) || 0,
    pricing.configured ? 1 : 0,
    // 1.27 / 1.33.0 之前的快照没有这些字段：按量 + 空表达式 + 默认单位。
    pricing.mode === 'per_request' ||
    pricing.mode === 'per_unit' ||
    pricing.mode === 'expression'
      ? pricing.mode
      : 'usage',
    typeof pricing.expression === 'string' ? pricing.expression : '',
    billingUnit,
    billingUnitSize,
    Number(pricing.unitPrice) || 0,
    now,
    resource.id
  );
}

export function restoreResourceVersion(resourceId, versionId, {
  revision,
  actor = 'admin',
  now = new Date().toISOString(),
} = {}) {
  const resource = requireResource(resourceId);
  const versionValue = parsePositiveInt(versionId);
  const revisionValue = parsePositiveInt(revision);
  if (versionValue === null || revisionValue === null) {
    throw versionError(400, 'invalid_parameter', '请求参数无效');
  }

  const targetRow = db
    .prepare('SELECT * FROM resource_versions WHERE id = ? AND resource_id = ?')
    .get(versionValue, resource.id);
  if (!targetRow) {
    throw versionError(404, 'version_not_found', '该版本不存在或已被保留策略清理');
  }
  const storedTargetPayload = decryptVersionPayload(targetRow);
  if (
    !storedTargetPayload ||
    storedTargetPayload.kind !== normalizePayloadKind(resource) ||
    !VERSIONED_KINDS.has(storedTargetPayload.kind)
  ) {
    throw versionError(422, 'payload_invalid', '版本内容校验失败，当前内容未改变');
  }
  if (storedTargetPayload.kind === 'ai_model' && !storedTargetPayload.ai) {
    throw versionError(422, 'payload_invalid', '版本内容校验失败，当前内容未改变');
  }
  /*
   * no_change 用旧快照的原始内容比较：旧快照里的 x-api-key / bearer 与当前
   * auto 在原始内容上不同，仍视为一次有效恢复并归一后写入；真正相同的快照
   * 依旧返回 409。
   */
  const targetPayload = normalizeRestorePayload(storedTargetPayload);

  let newVersion, updatedAt, warnings, newRevision;

  try {
    db.exec('BEGIN IMMEDIATE');
    const currentRow = findResourceRowById(resource.id);
    if (!currentRow) {
      throw versionError(404, 'resource_not_found', '资源不存在或已删除');
    }
    const currentResource = rowToResource(currentRow);
    if (Number(currentRow.revision) !== revisionValue) {
      throw versionError(409, 'revision_conflict', '资源已在其他地方被修改，请刷新后重新操作');
    }

    const currentPayload = buildVersionPayload(currentResource);
    if (versionPayloadHash(currentPayload) === versionPayloadHash(storedTargetPayload)) {
      throw versionError(409, 'no_change', '该版本与当前内容一致，无需恢复');
    }
    warnings = restoreWarnings(targetPayload, currentResource);

    if (targetPayload.kind === 'ai_model') {
      restoreAiResource(currentResource, targetPayload, now);
    } else {
      restoreNonAiResource(currentResource, targetPayload, now);
    }

    const latest = latestVersionRow(resource.id);
    const versionNo = latest ? Number(latest.version_no) + 1 : 1;
    const summary = computeVersionSummary(currentPayload, targetPayload);
    const row = buildVersionRow({
      resourceId: resource.id,
      versionNo,
      createdAt: now,
      actor,
      source: 'restore',
      payload: targetPayload,
      summary,
      restoredFromVersionNo: Number(targetRow.version_no),
    });
    const id = insertVersionRow(row);
    const updatedRow = db.prepare('SELECT revision, updated_at FROM resources WHERE id = ?').get(resource.id);
    newRevision = Number(updatedRow.revision);
    updatedAt = updatedRow.updated_at;
    newVersion = rowToVersionMeta({ ...row, id, is_current: true });
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务未开始或已结束 */
    }
    if (err instanceof HttpError) throw err;
    logVersionError('恢复失败', resource.id, err);
    throw versionError(500, 'restore_failed', '恢复失败，当前内容未改变，请稍后重试');
  }

  try {
    cleanupResourceVersions(resource.id);
  } catch (err) {
    logVersionError('清理失败', resource.id, err);
  }

  return {
    resourceId: resource.id,
    revision: newRevision,
    updatedAt,
    version: {
      id: newVersion.id,
      versionNo: newVersion.versionNo,
      createdAt: newVersion.createdAt,
      source: newVersion.source,
      actor: newVersion.actor,
      contentBytes: newVersion.contentBytes,
      contentHash: newVersion.contentHash,
      restoredFromVersionNo: newVersion.restoredFromVersionNo,
      payloadVersion: newVersion.payloadVersion,
      isCurrent: true,
      aiFlags: newVersion.aiFlags,
    },
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* 保留策略清理                                                        */
/* ------------------------------------------------------------------ */

const CLEANUP_BATCH_SIZE = 500;

/**
 * 清理单个资源的历史版本。按数量或天数先到者删除，但始终保留最新 1 个。
 * 每批最多 500 条，单批事务；返回删除条数。
 */
export function cleanupResourceVersions(resourceId, retention = readVersionRetention()) {
  const id = parsePositiveInt(resourceId);
  if (id === null) return 0;
  const count = Math.max(1, Number(retention?.count) || 50);
  const days = Math.max(1, Number(retention?.days) || 180);
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const rows = db
    .prepare(
      `SELECT id, version_no, created_at FROM resource_versions
        WHERE resource_id = ?
        ORDER BY version_no DESC`
    )
    .all(id);

  const removeIds = [];
  rows.forEach((row, index) => {
    if (index === 0) return;
    if (index >= count || row.created_at < cutoff) removeIds.push(Number(row.id));
  });

  let removed = 0;
  for (let offset = 0; offset < removeIds.length; offset += CLEANUP_BATCH_SIZE) {
    const batch = removeIds.slice(offset, offset + CLEANUP_BATCH_SIZE);
    if (!batch.length) continue;
    const placeholders = batch.map(() => '?').join(',');
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = db
        .prepare(`DELETE FROM resource_versions WHERE id IN (${placeholders})`)
        .run(...batch);
      db.exec('COMMIT');
      removed += Number(result.changes) || 0;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* 事务已结束 */
      }
      throw err;
    }
  }
  return removed;
}

/** 全库清理；清理失败记日志并继续处理其他资源，不影响当前内容。 */
export function cleanupAllResourceVersions(retention = readVersionRetention()) {
  let removed = 0;
  let failed = 0;
  const rows = db.prepare('SELECT DISTINCT resource_id FROM resource_versions').all();
  for (const row of rows) {
    try {
      removed += cleanupResourceVersions(row.resource_id, retention);
    } catch (err) {
      failed += 1;
      logVersionError('清理失败', row.resource_id, err);
    }
  }
  return { removed, failed };
}

let retentionTimer = null;

/** 启动清理：进程启动后执行一次，此后每 24 小时一次；定时器不阻止进程退出。 */
export function startVersionRetention({ now = false } = {}) {
  if (retentionTimer) return;
  const run = () => {
    try {
      cleanupAllResourceVersions();
    } catch (err) {
      logVersionError('全库清理失败', 0, err);
    }
  };
  if (now) run();
  else {
    const initial = setTimeout(run, 0);
    initial.unref?.();
  }
  retentionTimer = setInterval(run, 24 * 60 * 60 * 1000);
  retentionTimer.unref?.();
}

export function stopVersionRetention() {
  if (!retentionTimer) return;
  clearInterval(retentionTimer);
  retentionTimer = null;
}
