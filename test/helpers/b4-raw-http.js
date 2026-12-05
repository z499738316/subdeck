/*
 * B4 真实端口 raw HTTP 工具：只发请求头、分块/暂停、abort、HEAD。
 * 用于证明 401/429/413/415/405 不读 body、流式首块与中断行为。
 */
import http from 'node:http';

function toHeaders(headers = {}) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) out[key.toLowerCase()] = String(value);
  }
  return out;
}

export function rawRequest(
  port,
  { method = 'GET', path: requestPath = '/', headers = {}, body, timeoutMs = 10_000 } = {},
) {
  const payload =
    body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const finalHeaders = toHeaders(headers);
  if (payload && finalHeaders['content-length'] === undefined) {
    finalHeaders['content-length'] = String(payload.length);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`请求超时：${method} ${requestPath}`)),
      timeoutMs,
    );
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers: finalHeaders, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          clearTimeout(timer);
          const raw = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            raw,
            text: raw.toString('utf8'),
          });
        });
      },
    );
    req.on('error', (error) => {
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
  port,
  {
    method = 'POST',
    path: requestPath = '/',
    headers = {},
    declaredLength = 1024,
    timeoutMs = 2000,
  } = {},
) {
  const finalHeaders = toHeaders(headers);
  finalHeaders['content-length'] = String(declaredLength);
  return new Promise((resolve, reject) => {
    const startedAt = process.hrtime.bigint();
    const timer = setTimeout(
      () => reject(new Error(`只发头请求未在 ${timeoutMs}ms 内返回`)),
      timeoutMs,
    );
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers: finalHeaders, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          clearTimeout(timer);
          const raw = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: raw.toString('utf8'),
            elapsedMs: Number(process.hrtime.bigint() - startedAt) / 1e6,
          });
        });
      },
    );
    req.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // 故意不写 body、不 end：服务端必须在读完前给出 401/429/413/415。
    req.flushHeaders();
  });
}

/** 打开一个可控请求（流式/HEAD/abort）；调用方负责写入/结束/销毁。 */
export function openRawRequest(
  port,
  { method = 'GET', path: requestPath = '/', headers = {} } = {},
) {
  return new Promise((resolve, reject) => {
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
export function readFirstChunkThenAbort(port, options, bytes = 1) {
  return new Promise((resolve, reject) => {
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
        res.once('data', (chunk) => {
          received += chunk.length;
          const firstByteMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
          req.destroy();
          resolve({
            status: res.statusCode,
            headers: res.headers,
            firstChunkBytes: chunk.length,
            firstByteMs,
          });
        });
        res.on('end', () => {
          if (received < bytes) reject(new Error('响应在首块前结束'));
        });
      },
    );
    req.on('error', (error) => {
      if (error.code === 'ECONNRESET' || error.code === 'ERR_STREAM_PREMATURE_CLOSE') return;
      reject(error);
    });
    req.end();
  });
}
