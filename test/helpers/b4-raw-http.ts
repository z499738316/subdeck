/*
 * B4 真实端口 raw HTTP 工具：只发请求头、分块/暂停、abort、HEAD。
 * 用于证明 401/429/413/415/405 不读 body、流式首块与中断行为。
 */
import http from 'node:http';

type RequestHeaders = Record<string, string | number | undefined | null>;

interface RawRequestOptions {
  method?: string;
  path?: string;
  headers?: RequestHeaders;
  body?: string | Buffer;
  timeoutMs?: number;
}

interface HeadersOnlyOptions {
  method?: string;
  path?: string;
  headers?: RequestHeaders;
  declaredLength?: number;
  timeoutMs?: number;
}

interface RawResponse {
  status: number;
  headers: Record<string, string>;
  raw: Buffer;
  text: string;
  // 冻结测试 seam：fastify-b5a-cc-external 把 rawRequest 结果传给按 inject 形状
  // （statusCode/payload）声明的断言函数；该断言只读 headers，运行期不构造这两个字段。
  statusCode: number;
  payload: string;
}

interface HeadersOnlyResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  elapsedMs: number;
  // 冻结测试 seam：fastify-b4-host-report 的 RawHttpResult 要求 raw；其断言只读
  // status/headers/text，headersOnlyRequest 运行期不返回 raw 字段。
  raw: Buffer;
}

interface FirstChunkResponse {
  status: number;
  headers: Record<string, string>;
  firstChunkBytes: number;
  firstByteMs: number;
}

function toHeaders(headers: RequestHeaders = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) out[key.toLowerCase()] = String(value);
  }
  return out;
}

export function rawRequest(
  port: number,
  {
    method = 'GET',
    path: requestPath = '/',
    headers = {},
    body,
    timeoutMs = 10_000,
  }: RawRequestOptions = {},
): Promise<RawResponse> {
  const payload =
    body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const finalHeaders = toHeaders(headers);
  if (payload && finalHeaders['content-length'] === undefined) {
    finalHeaders['content-length'] = String(payload.length);
  }
  return new Promise<RawResponse>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`请求超时：${method} ${requestPath}`)),
      timeoutMs,
    );
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers: finalHeaders, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          clearTimeout(timer);
          const raw = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers as Record<string, string>,
            raw,
            text: raw.toString('utf8'),
          } as RawResponse);
        });
      },
    );
    req.on('error', (error: Error & { code?: string }) => {
      clearTimeout(timer);
      reject(error);
    });
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * 只发请求头（声明 Content-Length 但不发 body），验证服务端在读取 body 前响应。
 * 返回 { status, headers, text, elapsedMs }；超时抛错（调用方判失败）。
 */
export function headersOnlyRequest(
  port: number,
  {
    method = 'POST',
    path: requestPath = '/',
    headers = {},
    declaredLength = 1024,
    timeoutMs = 2000,
  }: HeadersOnlyOptions = {},
): Promise<HeadersOnlyResponse> {
  const finalHeaders = toHeaders(headers);
  finalHeaders['content-length'] = String(declaredLength);
  return new Promise<HeadersOnlyResponse>((resolve, reject) => {
    const startedAt = process.hrtime.bigint();
    const timer = setTimeout(
      () => reject(new Error(`只发头请求未在 ${timeoutMs}ms 内返回`)),
      timeoutMs,
    );
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers: finalHeaders, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          clearTimeout(timer);
          const raw = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers as Record<string, string>,
            text: raw.toString('utf8'),
            elapsedMs: Number(process.hrtime.bigint() - startedAt) / 1e6,
          } as HeadersOnlyResponse);
        });
      },
    );
    req.on('error', (error: Error & { code?: string }) => {
      clearTimeout(timer);
      reject(error);
    });
    // 故意不写 body、不 end：服务端必须在读完前给出 401/429/413/415。
    req.flushHeaders();
  });
}

/** 打开一个可控请求（流式/HEAD/abort）；调用方负责写入/结束/销毁。 */
export function openRawRequest(
  port: number,
  { method = 'GET', path: requestPath = '/', headers = {} }: RawRequestOptions = {},
): Promise<{ req: http.ClientRequest; res: http.IncomingMessage }> {
  return new Promise<{ req: http.ClientRequest; res: http.IncomingMessage }>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: requestPath,
        headers: toHeaders(headers),
        agent: false,
      },
      (res) => resolve({ req, res }),
    );
    req.on('error', reject);
    req.end();
  });
}

/** 读取前 n 字节后主动销毁连接（慢客户端/中断证据）。 */
export function readFirstChunkThenAbort(
  port: number,
  options: RawRequestOptions,
  bytes = 1,
): Promise<FirstChunkResponse> {
  return new Promise<FirstChunkResponse>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: options.method || 'GET',
        path: options.path || '/',
        headers: toHeaders(options.headers),
        agent: false,
      },
      (res) => {
        let received = 0;
        const startedAt = process.hrtime.bigint();
        res.once('data', (chunk: Buffer) => {
          received += chunk.length;
          const firstByteMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
          req.destroy();
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers as Record<string, string>,
            firstChunkBytes: chunk.length,
            firstByteMs,
          });
        });
        res.on('end', () => {
          if (received < bytes) reject(new Error('响应在首块前结束'));
        });
      },
    );
    req.on('error', (error: Error & { code?: string }) => {
      if (error.code === 'ECONNRESET' || error.code === 'ERR_STREAM_PREMATURE_CLOSE') return;
      reject(error);
    });
    req.end();
  });
}
