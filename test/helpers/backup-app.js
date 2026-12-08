/*
 * 备份自动化测试夹具：临时 B3b app + 注入备份 deps + 读取备份包 + 可控 WebDAV 传输。
 * 不访问真实外网、不写仓库 data/；WebDAV 用 https URL + 注入 lookup/transport。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import { createB3bApp } from './b3b-app.js';
import { readTarGzEntries } from '../../src/modules/backup/tar.js';

export const DAV_ORIGIN = 'https://dav.example.test';
export const DAV_DIR = `${DAV_ORIGIN}/dav/backups/`;

function compact(input) {
  const output = {};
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
} = {}) {
  const backupAutoDeps = compact({ env, clock, fsOps, webdavDeps, createClient, runLocal, notify });
  const ctx = await createB3bApp({ withSecretKey, backupAutoDeps, ...appOptions });
  return {
    ...ctx,
    backupAuto: ctx.app.services.backupAuto,
    backupDir: path.join(ctx.dir, 'backups'),
  };
}

export function backupFiles(dir) {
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

export async function readPackageEntries(filePath) {
  const raw = gunzipSync(fs.readFileSync(filePath));
  return readTarGzEntries(Readable.from([raw]), { maxEntryBytes: 8 * 1024 * 1024 });
}

export function entriesMap(entries) {
  return Object.fromEntries([...entries.entries()].map(([name, data]) => [name, data]));
}

function defaultWebdavResponse(objects, dirUrl, { method, url, body }) {
  if (method === 'PUT') {
    objects.set(url.pathname, body);
    return { status: 201 };
  }
  if (method === 'MOVE') {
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

function createTransport({ objects, attempts, requests, statusFor, dirUrl }) {
  function responseFor({ method, url, body }) {
    const key = `${method} ${url.pathname}`;
    const attempt = (attempts.get(key) || 0) + 1;
    attempts.set(key, attempt);
    if (typeof statusFor === 'function') {
      const custom = statusFor({ method, url, pathname: url.pathname, body, attempt });
      if (custom) return custom;
    }
    return defaultWebdavResponse(objects, dirUrl, { method, url, body });
  }

  return function request(url, options, callback) {
    const chunks = [];
    const req = new Writable({
      write(chunk, _encoding, next) {
        chunks.push(chunk);
        next();
      },
    });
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
      const stream = Readable.from([Buffer.from(response.body || '', 'utf8')]);
      stream.statusCode = Number(response.status) || 200;
      stream.headers = response.headers || {};
      callback(stream);
    });
    return req;
  };
}

/** 可控 WebDAV 传输：https URL 不真正出网；按对象表模拟 PUT/MOVE/PROPFIND/DELETE。 */
export function createFakeWebdav({ statusFor = null, dir = DAV_DIR } = {}) {
  const dirUrl = new URL(dir);
  const objects = new Map();
  const requests = [];
  const sleeps = [];
  const lookups = [];
  const attempts = new Map();
  const request = createTransport({ objects, attempts, requests, statusFor, dirUrl });
  async function lookup(host) {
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
