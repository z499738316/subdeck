import { createHmac, timingSafeEqual } from 'node:crypto';
import { getSecretKey } from '../../../infra/crypto.js';
import { findResourceById } from '../../../db.js';
import { HttpError } from '../../../errors.js';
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

function videoSigningKey() {
  return createHmac('sha256', getSecretKey())
    .update(VIDEO_ID_SIGNING_LABEL)
    .digest()
    .subarray(0, VIDEO_ID_SIGNATURE_BYTES);
}

function videoSignature(payloadSegment) {
  return createHmac('sha256', videoSigningKey())
    .update(`${VIDEO_ID_PREFIX}:${payloadSegment}`)
    .digest()
    .subarray(0, VIDEO_ID_SIGNATURE_BYTES)
    .toString('base64url');
}

/**
 * 生成 `sdv1.<payload>.<sig>` 不透明 ID；payload 为 r/u/t，命中多 video 行时
 * 追加行标识 m（模型行序号，整数 ≥0），并追加对外名 n（映射名，用于查询/下载日志），
 * 供查询/下载固定创建行端点且日志仍使用映射名。
 */
export function signVideoId(
  resourceId,
  upstreamId,
  issuedAt = Date.now(),
  rowIndex = null,
  mapping = '',
) {
  const r = Number(resourceId);
  const u = String(upstreamId ?? '').slice(0, VIDEO_ID_MAX_UPSTREAM_LENGTH);
  if (!Number.isInteger(r) || r <= 0 || !u) {
    throw new Error('视频 ID 参数不合法');
  }
  const t = Number(issuedAt);
  const payload = { r, u, t: Number.isFinite(t) && t > 0 ? t : Date.now() };
  const m = Number(rowIndex);
  if (rowIndex !== null && rowIndex !== undefined && Number.isInteger(m) && m >= 0) {
    payload.m = m;
  }
  const n = String(mapping ?? '')
    .trim()
    .slice(0, 200);
  if (n) payload.n = n;
  const payloadSegment = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${VIDEO_ID_PREFIX}.${payloadSegment}.${videoSignature(payloadSegment)}`;
}

/** 签名载荷里的对外名：缺失/空返回 ''，非法类型/超长返回 null。 */
function decodeMapping(payload) {
  if (payload.n === undefined) return '';
  if (typeof payload.n !== 'string' || payload.n.length > 200) return null;
  return payload.n.trim();
}

/** 验签并解析 payload；任何格式/签名/payload 异常都返回 null。 */
export function decodeVideoId(token) {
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
  const expected = videoSignature(payloadSegment);
  const actualBuffer = Buffer.from(sigSegment);
  const expectedBuffer = Buffer.from(expected);
  if (
    actualBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    return null;
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const r = Number(payload.r);
  const u = String(payload.u ?? '');
  const t = Number(payload.t);
  if (!Number.isInteger(r) || r <= 0) return null;
  if (!u || u.length > VIDEO_ID_MAX_UPSTREAM_LENGTH) return null;
  if (!Number.isFinite(t) || t <= 0) return null;
  const mapping = decodeMapping(payload);
  if (mapping === null) return null;
  if (payload.m !== undefined) {
    // 行标识只接受 0 起的整数；其他类型/负值/小数一律视为非法签名载荷。
    if (typeof payload.m !== 'number' || !Number.isInteger(payload.m) || payload.m < 0) {
      return null;
    }
    return { r, u, t, m: payload.m, ...(mapping ? { mapping } : {}) };
  }
  return { r, u, t, ...(mapping ? { mapping } : {}) };
}

/** 行内按类型/语义查找端点；视频查询/下载与创建行保持一致。 */
function findRowEndpoint(row, type) {
  const endpoints = Array.isArray(row?.effectiveEndpoints) ? row.effectiveEndpoints : [];
  const exact = endpoints.find((item) => item?.type === type);
  if (exact) return exact;
  return endpoints.find((item) => aiEndpointSemantic(item) === type) || null;
}

function isServableVideoRow(row) {
  return (
    Boolean(row) &&
    row.enabled &&
    row.effectiveType === 'video' &&
    Boolean(findRowEndpoint(row, 'openai-video'))
  );
}

/**
 * 验签后校验归属：资源存在、启用、属于当前聚合（存在指向该资源的 video 目标）、
 * 存在启用的视频条目且配置视频端点。
 * 有行标识 m 时优先用该行（必须仍是启用 video 行且有 openai-video 端点）；
 * 旧 ID 无 m/越界时回退首个启用 video 行。任一失败返回 null；
 * 调用方统一 404，不触达上游、不泄露其他聚合信息。
 */
export function verifyVideoId(token, aggregate) {
  const parsed = decodeVideoId(token);
  if (!parsed) return null;
  const resource = findResourceById(parsed.r);
  if (!resource || resource.kind !== 'ai_model' || !resource.enabled) return null;
  const targets = resolveAggregateTargets(aggregate?.config, findResourceById).targets;
  const targeted = targets.some(
    (target) => Number(target.resourceId) === resource.id && target.type === 'video',
  );
  if (!targeted) return null;
  const rows = aiModelRows(resource.ai);
  const preferred = Number.isInteger(parsed.m) ? rows[parsed.m] : null;
  const row = isServableVideoRow(preferred) ? preferred : rows.find(isServableVideoRow);
  if (!row) return null;
  return {
    resource,
    upstreamId: parsed.u,
    issuedAt: parsed.t,
    row,
    // 创建时写入的对外名；旧签名回退首映射（交由 handler 计算）。
    mapping: parsed.mapping || '',
    endpoint: findRowEndpoint(row, 'openai-video'),
  };
}

export function videoEndpointPath(endpoint, upstreamId, content = false) {
  const base = String(endpoint?.path || '/v1/videos').replace(/\/+$/, '');
  return `${base}/${encodeURIComponent(String(upstreamId))}${content ? '/content' : ''}`;
}

const VIDEO_URL_KEYS = new Set(['url', 'content_url', 'video_url']);

/**
 * 递归改写视频响应里的 URL 字段（最多 4 层），覆盖 data[]/result 等嵌套结构；
 * 只改写上述固定键名，避免把供应商的其他绝对 URL 误改。
 */
function rewriteVideoUrls(value, contentUrl, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 4) return value;
  if (Array.isArray(value)) {
    return value.map((item) => rewriteVideoUrls(item, contentUrl, depth + 1));
  }
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (VIDEO_URL_KEYS.has(key) && typeof child === 'string') {
      out[key] = contentUrl;
      continue;
    }
    out[key] = rewriteVideoUrls(child, contentUrl, depth + 1);
  }
  return out;
}

export function rewriteVideoPayload(payload, slug, signedId) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const contentUrl = `/cc/${slug}/v1/videos/${signedId}/content`;
  const out = rewriteVideoUrls(payload, contentUrl);
  out.id = signedId;
  return out;
}

/** 客户端请求时长只接受 finite、正数、硬上限内；缺失返回 0。 */
export function validateRequestedVideoSeconds(body) {
  const candidates = [body?.seconds, body?.duration];
  let requested = 0;
  for (const value of candidates) {
    if (value === undefined || value === null || value === '') continue;
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_VIDEO_SECONDS) {
      throw new HttpError(400, `视频时长必须是 0–${MAX_VIDEO_SECONDS} 秒之间的数字`);
    }
    /*
     * seconds 与 duration 都会原样转发上游；两者不一致时无法确定
     * 上游实际执行哪个值，计费会与执行结果脱钩，直接 400。
     */
    if (requested && seconds !== requested) {
      throw new HttpError(400, 'seconds 与 duration 冲突，请只提交一个视频时长');
    }
    requested = seconds;
  }
  return requested;
}

/** 资源配置 durations 的合法最大值（行级 typeConfig 优先，否则资源级）；未配置时用硬上限。 */
export function videoMaxSeconds(resource, row = null) {
  const ai = row ? aiWithRowOverrides(resource?.ai, row) : resource?.ai;
  const durations = ai?.typeConfig?.durations;
  if (Array.isArray(durations)) {
    const values = durations
      .map((item) => Number(item))
      .filter((item) => Number.isFinite(item) && item > 0 && item <= MAX_VIDEO_SECONDS);
    if (values.length) return Math.max(...values);
  }
  return MAX_VIDEO_SECONDS;
}

/**
 * 视频秒数：上游返回的 finite 值优先（仍受硬上限约束）；上游缺失或不可信时
 * 才回退到已通过上限校验的客户端请求值，并标记 estimated。
 */
export function resolveVideoSeconds(payload, body) {
  for (const value of [
    payload?.seconds,
    payload?.duration,
    payload?.duration_seconds,
    payload?.data?.seconds,
  ]) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_VIDEO_SECONDS) {
      return { seconds, estimated: false };
    }
  }
  for (const value of [body?.seconds, body?.duration]) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_VIDEO_SECONDS) {
      return { seconds, estimated: true };
    }
  }
  return { seconds: 0, estimated: true };
}
