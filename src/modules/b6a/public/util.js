/*
 * B6a 公开订阅输出工具：与旧 HTTP 实现逐字节对齐的 ETag/304/HEAD/CORS/token 语义。
 * 只使用 node:crypto，不 import 旧 infra/crypto（避免默认入口加载旧 paths/db）。
 */
import crypto from 'node:crypto';
import { ifNoneMatchMatches } from '../../../shared/conditional-request.js';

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
 * 公开内容响应：200/304 同头，HEAD 同头空 body；错误响应不走这里。
 */
export { ifNoneMatchMatches };

export function sendPublicContent(request, reply, body, contentType, extraHeaders = {}) {
  const text = String(body ?? '');
  const etag = `"${sha1(text)}"`;
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    ETag: etag,
    ...extraHeaders,
  };
  const raw = reply.raw;
  reply.hijack();
  if (ifNoneMatchMatches(request.headers['if-none-match'], etag)) {
    raw.writeHead(304, headers);
    raw.end();
    return;
  }
  headers['Content-Length'] = String(Buffer.byteLength(text));
  raw.writeHead(200, headers);
  raw.end(String(request.method || '').toUpperCase() === 'HEAD' ? undefined : text);
}

/** 公开错误文本：text/plain + no-store + nosniff；无 CORS/ETag/Last-Modified。 */
export function sendPublicText(reply, status, text) {
  const body = String(text ?? '');
  const raw = reply.raw;
  reply.hijack();
  raw.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  raw.end(body);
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
