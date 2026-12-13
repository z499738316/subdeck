/*
 * 4.5.0 服务证书 30/7/1 天提醒（AC-04、AC-07、AC-08）。
 * 用临时 DATA_DIR + 监控夹具直接驱动判定，注入 nowMs 与记录型 dispatch；
 * 不新增 TLS 查询、不真实外发；正文做敏感串扫描。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { NotifyPayload } from '../src/modules/b6a/monitor-notify.js';

process.env.VM_ENABLED = '0';

const { initDb } = await import('../src/platform/db.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { runCertNoticeCycle, certTierOf } = await import('../src/modules/b6a/cert-notices.js');
const { seedMonitor } = await import('./helpers/b4-fixtures.ts');

type World = ReturnType<typeof createWorld>;
type CertOptions = NonNullable<Parameters<typeof runCertNoticeCycle>[0]>;
type CertDispatch = NonNullable<CertOptions['dispatch']>;
type CertPayload = {
  eventType: string;
  eventKey: string;
  objectName: string;
  title: string;
  message: string;
  onSettled?: ((outcome: { delivered?: boolean }) => void) | null;
};
type MonitorOverrides = {
  name?: string;
  group?: string;
  type?: string;
  target?: string;
  enabled?: boolean;
  notify?: boolean;
  certExpiresAt?: string | null;
};
type Recorder = ReturnType<typeof recorder>;

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.UTC(2026, 11, 7);
let sequence = 0;

function uniqueName(label: string) {
  sequence += 1;
  return `ALERT-CERT-${process.pid}-${sequence}-${label}`;
}

function createWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-cert-notice-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db } = initDb({ dataDir: dir });
  return {
    dir,
    key,
    db,
    cleanup() {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function seedCertMonitor(world: World, overrides: MonitorOverrides = {}) {
  return seedMonitor(world.db, world.key, {
    name: overrides.name || uniqueName('m'),
    group: overrides.group ?? '',
    type: overrides.type ?? 'http',
    target: overrides.target ?? 'https://status.example.test/health',
    enabled: overrides.enabled ?? true,
    notify: overrides.notify ?? true,
    certExpiresAt: overrides.certExpiresAt ?? null,
  });
}

function setExpiry(world: World, id: number, expiresAt: string) {
  world.db
    .prepare('UPDATE service_monitors SET cert_expires_at = ? WHERE id = ?')
    .run(expiresAt, id);
}

function iso(ms: number) {
  return new Date(ms).toISOString();
}

function recorder({ delivered = true }: { delivered?: boolean } = {}) {
  const calls: CertPayload[] = [];
  const state = { delivered };
  const dispatch = (payload: NotifyPayload) => {
    // 边界：派发 seam 的负载取自生产固定形状；测试记录视图在这里收窄。
    calls.push(payload as CertPayload);
    Promise.resolve().then(() => payload.onSettled?.({ delivered: state.delivered }));
    return { matched: 1, queued: 1 };
  };
  return { dispatch, calls, state };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function run(world: World, nowMs: number, dispatch: CertDispatch) {
  return runCertNoticeCycle({ db: world.db, dispatch, nowMs, log: { warn() {} } });
}

async function runExpect(world: World, nowMs: number, rec: Recorder, expected: number) {
  await run(world, nowMs, rec.dispatch);
  await flush();
  assert.equal(rec.calls.length, expected);
}

test('档位边界：30/7/1 天各一次；31/29/6/0/负数不发；同档不重复', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  assert.equal(certTierOf(31), null);
  assert.equal(certTierOf(30), 30);
  assert.equal(certTierOf(29), 30);
  assert.equal(certTierOf(7), 7);
  assert.equal(certTierOf(6), 7);
  assert.equal(certTierOf(1), 1);
  assert.equal(certTierOf(0), null);
  assert.equal(certTierOf(-3), null);

  const monitor = seedCertMonitor(world, {
    name: uniqueName('M1'),
    certExpiresAt: iso(BASE + 31 * DAY),
  });
  const rec = recorder();
  await runExpect(world, BASE, rec, 0);

  setExpiry(world, monitor.id, iso(BASE + 30 * DAY));
  await runExpect(world, BASE, rec, 1);
  assert.equal(rec.calls[0].eventType, 'service_cert_expiring');
  assert.match(rec.calls[0].title, /服务证书即将到期：.+（剩余 30 天）/);
  assert.match(rec.calls[0].message, /提醒档位：30 天/);

  await runExpect(world, BASE, rec, 1);

  await runExpect(world, BASE + DAY, rec, 1);

  setExpiry(world, monitor.id, iso(BASE + 7 * DAY));
  await runExpect(world, BASE, rec, 2);
  assert.match(rec.calls[1].message, /提醒档位：7 天/);

  await runExpect(world, BASE + DAY, rec, 2);

  setExpiry(world, monitor.id, iso(BASE + DAY));
  await runExpect(world, BASE, rec, 3);
  assert.match(rec.calls[2].title, /剩余 1 天/);

  setExpiry(world, monitor.id, iso(BASE));
  await runExpect(world, BASE, rec, 3);

  setExpiry(world, monitor.id, iso(BASE - DAY));
  await runExpect(world, BASE, rec, 3);
});

test('续期重置：到期时间变化后重新计档；首次观察更紧档不补发宽档', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const monitor = seedCertMonitor(world, {
    name: uniqueName('renew'),
    certExpiresAt: iso(BASE + 30 * DAY),
  });
  const rec = recorder();
  await run(world, BASE, rec.dispatch);
  await flush();
  assert.equal(rec.calls.length, 1);

  // 续期到 40 天：不发；再到 30 天：按新到期时间重新计档，再发一次 30 档。
  setExpiry(world, monitor.id, iso(BASE + 40 * DAY));
  await run(world, BASE, rec.dispatch);
  await flush();
  assert.equal(rec.calls.length, 1);
  setExpiry(world, monitor.id, iso(BASE + 29 * DAY));
  await run(world, BASE, rec.dispatch);
  await flush();
  assert.equal(rec.calls.length, 2);
  assert.match(rec.calls[1].message, /提醒档位：30 天/);

  // 首次观察只剩 5 天：只发 7 档，不补发 30 档。
  const fresh = seedCertMonitor(world, {
    name: uniqueName('M6'),
    certExpiresAt: iso(BASE + 5 * DAY),
  });
  await run(world, BASE, rec.dispatch);
  await flush();
  const freshCalls = rec.calls.filter((call) => call.eventKey.startsWith(`cert:${fresh.id}:`));
  assert.equal(freshCalls.length, 1);
  assert.match(freshCalls[0].title, /剩余 5 天/);
  assert.match(freshCalls[0].message, /提醒档位：7 天/);

  setExpiry(world, fresh.id, iso(BASE + DAY));
  await run(world, BASE, rec.dispatch);
  await flush();
  const freshLater = rec.calls.filter((call) => call.eventKey.startsWith(`cert:${fresh.id}:`));
  assert.equal(freshLater.length, 2, '之后进入 1 天档再发一次');
  assert.match(freshLater[1].message, /提醒档位：1 天/);
});

test('只处理启用且开启通知的 HTTPS 监控；删除/暂停不发送', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const notifyOff = seedCertMonitor(world, {
    name: uniqueName('M2'),
    notify: false,
    certExpiresAt: iso(BASE + 7 * DAY),
  });
  const http = seedCertMonitor(world, {
    name: uniqueName('M3'),
    target: 'http://plain.example.test/health',
    certExpiresAt: null,
  });
  const paused = seedCertMonitor(world, {
    name: uniqueName('M4'),
    enabled: false,
    certExpiresAt: iso(BASE + 7 * DAY),
  });
  const deleted = seedCertMonitor(world, {
    name: uniqueName('M5'),
    certExpiresAt: iso(BASE + 7 * DAY),
  });
  world.db.prepare('DELETE FROM service_monitors WHERE id = ?').run(deleted.id);
  const rec = recorder();
  await run(world, BASE, rec.dispatch);
  await flush();
  assert.equal(rec.calls.length, 0);
  assert.equal(notifyOff.id > 0 && http.id > 0 && paused.id > 0, true);
  assert.equal(world.db.prepare('SELECT COUNT(*) AS c FROM service_cert_notice_state').get()?.c, 0);
});

test('AC-07 正文脱敏：不含目标/URL/IP/token；投递失败 30 分钟退避', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const monitor = seedCertMonitor(world, {
    name: 'ALERT 证书',
    group: '核心\n组',
    target: 'https://192.0.2.44:8443/private?token=hk_should_not_leak',
    certExpiresAt: iso(BASE + 7 * DAY),
  });
  const failing = recorder({ delivered: false });
  await run(world, BASE, failing.dispatch);
  await flush();
  assert.equal(failing.calls.length, 1);
  const payload = failing.calls[0];
  assert.match(payload.message, /分组：核心 组/);
  assert.match(payload.message, /类型：HTTPS/);
  assert.match(payload.message, /证书到期日：\d{4}-\d{2}-\d{2}/);
  for (const forbidden of ['192.0.2.44', '8443', 'http', 'hk_', 'token', '/private']) {
    assert.equal(payload.message.includes(forbidden), false, `正文不得含 ${forbidden}`);
    assert.equal(payload.title.includes(forbidden), false, `标题不得含 ${forbidden}`);
  }
  assert.equal(payload.objectName, 'ALERT 证书');

  for (let index = 0; index < 5; index += 1) {
    await run(world, BASE + (index + 1) * 60_000, failing.dispatch);
    await flush();
  }
  assert.equal(failing.calls.length, 1, '失败后 30 分钟内不重试');

  const rec = recorder();
  await run(world, BASE + 31 * 60_000, rec.dispatch);
  await flush();
  assert.equal(rec.calls.length, 1, '退避后重试一次');
  assert.equal(monitor.id > 0, true);
});
