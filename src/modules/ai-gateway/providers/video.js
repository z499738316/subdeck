/*
 * 旧 HTTP 视频签名门面：密钥与资源查找绑定旧 crypto/db；
 * 3.0 使用 video-signing.js + 平台 crypto 注入（缺 key 时 fail-closed）。
 */
import { getSecretKey } from '../../../infra/crypto.js';
import { findResourceById } from '../../../db.js';
import {
  decodeVideoId as decodeVideoIdCore,
  deriveVideoSigningKey,
  signVideoId as signVideoIdCore,
  verifyVideoId as verifyVideoIdCore,
} from './video-signing.js';

export {
  resolveVideoSeconds,
  rewriteVideoPayload,
  validateRequestedVideoSeconds,
  videoEndpointPath,
  videoMaxSeconds,
} from './video-signing.js';

let signingKeyCache = null;

function signingKey() {
  if (!signingKeyCache) signingKeyCache = deriveVideoSigningKey(getSecretKey());
  return signingKeyCache;
}

export function signVideoId(
  resourceId,
  upstreamId,
  issuedAt = Date.now(),
  rowIndex = null,
  mapping = '',
) {
  return signVideoIdCore(resourceId, upstreamId, issuedAt, rowIndex, mapping, signingKey());
}

export function decodeVideoId(token) {
  return decodeVideoIdCore(token, signingKey());
}

export function verifyVideoId(token, aggregate) {
  return verifyVideoIdCore(token, aggregate, {
    signingKey: signingKey(),
    lookupResource: findResourceById,
  });
}
