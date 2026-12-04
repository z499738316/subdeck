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

export function makeTempDir(prefix = 'subdeck-b3a-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

export async function createB3aApp(options = {}) {
  const { withSecretKey = true, ...appOptions } = options;
  const dir = makeTempDir();
  if (withSecretKey) generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({ db, dataDir: dir, ...appOptions });
  return { app, db, dir };
}

export async function closeB3a(context) {
  try {
    await context.app?.close();
  } finally {
    try {
      context.db?.close();
    } finally {
      if (context.dir) fs.rmSync(context.dir, { recursive: true, force: true });
    }
  }
}

export function sessionCookie(response) {
  const raw = response.headers['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value || '').split(';')[0];
}

export async function setupAdmin(app, { username = 'admin', password = 'admin-pass-123' } = {}) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password }),
  });
  if (res.statusCode !== 201) throw new Error(`setup 失败：${res.statusCode} ${res.payload}`);
  return { cookie: sessionCookie(res), password, username };
}

export function inject(app, cookie) {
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
