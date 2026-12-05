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

/*
 * 视频签名与纯规则（B5a 可注入版本）：signingKey 由调用方从 secret.key
 * 派生并注入（deriveVideoSigningKey），本文件不读 secret.key、不 import db。
 */

/** 从 secret.key 原始 32 字节派生视频签名密钥（与旧实现逐字节一致）。 */
export function deriveVideoSigningKey(secretKey) {
  if (!secretKey || secretKey.length !== 32) {
    return null;
  }
  return createHmac('sha256', secretKey)
    .update(VIDEO_ID_SIGNING_LABEL)
    .digest()
    .subarray(0, VIDEO_ID_SIGNATURE_BYTES);
}

function videoSignature(payloadSegment, signingKey) {
  return createHmac('sha256', signingKey)
    .update(`${VIDEO_ID_PREFIX}:${payloadSegment}`)
    .digest()
    .subarray(0, VIDEO_ID_SIGNATURE_BYTES)
    .toString('base64url');
}

export function signVideoId(
  resourceId,
  upstreamId,
  issuedAt = Date.now(),
  rowIndex = null,
  mapping = '',
  signingKey = null,
) {
  if (!signingKey) throw new Error('signVideoId 需要注入 signingKey');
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
  return `${VIDEO_ID_PREFIX}.${payloadSegment}.${videoSignature(payloadSegment, signingKey)}`;
}

function decodeMapping(payload) {
  if (payload.n === undefined) return '';
  if (typeof payload.n !== 'string' || payload.n.length > 200) return null;
  return payload.n.trim();
}

export function decodeVideoId(token, signingKey = null) {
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
    if (typeof payload.m !== 'number' || !Number.isInteger(payload.m) || payload.m < 0) {
      return null;
    }
    return { r, u, t, m: payload.m, ...(mapping ? { mapping } : {}) };
  }
  return { r, u, t, ...(mapping ? { mapping } : {}) };
}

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

/** 验签后校验归属：资源存在、启用、属于当前聚合、存在启用的视频条目。 */
export function verifyVideoId(token, aggregate, { signingKey, lookupResource } = {}) {
  if (typeof lookupResource !== 'function') {
    throw new Error('verifyVideoId 需要注入 lookupResource');
  }
  const parsed = decodeVideoId(token, signingKey);
  if (!parsed) return null;
  const resource = lookupResource(parsed.r);
  if (!resource || resource.kind !== 'ai_model' || !resource.enabled) return null;
  const targets = resolveAggregateTargets(aggregate?.config, lookupResource).targets;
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
    mapping: parsed.mapping || '',
    endpoint: findRowEndpoint(row, 'openai-video'),
  };
}

export function videoEndpointPath(endpoint, upstreamId, content = false) {
  const base = String(endpoint?.path || '/v1/videos').replace(/\/+$/, '');
  return `${base}/${encodeURIComponent(String(upstreamId))}${content ? '/content' : ''}`;
}

const VIDEO_URL_KEYS = new Set(['url', 'content_url', 'video_url']);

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

export function validateRequestedVideoSeconds(body) {
  const candidates = [body?.seconds, body?.duration];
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
