/*
 * W1-4 定时器停止：stopAll 覆盖全部 interval 与首次延迟 setTimeout（含 daily 0ms、
 * resource/mcp/holiday/backup/checks/host-alerts/cert-notices），并纳入 trust-proxy
 * 刷新 timer；stopAll 后回调不再触发、幂等。使用 node:test mock timers，不真实等待。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { BACKGROUND_TASK_NAMES, createBackgroundTasks } from '../src/modules/b6a/tasks.js';
import {
  cleanupResources,
  setupTrustProxyHosts,
  startFastifyServer,
} from '../src/modules/b6a/lifecycle.js';
import { createLogger } from '../src/infra/logger.js';
import type { PlatformDatabase } from '../src/types/db.js';

type Counter = { n: number };
type Counters = Record<string, Counter>;
type TimerRegistrar = {
  trackTimer: (name: string, timer: NodeJS.Timeout) => void;
  stopAll: () => void;
  [key: string]: unknown;
};

function counterOf(map: Counters, name: string): Counter {
  map[name] ??= { n: 0 };
  return map[name];
}

function fakeDb(counters: Counters): PlatformDatabase {
  const bump = () => {
    counterOf(counters, 'db.prepare').n += 1;
  };
  const statement = {
    run() {
      return { changes: 0 };
    },
    get() {
      return undefined;
    },
    all() {
      return [];
    },
  };
  const proxy = {
    prepare() {
      bump();
      return statement;
    },
    exec() {},
    close() {},
  };
  return proxy as unknown as PlatformDatabase;
}

function fakeServices(counters: Counters) {
  const bump = (name: string) => () => {
    counterOf(counters, name).n += 1;
  };
  return {
    b3b: { resources: { sync: async () => (bump('resource.sync')(), { changed: false }) } },
    b3c: {
      subscription: { activeRun: () => null, startRun: async () => bump('checks.subscription')() },
      bookSource: { activeRun: () => null, startRun: async () => bump('checks.bookSource')() },
    },
    b5b: {
      admin: {
        checks: {
          checkResource: async () => bump('mcp.check')(),
          checkMember: async () => bump('mcp.check')(),
        },
      },
    },
    b4: { monitors: { store: { decryptMonitorTarget: () => null } } },
    settingsService: { readAggregateExpiryReminderDays: () => 7 },
    holidaysService: {
      readHolidayRemoteConfig: () => ({ enabled: true }),
      autoRefreshTick: bump('holiday.tick'),
    },
    b5a: {
      pruneAiUsageCounters: bump('ai.prune'),
      sampling: { runRetention: bump('ai.retention') },
    },
    backupAuto: { recover: bump('backup.recover'), tick: bump('backup.tick') },
    notificationDelivery: null,
  };
}

function resetCounters(counters: Counters): void {
  for (const key of Object.keys(counters)) delete counters[key];
}

function readCounters(counters: Counters): Record<string, number> {
  return Object.fromEntries(Object.entries(counters).map(([key, value]) => [key, value.n]));
}

function startAll(tasks: TimerRegistrar): void {
  for (const name of BACKGROUND_TASK_NAMES) {
    if (!name.startsWith('start')) continue;
    const start = tasks[name];
    assert.equal(typeof start, 'function', `缺少 ${name}`);
    (start as () => void)();
  }
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

test('stopAll 清理全部首次延迟与 interval 定时器，之后回调不再触发', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const counters: Counters = {};
  const services = fakeServices(counters);
  const tasks = createBackgroundTasks({
    db: fakeDb(counters),
    services: services as never,
    env: { SUB_DECK_HOLIDAY_SCHEDULER: '1', SUB_DECK_MCP_SCHEDULER: '1' },
    monitorProbeDeps: { capability: { checked: false, supported: false } },
    clock: () => Date.now(),
  }) as unknown as TimerRegistrar;
  startAll(tasks);
  let trustCalls = 0;
  tasks.trackTimer(
    'trust-proxy',
    setInterval(() => {
      trustCalls += 1;
    }, 10_000),
  );
  await settle();
  resetCounters(counters);
  tasks.stopAll();
  tasks.stopAll();
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  await settle();
  assert.deepEqual(readCounters(counters), {}, 'stopAll 后任何定时器回调都不得再触发');
  assert.equal(trustCalls, 0, 'trust-proxy timer 必须被 stopAll 清除');
  (tasks as unknown as { startHolidayRefreshScheduler: () => void }).startHolidayRefreshScheduler();
  t.mock.timers.tick(120_000);
  await settle();
  assert.deepEqual(readCounters(counters), {}, 'stopAll 后不得重新启动定时器');
});

test('stopAll 后重新 trackTimer 立即清理（关闭后不残留 timer）', (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const counters: Counters = {};
  const tasks = createBackgroundTasks({
    db: fakeDb(counters),
    services: fakeServices(counters) as never,
    env: {},
    monitorProbeDeps: { capability: { checked: false, supported: false } },
  }) as unknown as TimerRegistrar;
  tasks.stopAll();
  let calls = 0;
  tasks.trackTimer(
    'trust-proxy',
    setInterval(() => {
      calls += 1;
    }, 1000),
  );
  t.mock.timers.tick(5000);
  assert.equal(calls, 0);
});

test('startFastifyServer 把 setupTrustProxyHosts 返回的 timer 交给 tasks.trackTimer', async (t: TestContext) => {
  const calls: string[] = [];
  const tracked: Array<{ name: string; timer: NodeJS.Timeout }> = [];
  const tasks: Record<string, unknown> = {};
  for (const name of BACKGROUND_TASK_NAMES) {
    tasks[name] =
      name === 'readHolidayRemoteConfig' ? () => ({ enabled: false }) : () => calls.push(name);
  }
  tasks.trackTimer = (name: string, timer: NodeJS.Timeout) => tracked.push({ name, timer });
  const app = {
    services: {
      authService: { ensureAdminPassword: async () => {} },
      settingsService: { readAiConfig: () => ({ apiKey: '', model: '' }) },
    },
    listen: async () => {},
    close: async () => {},
  };
  await startFastifyServer({
    app: app as never,
    port: 0,
    host: '127.0.0.1',
    tasks: tasks as never,
  });
  t.after(() => {
    for (const item of tracked) clearInterval(item.timer);
  });
  assert.equal(tracked.length, 1);
  assert.equal(tracked[0].name, 'trust-proxy');
  assert.equal(typeof tracked[0].timer.unref, 'function');
});

function closingSensitiveError(tag: string, secret: string): Error {
  return Object.assign(
    new Error(
      `${tag} 读取 /data/数据/库/secret.key https://user:${secret}@evil.example.test/p?token=${secret} Bearer ${secret}`,
    ),
    { code: `E_${tag.toUpperCase()}` },
  );
}

function assertClosingLogs(lines: string[], secret: string): void {
  const text = lines.join('\n');
  for (const banned of [
    '/data/',
    '数据',
    'evil.example.test',
    'user:',
    secret,
    'Bearer',
    '?token',
    'https://',
  ]) {
    assert.equal(text.includes(banned), false, `关闭链日志泄漏 ${banned}`);
  }
  const records = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  const contexts = records.map((record) => record.context as Record<string, unknown>);
  assert.ok(contexts.length >= 6);
  for (const context of contexts) {
    assert.equal(typeof context.name, 'string');
    assert.equal(typeof context.message, 'string');
    assert.equal(typeof context.code, 'string');
    assert.equal('error' in context, false);
  }
  const codes = contexts.map((context) => context.code).sort();
  assert.deepEqual(codes, ['E_APP', 'E_BACKUP', 'E_DRAIN', 'E_EMBEDDED', 'E_NOTIFY', 'E_VM']);
}

test('M2 关闭链异常日志统一脱敏结构化：{name,message,code}，无路径/凭据/URL', async () => {
  const lines: string[] = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const secret = 'closing-secret-value';
  const events: string[] = [];
  const fail = (tag: string) => async () => {
    throw closingSensitiveError(tag, secret);
  };
  await cleanupResources(
    {
      app: { close: fail('app') } as never,
      proxySocketServer: null,
      proxySocket: '',
      db: { close: () => events.push('db.close') } as never,
      tasks: { stopAll: () => events.push('tasks.stopAll'), drain: fail('drain') },
      services: { backupAuto: { shutdown: fail('backup') } },
      notifier: { flush: fail('notify') },
      logger,
      stopEmbedded: fail('embedded'),
      flushVm: fail('vm'),
    },
    { budgetMs: 1000 },
  );
  assert.equal(events.at(-1), 'db.close');
  assertClosingLogs(lines, secret);
});

test('M2 TRUST_PROXY 刷新失败日志同样脱敏结构化', async () => {
  const lines: string[] = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const timer = await setupTrustProxyHosts(logger, {
    refresh: async () => {
      throw Object.assign(
        new Error('刷新失败 https://user:pass@host.example.test/x /data/数据/key Bearer tok123'),
        { code: 'E_PROXY' },
      );
    },
    intervalMs: 60_000,
  });
  clearInterval(timer);
  const record = JSON.parse(lines[0]) as { context: Record<string, unknown> };
  assert.equal(record.context.name, 'Error');
  assert.equal(record.context.code, 'E_PROXY');
  const text = JSON.stringify(record);
  for (const banned of ['host.example.test', 'user:pass', '/data/', '数据', 'Bearer', 'tok123']) {
    assert.equal(text.includes(banned), false, `TRUST_PROXY 日志泄漏 ${banned}`);
  }
  assert.equal('error' in record.context, false);
});
