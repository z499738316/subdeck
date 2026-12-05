import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * B6a 后台任务/生命周期接线（替代旧 src/infra/background-tasks.js 断言）。
 * 任务清单以 src/modules/b6a/tasks.js 的 14 个 start 名为唯一来源：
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
const { BACKGROUND_TASK_NAMES, createBackgroundTasks } =
  await import('../src/modules/b6a/tasks.js');
const { startFastifyServer, setupFastifyShutdown } =
  await import('../src/modules/b6a/lifecycle.js');
const tasksSource = fs.readFileSync(path.join(root, 'src/modules/b6a/tasks.js'), 'utf8');
const lifecycleSource = fs.readFileSync(path.join(root, 'src/modules/b6a/lifecycle.js'), 'utf8');
const fastifyEntrySource = fs.readFileSync(path.join(root, 'src/entry/fastify-entry.js'), 'utf8');
const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

const EXPECTED_ORDER = [
  'startResourceSync',
  'startVersionRetention',
  'startAggregateVersionRetention',
  'startSubscriptionChecks',
  'startBookSourceChecks',
  'startTvboxChecks',
  'startHostRetention',
  'startMonitorScheduler',
  'startMonitorRetention',
  'startMcpBackgroundRefresh',
  'startAggregateExpirySweeper',
  'readHolidayRemoteConfig',
  'startHolidayRefreshScheduler',
  'startLogRetention',
];

function spyTasks({ holidayEnabled = true } = {}) {
  const calls = [];
  const tasks = {};
  for (const name of BACKGROUND_TASK_NAMES) {
    tasks[name] = () => {
      calls.push(name);
      return name === 'readHolidayRemoteConfig' ? { enabled: holidayEnabled } : undefined;
    };
  }
  tasks.stopAll = () => calls.push('stopAll');
  return { tasks, calls };
}

function fakeApp(events) {
  return {
    services: {
      authService: { ensureAdminPassword: async () => events.push('ensureAdminPassword') },
      settingsService: { readAiConfig: () => ({ apiKey: '', model: '' }) },
    },
    listen: async ({ port, host }) => events.push(`listen:${port}:${host}`),
    close: async () => events.push('app.close'),
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('任务清单：14 个 start 名固定且顺序固定', () => {
  assert.equal(BACKGROUND_TASK_NAMES.length, 14);
  assert.deepEqual([...BACKGROUND_TASK_NAMES], EXPECTED_ORDER);
  assert.equal(new Set(BACKGROUND_TASK_NAMES).size, 14);
});

test('createBackgroundTasks 返回全部 start/stop 与 stopAll，stop 幂等且不抛错', () => {
  const tasks = createBackgroundTasks({ db: {}, services: {}, env: {} });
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
    const events = [];
    const { tasks, calls } = spyTasks({ holidayEnabled: true });
    await startFastifyServer({ app: fakeApp(events), port: 0, host: '127.0.0.1', tasks });
    assert.deepEqual(calls, EXPECTED_ORDER);
    assert.deepEqual(events, ['ensureAdminPassword', 'listen:0:127.0.0.1']);
  }
  {
    const { tasks, calls } = spyTasks({ holidayEnabled: false });
    await startFastifyServer({ app: fakeApp([]), port: 0, host: '127.0.0.1', tasks });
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
      startFastifyServer({ app: fakeApp([]), port: 0, host: '127.0.0.1', tasks }),
      /is not a function/,
      name,
    );
  }
});

test('SIGTERM/SIGINT：stopAll → app.close → db.close → exit(0)，两条信号同函数', async (t) => {
  const events = [];
  const signals = [];
  const exits = [];
  t.mock.method(console, 'log', () => {});
  t.mock.method(process, 'on', (event, handler) => signals.push([event, handler]));
  t.mock.method(process, 'exit', (code) => exits.push(code));

  const db = { close: () => events.push('db.close') };
  const tasks = { stopAll: () => events.push('tasks.stopAll') };
  const app = { close: async () => events.push('app.close') };
  setupFastifyShutdown({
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

test('装配链路：默认入口注入 b6a tasks；旧 HTTP 仅 SUB_DECK_LEGACY_HTTP=1 动态加载', () => {
  assert.match(fastifyEntrySource, /createBackgroundTasks/);
  assert.match(fastifyEntrySource, /from '\.\.\/modules\/b6a\/tasks\.js'/);
  for (const name of BACKGROUND_TASK_NAMES) {
    assert.match(lifecycleSource, new RegExp(`tasks\\.${name}\\(\\)`), `lifecycle 未启动 ${name}`);
  }
  assert.match(lifecycleSource, /tasks\.stopAll\(\)/);
  assert.match(serverSource, /SUB_DECK_LEGACY_HTTP === '1'/);
  assert.doesNotMatch(serverSource, /^import .*legacy-entry/m, '旧入口必须动态 import');
  assert.doesNotMatch(tasksSource, /src\/db\.js|infra\/background-tasks/, 'b6a tasks 不得引用旧层');
  assert.doesNotMatch(tasksSource, /^import .*modules\/(?:monitor|resource-sync|versions)/m);
});
