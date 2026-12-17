import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../../../infra/errors.js';
import { aiEndpointSemantic } from '../../../shared/ai/protocol/index.js';
import {
  MAX_VIDEO_SECONDS,
  VIDEO_ID_MAX_PAYLOAD_BYTES,
  VIDEO_ID_MAX_UPSTREAM_LENGTH,
  VIDEO_ID_PREFIX,
  VIDEO_ID_SIGNATURE_BYTES,
  VIDEO_ID_SIGNING_LABEL,
} from '../constants.js';
import { aiModelRows, aiWithRowOverrides } from '../../../shared/ai/models.js';
import { resolveAggregateTargets } from '../../../shared/ai/aggregate-targets.js';
import type {
  AiEndpointConfig,
  AiModelEndpoint,
  AiModelResource,
  AiModelRow,
} from '../../../types/ai.js';

/*
 * 视频签名与纯规则（B5a 可注入版本）：signingKey 由调用方从 secret.key
 * 派生并注入（deriveVideoSigningKey），本文件不读 secret.key、不 import db。
 */

/** 签名载荷：字段顺序固定为 v、a、s、r、u、t、m、w、n，避免等价 JSON 多义性。 */
interface VideoIdPayload {
  v: number;
  a: number;
  r: number;
  s: string;
  u: string;
  t: number;
  m: number;
  w: string;
  n: string;
}

/** 解码后的视频 ID；绑定签发聚合、命中行与对外名。 */
interface DecodedVideoId {
  v: number;
  a: number;
  s: string;
  r: number;
  u: string;
  t: number;
  m: number;
  w: string;
  mapping: string;
}

/** 解码载荷读取视图：字段来自不可信 base64 JSON，逐项 Number/typeof 校验。 */
interface VideoIdPayloadView {
  v?: unknown;
  a?: unknown;
  s?: unknown;
  r?: unknown;
  u?: unknown;
  t?: unknown;
  m?: unknown;
  w?: unknown;
  n?: unknown;
}

const VIDEO_PAYLOAD_KEYS = ['v', 'a', 's', 'r', 'u', 't', 'm', 'w', 'n'];
const VIDEO_PAYLOAD_KEY_SET = new Set<string>(VIDEO_PAYLOAD_KEYS);
const VIDEO_ID_VERSION = 2;
const MAX_SLUG_LENGTH = 120;
const MAX_MODEL_LENGTH = 200;

function hasControlChars(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 签发聚合与命中行绑定信息（必须来自当前请求与路由命中结果）。 */
interface VideoSigningBinding {
  aggregateId?: unknown;
  aggregateSlug?: unknown;
  rowModel?: unknown;
}

/** 视频资源视图：验签后校验归属所需字段。 */
interface VideoResourceView {
  kind?: unknown;
  enabled?: unknown;
  id?: unknown;
  ai?: AiModelResource | null;
}

/** 签名入口解析的聚合配置视图。 */
interface AggregateConfigView {
  config?: unknown;
}

/** 请求体里的视频时长字段。 */
interface VideoDurationBodyView {
  seconds?: unknown;
  duration?: unknown;
}

/** 上游视频载荷的读取视图（original payload 或上游响应 JSON）。 */
interface VideoPayloadView {
  seconds?: unknown;
  duration?: unknown;
  duration_seconds?: unknown;
  data?: VideoDurationBodyView | null;
}

type LookupResourceFn = Parameters<typeof resolveAggregateTargets>[1];

/** 从 secret.key 原始 32 字节派生视频签名密钥（与旧实现逐字节一致）。 */
export function deriveVideoSigningKey(secretKey: string | Buffer | null | undefined) {
  if (!secretKey || secretKey.length !== 32) {
    return null;
  }
  return createHmac('sha256', secretKey)
    .update(VIDEO_ID_SIGNING_LABEL)
    .digest()
    .subarray(0, VIDEO_ID_SIGNATURE_BYTES);
}

function videoSignature(payloadSegment: string, signingKey: Buffer) {
  return createHmac('sha256', signingKey)
    .update(`${VIDEO_ID_PREFIX}:${payloadSegment}`)
    .digest()
    .subarray(0, VIDEO_ID_SIGNATURE_BYTES)
    .toString('base64url');
}

function normalizePayloadText(value: unknown, maxLength: number, allowEmpty = false) {
  if (typeof value !== 'string') return null;
  if (value.length > maxLength) return null;
  if (!allowEmpty && !value) return null;
  return value;
}

function readBinding(binding: unknown) {
  const view = (binding && typeof binding === 'object' ? binding : {}) as VideoSigningBinding;
  const aggregateId = Number(view.aggregateId);
  if (!Number.isSafeInteger(aggregateId) || aggregateId <= 0) return null;
  const aggregateSlug = normalizePayloadText(view.aggregateSlug, MAX_SLUG_LENGTH);
  if (!aggregateSlug || hasControlChars(aggregateSlug)) return null;
  const rowModel = normalizePayloadText(view.rowModel, MAX_MODEL_LENGTH);
  if (!rowModel) return null;
  return { aggregateId, aggregateSlug, rowModel };
}

export function signVideoId(
  resourceId: unknown,
  upstreamId: unknown,
  issuedAt: unknown = Date.now(),
  rowIndex: unknown = null,
  mapping: unknown = '',
  signingKey: Buffer | null = null,
  binding: unknown = null,
) {
  if (!signingKey) throw new Error('signVideoId 需要注入 signingKey');
  const r = Number(resourceId);
  const u = normalizePayloadText(String(upstreamId ?? ''), VIDEO_ID_MAX_UPSTREAM_LENGTH);
  const m = Number(rowIndex);
  const n = normalizePayloadText(String(mapping ?? '').trim(), 200);
  const bound = readBinding(binding);
  if (!Number.isInteger(r) || r <= 0 || !u || !Number.isInteger(m) || m < 0 || !n || !bound) {
    throw new Error('视频 ID 参数不合法');
  }
  const t = Number(issuedAt);
  const payload: VideoIdPayload = {
    v: VIDEO_ID_VERSION,
    a: bound.aggregateId,
    r,
    s: bound.aggregateSlug,
    u,
    t: Number.isFinite(t) && t > 0 ? t : Date.now(),
    m,
    w: bound.rowModel,
    n,
  };
  const payloadSegment = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${VIDEO_ID_PREFIX}.${payloadSegment}.${videoSignature(payloadSegment, signingKey)}`;
}

function decodePayloadView(payload: unknown): DecodedVideoId | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const view = payload as VideoIdPayloadView;
  const keys = Object.keys(view);
  if (
    keys.length !== VIDEO_PAYLOAD_KEYS.length ||
    keys.some((key) => !VIDEO_PAYLOAD_KEY_SET.has(key))
  ) {
    return null;
  }
  const v = view.v;
  const a = view.a;
  const s = view.s;
  const r = view.r;
  const u = view.u;
  const t = view.t;
  const m = view.m;
  const w = view.w;
  const n = view.n;
  if (v !== VIDEO_ID_VERSION) return null;
  if (typeof a !== 'number' || !Number.isSafeInteger(a) || a <= 0) return null;
  if (typeof s !== 'string' || !s || s.length > MAX_SLUG_LENGTH) return null;
  if (hasControlChars(s)) return null;
  if (typeof r !== 'number' || !Number.isInteger(r) || r <= 0) return null;
  if (typeof u !== 'string' || !u || u.length > VIDEO_ID_MAX_UPSTREAM_LENGTH) return null;
  if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0) return null;
  if (typeof m !== 'number' || !Number.isInteger(m) || m < 0) return null;
  if (typeof w !== 'string' || !w || w.length > MAX_MODEL_LENGTH) return null;
  if (typeof n !== 'string' || !n || n.length > 200) return null;
  return { v, a, s, r, u, t, m, w, mapping: n };
}

export function decodeVideoId(
  token: unknown,
  signingKey: Buffer | null | undefined = null,
): DecodedVideoId | null {
  if (!signingKey) return null;
  const text = String(token || '');
  if (!text.startsWith(`${VIDEO_ID_PREFIX}.`)) return null;
  const parts = text.split('.');
  if (parts.length !== 3) return null;
  const payloadSegment = parts[1];
  const sigSegment = parts[2];
  if (
    !payloadSegment ||
    payloadSegment.length > VIDEO_ID_MAX_PAYLOAD_BYTES ||
    !/^[A-Za-z0-9_-]+$/.test(payloadSegment)
  ) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]{22}$/.test(sigSegment)) return null;
  const expected = videoSignature(payloadSegment, signingKey);
  const actualBuffer = Buffer.from(sigSegment);
  const expectedBuffer = Buffer.from(expected);
  if (
    actualBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    return null;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  // 签名已验证的 base64 JSON 载荷；仍严格校验 v2 绑定字段与精简键集。
  return decodePayloadView(payload);
}

function findRowEndpoint(row: AiModelRow | null | undefined, type: string): AiModelEndpoint | null {
  const endpoints: AiModelEndpoint[] = Array.isArray(row?.effectiveEndpoints)
    ? row.effectiveEndpoints
    : [];
  const exact = endpoints.find((item) => item?.type === type);
  if (exact) return exact;
  return endpoints.find((item) => aiEndpointSemantic(item) === type) || null;
}

function isServableVideoRow(row: AiModelRow | null | undefined) {
  if (!row) return false;
  return (
    Boolean(row.enabled) &&
    row.effectiveType === 'video' &&
    Boolean(findRowEndpoint(row, 'openai-video'))
  );
}

/** 验签后校验归属：资源存在、启用、属于当前聚合、存在启用的视频条目。 */
export function verifyVideoId(
  token: unknown,
  aggregate: unknown,
  {
    signingKey,
    lookupResource,
  }: {
    signingKey?: Buffer | null;
    lookupResource?: unknown;
  } = {},
) {
  if (typeof lookupResource !== 'function') {
    throw new Error('verifyVideoId 需要注入 lookupResource');
  }
  // 边界：注入的资源查找函数；run-time 已校验可调用，返回形状由调用方保证。
  const lookup = lookupResource as LookupResourceFn;
  const parsed = decodeVideoId(token, signingKey);
  if (!parsed) return null;
  const aggregateView =
    aggregate && typeof aggregate === 'object'
      ? (aggregate as { id?: unknown; slug?: unknown; config?: unknown })
      : null;
  if (!aggregateView) return null;
  if (Number(aggregateView.id) !== parsed.a) return null;
  if (String(aggregateView.slug ?? '') !== parsed.s) return null;
  const resource = lookup(parsed.r) as VideoResourceView | null | undefined;
  if (!resource || resource.kind !== 'ai_model' || !resource.enabled) return null;
  if (Number(resource.id) !== parsed.r) return null;
  const rows = aiModelRows(resource.ai);
  const row = rows[parsed.m];
  if (!row || row.index !== parsed.m || !isServableVideoRow(row)) return null;
  if (row.model !== parsed.w) return null;
  if (!row.mappings.includes(parsed.mapping) && parsed.mapping !== row.model) return null;
  const targets = resolveAggregateTargets(
    (aggregate as AggregateConfigView | null)?.config,
    lookup,
  ).targets;
  const targeted = targets.some(
    (target) =>
      Number(target.resourceId) === (resource.id as number) &&
      target.type === 'video' &&
      target.model === row.model,
  );
  if (!targeted) return null;
  const endpoint = findRowEndpoint(row, 'openai-video');
  if (!endpoint) return null;
  return {
    resource,
    upstreamId: parsed.u,
    issuedAt: parsed.t,
    row,
    mapping: parsed.mapping,
    endpoint,
  };
}

export function videoEndpointPath(
  endpoint: AiEndpointConfig | null | undefined,
  upstreamId: unknown,
  content = false,
) {
  const base = String(endpoint?.path || '/v1/videos').replace(/\/+$/, '');
  return `${base}/${encodeURIComponent(String(upstreamId))}${content ? '/content' : ''}`;
}

const VIDEO_URL_KEYS = new Set(['url', 'content_url', 'video_url']);

function rewriteVideoUrls(value: unknown, contentUrl: string, depth = 0): unknown {
  if (!value || typeof value !== 'object' || depth > 4) return value;
  if (Array.isArray(value)) {
    return value.map((item) => rewriteVideoUrls(item, contentUrl, depth + 1));
  }
  // 边界：上游视频 JSON 对象；对象/非数组守卫之后按键遍历。
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(source)) {
    if (VIDEO_URL_KEYS.has(key) && typeof child === 'string') {
      out[key] = contentUrl;
      continue;
    }
    out[key] = rewriteVideoUrls(child, contentUrl, depth + 1);
  }
  return out;
}

export function rewriteVideoPayload(payload: unknown, slug: unknown, signedId: unknown) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const contentUrl = `/ai/${slug}/v1/videos/${signedId}/content`;
  // 边界：对象/非数组入参经 rewriteVideoUrls 返回新的普通对象。
  const out = rewriteVideoUrls(payload, contentUrl) as Record<string, unknown>;
  out.id = signedId;
  return out;
}

export function validateRequestedVideoSeconds(body: unknown) {
  const view = body as VideoDurationBodyView | null | undefined;
  const candidates = [view?.seconds, view?.duration];
  let requested = 0;
  for (const value of candidates) {
    if (value === undefined || value === null || value === '') continue;
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_VIDEO_SECONDS) {
      throw new HttpError(400, `视频时长必须是 0–${MAX_VIDEO_SECONDS} 秒之间的数字`);
    }
    if (requested && seconds !== requested) {
      throw new HttpError(400, 'seconds 与 duration 冲突，请只提交一个视频时长');
    }
    requested = seconds;
  }
  return requested;
}

export function videoMaxSeconds(resource: unknown, row: AiModelRow | null = null) {
  // 边界：资源视图；ai 由资源行 JSON 注入，读取到的值原样传给共享归一函数。
  const resourceView = resource as { ai?: AiModelResource | null } | null | undefined;
  const ai = row ? aiWithRowOverrides(resourceView?.ai, row) : resourceView?.ai;
  const durations = ai?.typeConfig?.durations;
  if (Array.isArray(durations)) {
    const values = durations
      .map((item) => Number(item))
      .filter((item) => Number.isFinite(item) && item > 0 && item <= MAX_VIDEO_SECONDS);
    if (values.length) return Math.max(...values);
  }
  return MAX_VIDEO_SECONDS;
}

export function resolveVideoSeconds(payload: unknown, body: unknown) {
  const payloadView = payload as VideoPayloadView | null | undefined;
  const bodyView = body as VideoDurationBodyView | null | undefined;
  for (const value of [
    payloadView?.seconds,
    payloadView?.duration,
    payloadView?.duration_seconds,
    payloadView?.data?.seconds,
  ]) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_VIDEO_SECONDS) {
      return { seconds, estimated: false };
    }
  }
  for (const value of [bodyView?.seconds, bodyView?.duration]) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_VIDEO_SECONDS) {
      return { seconds, estimated: true };
    }
  }
  return { seconds: 0, estimated: true };
}
