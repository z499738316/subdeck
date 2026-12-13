// JSON/自由文本的递归脱敏：保留键与结构，按 key 语义替换敏感值。
import {
  digest,
  mapModelName,
  mapName,
  mapQueryKey,
  mapSecret,
  mapUserAgent,
  sanitizeApiPath,
  sanitizeHost,
  sanitizeProxyUri,
  sanitizeUrl,
  sanitizeUrlTemplate,
} from './deterministic.ts';
import { isSensitiveKey, normalizeKey } from './key-policy.ts';
import { isStrictSentinel } from './sentinel.ts';

/** 脱敏上下文：调用方（masker）注入计数与一致性映射；测试可用空对象。 */
export interface SanitizerConsistency {
  mapKnownName(value: unknown, seed?: string): string;
}

export interface SanitizerContext {
  consistency?: SanitizerConsistency;
  bumpClass?(name: string): void;
  allowedClear?(name: string): void;
  note?(table: string, message: string): void;
}

// 类型层映射：脱敏后的 JSON 树按输入形状递归；叶子统一按 string 交叠，
// 便于调用方直接做字符串/包含判断（运行期值不变，数字/布尔保持原值）。
type Sanitized<T> = T extends readonly unknown[]
  ? Sanitized<T[number]>[]
  : T extends object
    ? { [K in keyof T]: Sanitized<T[K]> }
    : string;

// 旧版按 `value|cwd|command` 判密；保留为显式集合，避免误伤同名字段。
const LEGACY_SECRET_KEYS = new Set(['value', 'cwd', 'command']);
const URL_KEY_RE =
  /(url|uri|endpoint|baseurl|base_url|webhook|website|homepage|host|testurl|^api$|^ext$|^jar$|^logo$|^epg$|^playurl$|^spider$|^icon$|^poster$)/i;
const HEADER_KEY_RE = /^header$/i;
const HOST_KEY_RE = /^(host|hostname|server|sni|servername|server_name|add|address)$/i;
const PROXY_PATH_KEY_RE = /^(path|ws-path|ws_path|grpc-service-name|service-name|servicename)$/i;
const NAME_KEY_RE =
  /^(name|title|description|desc|remark|label|group|groupname|group_name|tag|displayname|display_name|sourcename|source_name|resourcename|resource_name|channelname|channel_name|objectname|object_name|slug)$/i;
// 显式保留键白名单：只允许短枚举形状的值，其他值仍按未知键 fail-closed。
// R5 移除过宽项及理由：
// - provider/voice/clusters/resourceids：可能是自定义服务商、音色、集群或资源 ID；
// - dns：可含解析器主机/DoH 地址（虽然 URL 分支会先脱敏，仍不保留自由字符串）；
// - budget/limitusd：额度数值可能暴露账户套餐，按未知数字清零；
// - scene：可能是自定义场景名，按未知键映射。
// id/ids 不在此处按普通枚举放行：仅允许数字/数字数组或严格哨兵，见 sanitizeIdValue。
export const PRESERVE_KEYS = new Set(
  [
    'type',
    'mode',
    'protocol',
    'format',
    'behavior',
    'method',
    'level',
    'status',
    'priority',
    'interval',
    'unit',
    'period',
    'scope',
    'action',
    'kind',
    'collection',
    'transport',
    'profile',
    'scopes',
    'events',
    'category',
    'sound',
    'final',
    'weight',
    'enabled',
    'readonly',
    'version',
    'timeout',
    'allowprivate',
    'allowlan',
    'ipv6',
    'mixedport',
    'unifieddelay',
    'tcpconcurrent',
    'count',
    'bytes',
    'ms',
    'revision',
    'expires',
    'checked',
    'created',
    'updated',
    'strategy',
    'failover',
    'healthfilter',
    'ruletype',
    'authmode',
    'authtype',
    'apiversion',
    'builtin',
    'port',
    'samplerate',
    'languages',
    'formats',
    'sizes',
    'durations',
    'categories',
    'enum',
    'required',
    'properties',
    'items',
    'additionalproperties',
    'nullable',
    'deprecated',
  ].map(normalizeKey),
);
const ID_KEYS = new Set(['id', 'ids']);
const MODEL_IDS_RE = /^modelids?$/i;
const MODEL_WEIGHTS_KEY = 'modelweights';
const QUERY_KEY_RE = /^(query|queryparams|searchparams)$/;
// 固定枚举值白名单：未知键/保留键的共同放行口径，可审计。
// 等值检查复用同一份白名单，避免把通用枚举误报为敏感值。
export const SAFE_ENUM_VALUES = new Set(
  [
    'true',
    'false',
    'null',
    'none',
    'auto',
    'direct',
    'proxy',
    'reject',
    'reject-drop',
    'select',
    'url-test',
    'load-balance',
    'fallback',
    'match',
    'global',
    'rule',
    'pass',
    'compatible',
    'set',
    'updated',
    'cleared',
    'ok',
    'error',
    'success',
    'failed',
    'pending',
    'enabled',
    'disabled',
    'active',
    'inactive',
    'admin',
    'get',
    'post',
    'put',
    'delete',
    'patch',
    'head',
    'options',
    'openai',
    'anthropic',
    'azure',
    'minimax',
    'volcengine-v1',
    'volcengine-v3',
    'whisper',
    'tts',
    'asr',
    'image',
    'video',
    'moderation',
    'chat',
    'embedding',
    'rerank',
    'json',
    'text',
    'yaml',
    'stream',
    'sse',
    'bearer',
    'basic',
    'oauth',
    'http',
    'https',
    'stdio',
    'ws',
    'grpc',
    'h2',
    'quic',
    'reality',
    'tls',
    'object',
    'string',
    'number',
    'integer',
    'boolean',
    'array',
    'list',
    'grid',
    'all',
    'selected',
    'reachable',
    'private',
    'public',
    'login',
    'register',
    'm3u8',
    'mp3',
    'opus',
    'aac',
    'flac',
    'wav',
    'pcm',
    'fake-ip',
    'redir-host',
    'classical',
    'ipcidr',
    'legacy',
    'manual',
    'cron',
    'day',
    'week',
    'month',
    'year',
    'second',
    'minute',
    'hour',
    // P1：src 中实际使用的固定枚举（资源类型/版本摘要/Profile/计费/通知/体检状态）。
    'rules',
    'raw',
    'opml',
    'ai_model',
    'tvbox_json',
    'legado_book_source',
    'replace',
    'toc',
    'initial',
    'fields',
    'lines',
    'mixed',
    'items',
    'readonly',
    'builder',
    'full',
    'rotate',
    'usage',
    'per_request',
    'per_unit',
    'expression',
    'feishu',
    'pushplus',
    'webhook',
    'ntfy',
    'bark',
    'gotify',
    'source_sync_failed',
    'subscription_threshold',
    'book_source_check_failed',
    'ai_gateway_error_burst',
    'tvbox_check_failed',
    'ai_budget_alert',
    'holiday-cn',
    'fresh',
    'stale',
    'pass',
    'fail',
    'suspect',
    'untested',
    'site',
    'channel',
    'server',
    'subscription',
    'aggregate',
    'resource',
    'profile',
    'substore',
    'builtin',
    'settings',
    'read',
    'write',
    // AI 协议/能力/计费单位的固定枚举（src/ai-protocol.js、src/resources.js）。
    'always',
    'never',
    'passthrough',
    'vision',
    'audio_in',
    'video_in',
    'audio_out',
    'image_out',
    'video_out',
    'tool_call',
    'reasoning',
    'search',
    'voice_clone',
    'tokens',
    'characters',
    'audio_seconds',
    'video_seconds',
    'requests',
    'embeddings',
    'jina-rerank',
    'audio-speech',
    'audio-transcription',
    'image-generation',
    'openai-video',
    'openai-response',
    'openai-response-compact',
  ].map((value) => value.toLowerCase()),
);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_KEY_RE = /(model|upstream_model|upstreammodel)/i;
const IDENTIFIER_KEY_RE =
  /(resourceid|resource_id|cluster|tenant|accountid|account_id|projectid|project_id|workspace)/i;
const UA_VALUE_RE =
  /(Mozilla\/|curl\/|Wget\/|python-requests|okhttp\/|Go-http-client|Clash|sing-box|Surge|Quantumult|Shadowrocket|v2rayN|Stash|Hiddify|Mihomo)/;

// P1：保留键不再接受“任意短 ASCII 词”。只允许显式安全枚举、数字、固定日期/时间；
// 其余自由文本（英文/拼音词、URL、UA、邮箱、短 token）一律 fail-closed 映射。
const FIXED_DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;
const ISO_DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export function isFixedPreservedScalar(value: unknown): boolean {
  const text = String(value ?? '');
  if (!text) return true;
  if (SAFE_ENUM_VALUES.has(text.toLowerCase())) return true;
  if (text.length > 64) return false;
  if (FIXED_DECIMAL_RE.test(text)) return true;
  return ISO_DATE_TIME_RE.test(text);
}

// 根/空键字符串没有语义键可依：只保留严格哨兵、纯 URL、纯 UA 与固定安全标量；
// 其余（含 `Title https://...`、`Name user@...`）整值映射，禁止片段替换残留自由文本。
function sanitizeRootString(value: string, seed: string): string {
  const text = String(value ?? '');
  if (!text) return text;
  const trimmed = text.trim();
  if (isStrictSentinel(trimmed)) return trimmed;
  if (/^https?:\/\/\S+$/i.test(trimmed)) return sanitizeUrl(trimmed, seed);
  if (UA_VALUE_RE.test(trimmed)) return mapUserAgent(`${seed}:ua`, trimmed);
  if (isFixedPreservedScalar(trimmed)) return trimmed;
  return mapName(`${seed}:root`, text.length);
}

function isPreservedValue(key: string, value: unknown): boolean {
  if (SAFE_ENUM_VALUES.has(String(value).toLowerCase())) return true;
  if (!PRESERVE_KEYS.has(normalizeKey(key))) return false;
  return isFixedPreservedScalar(value);
}

function failClosedUnknown(
  value: unknown,
  key: string,
  seed: string,
  ctx: SanitizerContext,
): string {
  ctx?.bumpClass?.('json_unknown_key');
  ctx?.allowedClear?.('json.unknown_key');
  return mapName(`${seed}:unknown:${normalizeKey(key)}`, String(value).length);
}

function sanitizeArgument(value: string, seed: string): string {
  const text = String(value ?? '');
  if (!text) return text;
  if (/https?:\/\//i.test(text)) return sanitizeUrl(text, seed);
  return mapSecret(`${seed}:arg`, 'arg');
}

function sanitizeKnownName(value: string, seed: string, ctx: SanitizerContext): string {
  const text = String(value ?? '');
  if (!text) return text;
  const consistency = ctx.consistency;
  if (!consistency) throw new Error('脱敏上下文缺少 consistency');
  return consistency.mapKnownName(text, seed);
}

// 头文本按 `Name: value` 逐行脱敏：敏感头/UA/其他头都替换成固定哨兵，
// 只保留 RFC 7230 token 形状的头名；裸 Cookie 串（a=b; c=d，含冒号值）整体替换；
// 非法头名/非头行也 fail-closed。
const COOKIE_PAIR_RE = /^[^:\n]+=[^;\n]*(?:;\s*[^:\n=]+=[^;\n]*)*$/;
const HEADER_NAME_TOKEN = "[!#$%&'*+\\-.^_`|~0-9A-Za-z]+";
const HEADER_LINE_RE = new RegExp(`^(\\s*)(${HEADER_NAME_TOKEN})(\\s*:\\s*)(.*)$`);

function sanitizeHeaderValue(name: string, value: unknown, seed: string): string {
  const text = String(value ?? '').trim();
  if (!text || isStrictSentinel(text)) return text;
  if (/^user-agent$/i.test(name)) return mapUserAgent(`${seed}:${name}`, text);
  // Cookie/Authorization/X-Api-Key 等敏感头与其它头都替换为 header 哨兵，只保留头名。
  return mapSecret(`${seed}:${name}`, 'header');
}

function sanitizeHeader(value: string, seed: string, ctx: SanitizerContext): string {
  const text = String(value ?? '');
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      return JSON.stringify(sanitizeJsonValue(parsed, `${seed}:header`, ctx, 'headers'));
    } catch {
      /* 非 JSON 头文本继续按行解析 */
    }
  }
  if (!trimmed) return text;
  const lines = text.split(/\r?\n/);
  let headerLike = 0;
  const mapped = lines.map((line) => {
    if (!line.trim()) return line;
    const indent = (line.match(/^\s*/) || [''])[0];
    // 裸 Cookie 含冒号（如 `session=abc:def`）时冒号前不是合法头名，
    // 必须先按 Cookie 串整行替换，避免把 `session=abc` 保留成头名。
    if (COOKIE_PAIR_RE.test(line.trim())) {
      ctx?.bumpClass?.('header_cookie');
      return `${indent}${mapSecret(`${seed}:cookie`, 'header')}`;
    }
    const match = line.match(HEADER_LINE_RE);
    if (!match) {
      ctx?.bumpClass?.('header_unknown_line');
      return `${indent}${mapSecret(`${seed}:line`, 'header')}`;
    }
    headerLike += 1;
    const [, , name, separator, rawValue] = match;
    return `${indent}${name}${separator}${sanitizeHeaderValue(name, rawValue, seed)}`;
  });
  if (!headerLike) {
    return `${(text.match(/^\s*/) || [''])[0]}${mapSecret(`${seed}:line`, 'header')}`;
  }
  return mapped.join('\n');
}

function sanitizePathWithQuery(value: unknown, seed: string): string {
  const text = String(value || '');
  const index = text.indexOf('?');
  if (index < 0) return sanitizeApiPath(text, seed);
  const params = new URLSearchParams(text.slice(index + 1));
  const pairs: string[] = [];
  let position = 0;
  for (const [key] of params) {
    // R9：query 键名默认 fail-closed 为 qk<8hex>，只保留 PUBLIC_QUERY_KEYS。
    pairs.push(`${mapQueryKey(key)}=q${digest(`${seed}:${key}:${position}`).slice(0, 8)}`);
    position += 1;
  }
  return `${sanitizeApiPath(text.slice(0, index), seed)}?${pairs.join('&')}`;
}

function sanitizeString(
  value: string,
  key: string,
  seed: string,
  ctx: SanitizerContext,
  parentKey: string,
): string {
  if (!value) return value;
  const normalized = normalizeKey(key);
  // 根/空键字符串没有语义键：整值映射，不再对自由文本做 URL/UA/邮箱片段替换。
  if (!normalized) return sanitizeRootString(value, `${seed}:root`);
  if (parentKey === 'hosts') return sanitizeHost(value, `${seed}:hosts`);
  if (QUERY_KEY_RE.test(normalizeKey(parentKey)) || QUERY_KEY_RE.test(normalized)) return '';
  if (parentKey === 'headers') return mapSecret(`${seed}:header`, 'header');
  if (parentKey === 'args') return sanitizeArgument(value, `${seed}:arg`);
  if (HEADER_KEY_RE.test(key)) return sanitizeHeader(value, `${seed}:header`, ctx);
  if (key === 'secret') return ['set', 'updated', 'cleared'].includes(value) ? value : 'updated';
  if (/request_id$/i.test(key)) return `req-${mapSecret(seed, 'request').slice(-10)}`;
  if (isSensitiveKey(key) || LEGACY_SECRET_KEYS.has(normalized)) {
    const kind = /uuid|shortid/.test(normalized)
      ? 'uuid'
      : /token/.test(normalized)
        ? 'token'
        : 'secret';
    return mapSecret(`${seed}:${normalized}`, kind);
  }
  if (HOST_KEY_RE.test(key)) return sanitizeHost(value, `${seed}:${key}`);
  if (PROXY_PATH_KEY_RE.test(key)) return sanitizePathWithQuery(value, `${seed}:${key}`);
  const proxy = sanitizeProxyUri(value, `${seed}:${key}`);
  if (proxy) return proxy;
  if (URL_KEY_RE.test(key)) return sanitizeUrlTemplate(value, `${seed}:${key}`);
  if (NAME_KEY_RE.test(key)) return sanitizeKnownName(value, `${seed}:${key}`, ctx);
  if (MODEL_KEY_RE.test(key)) return mapModelName(value, `${seed}:${key}`);
  if (IDENTIFIER_KEY_RE.test(key)) return mapName(`${seed}:${key}`, String(value).length);
  // R7：普通/未知键的自由文本不再做 URL/UA/邮箱片段替换——片段替换会把
  // `Name https://...`、`Name user@...` 周边的英文/拼音姓名原样留下。
  // 只允许纯 URL、纯 UA、严格哨兵、公开枚举与固定安全标量；其余整值映射，
  // JSON 结构、键名与数组长度保持不变。
  if (/^https?:\/\/\S+$/i.test(value)) return sanitizeUrl(value, `${seed}:${key}`);
  if (UA_VALUE_RE.test(value)) return mapUserAgent(`${seed}:${key}`, value);
  if (isStrictSentinel(value)) return value;
  if (isPreservedValue(key, value)) return value;
  if (isFixedPreservedScalar(value)) return value;
  return failClosedUnknown(value, key, seed, ctx);
}

function sanitizeObjectKey(key: string, parentKey: string, seed: string): string {
  if (parentKey === 'hosts') return sanitizeHost(key, `${seed}:hostkey`);
  if (/[一-鿿]/.test(key) || /^https?:\/\//i.test(key)) {
    return mapName(`${seed}:key`, key.length);
  }
  if (key.includes('.') && !/^\d+(\.\d+)+$/.test(key)) {
    return mapName(`${seed}:key`, key.length);
  }
  if (UUID_RE.test(key) || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(key)) {
    return mapName(`${seed}:key`, key.length);
  }
  return key;
}

/** R3：query/queryParams/searchParams 键统一判定，供其他 JSON 列复用。 */
export function isQueryObjectKey(key: string): boolean {
  return QUERY_KEY_RE.test(normalizeKey(key));
}

// R3：query 统一 fail-closed 为 `{}`。键名本身也可能是自定义字段，值一律不保留。
export function sanitizeQueryObject(
  value: unknown,
  seed: string,
  ctx: SanitizerContext,
): Record<string, never> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    ctx?.bumpClass?.('json_query_non_object');
    ctx?.allowedClear?.('json.query');
    ctx?.note?.('json', 'query 非对象/数组，已替换为 {}');
  }
  return {};
}

// R5：id/ids 只允许数字、数字数组或严格哨兵；其他形状映射/清零并计数。
function sanitizeIdValue(
  value: unknown,
  key: string,
  seed: string,
  ctx: SanitizerContext,
): unknown {
  const name = normalizeKey(key);
  const reject = (length: number, index = '') => {
    ctx?.bumpClass?.('json_id_non_numeric');
    ctx?.allowedClear?.(`json.${name}`);
    return mapName(`${seed}:${name}${index}`, length);
  };
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean' || value === null) return value;
  if (typeof value === 'string') {
    return isStrictSentinel(value) ? value : reject(value.length);
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      if (typeof item === 'number') return Number.isFinite(item) ? item : 0;
      if (typeof item === 'boolean' || item === null) return item;
      return reject(String(item).length, `:${index}`);
    });
  }
  return 0;
}

function sanitizeModelIds(value: unknown, seed: string, ctx: SanitizerContext): unknown[] {
  if (!Array.isArray(value)) {
    ctx?.bumpClass?.('json_model_ids_invalid');
    ctx?.allowedClear?.('json.modelIds');
    return [];
  }
  return value.map((item, index) => {
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    ctx?.bumpClass?.('json_model_ids_invalid');
    ctx?.allowedClear?.('json.modelIds');
    return mapName(`${seed}:model-id:${index}`, String(item).length);
  });
}

function sanitizeModelWeights(
  value: unknown,
  seed: string,
  ctx: SanitizerContext,
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    ctx?.bumpClass?.('json_unknown_key');
    ctx?.allowedClear?.('json.modelWeights');
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!/^\d+$/.test(key)) {
      ctx?.bumpClass?.('json_unknown_key');
      ctx?.allowedClear?.('json.unknown_key');
      out[mapName(`${seed}:weight-key`, key.length)] = 0;
      continue;
    }
    if (typeof item === 'number' && Number.isFinite(item)) out[key] = item;
    else if (typeof item === 'boolean' || item === null) out[key] = item;
    else {
      ctx?.bumpClass?.('json_unknown_number');
      ctx?.allowedClear?.('json.modelWeights');
      out[key] = 0;
    }
  }
  return out;
}

// R4：未知键数字不原样保留；布尔/null 仍可保留（由调用方提前返回）。
function sanitizeNumber(value: number, key: string, seed: string, ctx: SanitizerContext): number {
  const name = normalizeKey(key);
  if (!Number.isFinite(value)) {
    ctx?.bumpClass?.('json_unknown_number');
    ctx?.allowedClear?.('json.unknown_number');
    return 0;
  }
  if (ID_KEYS.has(name) || PRESERVE_KEYS.has(name)) return value;
  ctx?.bumpClass?.('json_unknown_number');
  ctx?.allowedClear?.('json.unknown_number');
  return 0;
}

export function sanitizeJsonValue<T>(
  value: T,
  seed: string,
  ctx?: SanitizerContext,
  parentKey?: string,
): Sanitized<T>;
export function sanitizeJsonValue(
  value: unknown,
  seed: string,
  ctx?: SanitizerContext,
  parentKey = '',
): unknown {
  const context = ctx ?? {};
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return sanitizeNumber(value, parentKey, seed, context);
  if (Array.isArray(value)) {
    return value.map((item, index) => sanitizeJsonValue(item, `${seed}:${index}`, ctx, parentKey));
  }
  if (typeof value === 'object') {
    if (parentKey === 'headers') {
      return Object.fromEntries(
        Object.keys(value).map((key) => [key, mapSecret(`${seed}:${key}`, 'header')]),
      );
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const normalized = normalizeKey(key);
      if (QUERY_KEY_RE.test(normalized)) {
        out[key] = sanitizeQueryObject(item, `${seed}:${key}`, context);
        continue;
      }
      if (MODEL_IDS_RE.test(key)) {
        out[key] = sanitizeModelIds(item, `${seed}:${key}`, context);
        continue;
      }
      if (normalized === MODEL_WEIGHTS_KEY) {
        out[key] = sanitizeModelWeights(item, `${seed}:${key}`, context);
        continue;
      }
      if (ID_KEYS.has(normalized)) {
        out[key] = sanitizeIdValue(item, key, `${seed}:${key}`, context);
        continue;
      }
      if (HOST_KEY_RE.test(key) && typeof item === 'string') {
        out[sanitizeObjectKey(key, parentKey, seed)] = sanitizeHost(item, `${seed}:${key}`);
        continue;
      }
      const nextKey = sanitizeObjectKey(key, parentKey, seed);
      // header 对象逐值映射为 header 哨兵；header 字符串仍交给 sanitizeHeader
      // 解析 `Name: value` 文本，不能直接整串替换。
      if (HEADER_KEY_RE.test(key) && item && typeof item === 'object') {
        out[nextKey] = sanitizeJsonValue(item, `${seed}:${key}`, ctx, 'headers');
        continue;
      }
      const nextParent = parentKey === 'hosts' ? 'hosts' : key;
      out[nextKey] = sanitizeJsonValue(item, `${seed}:${key}`, ctx, nextParent);
    }
    return out;
  }
  if (typeof value === 'string') {
    return sanitizeString(value, parentKey, seed, context, '');
  }
  return value;
}

export function sanitizeJsonText(
  raw: unknown,
  seed: string,
  ctx: SanitizerContext,
  fallback = '{}',
): { value: string; parsed: boolean } {
  const text = String(raw ?? '');
  if (!text.trim()) return { value: text, parsed: true };
  try {
    const parsed = JSON.parse(text);
    return { value: JSON.stringify(sanitizeJsonValue(parsed, seed, ctx)), parsed: true };
  } catch {
    return { value: fallback, parsed: false };
  }
}
