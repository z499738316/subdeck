import { sha1 } from '../infra/crypto.js';
import { ifNoneMatchMatches } from '../shared/conditional-request.js';

/*
 * 公开内容响应（订阅/规则/TVBox/书源/OPML/raw/status 共用）。
 *
 * 缓存与条件请求语义必须与迁移前逐字节一致：
 * - 200 带 Content-Type / Cache-Control: no-cache / CORS * / nosniff / ETag / Content-Length；
 * - If-None-Match 命中 → 304，无 body；
 * - HEAD 与 GET 同状态与关键 headers，但不写 body。
 * 错误响应不走这里，仍由调用方 sendText（no-store）。
 */
export function sendPublicContent(req, res, body, contentType, extraHeaders = {}) {
  const etag = `"${sha1(body)}"`;
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    ETag: etag,
    ...extraHeaders,
  };

  const inm = String(req.headers['if-none-match'] || '');
  if (ifNoneMatchMatches(inm, etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  headers['Content-Length'] = Buffer.byteLength(body);
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}
