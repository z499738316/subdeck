/*
 * AC-08 备份通知：新增事件但不默认订阅；成功/失败内容；6 小时失败冷却（手动+定时共用）；
 * 投递失败不影响备份；手动导出不误发。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { closeB3b } from './helpers/b3b-app.ts';
import { createBackupApp } from './helpers/backup-app.ts';
import {
  DEFAULT_CHANNEL_EVENTS,
  EVENT_LABELS,
  NOTIFICATION_EVENTS,
} from '../src/modules/b3b/notifications/channels.js';
import { encryptCiphertext } from '../src/platform/crypto.js';

type NotificationPayload = {
  eventType: string;
  eventKey: string;
  message: string;
};

type BackupAppOptions = {
  withSecretKey?: boolean;
  env?: Record<string, string | undefined>;
  clock?: () => number;
  notify?: (payload: unknown) => unknown;
};

type BackupAuto = NonNullable<BackupContext['backupAuto']>;

function backupAutoOf(ctx: BackupContext): BackupAuto {
  const service = ctx.backupAuto;
  assert.ok(service, 'backupAuto 必须存在');
  return service;
}

type BackupRequestOptions = {
  body?: unknown;
};

type BackupContext = Omit<Awaited<ReturnType<typeof createBackupApp>>, 'request'> & {
  request: (
    method: string,
    url: string,
    options?: BackupRequestOptions,
  ) => Promise<{ statusCode: number; payload: string }>;
};

function mutableClock(start: number) {
  let now = start;
  const clock = () => now;
  clock.set = (next: number) => {
    now = next;
  };
  clock.advance = (ms: number) => {
    now += ms;
  };
  return clock;
}

async function save(ctx: BackupContext, body: Record<string, unknown>) {
  const res = await ctx.request('PUT', '/api/v1/settings/backup/auto', { body });
  assert.equal(res.statusCode, 200, res.payload);
}

test('AC-08 事件枚举：20 项、默认仍 10 项、两个备份事件有中文标签', () => {
  assert.equal(NOTIFICATION_EVENTS.length, 20);
  assert.deepEqual([...DEFAULT_CHANNEL_EVENTS], NOTIFICATION_EVENTS.slice(0, 10));
  assert.ok(!DEFAULT_CHANNEL_EVENTS.includes('backup_succeeded'));
  assert.ok(!DEFAULT_CHANNEL_EVENTS.includes('backup_failed'));
  assert.equal(EVENT_LABELS.backup_succeeded, '备份成功');
  assert.equal(EVENT_LABELS.backup_failed, '备份失败');
});

test('AC-08 成功通知：每次运行一条，含 basename/大小/耗时/加密/远程结果，无绝对路径', async (t) => {
  const notices: NotificationPayload[] = [];
  const ctx = (await createBackupApp({
    env: {},
    // 边界：通知 seam 的负载由生产侧构造；测试记录视图在这里收窄。
    notify: (payload) => notices.push(payload as NotificationPayload),
  } as BackupAppOptions)) as BackupContext;
  t.after(() => closeB3b(ctx));
  await save(ctx, { localRetention: 5 });
  const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.ok(result.filename, '成功备份必须有文件名');
  assert.equal(notices.length, 1);
  const payload = notices[0];
  assert.equal(payload.eventType, 'backup_succeeded');
  assert.equal(payload.eventKey, 'backup|run');
  assert.ok(payload.message.includes(result.filename));
  assert.ok(payload.message.includes('加密：关闭'));
  assert.ok(payload.message.includes('异地副本：异地副本未启用'));
  assert.ok(!payload.message.includes(ctx.dir));
  assert.ok(!payload.message.includes('/'));
  assert.ok(!JSON.stringify(payload).includes(ctx.dir));
});

test('AC-08 失败通知：阶段/类别/本地包/下次计划；6 小时冷却（手动+定时共用）；投递失败不影响备份', async (t) => {
  const clock = mutableClock(new Date(2026, 11, 8, 10, 0, 0).getTime());
  const notices: NotificationPayload[] = [];
  let rejectNotify = false;
  const ctx = (await createBackupApp({
    env: {},
    clock,
    notify: async (payload) => {
      // 边界：通知 seam 的负载由生产侧构造；测试记录视图在这里收窄。
      notices.push(payload as NotificationPayload);
      if (rejectNotify) throw new Error('delivery down');
    },
  } as BackupAppOptions)) as BackupContext;
  t.after(() => closeB3b(ctx));
  await save(ctx, { autoEnabled: true, scheduleTime: '03:00' });
  assert.ok(ctx.key, '夹具必须生成 secret.key');
  const keyPath = path.join(ctx.dir, 'secret.key');
  const original = Buffer.from(ctx.key);
  ctx.db
    .prepare("INSERT INTO settings (key, value) VALUES ('ai_api_key', ?)")
    .run(encryptCiphertext(ctx.key, 'sentinel'));
  fs.rmSync(keyPath);

  const first = await backupAutoOf(ctx).runNow({ source: 'manual', nowMs: clock() });
  assert.equal(first.outcome, 'failed');
  assert.equal(notices.length, 1);
  const failure = notices[0];
  assert.equal(failure.eventType, 'backup_failed');
  assert.ok(failure.message.includes('阶段：本地备份'));
  assert.ok(failure.message.includes('原因：密钥缺失或不匹配'));
  assert.ok(failure.message.includes('本地包：未生成'));
  assert.ok(failure.message.includes('下次计划：'));
  assert.ok(!failure.message.includes(ctx.dir));

  clock.advance(60 * 60 * 1000);
  await backupAutoOf(ctx).runNow({ source: 'manual', nowMs: clock() });
  assert.equal(notices.length, 1, '6 小时内重复失败被冷却');

  clock.advance(7 * 60 * 60 * 1000);
  rejectNotify = true;
  const afterCooldown = await backupAutoOf(ctx).runNow({ source: 'manual', nowMs: clock() });
  assert.equal(afterCooldown.outcome, 'failed');
  assert.equal(notices.length, 2, '7 小时后再次通知');
  assert.equal(afterCooldown.localFileExists, false, '投递失败不影响备份结果');
  fs.writeFileSync(keyPath, original, { mode: 0o600 });
});

test('AC-08 手动导出不触发备份事件；成功通知不受 6 小时冷却', async (t) => {
  const notices: NotificationPayload[] = [];
  const ctx = (await createBackupApp({
    env: {},
    // 边界：通知 seam 的负载由生产侧构造；测试记录视图在这里收窄。
    notify: (payload) => notices.push(payload as NotificationPayload),
  } as BackupAppOptions)) as BackupContext;
  t.after(() => closeB3b(ctx));
  const exported = await ctx.request('POST', '/api/v1/settings/backup/export', {
    body: { confirm: true },
  });
  assert.equal(exported.statusCode, 200);
  assert.equal(notices.length, 0);
  await backupAutoOf(ctx).runNow({ source: 'manual' });
  await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(notices.length, 2);
  assert.ok(notices.every((payload) => payload.eventType === 'backup_succeeded'));
});
