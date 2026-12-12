import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';

/*
 * B6a 后台任务/生命周期接线（替代旧 src/infra/background-tasks.js 断言）。
 * 任务清单以 src/modules/b6a/tasks.ts 的 18 个 start 名为唯一来源：
 * - 漏注入任一任务即启动失败；
 * - 启动顺序固定（假日调度仅在远端开关打开时启动）；
 * - 关闭时 stopAll 停止全部任务。
 * 全部使用 stub，不监听真实端口、不发信号、不真实外呼/通知。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-bg-tasks-'));
process.env.DATA_DIR = dataDir;
process.env.SUBSTORE_EMBEDDED = 'false';
process.env.TRUST_PROXY = '';
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const root = path.join(import.meta.dirname, '..');
const { BACKGROUND_TASK_NAMES, createBackgroundTasks, resourceSyncDueRows } =
  await import('../src/modules/b6a/tasks.js');
const { startFastifyServer, setupFastifyShutdown } =
  await import('../src/modules/b6a/lifecycle.js');
const tasksSource = fs.readFileSync(path.join(root, 'src/modules/b6a/tasks.ts'), 'utf8');
const lifecycleSource = fs.readFileSync(path.join(root, 'src/modules/b6a/lifecycle.ts'), 'utf8');
const fastifyEntrySource = fs.readFileSync(path.join(root, 'src/entry/fastify-entry.ts'), 'utf8');
const serverSource = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');

const EXPECTED_ORDER = [
  'startResourceSync',
  'startVersionRetention',
  'startAggregateVersionRetention',
  'startSubscriptionChecks',
  'startBookSourceChecks',
  'startTvboxChecks',
  'startHostRetention',
  'startHostAlerts',
  'startMonitorScheduler',
  'startMonitorRetention',
  'startCertNotices',
  'startMcpBackgroundRefresh',
  'startAggregateExpirySweeper',
  'readHolidayRemoteConfig',
  'startHolidayRefreshScheduler',
  'startLogRetention',
  'startBackupAuto',
  'startAiSamplingRetention',
];

type BackgroundTasks = ReturnType<typeof createBackgroundTasks>;
type TaskStub = Record<string, (() => unknown) | undefined>;
type CreateBackgroundTasksSeam = (options: {
  db?: unknown;
  services?: unknown;
  env?: unknown;
  monitorProbeDeps?: unknown;
  clock?: () => number;
}) => BackgroundTasks;
type SetupShutdownSeam = (options: {
  app?: unknown;
  proxySocketServer?: unknown;
  proxySocket: unknown;
  db?: unknown;
  tasks?: unknown;
  notifier?: unknown;
  logger?: unknown;
  stopEmbedded?: unknown;
  flushVm?: unknown;
  forceMs?: unknown;
  exit?: unknown;
}) => unknown;
type StartFastifyServerSeam = (options: {
  app?: unknown;
  port?: unknown;
  host?: unknown;
  tasks?: unknown;
}) => Promise<unknown>;

function spyTasks({ holidayEnabled = true }: { holidayEnabled?: boolean } = {}) {
  const calls: string[] = [];
  const tasks: TaskStub = {};
  for (const name of BACKGROUND_TASK_NAMES) {
    tasks[name] = () => {
      calls.push(name);
      return name === 'readHolidayRemoteConfig' ? { enabled: holidayEnabled } : undefined;
    };
  }
  tasks.stopAll = () => calls.push('stopAll');
  return { tasks, calls };
}

function fakeApp(events: string[]) {
  return {
    services: {
      authService: { ensureAdminPassword: async () => events.push('ensureAdminPassword') },
      settingsService: { readAiConfig: () => ({ apiKey: '', model: '' }) },
    },
    listen: async ({ port, host }: { port: number; host: string }) =>
      events.push(`listen:${port}:${host}`),
    close: async () => events.push('app.close'),
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('任务清单：18 个 start 名固定且顺序固定', () => {
  assert.equal(BACKGROUND_TASK_NAMES.length, 18);
  assert.deepEqual([...BACKGROUND_TASK_NAMES], EXPECTED_ORDER);
  assert.equal(new Set(BACKGROUND_TASK_NAMES).size, 18);
});

test('资源自动同步：到期过滤与 LIMIT 同一条 SQL，超过 20 行不会饿死', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE resources (
    id INTEGER PRIMARY KEY, name TEXT, kind TEXT, source_url TEXT, revision INTEGER,
    source_interval INTEGER, source_synced_at TEXT, source_checked_at TEXT,
    source_auto_update INTEGER, enabled INTEGER, merged_into INTEGER
  )`);
  const insert = db.prepare(
    `INSERT INTO resources
       (id, name, kind, source_url, revision, source_interval, source_synced_at,
        source_auto_update, enabled, merged_into)
     VALUES (?, ?, 'rules', 'https://example.invalid/src', 1, 3600, ?, 1, 1, NULL)`,
  );
  const now = Date.parse('2026-12-07T00:00:00.000Z');
  // 前 20 行刚同步过（未到期）；若先 LIMIT 再在 JS 过滤，第 21–25 行会被永久挡住。
  for (let id = 1; id <= 20; id += 1) {
    insert.run(id, `r${id}`, new Date(now - 60_000).toISOString());
  }
  for (let id = 21; id <= 25; id += 1) {
    insert.run(id, `r${id}`, new Date(now - 2 * 3600_000).toISOString());
  }
  assert.deepEqual(
    resourceSyncDueRows(db, now).map((row) => row.id),
    [21, 22, 23, 24, 25],
  );
  db.close();
});

test('createBackgroundTasks 返回全部 start/stop 与 stopAll，stop 幂等且不抛错', () => {
  const tasks: Record<string, () => unknown> = (createBackgroundTasks as CreateBackgroundTasksSeam)(
    { db: {}, services: {}, env: {} },
  );
  for (const name of BACKGROUND_TASK_NAMES) {
    assert.equal(typeof tasks[name], 'function', `缺少 ${name}`);
    const stopName = name.replace(/^start/, 'stop');
    assert.equal(typeof tasks[stopName], 'function', `缺少 ${stopName}`);
    tasks[stopName]();
    tasks[stopName]();
  }
  assert.equal(typeof tasks.stopAll, 'function');
  tasks.stopAll();
});

test('启动顺序固定；假日开关关闭时不启动假日调度', async () => {
  {
    const events: string[] = [];
    const { tasks, calls } = spyTasks({ holidayEnabled: true });
    await (startFastifyServer as StartFastifyServerSeam)({
      app: fakeApp(events),
      port: 0,
      host: '127.0.0.1',
      tasks,
    });
    assert.deepEqual(calls, EXPECTED_ORDER);
    assert.deepEqual(events, ['ensureAdminPassword', 'listen:0:127.0.0.1']);
  }
  {
    const { tasks, calls } = spyTasks({ holidayEnabled: false });
    await (startFastifyServer as StartFastifyServerSeam)({
      app: fakeApp([]),
      port: 0,
      host: '127.0.0.1',
      tasks,
    });
    assert.deepEqual(
      calls,
      EXPECTED_ORDER.filter((name) => name !== 'startHolidayRefreshScheduler'),
    );
  }
});

test('漏注入任一任务即启动失败（不允许静默跳过）', async () => {
  for (const name of BACKGROUND_TASK_NAMES) {
    const { tasks } = spyTasks();
    delete tasks[name];
    await assert.rejects(
      (startFastifyServer as StartFastifyServerSeam)({
        app: fakeApp([]),
        port: 0,
        host: '127.0.0.1',
        tasks,
      }),
      /is not a function/,
      name,
    );
  }
});

test('SIGTERM/SIGINT：stopAll → app.close → db.close → exit(0)，两条信号同函数', async (t) => {
  const events: string[] = [];
  const signals: Array<[string, () => void]> = [];
  const exits: number[] = [];
  t.mock.method(console, 'log', () => {});
  t.mock.method(process, 'on', (event: string, handler: () => void) =>
    signals.push([event, handler]),
  );
  t.mock.method(process, 'exit', (code: number) => exits.push(code));

  const db = { close: () => events.push('db.close') };
  const tasks = { stopAll: () => events.push('tasks.stopAll') };
  const app = { close: async () => events.push('app.close') };
  (setupFastifyShutdown as SetupShutdownSeam)({
    app,
    proxySocketServer: null,
    proxySocket: '',
    db,
    tasks,
  });

  assert.deepEqual(
    signals.map(([event]) => event),
    ['SIGINT', 'SIGTERM'],
  );
  assert.equal(signals[0][1], signals[1][1], 'SIGINT/SIGTERM 必须复用同一处理函数');
  const handleShutdown = signals[0][1];
  handleShutdown();
  handleShutdown();
  for (let index = 0; index < 10; index += 1) await flush();
  assert.deepEqual(events, ['tasks.stopAll', 'app.close', 'db.close']);
  assert.deepEqual(exits, [0]);
});

test('装配链路：默认入口注入 b6a tasks；无旧 HTTP 回退', () => {
  assert.match(fastifyEntrySource, /createBackgroundTasks/);
  assert.match(fastifyEntrySource, /from '\.\.\/modules\/b6a\/tasks\.js'/);
  for (const name of BACKGROUND_TASK_NAMES) {
    assert.match(lifecycleSource, new RegExp(`tasks\\.${name}\\(\\)`), `lifecycle 未启动 ${name}`);
  }
  assert.match(lifecycleSource, /tasks\??\.stopAll/);
  assert.doesNotMatch(serverSource, /SUB_DECK_LEGACY_HTTP|legacy-entry|isLegacyEnabled/);
  assert.match(serverSource, /import\('\.\/src\/entry\/fastify-entry\.js'\)/);
  assert.doesNotMatch(tasksSource, /src\/db\.js|infra\/background-tasks/, 'b6a tasks 不得引用旧层');
  assert.doesNotMatch(tasksSource, /^import .*modules\/(?:monitor|resource-sync|versions)/m);
});
