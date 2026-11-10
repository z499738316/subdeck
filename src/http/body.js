import { HttpError } from '../errors.js';
import { BODY_LIMIT } from '../infra/config.js';

export async function readJson(req, limit = BODY_LIMIT) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, '请求体过大');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
}

/**
 * 原始请求体缓冲：ASR multipart 需要原样转发，不能经过 JSON 解析或文本解码。
 * 超过上限立即 413，不落临时文件。
 * 带 Content-Length 时预分配单块缓冲，避免 chunks + concat 的双份拷贝；
 * timeoutMs > 0 时限制整个读取阶段，防止慢速上传长期占用 ASR 准入名额。
 */
export async function readRawBody(req, limit, { timeoutMs = 0 } = {}) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) throw new HttpError(413, '请求体过大');
  let timer = null;
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      const error = new HttpError(408, '上传超时');
      req.destroy(error);
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  }
  try {
    if (Number.isInteger(declared) && declared > 0) {
      const buffer = Buffer.allocUnsafe(declared);
      let offset = 0;
      for await (const chunk of req) {
        if (offset + chunk.length > limit) throw new HttpError(413, '请求体过大');
        chunk.copy(buffer, offset);
        offset += chunk.length;
      }
      return offset === declared ? buffer : buffer.subarray(0, offset);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new HttpError(413, '请求体过大');
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
