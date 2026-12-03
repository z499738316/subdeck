import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// 经 lifecycle 启动的用例会读 DATA_DIR / 订阅引擎配置：先指向临时目录、关闭内嵌引擎，再动态导入。
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-bg-tasks-'));
process.env.DATA_DIR = dataDir;
process.env.SUBSTORE_EMBEDDED = 'false';
process.env.TRUST_PROXY = '';
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const root = path.join(import.meta.dirname, '..');
const { BACKGROUND_TASK_NAMES, assertBackgroundTasks, startBackgroundTasks } =
  await import('../src/infra/background-tasks.js');

// 基线顺序（S3-6c 前 background-tasks.js 内的调用顺序）；假日调度只在远端开关打开时调用。
const BASELINE_ORDER = [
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
  return { tasks, calls };
}

function scheduled(calls) {
  return calls.filter((name) => name !== 'readHolidayRemoteConfig');
}

test('注入全部任务后按基线顺序各调用一次（假日开关打开）', () => {
  const { tasks, calls } = spyTasks({ holidayEnabled: true });
  startBackgroundTasks(tasks);
  assert.deepEqual(scheduled(calls), BASELINE_ORDER);
  assert.equal(calls.filter((name) => name === 'readHolidayRemoteConfig').length, 1);
  // 开关读取发生在 MCP 巡检与到期兜底之后、假日调度之前，与基线一致。
  assert.equal(
    calls.indexOf('readHolidayRemoteConfig'),
    calls.indexOf('startMcpBackgroundRefresh') + 2,
  );
});

test('假日开关关闭时不调用假日调度，其余顺序不变', () => {
  const { tasks, calls } = spyTasks({ holidayEnabled: false });
  startBackgroundTasks(tasks);
  const expected = BASELINE_ORDER.filter((name) => name !== 'startHolidayRefreshScheduler');
  assert.deepEqual(scheduled(calls), expected);
});

test('漏注入任一任务即抛错并列出缺失项，且不调用任何任务', () => {
  for (const name of BACKGROUND_TASK_NAMES) {
    const { tasks, calls } = spyTasks();
    delete tasks[name];
    assert.throws(() => startBackgroundTasks(tasks), new RegExp(`后台任务未注入：${name}$`));
    assert.deepEqual(calls, []);
  }
  assert.throws(() => assertBackgroundTasks(undefined), /后台任务未注入：startResourceSync, /);
  const { tasks } = spyTasks();
  assert.throws(
    () => assertBackgroundTasks({ ...tasks, startLogRetention: 'x' }),
    /startLogRetention/,
  );
});

function fakeServer() {
  const server = { listened: false };
  server.listen = (port, host, callback) => {
    server.listened = true;
    callback();
  };
  server.on = () => server;
  return server;
}

// startApplication 的启动依赖（S6-5 起由组装根注入）；这里只给满足类型校验的 stub。
function startupStubs() {
  return {
    ensureAdminPassword: async () => {},
    ensureMcpProfiles: () => {},
    readAiConfig: () => ({ apiKey: '', model: '' }),
    isSubStoreConfigured: () => false,
    setSubStoreApiUrl: () => {},
  };
}

test('经 startApplication 注入：任务透传到 startBackgroundTasks 并按基线顺序调用', async () => {
  const { startApplication } = await import('../src/infra/lifecycle.js');
  const { tasks, calls } = spyTasks({ holidayEnabled: true });
  const server = fakeServer();
  const state = await startApplication({
    server,
    handleRequest: () => {},
    proxySocket: '',
    port: 0,
    host: '127.0.0.1',
    backgroundTasks: tasks,
    startup: startupStubs(),
  });
  assert.equal(server.listened, true);
  assert.equal(state.server, server);
  assert.deepEqual(scheduled(calls), BASELINE_ORDER);
});

test('经 startApplication 漏注入时在启动编排前即失败，不监听端口', async () => {
  const { startApplication } = await import('../src/infra/lifecycle.js');
  const { tasks } = spyTasks();
  delete tasks.startMonitorScheduler;
  const server = fakeServer();
  await assert.rejects(
    startApplication({
      server,
      handleRequest: () => {},
      port: 0,
      host: '127.0.0.1',
      backgroundTasks: tasks,
      startup: startupStubs(),
    }),
    /后台任务未注入：startMonitorScheduler/,
  );
  assert.equal(server.listened, false);
});

test('装配链路：业务任务只在 server.js import；infra 不 import 业务模块', () => {
  const tasksSource = fs.readFileSync(path.join(root, 'src/infra/background-tasks.js'), 'utf8');
  const lifecycleSource = fs.readFileSync(path.join(root, 'src/infra/lifecycle.js'), 'utf8');
  const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.doesNotMatch(tasksSource, /^import /m);
  for (const name of BACKGROUND_TASK_NAMES) {
    assert.match(
      serverSource,
      new RegExp(`^import \\{[^}]*\\b${name}\\b[^}]*\\} from '\\./src/`, 'm'),
    );
    assert.match(serverSource, new RegExp(`^ {6}${name},$`, 'm'), `server.js 未注入 ${name}`);
    assert.doesNotMatch(
      lifecycleSource,
      new RegExp(`\\b${name}\\b`),
      `lifecycle 不应直接引用 ${name}`,
    );
  }
  assert.match(lifecycleSource, /startBackgroundTasks\(backgroundTasks\)/);
});
