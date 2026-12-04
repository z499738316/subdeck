/*
 * B1 测试实例 helper：临时 DATA_DIR + 真实回环端口 + HTTP 请求/Set-Cookie 解析。
 * 不启动 server.js，不触碰仓库 data/；调用方负责 close 与清理。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../../src/composition/fastify-app.js';

export function createTempDataDir(prefix = 'subdeck-b1-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function startTestApp(options = {}) {
  const app = await buildApp(options);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = app.server.address().port;
  return {
    app,
    port,
    async close() {
      await app.close();
    },
  };
}

export function request(port, options = {}) {
  const { method = 'GET', path: requestPath = '/', headers = {}, body } = options;
  const payload =
    body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const finalHeaders = { ...headers };
  if (payload && finalHeaders['content-length'] === undefined) {
    finalHeaders['content-length'] = String(payload.length);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`请求超时：${method} ${requestPath}`)), 10_000);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: requestPath,
        headers: finalHeaders,
        agent: false,
      },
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
            json() {
              return JSON.parse(raw.toString('utf8'));
            },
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

/** 取 Set-Cookie 中指定 Cookie 的完整属性串与值。 */
export function readCookie(setCookieHeader, name = 'cd_session') {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader].filter(Boolean);
  for (const item of list) {
    const [pair] = item.split(';');
    const index = pair.indexOf('=');
    if (index < 0) continue;
    if (pair.slice(0, index).trim() !== name) continue;
    return { value: pair.slice(index + 1).trim(), raw: item };
  }
  return null;
}

export function cookieHeader(value, name = 'cd_session') {
  return `${name}=${value}`;
}
