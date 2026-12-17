import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '../helpers/playwright';
import { seedHeartbeat, seedMonitor, seedStatusPage } from '../../test/helpers/b4-fixtures.js';

/*
 * B4-AC-05 公开状态页 e2e：自托管 3.0 Fastify 实例（临时 DATA_DIR/端口 0），
 * 不依赖旧 server.js/18787 数据。390×844 深浅色验证无横向溢出与关键内容；
 * 不新增视觉基线（B4 不改变视觉锚点）。
 */

type HarnessApp = {
  close: () => Promise<void>;
  inject: (options: unknown) => Promise<{ statusCode: number }>;
  listen: (options: unknown) => Promise<string>;
  server: { address: () => unknown };
};

type Harness = {
  app: HarnessApp;
  db: { close: () => void };
  dir: string;
  port: number;
  slug: string;
};

let harness: Harness | null = null;

function seedStatusFixtures(db: unknown, key: Buffer): { slug: string; token: string } {
  const dbHandle = db as Parameters<typeof seedMonitor>[0];
  const upId = seedMonitor(dbHandle, key, {
    name: 'E2E 在线服务',
    group: '核心',
    type: 'http',
    target: 'http://192.0.2.7:8123/health',
    summary: 'http://192.0.2.7:8123',
    status: 'up',
    lastCheckedAt: new Date().toISOString(),
    lastResponseMs: 12,
  }).id;
  const downId = seedMonitor(dbHandle, key, {
    name: 'E2E 离线服务"><img src=x onerror=alert(1)>',
    group: '边缘',
    type: 'tcp',
    target: '192.0.2.8:9',
    summary: '192.0.2.8:9',
    status: 'down',
    lastCheckedAt: new Date().toISOString(),
  }).id;
  seedHeartbeat(dbHandle, upId, { status: 'up', responseMs: 12 });
  seedHeartbeat(dbHandle, downId, { status: 'down', responseMs: null, errorType: 'refused' });
  const looseId = seedMonitor(dbHandle, key, {
    name: 'E2E 未分组服务',
    group: '',
    type: 'ping',
    target: '192.0.2.9',
    summary: '192.0.2.9',
    status: 'up',
    lastCheckedAt: new Date().toISOString(),
  }).id;
  seedHeartbeat(dbHandle, looseId, { status: 'up', responseMs: 8 });
  const token = `spt_${crypto
    .randomBytes(32)
    .toString('base64url')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 32)
    .padEnd(32, 'a')}`;
  const status = seedStatusPage(dbHandle, key, { enabled: true, tokenRequired: true, token });
  return { slug: status.slug, token: status.token ?? token };
}

async function startHarness(): Promise<Harness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b4-e2e-'));
  fs.chmodSync(dir, 0o700);
  const cleanupDir = () => {
    try {
      const stat = fs.lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return;
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 尽力清理 */
    }
  };
  let app: Harness['app'] | null = null;
  let db: Harness['db'] | null = null;
  try {
    const { initDb } = await import('../../dist/src/platform/db.js');
    const { generateSecretKey } = await import('../../dist/src/platform/crypto.js');
    const { buildApp } = await import('../../dist/src/composition/fastify-app.js');
    const key = generateSecretKey(path.join(dir, 'secret.key'));
    const created = initDb({ dataDir: dir });
    db = created.db;
    app = await buildApp({
      db: created.db,
      dataDir: dir,
      b4VmConfig: { enabled: false, reason: 'disabled', latencyOffsetSeconds: 10 },
    });
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        username: 'admin',
        password: crypto.randomBytes(24).toString('base64url'),
      }),
    });
    if (setup.statusCode !== 201) throw new Error(`setup 失败：${setup.statusCode}`);
    const status = seedStatusFixtures(db, key);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address() as { port?: number } | null;
    if (!address || typeof address.port !== 'number') throw new Error('服务监听地址不可用');
    return { app, db, dir, port: address.port, slug: `${status.slug}?token=${status.token}` };
  } catch (err) {
    await app?.close?.().catch(() => {});
    try {
      db?.close();
    } catch {
      /* 已关闭 */
    }
    cleanupDir();
    throw err;
  }
}

test.beforeAll(async () => {
  harness = await startHarness();
});

test.afterAll(async () => {
  if (!harness) return;
  const current = harness;
  harness = null;
  try {
    await current.app.close();
  } finally {
    try {
      current.db.close();
    } catch {
      /* 已关闭 */
    }
    try {
      const stat = fs.lstatSync(current.dir);
      if (!stat.isSymbolicLink() && stat.isDirectory()) {
        fs.rmSync(current.dir, { recursive: true, force: true });
      }
    } catch {
      /* 尽力清理 */
    }
  }
});

async function assertNoOverflow(page: import('@playwright/test').Page) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
}

test('390px 深浅色：正常/异常/未分组/转义/无横向溢出', async ({ page }) => {
  expect(harness).toBeTruthy();
  const url = `http://127.0.0.1:${harness!.port}/status/${harness!.slug}`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(url);
  await expect(page.locator('h1')).toContainText('服务状态');
  await expect(page.locator('body')).toContainText('整体状态：异常');
  await expect(page.locator('body')).toContainText('E2E 在线服务');
  await expect(page.locator('body')).toContainText('未分组');
  await expect(page.locator('body')).not.toContainText('192.0.2.7');
  await expect(page.locator('img')).toHaveCount(0);
  await assertNoOverflow(page);

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload();
  await expect(page.locator('body')).toContainText('整体状态：异常');
  await assertNoOverflow(page);
});
