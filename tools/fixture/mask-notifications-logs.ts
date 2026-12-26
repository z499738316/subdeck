// notification_channels / deliveries / event_state 与 access_logs / audit_logs 的脱敏。
import { UA_SIGNATURES } from './constants.ts';
import {
  mapHash,
  mapIp,
  mapModelName,
  mapName,
  mapUserAgent,
  sanitizeHost,
  sanitizeUrl,
} from './deterministic.ts';
import {
  SAFE_ENUM_VALUES,
  isQueryObjectKey,
  sanitizeJsonText,
  sanitizeQueryObject,
} from './json-sanitize.ts';
import { mapKnownNameColumn, mapNameColumn, newOutput, setColumn } from './mask-helpers.ts';
import type { MaskHelperContext, MaskOutput } from './mask-helpers.ts';
import { normalizeKey } from './key-policy.ts';
import { isStrictSentinel } from './sentinel.ts';

interface NotificationConsistency {
  mapKnownName(value: unknown, seed?: string): string;
  hasSubscription(name: unknown): boolean;
  subscriptionName(name: unknown): string;
  mapKnownSlug(value: unknown, seed?: string): string;
  mcpTokenPrefix(original: unknown): string;
  requestId(value: unknown): string;
}

interface NotificationMaskContext extends MaskHelperContext {
  consistency: NotificationConsistency;
  note(table: string, message: string): void;
  allowedClear(name: string): void;
}

const ROUTE_SEGMENTS = new Set([
  'api',
  'sub',
  'subscriptions',
  'rules',
  'tvbox',
  'booksource',
  'book',
  'sources',
  'mcp',
  'open',
  'download',
  'status',
  'health',
  'v1',
  'cc',
  'ai',
  'profile',
  'public',
  's',
  'g',
]);
const NAME_KEYS = new Set([
  'name',
  'title',
  'resource_name',
  'target_name',
  'object_name',
  'channel_name',
  'source_name',
  'group',
  'group_name',
]);
const MODEL_KEYS = new Set(['model', 'upstream_model', 'upstreammodel', 'client_model']);
const SAFE_DETAIL_RE = /^(true|false|null|-?\d+(\.\d+)?)$/;
const UA_RE = /(Mozilla\/|curl\/|python-requests|okhttp\/|Go-http-client)/;
// R4：detail 内未知数字不原样保留；仅这些结构/计数字段保留数字。
const DETAIL_NUMBER_KEYS = new Set([
  'id',
  'ids',
  'count',
  'port',
  'status',
  'code',
  'level',
  'priority',
  'interval',
  'duration',
  'bytes',
  'ms',
  'size',
  'weight',
  'timeout',
]);

function syntheticChannelConfig(type: unknown): Record<string, unknown> {
  switch (String(type || '')) {
    case 'feishu':
      return { type, url: 'https://feishu.example.test/open-apis/bot/v2/hook/fixture' };
    case 'pushplus':
      return { type, token: 'fixture-pushplus-token' };
    case 'webhook':
      return {
        type,
        url: 'https://hooks.example.test/fixture',
        headerName: 'X-Fixture-Token',
        headerValue: 'fixture-header-value',
        signingSecret: 'fixture-signing-secret',
      };
    case 'ntfy':
      return {
        type,
        url: 'https://ntfy.example.test',
        topic: 'fixture-topic',
        priority: 3,
        tags: ['fixture'],
      };
    case 'bark':
      return { type, url: 'https://bark.example.test', key: 'fixture-bark-key', level: 'active' };
    case 'gotify':
      return {
        type,
        url: 'https://gotify.example.test',
        token: 'fixture-gotify-token',
        priority: 5,
      };
    default:
      return { type };
  }
}

export function maskNotificationChannel(
  row: Record<string, unknown>,
  ctx: NotificationMaskContext,
): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `channel-name:${row.id}`, ctx);
  const encrypted = String(row.config_encrypted ?? '');
  if (encrypted) {
    ctx.bumpClass('v1_ciphertext');
    const config = JSON.stringify({ ...syntheticChannelConfig(row.type), fixture: true });
    setColumn(row, out, 'config_encrypted', ctx.encrypt(config), 'E');
  }
  return out;
}

export function maskNotificationDelivery(
  row: Record<string, unknown>,
  ctx: NotificationMaskContext,
): MaskOutput {
  const out = newOutput();
  mapKnownNameColumn(row, out, 'object_name', `delivery-object:${row.id}`, ctx);
  mapKnownNameColumn(row, out, 'channel_name', `delivery-channel:${row.id}`, ctx);
  return out;
}

function mapEventKey(value: unknown, ctx: NotificationMaskContext): string {
  const text = String(value ?? '');
  if (!text) return text;
  if (/^\d+$/.test(text)) return text;
  if (text === 'tvbox_check' || text === 'book_source_check') return text;
  if (text.startsWith('ai-budget:')) {
    return text
      .split(':')
      .map((segment, index) => {
        if (index === 0) return segment;
        if (/^\d+$/.test(segment) || /^\d{4}(-\d{2}){0,2}$/.test(segment)) return segment;
        if (/^(day|month|global|resource|aggregate|channel)$/.test(segment)) return segment;
        return ctx.consistency.mapKnownName(segment, `event-key:${index}`);
      })
      .join(':');
  }
  if (ctx.consistency.hasSubscription(text)) return ctx.consistency.subscriptionName(text);
  return ctx.consistency.mapKnownName(text, 'event-key');
}

export function maskNotificationEventState(
  row: Record<string, unknown>,
  ctx: NotificationMaskContext,
): MaskOutput {
  const out = newOutput();
  setColumn(row, out, 'event_key', mapEventKey(row.event_key, ctx), 'M');
  mapKnownNameColumn(
    row,
    out,
    'object_name',
    `event-object:${row.event_type}:${row.event_key}`,
    ctx,
  );
  return out;
}

function mapAccessPath(pathname: unknown, seed: string, ctx: NotificationMaskContext): string {
  const parts = String(pathname ?? '').split('/');
  return parts
    .map((segment, index) => {
      if (!segment || ROUTE_SEGMENTS.has(segment) || /^\d+$/.test(segment)) return segment;
      const ext = segment.match(/\.(json|ya?ml|txt|list|xml|conf|js|css)$/i);
      const base = ext ? segment.slice(0, -ext[0].length) : segment;
      return `${ctx.consistency.mapKnownSlug(base, `${seed}:${index}`)}${ext ? ext[0] : ''}`;
    })
    .join('/');
}

function sanitizeDetailString(
  value: string,
  key: string,
  seed: string,
  ctx: NotificationMaskContext,
  inSummary: boolean,
): string {
  if (key === 'url') {
    if (inSummary) return '';
    return sanitizeUrl(value, `${seed}:url`);
  }
  if (key === 'slug') return ctx.consistency.mapKnownSlug(value, `${seed}:slug`);
  if (key === 'path') return mapAccessPath(value, `${seed}:path`, ctx);
  if (key === 'host') return sanitizeHost(value, `${seed}:host`);
  if (/request_id$/i.test(key)) return `req-${mapHash(`${seed}:request`, 10)}`;
  if (MODEL_KEYS.has(key)) return mapModelName(value, `${seed}:model`);
  if (NAME_KEYS.has(key)) return ctx.consistency.mapKnownName(value, `${seed}:${key}`);
  if (key === 'secret') return ['set', 'updated', 'cleared'].includes(value) ? value : 'updated';
  if (/token/i.test(key)) {
    const mapped = ctx.consistency.mcpTokenPrefix(value);
    if (mapped) return mapped;
    return `sdk_${mapHash(`${seed}:token`, 8)}`;
  }
  if (SAFE_DETAIL_RE.test(value)) return value;
  if (UA_RE.test(value)) return mapUserAgent(`${seed}:ua`, value);
  if (/https?:\/\//i.test(value)) return sanitizeUrl(value, `${seed}:url`);
  // 未知键不允许回落为原文：统一映射为定长 fixture 文本。
  ctx.bumpClass('detail_unknown_key');
  return mapName(`${seed}:unknown:${key}`, value.length);
}

function sanitizeDetailValue(
  value: unknown,
  key: string,
  seed: string,
  ctx: NotificationMaskContext,
  inSummary: boolean,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean') return value;
  // R3：query 及同类字段只允许对象，字符串/数组 fail-closed 为 {}。
  if (isQueryObjectKey(key)) return sanitizeQueryObject(value, `${seed}:query`, ctx);
  if (typeof value === 'number') {
    if (Number.isFinite(value) && DETAIL_NUMBER_KEYS.has(normalizeKey(key))) return value;
    ctx.bumpClass('json_unknown_number');
    ctx.allowedClear('json.unknown_number');
    return 0;
  }
  if (Array.isArray(value)) {
    return (value as unknown[]).map((item: unknown, index: number) =>
      sanitizeDetailValue(item, key, `${seed}:${index}`, ctx, inSummary),
    );
  }
  if (typeof value === 'object') {
    // detail 外部 JSON 边界：运行期已确认对象且非数组，按已知对象读取键。
    const record = value as Record<string, unknown>;
    const nextSummary = inSummary || key === 'summary';
    const out: Record<string, unknown> = {};
    for (const [childKey, child] of Object.entries(record)) {
      out[childKey] = sanitizeDetailValue(child, childKey, `${seed}:${childKey}`, ctx, nextSummary);
    }
    return out;
  }
  if (typeof value === 'string') {
    return sanitizeDetailString(value, key, seed, ctx, inSummary);
  }
  return value;
}

function sanitizeDetail(
  raw: unknown,
  seed: string,
  ctx: NotificationMaskContext,
  table: string,
): { value: string; parsed: boolean } {
  const text = String(raw ?? '');
  if (!text.trim()) return { value: text, parsed: true };
  try {
    const parsed: unknown = JSON.parse(text);
    return {
      value: JSON.stringify(sanitizeDetailValue(parsed, '', seed, ctx, false)),
      parsed: true,
    };
  } catch {
    ctx.note(table, 'detail 解析失败，已清空');
    return { value: '{}', parsed: false };
  }
}

// variant 允许少量固定枚举，也可能混入 UA/URL/JSON；只保留公开枚举、严格哨兵与
// JSON/UA 的整值处理，其他自由文本一律整串映射。不得再对自由文本做片段替换，
// 否则 `Name https://...` / `Name user@...` 会保留英文/拼音姓名。
function sanitizeVariant(
  raw: unknown,
  seed: string,
  ctx: NotificationMaskContext,
): { value: string; parsed: boolean } {
  const text = String(raw ?? '');
  if (!text) return { value: text, parsed: true };
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return sanitizeJsonText(text, seed, ctx, trimmed.startsWith('{') ? '{}' : '[]');
  }
  if (isStrictSentinel(trimmed)) return { value: trimmed, parsed: true };
  if (UA_SIGNATURES.some((signature) => text.includes(signature))) {
    return { value: mapUserAgent(seed, text), parsed: true };
  }
  if (SAFE_ENUM_VALUES.has(trimmed.toLowerCase())) return { value: trimmed, parsed: true };
  return { value: mapName(seed, text.length), parsed: true };
}

export function maskAccessLog(
  row: Record<string, unknown>,
  ctx: NotificationMaskContext,
): MaskOutput {
  const out = newOutput();
  // request_id 与 audit_logs / ai_request_samples 同一映射（三表一致）。
  if (row.request_id)
    setColumn(row, out, 'request_id', ctx.consistency.requestId(row.request_id), 'M');
  mapKnownNameColumn(row, out, 'target_name', `access-target:${row.id}`, ctx);
  if (row.slug)
    setColumn(
      row,
      out,
      'slug',
      ctx.consistency.mapKnownSlug(row.slug, `access-slug:${row.id}`),
      'M',
    );
  if (row.path)
    setColumn(row, out, 'path', mapAccessPath(row.path, `access-path:${row.id}`, ctx), 'M');
  if (row.ip) {
    ctx.bumpClass('ip');
    setColumn(row, out, 'ip', mapIp(row.ip, `access-ip:${row.id}`), 'A');
  }
  if (row.user_agent) {
    ctx.bumpClass('user_agent');
    // access_logs.user_agent 来自 node:sqlite 行：上一行已确认真值，按文本列交给 UA 映射。
    setColumn(
      row,
      out,
      'user_agent',
      mapUserAgent(`access-ua:${row.id}`, row.user_agent as string),
      'A',
    );
  }
  if (row.variant) {
    const variant = sanitizeVariant(row.variant, `access-variant:${row.id}`, ctx);
    setColumn(row, out, 'variant', variant.value, variant.parsed ? 'S' : 'C');
    if (!variant.parsed) {
      ctx.note('access_logs', 'variant 解析失败，已替换为空结构');
      ctx.allowedClear('access_logs.variant');
    }
  }
  if (row.model)
    setColumn(row, out, 'model', mapModelName(row.model, `access-model:${row.id}`), 'M');
  if (row.upstream_model) {
    setColumn(
      row,
      out,
      'upstream_model',
      mapModelName(row.upstream_model, `access-upstream:${row.id}`),
      'M',
    );
  }
  const detail = sanitizeDetail(row.detail, `access-detail:${row.id}`, ctx, 'access_logs');
  setColumn(row, out, 'detail', detail.value, detail.parsed ? 'M/S' : 'C');
  if (!detail.parsed) ctx.allowedClear('access_logs.detail');
  return out;
}

function mapUsername(value: unknown, ctx: NotificationMaskContext): string {
  const text = String(value ?? '');
  if (!text) return text;
  if (text.startsWith('mcp:')) {
    return `mcp:${ctx.consistency.mapKnownName(text.slice(4), 'audit-username')}`;
  }
  return 'admin';
}

export function maskAuditLog(
  row: Record<string, unknown>,
  ctx: NotificationMaskContext,
): MaskOutput {
  const out = newOutput();
  // request_id 与 access_logs / ai_request_samples 同一映射（三表一致）。
  if (row.request_id)
    setColumn(row, out, 'request_id', ctx.consistency.requestId(row.request_id), 'M');
  mapKnownNameColumn(row, out, 'target_name', `audit-target:${row.id}`, ctx);
  setColumn(row, out, 'username', mapUsername(row.username, ctx), 'M');
  if (row.ip) {
    ctx.bumpClass('ip');
    setColumn(row, out, 'ip', mapIp(row.ip, `audit-ip:${row.id}`), 'A');
  }
  if (row.user_agent) {
    ctx.bumpClass('user_agent');
    // audit_logs.user_agent 来自 node:sqlite 行：上一行已确认真值，按文本列交给 UA 映射。
    setColumn(
      row,
      out,
      'user_agent',
      mapUserAgent(`audit-ua:${row.id}`, row.user_agent as string),
      'A',
    );
  }
  const detail = sanitizeDetail(row.detail, `audit-detail:${row.id}`, ctx, 'audit_logs');
  setColumn(row, out, 'detail', detail.value, detail.parsed ? 'M/S' : 'C');
  if (!detail.parsed) ctx.allowedClear('audit_logs.detail');
  return out;
}
