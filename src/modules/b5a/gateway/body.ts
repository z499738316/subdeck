/*
 * `/ai` 请求体读取（B5a，外部协议面）：
 * - JSON 入口接受任意/缺失 Content-Type，空 body={}、非法 JSON 400、超限 413；
 * - ASR raw 读取带 60s 整体超时，超限 413，不落临时文件；
 * - 统一在触达上游前拒绝。
 */
import { HttpError } from '../../../infra/errors.js';

/** 请求体读取 seam：Node 请求流 + 声明长度头（不新增 Node 内置模块类型导入）。 */
export interface BodyRequest extends AsyncIterable<Buffer> {
  headers: Record<string, string | string[] | undefined>;
  destroy(error?: Error): void;
}

export async function readJsonBody(req: BodyRequest, limit: number) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) throw new HttpError(413, '请求体过大');
  const chunks: Buffer[] = [];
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

export async function readRawBody(
  req: BodyRequest,
  limit: number,
  { timeoutMs = 0 }: { timeoutMs?: number } = {},
) {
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
    const chunks: Buffer[] = [];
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
