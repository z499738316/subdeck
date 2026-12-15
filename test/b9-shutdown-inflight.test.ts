/*
 * B9 关闭预算：中止/等待在途备份（本地/远程阶段）与体检批次（订阅/书源/TVBox），
 * 落终态、清临时文件、不误发成功通知、不新起批次、预算不足有界退出；cleanupResources
 * 顺序与预算 0 兜底。全部临时目录/回环，不触生产。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB3b, createB3bApp } from './helpers/b3b-app.ts';
import { createBackgroundTasks } from '../src/modules/b6a/tasks.js';
import { seedResource } from './helpers/b3b-seed.ts';
import { findResourceRow } from '../src/modules/b3b/resources/repository.js';
import { syncResource } from '../src/modules/b3b/resources/import-preview.js';
import { createBackupApp } from './helpers/backup-app.ts';
import { closeB3c, createB3cApp } from './helpers/b3c-app.ts';
import { bookSource, seedBookSourceResource, seedTvboxResource } from './helpers/b3c-seed.ts';
import { createSubstoreStub, dnsStub, hangingFetch, responseText } from './helpers/b3c-stubs.ts';
import { encryptCiphertext } from '../src/platform/crypto.js';
import { cleanupResources } from '../src/modules/b6a/lifecycle.js';
import {
  BACKUP_REMOTE_PASSWORD_KEY,
  BACKUP_REMOTE_USERNAME_KEY,
} from '../src/modules/backup/constants.js';

type BackupResult = { outcome: string; category: string | null };
type BackupNotice = { eventType?: string };
type BackupService = {
  runNow(options?: { source?: string; nowMs?: number }): Promise<BackupResult>;
  startManual(): unknown;
  tick(nowMs?: number): Promise<{ run: boolean; skipped?: boolean }>;
  shutdown(
    options?: { budgetMs?: number } | number,
  ): Promise<{ waited: boolean; interrupted: boolean }>;
  isRunning(): boolean;
  statusView(): { state: string; recentRuns: Array<{ outcome: string; category: string | null }> };
};
type BackupContext = Awaited<ReturnType<typeof createBackupApp>>;
type BackupWorld = { ctx: BackupContext; service: BackupService; notices: BackupNotice[] };
type B3cContext = Awaited<ReturnType<typeof createB3cApp>>;
type B3cWorld = { ctx: B3cContext; ids: Record<string, string> };
type Row = Record<string, unknown>;

const HANG_TIMING = {
  subscriptionProbeTimeoutMs: 60_000,
  subscriptionRunBudgetMs: 60_000,
  bookSource: {
    requestTimeoutMs: 60_000,
    sourceBudgetMs: 60_000,
    runBudgetMs: 60_000,
    retryDelayMs: 0,
    hostIntervalMs: 0,
    manualCooldownMs: 0,
    singleCooldownMs: 0,
  },
  tvbox: {
    requestTimeoutMs: 60_000,
    targetBudgetMs: 60_000,
    runBudgetMs: 60_000,
    retryDelayMs: 0,
    hostIntervalMs: 0,
    channelTimeoutMs: 60_000,
    previewBudgetMs: 60_000,
  },
};

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check: () => unknown, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await wait(5);
  }
  throw new Error('waitFor 超时');
}

async function backupWorld(
  t: TestContext,
  options: { runLocal?: unknown; createClient?: unknown } = {},
): Promise<BackupWorld> {
  const notices: BackupNotice[] = [];
  const ctx = await createBackupApp({
    env: {},
    notify: (payload: unknown) => notices.push(payload as BackupNotice),
    ...options,
  } as never);
  t.after(() => closeB3b(ctx as never));
  return {
    ctx,
    service: ctx.backupAuto as unknown as BackupService,
    notices,
  };
}

function hangingLocal(t: TestContext) {
  let signal: AbortSignal | undefined;
  let tempPath = '';
  let release: ((value: unknown) => void) | null = null;
  const runLocal = (input: unknown) => {
    const value = input as { localDir: string; signal?: AbortSignal };
    signal = value.signal;
    tempPath = path.join(value.localDir, '.subdeck-backup-tmp-stale.tar.gz');
    fs.writeFileSync(tempPath, 'partial');
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  t.after(() => {
    release?.({ ok: true, filename: 'x', path: '', sizeBytes: 0, encrypted: false, warnings: [] });
  });
  return {
    runLocal,
    signal: () => signal,
    tempPath: () => tempPath,
    release: () => release,
  };
}

function quickLocal(tempFile = false) {
  return (input: unknown) => {
    const value = input as { localDir: string };
    const file = path.join(value.localDir, 'fixture.tar.gz');
    if (tempFile) {
      fs.writeFileSync(path.join(value.localDir, '.subdeck-backup-tmp-remote-stale.tar.gz'), 'x');
    }
    return Promise.resolve({
      ok: true,
      filename: 'fixture.tar.gz',
      path: file,
      sizeBytes: 1,
      encrypted: false,
      warnings: [],
    });
  };
}

function configureRemote(ctx: BackupContext): void {
  assert.ok(ctx.key, '夹具需要 secret.key');
  const set = ctx.db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  const config = {
    autoEnabled: false,
    scheduleTime: '03:00',
    localDir: '',
    localRetention: 7,
    encryptionEnabled: false,
    remoteEnabled: true,
    remoteUrl: 'https://dav.example.test/backups/',
    remoteRetention: 7,
  };
  set.run('backup_auto_config', JSON.stringify(config));
  set.run(BACKUP_REMOTE_USERNAME_KEY, encryptCiphertext(ctx.key, 'user'));
  set.run(BACKUP_REMOTE_PASSWORD_KEY, encryptCiphertext(ctx.key, 'pass'));
}

function assertNoSuccess(notices: BackupNotice[]): void {
  assert.equal(
    notices.some((item) => item.eventType === 'backup_succeeded'),
    false,
  );
}

test('B9 在途备份本地阶段：预算内中止、终态 interrupted、清临时文件、拒绝新运行', async (t) => {
  const local = hangingLocal(t);
  const { service, notices } = await backupWorld(t, { runLocal: local.runLocal });
  const running = service.runNow({ source: 'manual' });
  await waitFor(() => local.signal());
  assert.equal(service.isRunning(), true);
  const started = Date.now();
  const result = await service.shutdown({ budgetMs: 1000 });
  assert.ok(Date.now() - started < 1000);
  assert.equal(local.signal()?.aborted, true);
  const outcome = await running;
  assert.equal(outcome.outcome, 'interrupted');
  assert.equal(outcome.category, 'interrupted');
  assert.equal(service.isRunning(), false);
  const view = service.statusView();
  assert.notEqual(view.state, 'running_local');
  assert.notEqual(view.state, 'running_remote');
  assert.equal(view.recentRuns[0]?.outcome, 'interrupted');
  assertNoSuccess(notices);
  assert.equal(fs.existsSync(local.tempPath()), false, '临时文件必须清理');
  assert.equal(result.interrupted, true);
  assert.equal(result.waited, true);
  await assert.rejects(
    () => service.runNow({ source: 'manual' }),
    (err: unknown) => (err as { status?: number }).status === 409,
  );
  assert.throws(
    () => service.startManual(),
    (err: unknown) => (err as { status?: number }).status === 409,
  );
  const tick = await service.tick(Date.now());
  assert.equal(tick.run, false);
  assert.equal(tick.skipped, true);
});

test('B9 在途备份远程阶段：预算很小有界返回、迟到拒绝不产生未处理', async (t) => {
  const rejections: unknown[] = [];
  const onReject = (reason: unknown) => rejections.push(reason);
  process.on('unhandledRejection', onReject);
  t.after(() => process.off('unhandledRejection', onReject));
  let uploadStarted = false;
  let rejectUpload: ((err: Error) => void) | null = null;
  const createClient = () => ({
    upload: () =>
      new Promise((_, reject) => {
        uploadStarted = true;
        rejectUpload = reject;
      }),
    prune: async () => ({ deleted: [], warnings: [] }),
  });
  const { ctx, service, notices } = await backupWorld(t, {
    runLocal: quickLocal(true),
    createClient,
  });
  configureRemote(ctx);
  const running = service.runNow({ source: 'manual' });
  await waitFor(() => uploadStarted);
  const started = Date.now();
  const result = await service.shutdown({ budgetMs: 20 });
  assert.ok(Date.now() - started < 500, `关闭耗时应远小于宽限上限：${Date.now() - started}`);
  assert.equal(result.interrupted, true);
  const outcome = await running;
  assert.equal(outcome.outcome, 'interrupted');
  assert.equal(outcome.category, 'interrupted');
  assert.equal(service.isRunning(), false);
  const view = service.statusView();
  assert.notEqual(view.state, 'running_remote');
  assert.equal(view.recentRuns[0]?.outcome, 'interrupted');
  assertNoSuccess(notices);
  const saved = JSON.parse(
    String(
      (ctx.db.prepare("SELECT value FROM settings WHERE key = 'backup_auto_state'").get() as Row)
        .value,
    ),
  );
  assert.equal(saved.running, null);
  assert.equal(String(saved.state).startsWith('running'), false);
  const temp = path.join(ctx.backupDir, '.subdeck-backup-tmp-remote-stale.tar.gz');
  assert.equal(fs.existsSync(temp), false);
  (rejectUpload as ((err: Error) => void) | null)?.(new Error('late upload failure'));
  await wait(30);
  assert.deepEqual(rejections, []);
});

test('B9 在途备份预算 0：同步落终态有界返回，不无限等待', async (t) => {
  const local = hangingLocal(t);
  const { service, notices } = await backupWorld(t, { runLocal: local.runLocal });
  const running = service.runNow({ source: 'manual' });
  await waitFor(() => local.signal());
  const started = Date.now();
  const result = await service.shutdown({ budgetMs: 0 });
  assert.ok(Date.now() - started < 200);
  assert.equal(result.waited, false);
  assert.equal(result.interrupted, true);
  const outcome = await running;
  assert.equal(outcome.outcome, 'interrupted');
  assert.equal(service.isRunning(), false);
  assertNoSuccess(notices);
  assert.equal(fs.existsSync(local.tempPath()), false);
});

async function startB3cWorld(
  t: TestContext,
  fetchImpl?: (url: string | URL | Request, init?: RequestInit) => Promise<Response>,
): Promise<B3cWorld> {
  const fetch = fetchImpl ? { fetchImpl } : hangingFetch();
  const dns = dnsStub({
    'a.example.test': ['93.184.216.34'],
    'bs.example.test': ['93.184.216.34'],
    'tv.example.test': ['93.184.216.34'],
  });
  const ctx = await createB3cApp({
    substoreClient: createSubstoreStub([
      {
        name: '远程一',
        displayName: '远程一',
        source: 'remote',
        url: 'https://a.example.test/sub',
        ua: '',
        noFlow: false,
      },
    ]),
    fetchImpl: fetch.fetchImpl,
    dnsLookup: dns.lookup,
    timing: HANG_TIMING,
  });
  t.after(() => closeB3c(ctx));
  seedBookSourceResource(ctx.db, {
    name: '合集一',
    sources: [bookSource('书源 A', 'https://bs.example.test/a')],
  });
  seedTvboxResource(ctx.db, {
    name: '电视一',
    config: { sites: [{ name: '站点', api: 'https://tv.example.test/api' }], lives: [] },
  });
  const ids: Record<string, string> = {};
  for (const type of ['subscription', 'book-source', 'tvbox']) {
    const res = await ctx.request('POST', '/api/v1/check-runs', {
      body: { type, scope: { mode: 'all' } },
    });
    assert.equal(res.statusCode, 202, res.payload);
    ids[type] = JSON.parse(res.payload).data.id;
  }
  await waitFor(() => Boolean(ctx.db.prepare('SELECT COUNT(*) AS n FROM tvbox_check_runs').get()));
  return { ctx, ids };
}

function runStates(world: B3cWorld): { active: Array<unknown>; rows: Row[] } {
  const b3c = world.ctx.app.services?.b3c;
  assert.ok(b3c);
  const active = [b3c.subscription.activeRun(), b3c.bookSource.activeRun(), b3c.tvbox.activeRun()];
  const rows = [
    world.ctx.db
      .prepare('SELECT * FROM book_source_check_runs WHERE run_id = ?')
      .get(world.ids['book-source']) as Row,
    world.ctx.db
      .prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?')
      .get(world.ids.tvbox) as Row,
  ];
  return { active, rows };
}

function assertTerminalRows(rows: Row[]): void {
  for (const row of rows) {
    assert.ok(row.finished_at, 'DB 终态必须有 finished_at');
    const cancelled = Number(row.cancelled) || 0;
    const interrupted = Number(row.interrupted) || 0;
    assert.equal(cancelled + interrupted > 0, true, '需标记 cancelled/interrupted');
  }
}

test('B9 在途体检批次（三类）：dispose 中止并 finalize，activeRun 清空、拒绝新批次', async (t) => {
  const world = await startB3cWorld(t);
  const b3c = world.ctx.app.services?.b3c;
  assert.ok(b3c);
  await waitFor(() => runStates(world).active.every((item) => item !== null));
  const before = runStates(world);
  assertTerminalRowsBefore(before.rows);
  const started = Date.now();
  await b3c.dispose({ budgetMs: 2000 });
  assert.ok(Date.now() - started < 2000);
  const after = runStates(world);
  assert.deepEqual(after.active, [null, null, null]);
  assertTerminalRows(after.rows);
  const sub = b3c.checkRuns.get(world.ids.subscription) as {
    status: string;
    finishedAt: string | null;
  };
  assert.equal(sub.status, 'cancelled');
  assert.ok(sub.finishedAt);
  for (const type of ['subscription', 'book-source', 'tvbox']) {
    const res = await world.ctx.request('POST', '/api/v1/check-runs', {
      body: { type, scope: { mode: 'all' } },
    });
    assert.equal(res.statusCode, 409, `${type} 关闭后不得新起批次`);
  }
});

function assertTerminalRowsBefore(rows: Row[]): void {
  for (const row of rows) {
    assert.equal(row.finished_at, null, '初始应为在途行');
  }
}

function neverFetch() {
  const rejectors: Array<(err: Error) => void> = [];
  const fetchImpl = () =>
    new Promise<Response>((_, reject) => {
      rejectors.push(reject);
    });
  return {
    fetchImpl,
    release() {
      for (const reject of rejectors.splice(0)) reject(new Error('released'));
    },
  };
}

test('B9 在途体检批次预算很小：worker 忽略 abort 也在预算内终态退出', async (t) => {
  const rejections: unknown[] = [];
  const onReject = (reason: unknown) => rejections.push(reason);
  process.on('unhandledRejection', onReject);
  t.after(() => process.off('unhandledRejection', onReject));
  const fetch = neverFetch();
  const world = await startB3cWorld(t, fetch.fetchImpl);
  const b3c = world.ctx.app.services?.b3c;
  assert.ok(b3c);
  await waitFor(() => runStates(world).active.every((item) => item !== null));
  const started = Date.now();
  await b3c.dispose({ budgetMs: 5 });
  assert.ok(Date.now() - started < 500, `关闭耗时应远小于宽限上限：${Date.now() - started}`);
  const after = runStates(world);
  assert.deepEqual(after.active, [null, null, null]);
  assertTerminalRows(after.rows);
  await wait(20);
  assert.deepEqual(rejections, []);
  fetch.release();
  await wait(30);
  assert.deepEqual(rejections, []);
});

test('B9 cleanupResources：stopAll → 停止在途 backup/b3c → app.close，预算内有界', async (t) => {
  const events: string[] = [];
  const rejections: unknown[] = [];
  const onReject = (reason: unknown) => rejections.push(reason);
  process.on('unhandledRejection', onReject);
  t.after(() => process.off('unhandledRejection', onReject));
  const started = Date.now();
  await cleanupResources(
    {
      app: {
        close: async () => {
          events.push('app.close');
        },
      } as never,
      proxySocketServer: { close: () => events.push('proxy.close') },
      proxySocket: '',
      db: { close: () => events.push('db.close') } as never,
      tasks: { stopAll: () => events.push('tasks.stopAll') },
      services: {
        backupAuto: {
          shutdown: () => {
            events.push('backup.shutdown');
            return new Promise(() => {});
          },
        },
        b3c: {
          dispose: async () => {
            events.push('b3c.dispose');
          },
        },
      },
      notifier: null,
      stopEmbedded: async () => events.push('stopEmbedded'),
      flushVm: async () => events.push('vm.flush'),
    },
    { budgetMs: 40 },
  );
  assert.ok(Date.now() - started < 500);
  assert.deepEqual(events, [
    'tasks.stopAll',
    'backup.shutdown',
    'b3c.dispose',
    'app.close',
    'stopEmbedded',
    'vm.flush',
    'proxy.close',
    'db.close',
  ]);
  await wait(30);
  assert.deepEqual(rejections, []);
});

test('B9 cleanupResources 预算 0：仍同步触发各停止步骤并完成兜底关闭', async () => {
  const events: string[] = [];
  await cleanupResources(
    {
      app: {
        close: async () => {
          events.push('app.close');
        },
      } as never,
      proxySocketServer: { close: () => events.push('proxy.close') },
      proxySocket: '',
      db: { close: () => events.push('db.close') } as never,
      tasks: { stopAll: () => events.push('tasks.stopAll') },
      services: {
        backupAuto: {
          shutdown: () => {
            events.push('backup.shutdown');
            return new Promise(() => {});
          },
        },
        b3c: {
          dispose: async () => {
            events.push('b3c.dispose');
          },
        },
      },
      notifier: null,
      stopEmbedded: async () => events.push('stopEmbedded'),
      flushVm: async () => events.push('vm.flush'),
    },
    { budgetMs: 0 },
  );
  assert.deepEqual(events, [
    'tasks.stopAll',
    'backup.shutdown',
    'b3c.dispose',
    'app.close',
    'stopEmbedded',
    'vm.flush',
    'proxy.close',
    'db.close',
  ]);
});

function tvboxLiveFetch() {
  const channelCalls: string[] = [];
  const fetchImpl = (url: string | URL | Request, init: RequestInit = {}) => {
    const target = String(url);
    if (target.includes('live.m3u')) {
      const lines = ['#EXTM3U'];
      for (let index = 1; index <= 6; index += 1) {
        lines.push(`#EXTINF:-1 tvg-id="c${index}" group-title="G",C${index}`);
        lines.push(`https://1.1.1.1/ch${index}`);
      }
      return Promise.resolve(responseText(lines.join('\n')));
    }
    channelCalls.push(target);
    return new Promise<Response>((_, reject) => {
      const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (init.signal?.aborted) {
        fail();
        return;
      }
      init.signal?.addEventListener('abort', fail, { once: true });
    });
  };
  return { fetchImpl, channelCalls };
}

test('B9 TVBox 频道抽检：dispose/finalize 后不再写 tvbox_live_channels（sampleChannels=true，含预算 0）', async () => {
  for (const budgetMs of [1000, 0]) {
    const fetch = tvboxLiveFetch();
    const dns = dnsStub({ 'tv.example.test': ['93.184.216.34'] });
    const ctx = await createB3cApp({
      substoreClient: createSubstoreStub([]),
      fetchImpl: fetch.fetchImpl,
      dnsLookup: dns.lookup,
      timing: HANG_TIMING,
    });
    try {
      const resourceId = seedTvboxResource(ctx.db, {
        name: '直播一',
        config: { lives: [{ name: '直播', url: 'https://tv.example.test/live.m3u' }] },
      });
      const res = await ctx.request('POST', '/api/v1/check-runs', {
        body: {
          type: 'tvbox',
          scope: { mode: 'selected', resourceIds: [resourceId], sampleChannels: true },
        },
      });
      assert.equal(res.statusCode, 202, res.payload);
      const id = JSON.parse(res.payload).data.id;
      await waitFor(() => fetch.channelCalls.length >= 4);
      const b3c = ctx.app.services?.b3c;
      assert.ok(b3c);
      await b3c.dispose({ budgetMs });
      await wait(40);
      const readStates = () =>
        (
          ctx.db
            .prepare('SELECT reachable FROM tvbox_live_channels WHERE resource_id = ? ORDER BY id')
            .all(resourceId) as Array<{ reachable: string }>
        ).map((row) => String(row.reachable));
      assert.deepEqual(readStates(), Array(6).fill('untested'), `budget=${budgetMs}`);
      const row = ctx.db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(id) as Row;
      assert.ok(row.finished_at);
      assert.equal(Number(row.cancelled) + Number(row.interrupted) > 0, true);
      await wait(30);
      assert.deepEqual(readStates(), Array(6).fill('untested'), `budget=${budgetMs} 迟到写`);
    } finally {
      await closeB3c(ctx);
    }
  }
});

function deferred(): { promise: Promise<void>; release: () => void } {
  let release: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}

function observeTasks(
  tasks: ReturnType<typeof createBackgroundTasks>,
  events: string[],
  drainCalls?: unknown[],
) {
  return {
    ...tasks,
    stopAll: () => {
      events.push('tasks.stopAll');
      tasks.stopAll();
    },
    drain: (options?: { budgetMs?: number } | number) => {
      if (drainCalls) drainCalls.push(options);
      events.push('tasks.drain:start');
      return tasks.drain(options).then((result) => {
        events.push('tasks.drain:end');
        return result;
      });
    },
  };
}

function cleanupContext(events: string[], tasks: unknown) {
  return {
    app: {
      close: async () => {
        events.push('app.close');
      },
    } as never,
    proxySocketServer: null,
    proxySocket: '',
    db: { close: () => events.push('db.close') } as never,
    tasks: tasks as never,
    services: null,
    notifier: null,
    stopEmbedded: async () => events.push('stopEmbedded'),
    flushVm: async () => events.push('vm.flush'),
  };
}

function retentionTasks(promise: Promise<void>) {
  return createBackgroundTasks({
    db: {} as never,
    services: { b5a: { sampling: { runRetention: () => promise } } } as never,
    env: {},
  });
}

test('B9 tasks 在途后台任务：cleanupResources 先 stopAll/drain 完成再关库', async () => {
  const gate = deferred();
  const tasks = retentionTasks(gate.promise);
  tasks.startAiSamplingRetention();
  const events: string[] = [];
  const run = cleanupResources(cleanupContext(events, observeTasks(tasks, events)), {
    budgetMs: 1000,
  });
  await wait(30);
  assert.deepEqual(events, ['tasks.stopAll', 'tasks.drain:start']);
  gate.release();
  await run;
  assert.deepEqual(events, [
    'tasks.stopAll',
    'tasks.drain:start',
    'tasks.drain:end',
    'app.close',
    'stopEmbedded',
    'vm.flush',
    'db.close',
  ]);
});

test('B9 tasks.drain 预算内等待/预算不足与 cleanupResources 预算 0 兜底', async () => {
  const gate = deferred();
  const tasks = retentionTasks(gate.promise);
  tasks.startAiSamplingRetention();
  tasks.stopAll();
  const short = await tasks.drain({ budgetMs: 10 });
  assert.equal(short.settled, false);
  assert.equal(short.pending, 1);
  gate.release();
  const done = await tasks.drain({ budgetMs: 100 });
  assert.equal(done.settled, true);
  assert.equal(done.pending, 0);

  const gateZero = deferred();
  const zeroTasks = retentionTasks(gateZero.promise);
  zeroTasks.startAiSamplingRetention();
  const events: string[] = [];
  const drainCalls: unknown[] = [];
  const wrapped = observeTasks(zeroTasks, events, drainCalls);
  const started = Date.now();
  await cleanupResources(cleanupContext(events, wrapped), { budgetMs: 0 });
  assert.ok(Date.now() - started < 500);
  assert.deepEqual(drainCalls, [{ budgetMs: 0 }]);
  assert.equal(events.includes('db.close'), true);
  gateZero.release();
  await wait(20);
});

test('M3 资源同步中止后迟到响应不写库', async (t) => {
  const context = await createB3bApp();
  t.after(() => closeB3b(context));
  const id = seedResource(context.db, {
    name: 'M3 同步',
    kind: 'rules',
    content: 'DOMAIN-SUFFIX,old.example.test,PROXY\n',
    source_url: 'http://1.1.1.1/fixture-source',
    source_auto_update: 1,
  });
  const row = findResourceRow(context.db, id);
  assert.ok(row);
  const before = {
    content: row.content,
    source_synced_at: row.source_synced_at,
    revision: row.revision,
    updated_at: row.updated_at,
  };
  let resolveFetch: ((response: Response) => void) | null = null;
  const fetchImpl = () =>
    new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
  const controller = new AbortController();
  const pending = syncResource(context.db, row, row.revision, {
    fetchImpl,
    clock: () => Date.now(),
    signal: controller.signal,
  });
  await waitFor(() => Boolean(resolveFetch));
  controller.abort();
  resolveFetch!(
    new Response('DOMAIN-SUFFIX,new.example.test,PROXY\n', {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    }),
  );
  const result = await pending;
  assert.deepEqual(result, { changed: false, warnings: [] });
  const after = findResourceRow(context.db, id);
  assert.ok(after);
  assert.equal(after.content, before.content);
  assert.equal(after.source_synced_at, before.source_synced_at);
  assert.equal(after.revision, before.revision);
  assert.equal(after.updated_at, before.updated_at);
});
