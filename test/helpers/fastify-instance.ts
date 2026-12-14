/*
 * B1 测试实例 helper：临时 DATA_DIR + 真实回环端口 + HTTP 请求/Set-Cookie 解析。
 * 不启动 server.js，不触碰仓库 data/；调用方负责 close 与清理。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildApp } from '../../src/composition/fastify-app.js';
import type { BuiltApp } from '../../src/composition/fastify-app.js';

type TempDataDir = {
  dir: string;
  cleanup(): void;
};

type ServerSeam = {
  address(): AddressInfo | string | null;
};

type TestApp = BuiltApp & {
  server: ServerSeam;
};

type StartedTestApp = {
  app: TestApp;
  port: number;
  close(): Promise<void>;
};

export function createTempDataDir(prefix = 'subdeck-b1-'): TempDataDir {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function startTestApp(
  options: Parameters<typeof buildApp>[0] = {},
): Promise<StartedTestApp> {
  // 边界：buildApp 的公开类型只声明结构 seam，运行期返回真实 Fastify 实例。
  const app = (await buildApp(options)) as TestApp;
  await app.listen({ port: 0, host: '127.0.0.1' });
  // 边界：Node server.address() 的联合类型；本 helper 固定监听 TCP 回环端口。
  const port = (app.server.address() as AddressInfo).port;
  return {
    app,
    port,
    async close(): Promise<void> {
      await app.close?.();
    },
  };
}

type RequestOptions = {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  [key: string]: unknown;
};

type FieldError = {
  path: string;
  message?: string;
};

/** JSON 响应里的任意节点：可当作字符串比较，也可继续按属性下钻。 */
type JsonNode = string & { [key: string]: JsonNode };

type JsonError = {
  code: string;
  fieldErrors: FieldError[];
  requestId: string;
  details: Record<string, unknown>;
  message?: string;
};

type JsonBody = {
  data: JsonNode;
  error: JsonError;
};

type HttpResult = {
  status: number;
  headers: Record<string, string>;
  raw: Buffer;
  text: string;
  json(): JsonBody;
};

export function request(port: number, options: RequestOptions = {}): Promise<HttpResult> {
  const { method = 'GET', path: requestPath = '/', headers = {}, body } = options;
  const payload =
    body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const finalHeaders = { ...headers };
  if (payload && finalHeaders['content-length'] === undefined) {
    finalHeaders['content-length'] = String(payload.length);
  }
  return new Promise<HttpResult>((resolve, reject) => {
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
      (res: IncomingMessage) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          clearTimeout(timer);
          const raw = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            // 边界：Node 的 IncomingHttpHeaders 允许数组值；测试契约按单值字符串读取。
            headers: res.headers as Record<string, string>,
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

type CookieInfo = {
  value: string;
  raw: string;
};

/** 取 Set-Cookie 中指定 Cookie 的完整属性串与值。 */
export function readCookie(
  setCookieHeader: string | string[] | undefined,
  name = 'cd_session',
): CookieInfo | null {
  const list: string[] = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader === undefined
      ? []
      : [setCookieHeader];
  for (const item of list) {
    const [pair] = item.split(';');
    const index = pair.indexOf('=');
    if (index < 0) continue;
    if (pair.slice(0, index).trim() !== name) continue;
    return { value: pair.slice(index + 1).trim(), raw: item };
  }
  return null;
}

export function cookieHeader(value: string, name = 'cd_session'): string {
  return `${name}=${value}`;
}
