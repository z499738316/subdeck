import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { initDb } from '../src/platform/db.js';
import type { PluginHostService } from '../src/modules/plugin-host/service.js';
import {
  baseManifest,
  filesToZip,
  makeClock,
  pluginFiles,
  type TestClock,
} from './helpers/plugin-host-fixtures.ts';

const TIMINGS = {
  startTimeoutMs: 4000,
  healthIntervalMs: 0,
  healthTimeoutMs: 1000,
  stopGraceMs: 2000,
  rssPollMs: 100,
  autoRestartWindowMs: 600_000,
  npmTimeoutMs: 30_000,
};

interface OpenHost {
  app: { close(): Promise<unknown> };
  db: { close(): void };
  service: PluginHostService;
  closed: boolean;
}

function hostOpener(t: { after(fn: () => unknown): unknown }) {
  const opened = new Set<OpenHost>();
  t.after(async () => {
    for (const host of opened) {
      try {
        await closeHost(host);
      } catch {
        /* ignore cleanup failure */
      }
    }
  });
  return async (dataDir: string, clock: TestClock): Promise<OpenHost> => {
    const host = await openHost(dataDir, clock);
    opened.add(host);
    return host;
  };
}

async function openHost(dataDir: string, clock: TestClock): Promise<OpenHost> {
  const { db } = initDb({ dataDir });
  const app = await buildApp({
    db,
    dataDir,
    pluginHostClock: clock.now,
    pluginHostTimings: TIMINGS,
    pluginHostAutoUpdateIntervalMs: 0,
    pluginHostNotify: { emit: async () => ({ matched: 0, queued: 0 }) },
  });
  const service = (app.services as unknown as { pluginHost: PluginHostService }).pluginHost;
  return {
    app: app as unknown as { close(): Promise<unknown> },
    db,
    service,
    closed: false,
  };
}

async function closeHost(host: OpenHost): Promise<void> {
  if (host.closed) return;
  host.closed = true;
  await host.app.close();
  host.db.close();
}

function makeDataDir(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-plugin-recovery-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function entryWithPid(marker: string): string {
  return `
import fs from 'node:fs'; import path from 'node:path';
export async function activate() {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'pid.txt'), String(process.pid));
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'version.txt'), '${marker}');
}
export async function deactivate() {}
`;
}

async function installDirect(
  host: OpenHost,
  id: string,
  entry: string,
  extra: Record<string, unknown> = {},
) {
  const manifest = baseManifest({ id, ...extra });
  const bytes = filesToZip(pluginFiles({ manifest, entry }));
  const expectedSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return host.service.install(
    { kind: 'upload', bytes, fileName: 'p.zip', expectedSha256 },
    { acknowledgeRisk: true },
  );
}

function readText(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

async function waitPidGone(pid: number): Promise<void> {
  for (let i = 0; i < 120; i += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`pid ${pid} still alive`);
}

test('宿主重启恢复：仅恢复关闭前运行中的已启用插件，停止/需配置/异常保持原状态，关闭无孤儿', async (t) => {
  const dataDir = makeDataDir(t);
  const clock = makeClock();
  const open = hostOpener(t);
  const a = await open(dataDir, clock);
  await installDirect(a, 'zz-rec-run', entryWithPid('run'));
  await installDirect(a, 'zz-rec-stopped', entryWithPid('stopped'));
  await a.service.stop('zz-rec-stopped');
  await installDirect(a, 'zz-rec-disabled', entryWithPid('disabled'), {
    configSchema: [{ key: 'name', label: '名称', type: 'string', required: true }],
  });
  await installDirect(
    a,
    'zz-rec-crash',
    'export async function activate() { throw new Error("x"); }\nexport async function deactivate() {}\n',
  );
  assert.equal(a.service.get('zz-rec-run').status, 'running');
  assert.equal(a.service.get('zz-rec-stopped').status, 'stopped');
  assert.equal(a.service.get('zz-rec-disabled').status, 'stopped');
  assert.equal(a.service.get('zz-rec-crash').status, 'error');
  const oldPid = Number(readText(path.join(dataDir, 'plugins-data', 'zz-rec-run', 'pid.txt')));
  assert.ok(oldPid > 0);
  await closeHost(a);
  await waitPidGone(oldPid);
  const b = await open(dataDir, clock);
  await b.service.whenRecovered();
  assert.equal(b.service.get('zz-rec-run').status, 'running');
  assert.equal(b.service.get('zz-rec-stopped').status, 'stopped');
  assert.equal(b.service.get('zz-rec-disabled').status, 'stopped');
  assert.equal(b.service.get('zz-rec-crash').status, 'error');
  const newPid = Number(readText(path.join(dataDir, 'plugins-data', 'zz-rec-run', 'pid.txt')));
  assert.notEqual(newPid, oldPid);
  assert.equal(
    readText(path.join(dataDir, 'plugins-data', 'zz-rec-stopped', 'version.txt')),
    'stopped',
  );
  await closeHost(b);
  await waitPidGone(newPid);
});

test('恢复失败隔离：版本目录缺失置 version_missing，入口异常置 crash，宿主仍可用且不自动运行', async (t) => {
  const dataDir = makeDataDir(t);
  const clock = makeClock();
  const open = hostOpener(t);
  const a = await open(dataDir, clock);
  await installDirect(a, 'zz-miss', entryWithPid('miss'));
  await installDirect(a, 'zz-bad-entry', entryWithPid('bad'));
  await closeHost(a);
  fs.rmSync(path.join(dataDir, 'plugins', 'zz-miss', 'versions', '1.0.0'), {
    recursive: true,
    force: true,
  });
  fs.writeFileSync(
    path.join(dataDir, 'plugins', 'zz-bad-entry', 'versions', '1.0.0', 'index.mjs'),
    'export async function activate() { throw new Error("broken entry"); }\nexport async function deactivate() {}\n',
  );
  const b = await open(dataDir, clock);
  await b.service.whenRecovered();
  const miss = b.service.get('zz-miss');
  assert.equal(miss.status, 'error');
  assert.equal(miss.lastError?.category, 'version_missing');
  const bad = b.service.get('zz-bad-entry');
  assert.equal(bad.status, 'error');
  assert.equal(bad.lastError?.category, 'crash');
  assert.equal(b.service.list().items.length, 2);
  await closeHost(b);
});

const GATE_ENTRY = `
import fs from 'node:fs'; import path from 'node:path';
export async function activate() {
  const dir = process.env.PLUGIN_DATA_DIR;
  fs.writeFileSync(path.join(dir, 'active'), '1');
  const release = path.join(dir, 'release');
  while (!fs.existsSync(release)) await new Promise((r) => setTimeout(r, 10));
  fs.rmSync(path.join(dir, 'active'), { force: true });
}
export async function deactivate() {}
`;

function activeCount(dataDir: string, ids: string[]): number {
  return ids.filter((id) => fs.existsSync(path.join(dataDir, 'plugins-data', id, 'active'))).length;
}

async function observeGate(dataDir: string, ids: string[]): Promise<number> {
  let max = 0;
  let reachedAt = 0;
  for (let i = 0; i < 800; i += 1) {
    const count = activeCount(dataDir, ids);
    max = Math.max(max, count);
    if (count >= 3) {
      reachedAt = Date.now();
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(reachedAt > 0, 'recovery did not start 3 plugins');
  for (let i = 0; i < 15; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    max = Math.max(max, activeCount(dataDir, ids));
  }
  return max;
}

test('启动恢复并发 ≤3：4 个插件恢复时最多同时启动 3 个，全部最终恢复', async (t) => {
  const dataDir = makeDataDir(t);
  const clock = makeClock();
  const ids = ['zz-c1', 'zz-c2', 'zz-c3', 'zz-c4'];
  const open = hostOpener(t);
  const a = await open(dataDir, clock);
  for (const id of ids) await installDirect(a, id, entryWithPid(id));
  await closeHost(a);
  for (const id of ids) {
    fs.writeFileSync(
      path.join(dataDir, 'plugins', id, 'versions', '1.0.0', 'index.mjs'),
      GATE_ENTRY,
    );
  }
  const b = await open(dataDir, clock);
  const max = await observeGate(dataDir, ids);
  assert.equal(max, 3);
  for (const id of ids) fs.writeFileSync(path.join(dataDir, 'plugins-data', id, 'release'), '1');
  await b.service.whenRecovered();
  for (const id of ids) assert.equal(b.service.get(id).status, 'running');
  await closeHost(b);
  for (const id of ids)
    assert.equal(fs.existsSync(path.join(dataDir, 'plugins-data', id, 'active')), false);
});
