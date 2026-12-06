/*
 * B6a 公开订阅输出工具：ETag/304 由 @fastify/etag 处理，CORS 由 @fastify/cors 处理。
 * token 比较仍使用 node:crypto 常量时间比较。
 */
import crypto from 'node:crypto';

export function sha1(value) {
  return crypto.createHash('sha1').update(String(value)).digest('hex');
}

export function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** token 顺序 query.token → x-access-token → x-token；不 trim、不做解码归一化。 */
export function publicToken(rawUrl, headers = {}) {
  const queryToken = (() => {
    try {
      return new URL(rawUrl, 'http://localhost').searchParams.get('token') || '';
    } catch {
      return '';
    }
  })();
  return queryToken || headers['x-access-token'] || headers['x-token'] || '';
}

/**
 * 公开内容响应：200/304 同头，HEAD 空 body；ETag/304 由 @fastify/etag 处理。
 */
export function sendPublicContent(request, reply, body, contentType, extraHeaders = {}) {
  const text = String(body ?? '');
  reply
    .code(200)
    .type(contentType)
    .header('Cache-Control', 'no-cache')
    .header('X-Content-Type-Options', 'nosniff')
    .headers(extraHeaders)
    .send(text);
}

/** 公开错误文本：text/plain + no-store + nosniff；CORS 由 @fastify/cors 统一追加。 */
export function sendPublicText(reply, status, text) {
  reply
    .code(status)
    .type('text/plain; charset=utf-8')
    .header('Cache-Control', 'no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .send(String(text ?? ''));
}

export function rawPathname(rawUrl) {
  try {
    return new URL(rawUrl, 'http://localhost').pathname;
  } catch {
    return '';
  }
}

export function rawQuery(rawUrl) {
  try {
    return new URL(rawUrl, 'http://localhost').searchParams;
  } catch {
    return new URLSearchParams();
  }
}
