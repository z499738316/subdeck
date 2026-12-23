import { createHmac } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { HttpError } from '../../../infra/errors.js';
import { aiEndpointSemantic } from '../../../shared/ai/protocol/index.js';
import {
  MAX_VIDEO_SECONDS,
  VIDEO_ID_MAX_PAYLOAD_BYTES,
  VIDEO_ID_MAX_TOKEN_LENGTH,
  VIDEO_ID_MAX_UPSTREAM_LENGTH,
  VIDEO_ID_SIGNING_LABEL,
  VIDEO_ID_TTL_SECONDS,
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
 *
 * DEP-P2 #6：签名/验签改为 jose compact JWS（HS256）。算法固定 HS256、
 * 签发即带 exp（VIDEO_ID_TTL_SECONDS），旧三段自写 token（sdv1.*）一律
 * 结构性拒绝，不做新旧双格式兼容；访问日志脱敏正则随 token 形状同步
 * （src/shared/access-path.ts）。
 */

/** 签名载荷：字段顺序固定为 v、a、s、r、u、t、m、w、n、exp，避免等价 JSON 多义性。 */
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
  exp: number;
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

/** 解码载荷读取视图：字段来自 jose 验签后的 JWT claims，逐项 Number/typeof 校验。 */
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
  exp?: unknown;
}

const VIDEO_PAYLOAD_KEYS = ['v', 'a', 's', 'r', 'u', 't', 'm', 'w', 'n', 'exp'];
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

/** 从 secret.key 原始 32 字节派生视频签名密钥：HMAC-SHA256 全 32 字节（HS256 最小强度，DEP-P2 F4）。 */
export function deriveVideoSigningKey(secretKey: string | Buffer | null | undefined) {
  if (!secretKey || secretKey.length !== 32) {
    return null;
  }
  return createHmac('sha256', secretKey).update(VIDEO_ID_SIGNING_LABEL).digest();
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

export async function signVideoId(
  resourceId: unknown,
  upstreamId: unknown,
  issuedAt: unknown = Date.now(),
  rowIndex: unknown = null,
  mapping: unknown = '',
  signingKey: Buffer | null = null,
  binding: unknown = null,
): Promise<string> {
  if (!signingKey) throw new Error('signVideoId 需要注入 signingKey');
  const r = Number(resourceId);
  const u = normalizePayloadText(String(upstreamId ?? ''), VIDEO_ID_MAX_UPSTREAM_LENGTH);
  const m = Number(rowIndex);
  const n = normalizePayloadText(String(mapping ?? '').trim(), 200);
  const bound = readBinding(binding);
  if (!Number.isInteger(r) || r <= 0 || !u || !Number.isInteger(m) || m < 0 || !n || !bound) {
    throw new Error('视频 ID 参数不合法');
  }
  const issuedMs =
    Number.isFinite(Number(issuedAt)) && Number(issuedAt) > 0 ? Number(issuedAt) : Date.now();
  const payload: VideoIdPayload = {
    v: VIDEO_ID_VERSION,
    a: bound.aggregateId,
    r,
    s: bound.aggregateSlug,
    u,
    t: issuedMs,
    m,
    w: bound.rowModel,
    n,
    // exp 与签发时间绑定：注入时钟的测试可复现，取消/停用语义仍在验签后按状态判断。
    exp: Math.floor(issuedMs / 1000) + VIDEO_ID_TTL_SECONDS,
  };
  // jose compact JWS：header 固定 {"alg":"HS256"}，密钥为派生 32 字节 HMAC 密钥。
  return new SignJWT({ ...payload }).setProtectedHeader({ alg: 'HS256' }).sign(signingKey);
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
  const exp = view.exp;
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
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= 0) return null;
  return { v, a, s, r, u, t, m, w, mapping: n };
}

const BASE64URL_SEGMENT = /^[A-Za-z0-9_-]+$/;
const JWS_SEGMENT_MAX_LENGTH = 512;

/**
 * 验签并解码视频 ID（jose compact JWS HS256）。
 *
 * 验签前只做形状预检（段数/base64url 字符集/长度上限，fail-closed）；
 * 算法固定 HS256（拒绝 alg:none 与其他算法）、exp 过期由 jose 校验；
 * 验签通过后仍按精确键集/类型/长度/控制字符逐项校验载荷。
 * 任何失败一律返回 null（与绑定失败同一 404 文案，不区分原因）。
 */
export async function decodeVideoId(
  token: unknown,
  signingKey: Buffer | null | undefined = null,
): Promise<DecodedVideoId | null> {
  if (!signingKey) return null;
  const text = String(token || '');
  if (!text || text.length > VIDEO_ID_MAX_TOKEN_LENGTH) return null;
  const parts = text.split('.');
  if (parts.length !== 3) return null;
  const [headerSegment, payloadSegment, signatureSegment] = parts;
  for (const segment of [headerSegment, signatureSegment]) {
    if (!segment || segment.length > JWS_SEGMENT_MAX_LENGTH || !BASE64URL_SEGMENT.test(segment)) {
      return null;
    }
  }
  if (
    !payloadSegment ||
    payloadSegment.length > VIDEO_ID_MAX_PAYLOAD_BYTES ||
    !BASE64URL_SEGMENT.test(payloadSegment)
  ) {
    return null;
  }
  let payload: unknown;
  try {
    ({ payload } = await jwtVerify(text, signingKey, { algorithms: ['HS256'] }));
  } catch {
    return null;
  }
  // 签名已验证的 JWS 载荷；仍严格校验 v2 绑定字段与精简键集（含 exp）。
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
export async function verifyVideoId(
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
  const parsed = await decodeVideoId(token, signingKey);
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
  // 方案 B：签发时的对外名必须仍是聚合的 video 目标（四元组归属），行内即够不再通过。
  const targeted = targets.some(
    (target) =>
      Number(target.resourceId) === (resource.id as number) &&
      target.type === 'video' &&
      target.model === row.model &&
      target.mapping === parsed.mapping,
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
