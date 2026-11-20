import { createHmac, timingSafeEqual } from 'node:crypto';
import { getSecretKey } from '../../../infra/crypto.js';
import { findResourceById } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { findAiEndpoint } from '../../../shared/ai/protocol/index.js';
import {
  MAX_VIDEO_SECONDS,
  VIDEO_ID_MAX_PAYLOAD_BYTES,
  VIDEO_ID_MAX_UPSTREAM_LENGTH,
  VIDEO_ID_PREFIX,
  VIDEO_ID_SIGNATURE_BYTES,
  VIDEO_ID_SIGNING_LABEL,
} from '../constants.js';
import { resourceModelType } from '../routing/candidates.js';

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

/** 生成 `sdv1.<payload>.<sig>` 不透明 ID；payload 只含 r/u/t。 */
export function signVideoId(resourceId, upstreamId, issuedAt = Date.now()) {
  const r = Number(resourceId);
  const u = String(upstreamId ?? '').slice(0, VIDEO_ID_MAX_UPSTREAM_LENGTH);
  if (!Number.isInteger(r) || r <= 0 || !u) {
    throw new Error('视频 ID 参数不合法');
  }
  const t = Number(issuedAt);
  const payloadSegment = Buffer.from(
    JSON.stringify({ r, u, t: Number.isFinite(t) && t > 0 ? t : Date.now() }),
  ).toString('base64url');
  return `${VIDEO_ID_PREFIX}.${payloadSegment}.${videoSignature(payloadSegment)}`;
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
  return { r, u, t };
}

/**
 * 验签后校验归属：资源存在、启用、属于当前聚合、类型为 video 且配置视频端点。
 * 任一失败返回 null；调用方统一 404，不触达上游、不泄露其他聚合信息。
 */
export function verifyVideoId(token, aggregate) {
  const parsed = decodeVideoId(token);
  if (!parsed) return null;
  const resource = findResourceById(parsed.r);
  if (!resource || resource.kind !== 'ai_model' || !resource.enabled) return null;
  const ids = Array.isArray(aggregate?.config?.modelIds)
    ? aggregate.config.modelIds.map((id) => Number(id))
    : [];
  if (!ids.includes(resource.id)) return null;
  if (resourceModelType(resource) !== 'video') return null;
  if (!findAiEndpoint(resource.ai, 'openai-video')) return null;
  return { resource, upstreamId: parsed.u, issuedAt: parsed.t };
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

/** 资源配置 durations 的合法最大值；未配置时用硬上限。 */
export function videoMaxSeconds(resource) {
  const durations = resource?.ai?.typeConfig?.durations;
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
