/*
 * 备份自动化测试夹具：临时 B3b app + 注入备份 deps + 读取备份包 + 可控 WebDAV 传输。
 * 不访问真实外网、不写仓库 data/；WebDAV 用 https URL + 注入 lookup/transport。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import { createB3bApp } from './b3b-app.ts';
import { readTarGzEntries } from '../../src/modules/backup/tar.js';

export const DAV_ORIGIN = 'https://dav.example.test';
export const DAV_DIR = `${DAV_ORIGIN}/dav/backups/`;

type CreateBackupOptions = {
  withSecretKey?: boolean;
  env?: Record<string, string | undefined>;
  clock?: () => number;
  fsOps?: unknown;
  webdavDeps?: unknown;
  createClient?: unknown;
  runLocal?: unknown;
  notify?: ((payload: unknown) => unknown) | null;
  [key: string]: unknown;
};

type WebdavUrl = {
  href: string;
  pathname: string;
  origin: string;
  destination?: string;
};

type WebdavStatusInput = {
  method: string;
  url: WebdavUrl;
  pathname: string;
  body: Buffer;
  attempt: number;
};

type WebdavResponseSpec = {
  status: number;
  headers?: Record<string, string>;
  body?: string;
  error?: boolean;
};

type WebdavStatusResult = WebdavResponseSpec | null;

type StatusFor = (input: WebdavStatusInput) => WebdavStatusResult;

type WebdavRequestRecord = {
  method: string;
  pathname: string;
  href: string;
  headers: Record<string, string | undefined>;
  body: Buffer;
};

type TransportDeps = {
  objects: Map<string, Buffer>;
  attempts: Map<string, number>;
  requests: WebdavRequestRecord[];
  statusFor: StatusFor | null;
  dirUrl: URL;
};

type StubRequestOptions = {
  method: string;
  headers?: Record<string, string | undefined>;
};

type StubRequest = Writable & {
  setTimeout: () => void;
};

type StubResponseStream = Readable & {
  statusCode?: number;
  headers?: Record<string, string>;
};

type StubCallback = (stream: StubResponseStream) => void;

type StubTransport = (url: URL, options: StubRequestOptions, callback: StubCallback) => StubRequest;

type FakeWebdavOptions = {
  statusFor?: StatusFor | null;
  dir?: string;
};

type FakeWebdavDeps = {
  request: StubTransport;
  lookup: (host: string) => Promise<Array<{ address: string; family: number }>>;
  sleep: (ms: number) => unknown;
};

type FakeWebdav = {
  deps: FakeWebdavDeps;
  objects: Map<string, Buffer>;
  requests: WebdavRequestRecord[];
  sleeps: number[];
  lookups: string[];
  attempts: Map<string, number>;
  count(method: string): number;
  reset(): void;
};

function compact(input: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input || {})) {
    if (value !== undefined) output[key] = value;
  }
  return output;
}

export async function createBackupApp({
  withSecretKey = true,
  env,
  clock,
  fsOps,
  webdavDeps,
  createClient,
  runLocal,
  notify,
  ...appOptions
}: CreateBackupOptions = {}) {
  const backupAutoDeps = compact({ env, clock, fsOps, webdavDeps, createClient, runLocal, notify });
  const ctx = await createB3bApp({ withSecretKey, backupAutoDeps, ...appOptions });
  const services = ctx.app.services;
  if (services === null) throw new Error('备份夹具需要 app.services');
  return {
    ...ctx,
    backupAuto: services.backupAuto,
    backupDir: path.join(ctx.dir, 'backups'),
  };
}

export function backupFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) =>
        /^subdeck-backup-\d{8}T\d{6}Z(?:-[0-9a-f]{6})?\.tar\.gz(?:\.enc)?$/.test(name),
      )
      .sort();
  } catch {
    return [];
  }
}

export async function readPackageEntries(filePath: string): Promise<Map<string, Buffer>> {
  const raw = gunzipSync(fs.readFileSync(filePath));
  return readTarGzEntries(Readable.from([raw]), { maxEntryBytes: 8 * 1024 * 1024 });
}

export function entriesMap(entries: Map<string, Buffer>): Record<string, Buffer> {
  return Object.fromEntries([...entries.entries()].map(([name, data]) => [name, data]));
}

function defaultWebdavResponse(
  objects: Map<string, Buffer>,
  dirUrl: URL,
  { method, url, body }: { method: string; url: WebdavUrl; body: Buffer },
): WebdavResponseSpec {
  if (method === 'PUT') {
    objects.set(url.pathname, body);
    return { status: 201 };
  }
  if (method === 'MOVE') {
    if (url.destination === undefined) throw new Error('MOVE 请求缺少 destination');
    const destination = new URL(url.destination);
    if (objects.has(destination.pathname)) return { status: 412 };
    objects.set(destination.pathname, objects.get(url.pathname) || Buffer.alloc(0));
    objects.delete(url.pathname);
    return { status: 201 };
  }
  if (method === 'DELETE') {
    objects.delete(url.pathname);
    return { status: 204 };
  }
  if (method === 'PROPFIND') {
    const hrefs = [dirUrl.pathname, ...[...objects.keys()].sort()];
    const xml = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${hrefs
      .map((href) => `<d:response><d:href>${href}</d:href></d:response>`)
      .join('')}</d:multistatus>`;
    return { status: 207, body: xml };
  }
  return { status: 200 };
}

function createTransport({ objects, attempts, requests, statusFor, dirUrl }: TransportDeps) {
  function responseFor({ method, url, body }: { method: string; url: WebdavUrl; body: Buffer }) {
    const key = `${method} ${url.pathname}`;
    const attempt = (attempts.get(key) || 0) + 1;
    attempts.set(key, attempt);
    if (typeof statusFor === 'function') {
      const custom = statusFor({ method, url, pathname: url.pathname, body, attempt });
      if (custom) return custom;
    }
    return defaultWebdavResponse(objects, dirUrl, { method, url, body });
  }

  return function request(url: URL, options: StubRequestOptions, callback: StubCallback) {
    const chunks: Buffer[] = [];
    // 边界：WebDAV 客户端只使用 Writable 的 write/on 接口；测试桩额外伪造 setTimeout。
    const req = new Writable({
      write(chunk, _encoding, next) {
        chunks.push(chunk);
        next();
      },
    }) as StubRequest;
    req.setTimeout = () => {};
    req.on('finish', () => {
      const body = Buffer.concat(chunks);
      requests.push({
        method: options.method,
        pathname: url.pathname,
        href: url.href,
        headers: options.headers || {},
        body,
      });
      const response = responseFor({
        method: options.method,
        url: {
          href: url.href,
          pathname: url.pathname,
          origin: url.origin,
          destination: options.headers?.destination,
        },
        body,
      });
      if (response.error) {
        req.destroy(new Error('inject network error'));
        return;
      }
      // 边界：测试桩在 Readable 上附加 HTTP 响应形状（statusCode/headers）。
      const stream = Readable.from([
        Buffer.from(response.body || '', 'utf8'),
      ]) as StubResponseStream;
      stream.statusCode = Number(response.status) || 200;
      stream.headers = response.headers || {};
      callback(stream);
    });
    return req;
  };
}

/** 可控 WebDAV 传输：https URL 不真正出网；按对象表模拟 PUT/MOVE/PROPFIND/DELETE。 */
export function createFakeWebdav({
  statusFor = null,
  dir = DAV_DIR,
}: FakeWebdavOptions = {}): FakeWebdav {
  const dirUrl = new URL(dir);
  const objects = new Map<string, Buffer>();
  const requests: WebdavRequestRecord[] = [];
  const sleeps: number[] = [];
  const lookups: string[] = [];
  const attempts = new Map<string, number>();
  const request = createTransport({ objects, attempts, requests, statusFor, dirUrl });
  async function lookup(host: string) {
    lookups.push(host);
    return [{ address: '93.184.216.34', family: 4 }];
  }
  return {
    deps: { request, lookup, sleep: async (ms) => sleeps.push(ms) },
    objects,
    requests,
    sleeps,
    lookups,
    attempts,
    count(method) {
      return requests.filter((item) => item.method === method).length;
    },
    reset() {
      requests.length = 0;
      sleeps.length = 0;
      attempts.clear();
    },
  };
}
