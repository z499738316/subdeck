/*
 * `/ai` 请求体读取（B5a，外部协议面）：
 * - JSON 入口接受任意/缺失 Content-Type，空 body={}、非法 JSON 400、超限 413；
 * - ASR raw 读取带 60s 整体超时，超限 413，不落临时文件；
 * - 统一在触达上游前拒绝。
 */
import { Transform } from 'node:stream';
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

export interface AsrUploadFile {
  fieldname: string;
  filename?: string;
  mimetype?: string;
  buffer: Buffer;
}

export interface AsrUploadPart {
  type: string;
  fieldname: string;
  filename?: string;
  mimetype?: string;
  value?: unknown;
  toBuffer(): Promise<Buffer>;
}

export interface AsrMultipartSource {
  parts(): AsyncIterable<AsrUploadPart>;
}

export interface AsrUploadParts {
  fields: Map<string, unknown>;
  file: AsrUploadFile | null;
}

interface AsrReadRequest extends BodyRequest {
  pipe?: (...args: unknown[]) => unknown;
  unpipe?: (dest?: unknown) => void;
  resume?: () => void;
}

interface AsrGuardState {
  over: '' | 'too_large' | 'timeout';
  total: number;
}

interface DestroyableTarget {
  destroy?: (error?: unknown) => void;
}

interface AsrReadRefs {
  raw: AsrReadRequest;
  state: AsrGuardState;
  target: DestroyableTarget | null;
  monitor: Transform | null;
}

interface AsrReadOptions {
  maxBytes: number;
  timeoutMs: number;
  onBytes?: (total: number) => void;
}

function abortAsrRead(refs: AsrReadRefs, kind: 'too_large' | 'timeout') {
  if (refs.state.over) return;
  refs.state.over = kind;
  const error = Object.assign(new Error(`asr_${kind}`), { code: 'ASR_READ_ABORTED' });
  if (refs.target && typeof refs.target.destroy === 'function') {
    try {
      refs.target.destroy(error);
    } catch {
      /* 目标流已结束 */
    }
  }
  if (refs.monitor) {
    try {
      refs.monitor.destroy();
    } catch {
      /* 已销毁 */
    }
  }
  try {
    refs.raw.unpipe?.(refs.monitor ?? undefined);
  } catch {
    /* 已解绑 */
  }
  try {
    refs.raw.resume?.();
  } catch {
    /* 已结束 */
  }
}

function installAsrReadPipe(
  refs: AsrReadRefs,
  originalPipe: (...args: unknown[]) => unknown,
  options: AsrReadOptions,
) {
  refs.raw.pipe = function patchedPipe(destination: unknown, pipeOptions?: unknown) {
    if (refs.target) return destination;
    refs.target = destination as DestroyableTarget;
    const monitor = new Transform({
      transform(chunk, _encoding, callback) {
        const size = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
        refs.state.total += size;
        options.onBytes?.(Math.min(refs.state.total, options.maxBytes));
        if (refs.state.total > options.maxBytes) {
          callback(Object.assign(new Error('asr_too_large'), { code: 'ASR_TOO_LARGE' }));
          abortAsrRead(refs, 'too_large');
          return;
        }
        callback(null, chunk);
      },
    });
    monitor.on('error', () => {});
    refs.monitor = monitor;
    monitor.pipe(destination as NodeJS.WritableStream);
    originalPipe.call(refs.raw, monitor, pipeOptions);
    return destination;
  };
}

function asrGuardError(state: AsrGuardState) {
  if (state.over === 'too_large') return new HttpError(413, '请求体过大');
  if (state.over === 'timeout') {
    return new HttpError(408, 'ASR 上传超时', { code: 'asr_upload_timeout' });
  }
  return null;
}

async function collectAsrParts(
  parts: AsyncIterable<AsrUploadPart>,
  state: AsrGuardState,
): Promise<AsrUploadParts> {
  const fields = new Map<string, unknown>();
  let file: AsrUploadFile | null = null;
  try {
    for await (const part of parts) {
      if (part.type === 'file') {
        if (file) throw new HttpError(400, 'multipart 只允许一个文件');
        file = {
          fieldname: part.fieldname,
          filename: part.filename,
          mimetype: part.mimetype,
          buffer: await part.toBuffer(),
        };
      } else {
        if (part.fieldname === 'model' && fields.has('model')) {
          throw new HttpError(400, 'multipart 中 model 字段重复，无法确定路由模型');
        }
        fields.set(part.fieldname, part.value);
      }
    }
  } catch (err) {
    const guarded = asrGuardError(state);
    if (guarded) throw guarded;
    throw err;
  }
  const guarded = asrGuardError(state);
  if (guarded) throw guarded;
  return { fields, file };
}

/** 读取 ASR multipart：累计原始字节上限 + 读取 deadline，解析结果在内存中。 */
export async function readAsrMultipart(
  request: AsrMultipartSource,
  req: BodyRequest,
  options: AsrReadOptions,
): Promise<AsrUploadParts> {
  const raw = req as AsrReadRequest;
  const originalPipe = typeof raw.pipe === 'function' ? raw.pipe : null;
  const refs: AsrReadRefs = { raw, state: { over: '', total: 0 }, target: null, monitor: null };
  if (originalPipe) installAsrReadPipe(refs, originalPipe, options);
  let timer: ReturnType<typeof setTimeout> | null = null;
  if (options.timeoutMs > 0) {
    timer = setTimeout(() => abortAsrRead(refs, 'timeout'), options.timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  }
  try {
    return await collectAsrParts(request.parts(), refs.state);
  } finally {
    if (timer) clearTimeout(timer);
    if (originalPipe && typeof raw.pipe === 'function') raw.pipe = originalPipe;
  }
}
