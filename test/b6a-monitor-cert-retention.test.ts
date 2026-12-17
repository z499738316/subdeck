/*
 * B 批 2/3 M8：失败探测保留证书到期时间、续期更新、成功无证书不清除；
 * 仅确认的目标/类型变更清空证书时间并清理旧证书提醒状态。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { NotifyPayload } from '../src/modules/b6a/monitor-notify.js';

process.env.VM_ENABLED = '0';

const { initDb } = await import('../src/platform/db.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { applyProbeResultTx } = await import('../src/modules/b6a/tasks-monitor.js');
const { runCertNoticeCycle } = await import('../src/modules/b6a/cert-notices.js');
const { closeB4, createB4App, json } = await import('./helpers/b4-app.ts');
const { seedMonitor } = await import('./helpers/b4-fixtures.ts');

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-16T02:00:00.000Z');
const OLD_CERT = new Date(NOW + 29 * DAY).toISOString();
const NEW_CERT = new Date(NOW + 60 * DAY).toISOString();
const TARGET = 'https://192.0.2.7:8443/health';

function createWorld(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-cert-retention-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db } = initDb({ dataDir: dir });
  const world = {
    key,
    db,
    cleanup: () => {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
  t.after(() => world.cleanup());
  return world;
}

function seedCertMonitor(
  world: ReturnType<typeof createWorld>,
  certExpiresAt: string | null = OLD_CERT,
) {
  const { id } = seedMonitor(world.db, world.key, {
    name: `CERT-${Date.now()}-${Math.random()}`,
    type: 'http',
    target: TARGET,
    status: 'up',
    notify: true,
    enabled: true,
    certExpiresAt,
  });
  return id;
}

function seedNoticeState(db: ReturnType<typeof createWorld>['db'], id: number, cert: string) {
  db.prepare(
    `INSERT INTO service_cert_notice_state
      (monitor_id, cert_expires_at, tier, last_attempt_at, sent_at)
     VALUES (?, ?, 30, ?, ?)`,
  ).run(id, cert, new Date(NOW).toISOString(), new Date(NOW).toISOString());
}

function noticeStateCount(db: ReturnType<typeof createWorld>['db'], id: number): number {
  return Number(
    (
      db
        .prepare('SELECT COUNT(*) AS n FROM service_cert_notice_state WHERE monitor_id = ?')
        .get(id) as { n: number }
    ).n,
  );
}

function monitorRow(world: ReturnType<typeof createWorld>, id: number) {
  return world.db.prepare('SELECT * FROM service_monitors WHERE id = ?').get(id) as {
    cert_expires_at: string | null;
    target_version: number;
    status: string;
  };
}

function apply(
  world: ReturnType<typeof createWorld>,
  id: number,
  status: string,
  certExpiresAt?: string | null,
) {
  const row = monitorRow(world, id);
  return applyProbeResultTx(world.db, {
    monitorId: id,
    targetVersion: row.target_version,
    status,
    checkedAt: new Date(NOW + 1000).toISOString(),
    responseMs: status === 'up' ? 30 : null,
    attempts: 1,
    errorType: status === 'up' ? '' : 'timeout',
    httpStatus: status === 'up' ? 200 : 0,
    certExpiresAt,
  });
}

function recorder(delivered = true) {
  const calls: Array<{ eventType: string; eventKey: string; message: string }> = [];
  const dispatch = (payload: NotifyPayload) => {
    calls.push({
      eventType: String(payload.eventType || ''),
      eventKey: String(payload.eventKey || ''),
      message: String(payload.message || ''),
    });
    payload.onSettled?.({ delivered });
    return { matched: 1, queued: 1 };
  };
  return { calls, dispatch };
}

test('失败/无证书成功探测保留既有证书到期时间；续期成功更新；心跳不伪造证书', (t) => {
  const world = createWorld(t);
  const id = seedCertMonitor(world);
  const down = apply(world, id, 'down', null);
  assert.equal(down.applied, true);
  assert.equal(monitorRow(world, id).cert_expires_at, OLD_CERT, '失败探测不得清空证书时间');
  const heartbeat = world.db
    .prepare(
      'SELECT cert_expires_at FROM service_heartbeats WHERE monitor_id = ? ORDER BY id DESC LIMIT 1',
    )
    .get(id) as { cert_expires_at: string | null };
  assert.equal(heartbeat.cert_expires_at, null, '失败心跳可无证书');

  apply(world, id, 'up', null);
  assert.equal(monitorRow(world, id).cert_expires_at, OLD_CERT, '成功但未取得证书不清除旧值');
  apply(world, id, 'up', NEW_CERT);
  assert.equal(monitorRow(world, id).cert_expires_at, NEW_CERT, '续期/换证更新为新值');
  apply(world, id, 'down', null);
  assert.equal(monitorRow(world, id).cert_expires_at, NEW_CERT);
});

test('失败保留后证书提醒不停摆：同档不重复，进入更紧档正常提醒', (t) => {
  const world = createWorld(t);
  const id = seedCertMonitor(world);
  seedNoticeState(world.db, id, OLD_CERT);
  apply(world, id, 'down', null);
  const first = recorder();
  const at29 = runCertNoticeCycle({ db: world.db, dispatch: first.dispatch, nowMs: NOW });
  assert.equal(at29.dispatched, 0, '同一证书同档 30 天不重复');
  // 失败探测后过期时间保留；推进 23 天进入 7 天档应正常提醒。
  const later = NOW + 23 * DAY;
  const second = recorder();
  const result = runCertNoticeCycle({ db: world.db, dispatch: second.dispatch, nowMs: later });
  assert.equal(result.dispatched, 1, '证书提醒未因失败探测停摆');
  assert.equal(second.calls[0].eventType, 'service_cert_expiring');
  assert.equal(second.calls[0].eventKey.includes(OLD_CERT), true);
});

test('确认目标变更清空证书时间并清理旧档位状态；未确认 409 不改动；新目标同到期可提醒', async (t) => {
  const ctx = await createB4App({ b4Clock: () => NOW });
  t.after(() => closeB4(ctx));
  const key = ctx.key as Buffer;
  const { id } = seedMonitor(ctx.db, key, {
    name: '目标变更',
    type: 'http',
    target: TARGET,
    status: 'up',
    notify: true,
    enabled: true,
    certExpiresAt: OLD_CERT,
  });
  seedNoticeState(ctx.db, id, OLD_CERT);
  const unconfirmed = await ctx.request('PUT', `/api/v1/monitors/${id}`, {
    body: { target: 'http://192.0.2.7:8082/new' },
  });
  assert.equal(unconfirmed.statusCode, 409, unconfirmed.payload);
  const before = ctx.db
    .prepare('SELECT cert_expires_at FROM service_monitors WHERE id = ?')
    .get(id) as { cert_expires_at: string | null };
  assert.equal(before.cert_expires_at, OLD_CERT);
  assert.equal(noticeStateCount(ctx.db, id), 1);

  const confirmed = await ctx.request('PUT', `/api/v1/monitors/${id}`, {
    body: { target: 'http://192.0.2.7:8082/new', confirmTargetChange: true },
  });
  assert.equal(confirmed.statusCode, 200, confirmed.payload);
  assert.equal(json(confirmed).data.certExpiresAt, null);
  assert.equal(noticeStateCount(ctx.db, id), 0, '目标变更清理旧证书提醒状态');
  // 新目标同到期日/档位不被旧 sent_at 抑制。
  ctx.db
    .prepare('UPDATE service_monitors SET status = ?, cert_expires_at = ? WHERE id = ?')
    .run('up', OLD_CERT, id);
  const rec = recorder();
  const notice = runCertNoticeCycle({ db: ctx.db, dispatch: rec.dispatch, nowMs: NOW });
  assert.equal(notice.dispatched, 1, '旧档位不抑制新目标证书');
  assert.equal(rec.calls[0].eventKey.includes(OLD_CERT), true);
});

test('切换类型为 TCP 同样清空证书时间与旧档位状态', async (t) => {
  const ctx = await createB4App({ b4Clock: () => NOW });
  t.after(() => closeB4(ctx));
  const key = ctx.key as Buffer;
  const { id } = seedMonitor(ctx.db, key, {
    name: '类型变更',
    type: 'http',
    target: TARGET,
    status: 'up',
    notify: true,
    enabled: true,
    certExpiresAt: OLD_CERT,
  });
  seedNoticeState(ctx.db, id, OLD_CERT);
  const changed = await ctx.request('PUT', `/api/v1/monitors/${id}`, {
    body: { type: 'tcp', target: '192.0.2.7:8123', confirmTargetChange: true },
  });
  assert.equal(changed.statusCode, 200, changed.payload);
  assert.equal(json(changed).data.certExpiresAt, null);
  assert.equal(noticeStateCount(ctx.db, id), 0);
});
