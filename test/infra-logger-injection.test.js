// AC-09：infra 运行期错误只走注入式 logger；启动/退出横幅仍由 banners.js 输出。
// 只使用临时 DATA_DIR 与 mock，不监听真实端口、不影响宿主权限、不重启进程。
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-infra-logger-'));
process.env.DATA_DIR = dataDir;
process.env.SUBSTORE_EMBEDDED = 'false';
process.env.TRUST_PROXY = '';

const { createLogger } = await import('../src/infra/logger.js');
const { startApplication } = await import('../src/infra/lifecycle.js');
const { setupGracefulShutdown } = await import('../src/infra/shutdown.js');
const { startProxySocket } = await import('../src/infra/proxy-socket.js');
const { BACKGROUND_TASK_NAMES } = await import('../src/infra/background-tasks.js');

test.after(() => {
  process.env.TRUST_PROXY = '';
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function sinkLogger() {
  const lines = [];
  return { lines, logger: createLogger({ sink: (line) => lines.push(line) }) };
}

function parseLogs(lines) {
  return lines.map((line) => JSON.parse(line));
}

function captureConsole(t) {
  const logs = [];
  const warns = [];
  const errors = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  t.mock.method(console, 'warn', (...args) => warns.push(args.join(' ')));
  t.mock.method(console, 'error', (...args) => errors.push(args.join(' ')));
  return { logs, warns, errors };
}

function mockExit(t) {
  const exitCalls = [];
  t.mock.method(process, 'exit', (code) => exitCalls.push(code));
  return exitCalls;
}

function startupStubs() {
  return {
    ensureAdminPassword: async () => {},
    ensureMcpProfiles: () => {},
    readAiConfig: () => ({ apiKey: '', model: '' }),
    isSubStoreConfigured: () => false,
    setSubStoreApiUrl: () => {},
  };
}

function backgroundTaskStubs() {
  const tasks = {};
  for (const name of BACKGROUND_TASK_NAMES) {
    tasks[name] = () => (name === 'readHolidayRemoteConfig' ? { enabled: false } : undefined);
  }
  return tasks;
}

function fakeLifecycleServer() {
  return {
    listen(port, host, callback) {
      callback();
    },
    on() {
      return this;
    },
    close() {},
  };
}

function assertNoSecrets(lines) {
  const text = lines.join('\n');
  for (const secret of ['s36b-token', 's36b-cookie', 's36b-pass', 'evil.example']) {
    assert.ok(!text.includes(secret), `日志不得包含敏感值：${secret}`);
  }
}

test('TRUST_PROXY 主机名解析失败：warn 走 logger，console.warn 不再承接', async (t) => {
  const mocks = captureConsole(t);
  const { lines, logger } = sinkLogger();
  const originalLookup = dns.promises.lookup;
  process.env.TRUST_PROXY = 's36b-unresolved.invalid';
  dns.promises.lookup = async () => {
    throw new Error('s36b lookup failed');
  };
  try {
    const state = await startApplication({
      server: fakeLifecycleServer(),
      handleRequest: () => {},
      proxySocket: '',
      port: 0,
      host: '127.0.0.1',
      backgroundTasks: backgroundTaskStubs(),
      startup: startupStubs(),
      logger,
    });
    assert.ok(state.server);
  } finally {
    dns.promises.lookup = originalLookup;
    process.env.TRUST_PROXY = '';
  }
  const records = parseLogs(lines);
  const warn = records.find((record) => record.level === 'warn');
  assert.ok(warn, '有 warn 记录');
  assert.equal(warn.module, 'lifecycle');
  assert.match(warn.message, /TRUST_PROXY 主机名解析失败/);
  assert.match(warn.message, /s36b-unresolved\.invalid/);
  assert.deepEqual(mocks.warns, [], '运行期错误不再走 console.warn');
  assert.deepEqual(mocks.errors, []);
  assert.ok(
    mocks.logs.some((line) => line.includes('Sub-Deck v')),
    '启动横幅仍由 console 输出',
  );
  assertNoSecrets(lines);
});

test('代理 socket 初始化失败：error 走 logger、exit(1)，不打印整条 err', (t) => {
  const mocks = captureConsole(t);
  const exitCalls = mockExit(t);
  const { lines, logger } = sinkLogger();
  const filePath = path.join(dataDir, 's36b-parent-file');
  fs.writeFileSync(filePath, '');
  t.mock.method(fs, 'mkdirSync', () => {
    throw new Error(
      'init https://evil.example/x?token=s36b-token cookie=s36b-cookie password=s36b-pass',
    );
  });
  const result = startProxySocket(path.join(filePath, 'proxy.sock'), () => {}, logger);
  assert.equal(result, null);
  assert.deepEqual(exitCalls, [1]);
  const records = parseLogs(lines);
  assert.equal(records.length, 1);
  assert.equal(records[0].level, 'error');
  assert.equal(records[0].module, 'proxy-socket');
  assert.equal(records[0].message, '代理 socket 初始化失败');
  assert.match(records[0].context.error, /\[url\]/, 'URL 已被替换');
  assertNoSecrets(lines);
  assert.deepEqual(mocks.errors, [], '不再走 console.error');
});

test('代理 socket 监听失败：error 走 logger、exit(1)', async (t) => {
  const mocks = captureConsole(t);
  const exitCalls = mockExit(t);
  const { lines, logger } = sinkLogger();
  const handlers = {};
  const fakeServer = {
    on(event, handler) {
      handlers[event] = handler;
      return fakeServer;
    },
    listen() {
      queueMicrotask(() => handlers.error(new Error('listen s36b failed')));
    },
    close() {},
  };
  t.mock.method(http, 'createServer', () => fakeServer);
  const socketPath = path.join(dataDir, 's36b-listen.sock');
  const server = startProxySocket(socketPath, () => {}, logger);
  assert.equal(server, fakeServer);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(exitCalls, [1]);
  const records = parseLogs(lines);
  assert.equal(records.length, 1);
  assert.equal(records[0].level, 'error');
  assert.equal(records[0].module, 'proxy-socket');
  assert.equal(records[0].message, '代理 socket 监听失败');
  assert.equal(records[0].context.error, 'listen s36b failed');
  assert.deepEqual(mocks.errors, []);
});

test('代理 socket 权限设置失败：warn 走 logger，成功提示仍由 console 输出', async (t) => {
  const mocks = captureConsole(t);
  const exitCalls = mockExit(t);
  const { lines, logger } = sinkLogger();
  t.mock.method(fs, 'chmodSync', () => {
    throw new Error('chmod s36b failed');
  });
  const socketPath = path.join(dataDir, 's36b-perm.sock');
  const server = startProxySocket(socketPath, () => {}, logger);
  try {
    assert.ok(server);
    for (let i = 0; i < 100 && lines.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const records = parseLogs(lines);
    assert.equal(records.length, 1);
    assert.equal(records[0].level, 'warn');
    assert.equal(records[0].module, 'proxy-socket');
    assert.equal(records[0].message, '无法设置代理 socket 权限');
    assert.equal(records[0].context.error, 'chmod s36b failed');
    assert.ok(
      mocks.logs.some((line) => line.includes(`代理 socket: ${socketPath}`)),
      '代理 socket 成功提示仍由 console 输出',
    );
    assert.deepEqual(exitCalls, []);
    assert.deepEqual(mocks.errors, []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('关闭前写访问日志失败：error 走 logger，关闭横幅仍由 console 输出', async (t) => {
  const mocks = captureConsole(t);
  const exitCalls = mockExit(t);
  const { lines, logger } = sinkLogger();
  const handler = setupGracefulShutdown({
    server: { close: () => {} },
    proxySocketServer: null,
    proxySocket: '',
    shutdown: {
      db: { close: () => {} },
      flushAccessLogs: () => {
        throw new Error('flush https://evil.example/x?token=s36b-token failed');
      },
      stopMonitorScheduler: () => {},
      flushVmMetrics: () => {},
    },
    logger,
  });
  handler();
  await new Promise((resolve) => setImmediate(resolve));
  const records = parseLogs(lines);
  assert.equal(records.length, 1);
  assert.equal(records[0].level, 'error');
  assert.equal(records[0].module, 'shutdown');
  assert.equal(records[0].message, '关闭前写入访问日志失败');
  assert.ok(
    mocks.logs.some((line) => line.includes('[server] 正在关闭…')),
    '关闭横幅保留',
  );
  assert.deepEqual(exitCalls, [0]);
  assert.deepEqual(mocks.errors, []);
  assertNoSecrets(lines);
});
