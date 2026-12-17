/*
 * B3a 测试 helper：临时 3.0 库 + initDb + buildApp；所有目录在 /tmp 下并在
 * cleanup 时删除，不读写仓库 data/ 或生产 secret.key。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../../src/platform/db.js';
import { generateSecretKey } from '../../src/platform/crypto.js';
import { buildApp } from '../../src/composition/fastify-app.js';
import type { BuiltApp } from '../../src/composition/fastify-app.js';
import type { PlatformDatabase } from '../../src/types/db.js';

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer | object;
  remoteAddress?: string;
};

type InjectResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string>;
};

type HttpResult = InjectResult & {
  body: string;
  raw: Buffer;
  text: string;
  json(): ReturnType<typeof JSON.parse>;
};

type TestApp = Omit<BuiltApp, 'listen'> & {
  inject(options: InjectOptions): Promise<HttpResult>;
  listen(options: unknown): Promise<string>;
};

type SetupInjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};

type SetupApp = {
  inject?: (options: SetupInjectOptions) => Promise<{ statusCode: number; payload: string }>;
};

type InjectingApp<T> = {
  inject(options: InjectOptions): Promise<T>;
};

type InjectableResponse = {
  statusCode: number;
  payload: string;
};

type AdminOptions = {
  username?: string;
  password?: string;
};

type CreateB3aOptions = {
  withSecretKey?: boolean;
  [key: string]: unknown;
};

type B3aContext = {
  app: TestApp;
  db: PlatformDatabase;
  dir: string;
};

type CloseableB3a = {
  app?: { close?: () => Promise<unknown> } | null;
  db?: { close?: () => unknown } | null;
  dir?: string | null;
};

export function makeTempDir(prefix = 'subdeck-b3a-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

export async function createB3aApp(options: CreateB3aOptions = {}): Promise<B3aContext> {
  const { withSecretKey = true, ...appOptions } = options;
  const dir = makeTempDir();
  const context: CloseableB3a = { dir };
  try {
    if (withSecretKey) generateSecretKey(path.join(dir, 'secret.key'));
    const { db } = initDb({ dataDir: dir });
    context.db = db;
    // 边界：buildApp 的公开类型只声明结构 seam，运行期返回真实 Fastify 实例。
    const app = (await buildApp({ db, dataDir: dir, ...appOptions })) as TestApp;
    context.app = app;
    return { app, db, dir };
  } catch (err) {
    await closeB3a(context);
    throw err;
  }
}

export async function closeB3a(context: CloseableB3a): Promise<void> {
  try {
    await context.app?.close?.();
  } finally {
    try {
      context.db?.close?.();
    } finally {
      if (context.dir) fs.rmSync(context.dir, { recursive: true, force: true });
    }
  }
}

export function sessionCookie(response: {
  statusCode?: number;
  payload?: string;
  headers?: Record<string, string | string[] | undefined> | null;
}): string {
  const raw = response.headers?.['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value || '').split(';')[0];
}

export async function setupAdmin(
  app: SetupApp,
  { username = 'admin', password = 'admin-pass-123' }: AdminOptions = {},
): Promise<{ cookie: string; password: string; username: string }> {
  const inject = app.inject?.bind(app);
  if (!inject) throw new Error('setupAdmin 需要 app.inject');
  const res = await inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password }),
  });
  if (res.statusCode !== 201) throw new Error(`setup 失败：${res.statusCode} ${res.payload}`);
  return { cookie: sessionCookie(res), password, username };
}

export function inject<T extends InjectableResponse>(
  app: InjectingApp<T>,
  cookie: string,
): (method: string, url: string, body?: unknown) => Promise<T> {
  return (method, url, body) =>
    app.inject({
      method,
      url,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
      },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
}
