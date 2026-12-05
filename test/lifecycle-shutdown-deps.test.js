import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * S6-5 lifecycle/shutdown 依赖注入回归（AC-04/05/06 与 prep T01–T13）。
 * 业务能力全部以 stub 注入：不 import legacy 根、不真实监听端口、不发真实信号、不真实退出。
 * 必须在动态 import 前设置临时 DATA_DIR：src/infra/paths.js 在 import 期创建目录。
 *
 * B6a 说明：本文件覆盖旧 HTTP（SUB_DECK_LEGACY_HTTP=1）仍在使用的 infra lifecycle，
 * 保留到 B7；默认 Fastify 入口的 14 项后台任务顺序/漏注入/关闭 stopAll 断言见
 * test/background-tasks.test.js。
 */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-lifecycle-shutdown-'));
process.env.DATA_DIR = dataDir;
process.env.SUBSTORE_EMBEDDED = 'false';
process.env.TRUST_PROXY = '';
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const root = path.join(import.meta.dirname, '..');
const keyFile = path.join(dataDir, 'secret.key');
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const lifecycleModule = await import('../src/infra/lifecycle.js');
const shutdownModule = await import('../src/infra/shutdown.js');
const { BACKGROUND_TASK_NAMES } = await import('../src/infra/background-tasks.js');
const { createLogger } = await import('../src/infra/logger.js');
const { startApplication } = lifecycleModule;
const { setupGracefulShutdown } = shutdownModule;
const lifecycleSource = fs.readFileSync(path.join(root, 'src/infra/lifecycle.js'), 'utf8');
const shutdownSource = fs.readFileSync(path.join(root, 'src/infra/shutdown.js'), 'utf8');

function sinkLogger() {
  const lines = [];
  return { lines, logger: createLogger({ sink: (line) => lines.push(line) }) };
}

function parseLogs(lines) {
  return lines.map((line) => JSON.parse(line));
}

const STARTUP_NAMES = [
  'ensureAdminPassword',
  'ensureMcpProfiles',
  'readAiConfig',
  'isSubStoreConfigured',
  'setSubStoreApiUrl',
];
const SHUTDOWN_NAMES = ['db', 'flushAccessLogs', 'stopMonitorScheduler', 'flushVmMetrics'];
const flushAsync = () => new Promise((resolve) => setImmediate(resolve));
const boom = (message) => () => {
  throw new Error(message);
};

// 统一 mock console、进程退出与信号；退出 mock 按需抛 sentinel 模拟真实终止。
function mockAll(t, { throwExit = false } = {}) {
  const logs = [];
  const errors = [];
  const exitCalls = [];
  const signalCalls = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  t.mock.method(console, 'error', (...args) => errors.push(args.join(' ')));
  t.mock.method(process, 'on', (event, handler) => signalCalls.push([event, handler]));
  t.mock.method(process, 'exit', (code) => {
    exitCalls.push(code);
    if (throwExit) throw new Error(`EXIT:${code}`);
  });
  return { logs, errors, exitCalls, signalCalls };
}

function fakeServer(events) {
  const server = {
    listened: false,
    errorHandler: null,
    listen(port, host, callback) {
      server.listened = true;
      events.push('listen');
      callback();
    },
    on(event, handler) {
      server.errorHandler = handler;
      return server;
    },
    close: () => events.push('server.close'),
    emitError(err) {
      server.errorHandler(err);
    },
  };
  return server;
}

function taskStubs(events) {
  const tasks = {};
  for (const name of BACKGROUND_TASK_NAMES) {
    tasks[name] = () => {
      events.push(`task:${name}`);
      return name === 'readHolidayRemoteConfig' ? { enabled: false } : undefined;
    };
  }
  return tasks;
}

function startupStubs(events, overrides = {}) {
  return {
    ensureAdminPassword: async () => {
      events.push('ensureAdminPassword:start');
      await flushAsync();
      events.push('ensureAdminPassword:end');
    },
    ensureMcpProfiles: () => events.push('ensureMcpProfiles'),
    readAiConfig: () => {
      events.push('readAiConfig');
      return { apiKey: '', model: '' };
    },
    isSubStoreConfigured: () => {
      events.push('isSubStoreConfigured');
      return false;
    },
    setSubStoreApiUrl: () => events.push('setSubStoreApiUrl'),
    ...overrides,
  };
}

function shutdownStubs(events, overrides = {}) {
  return {
    db: { close: () => events.push('db.close') },
    flushAccessLogs: () => events.push('flushAccessLogs'),
    stopMonitorScheduler: () => events.push('stopMonitorScheduler'),
    flushVmMetrics: () => events.push('flushVmMetrics'),
    ...overrides,
  };
}

function startParams(events, overrides = {}) {
  const server = overrides.server || fakeServer(events);
  return {
    server,
    handleRequest: () => {},
    proxySocket: '',
    port: 0,
    host: '127.0.0.1',
    backgroundTasks: taskStubs(events),
    startup: startupStubs(events),
    ...overrides,
  };
}

function assertNoStartupSideEffects(server, events, mocks) {
  assert.deepEqual(
    [server.listened, events, mocks.logs, mocks.errors, mocks.exitCalls, mocks.signalCalls],
    [false, [], [], [], [], []],
  );
  assert.equal(fs.existsSync(keyFile) || fs.existsSync(path.join(dataDir, 'subdeck.db')), false);
}

// 必须是文件内第一个调用 getSecretKey 的用例：crypto.js 模块级缓存，成功启动后会复用缓存密钥。
test('T01 密钥长度异常：logger 记录摘要、exit 1 且不监听端口', async (t) => {
  const mocks = mockAll(t, { throwExit: true });
  const { lines, logger } = sinkLogger();
  const events = [];
  fs.writeFileSync(keyFile, Buffer.alloc(31, 7));
  try {
    const params = startParams(events, { logger });
    await assert.rejects(startApplication(params), /EXIT:1/);
    assert.equal(
      events.join(','),
      'ensureAdminPassword:start,ensureAdminPassword:end,ensureMcpProfiles',
    );
    assert.equal(params.server.listened, false);
    assert.deepEqual(mocks.exitCalls, [1]);
    assert.deepEqual(mocks.logs, []);
    assert.deepEqual(mocks.errors, [], '运行期错误不再走 console.error');
    const records = parseLogs(lines);
    assert.equal(records.length, 1);
    assert.equal(records[0].level, 'error');
    assert.equal(records[0].module, 'lifecycle');
    assert.equal(records[0].message, '本地密钥校验失败');
    assert.match(records[0].context.error, /长度异常/);
    assert.ok(!lines.join('\n').includes('http'), '日志不得输出 URL');
    assert.deepEqual(mocks.signalCalls, []);
  } finally {
    fs.rmSync(keyFile, { force: true });
  }
});

test('T02–T04 启动依赖缺失/类型不符与校验顺序：精确文案且零副作用', async (t) => {
  const mocks = mockAll(t, { throwExit: true });
  const expectedAll = `启动依赖未注入：${STARTUP_NAMES.join(', ')}`;
  const multi = startupStubs([]);
  delete multi.readAiConfig;
  multi.isSubStoreConfigured = 'x';
  const cases = [
    [undefined, expectedAll],
    [null, expectedAll],
    ...STARTUP_NAMES.map((name) => {
      const startup = startupStubs([]);
      delete startup[name];
      return [startup, `启动依赖未注入：${name}`];
    }),
    [multi, '启动依赖未注入：readAiConfig, isSubStoreConfigured'],
  ];
  for (const [startup, expected] of cases) {
    const events = [];
    const params = startParams(events, { startup });
    await assert.rejects(startApplication(params), (err) => err.message === expected);
    assertNoStartupSideEffects(params.server, events, mocks);
  }
  const events = [];
  const tasks = taskStubs(events);
  delete tasks.startMonitorScheduler;
  const params = startParams(events, { backgroundTasks: tasks, startup: undefined });
  await assert.rejects(
    startApplication(params),
    (err) => err.message === '后台任务未注入：startMonitorScheduler',
  );
  assertNoStartupSideEffects(params.server, events, mocks);
});

test('T05 关闭依赖缺失：同步抛错且不注册信号、不调用依赖', (t) => {
  const mocks = mockAll(t);
  const expectedAll = `关闭依赖未注入：${SHUTDOWN_NAMES.join(', ')}`;
  const valid = {
    db: { close: () => {} },
    flushAccessLogs: () => {},
    stopMonitorScheduler: () => {},
    flushVmMetrics: () => {},
  };
  const cases = [
    [undefined, expectedAll],
    [null, expectedAll],
    ...SHUTDOWN_NAMES.map((name) => {
      const deps = { ...valid };
      delete deps[name];
      return [deps, `关闭依赖未注入：${name}`];
    }),
    [{ ...valid, db: {} }, '关闭依赖未注入：db'],
    [{ ...valid, flushAccessLogs: 'x' }, '关闭依赖未注入：flushAccessLogs'],
  ];
  for (const [shutdown, expected] of cases) {
    const events = [];
    const request = {
      server: fakeServer(events),
      proxySocketServer: null,
      proxySocket: '',
      shutdown,
    };
    assert.throws(
      () => setupGracefulShutdown(request),
      (err) => err.message === expected,
    );
    assert.deepEqual(events, []);
  }
  assert.deepEqual(
    [mocks.signalCalls, mocks.exitCalls, mocks.logs, mocks.errors],
    [[], [], [], []],
  );
});

test('T06/T07 关闭注册与正常路径：顺序/unlink/单次 exit(0)/兜底清理', async (t) => {
  const mocks = mockAll(t);
  const events = [];
  const socketFile = path.join(dataDir, 'proxy.sock');
  fs.writeFileSync(socketFile, '');
  const handler = setupGracefulShutdown({
    server: fakeServer(events),
    proxySocketServer: { close: () => events.push('proxySocketServer.close') },
    proxySocket: socketFile,
    shutdown: shutdownStubs(events),
  });
  assert.equal(typeof handler, 'function');
  assert.deepEqual(mocks.signalCalls.map(([event]) => event).sort(), ['SIGINT', 'SIGTERM']);
  assert.ok(mocks.signalCalls.every(([, registered]) => registered === handler));
  const startedAt = Date.now();
  handler();
  assert.equal(
    events.join(','),
    'stopMonitorScheduler,flushVmMetrics,server.close,proxySocketServer.close',
  );
  assert.equal(fs.existsSync(socketFile), false);
  await flushAsync();
  assert.equal(
    events.join(','),
    'stopMonitorScheduler,flushVmMetrics,server.close,proxySocketServer.close,flushAccessLogs,db.close',
  );
  assert.deepEqual(mocks.exitCalls, [0]);
  assert.ok(Date.now() - startedAt < 1000);
  assert.ok(mocks.logs.some((line) => line.includes('[server] 正在关闭…')));
  assert.deepEqual(mocks.errors, []);
});

test('T08/T09 关闭异常容忍矩阵：flush 失败走 logger，其余异常静默且 exit(0)', async (t) => {
  const mocks = mockAll(t);
  const run = async (shutdownOverrides = {}, requestOverrides = {}) => {
    mocks.exitCalls.length = 0;
    mocks.errors.length = 0;
    const events = [];
    const { lines, logger } = sinkLogger();
    const handler = setupGracefulShutdown({
      server: fakeServer(events),
      proxySocketServer: { close: () => events.push('proxySocketServer.close') },
      proxySocket: '',
      shutdown: shutdownStubs(events, shutdownOverrides),
      logger,
      ...requestOverrides,
    });
    handler();
    await flushAsync();
    assert.deepEqual(mocks.exitCalls, [0]);
    return lines;
  };
  const flushLines = await run({ flushAccessLogs: boom('flush failed') });
  const records = parseLogs(flushLines);
  assert.equal(records.length, 1);
  assert.equal(records[0].level, 'error');
  assert.equal(records[0].module, 'shutdown');
  assert.equal(records[0].message, '关闭前写入访问日志失败');
  assert.equal(records[0].context.error, 'flush failed');
  assert.deepEqual(mocks.errors, [], 'flush 失败不再走 console.error');
  assert.deepEqual(await run({ db: { close: boom('db failed') } }), []);
  assert.deepEqual(await run({}, { proxySocketServer: { close: boom('proxy failed') } }), []);
  assert.deepEqual(await run({}, { server: { close: boom('server failed') } }), []);
  assert.deepEqual(await run({}, { proxySocketServer: undefined }), []);
  assert.deepEqual(await run({}, { proxySocket: path.join(dataDir, 'missing.sock') }), []);
});

test('T10 启动成功：顺序/await/横幅/返回值/密钥生成', async (t) => {
  const mocks = mockAll(t);
  const events = [];
  let adminLogType = null;
  const startup = startupStubs(events, {
    ensureAdminPassword: async (log) => {
      adminLogType = typeof log;
      events.push('ensureAdminPassword:start');
      await flushAsync();
      events.push('ensureAdminPassword:end');
    },
  });
  const params = startParams(events, { startup });
  const state = await startApplication(params);
  const scheduled = BACKGROUND_TASK_NAMES.filter((n) => n !== 'startHolidayRefreshScheduler');
  assert.equal(
    events.slice(0, 5).join(','),
    'ensureAdminPassword:start,ensureAdminPassword:end,ensureMcpProfiles,listen,readAiConfig',
  );
  assert.deepEqual(
    events.slice(5, -1),
    scheduled.map((name) => `task:${name}`),
  );
  assert.equal(events.at(-1), 'isSubStoreConfigured');
  assert.equal(adminLogType, 'function');
  assert.equal(events.filter((event) => event === 'ensureMcpProfiles').length, 1);
  assert.equal(events.includes('setSubStoreApiUrl'), false);
  assert.deepEqual(Object.keys(state).sort(), ['proxySocket', 'proxySocketServer', 'server']);
  assert.equal(state.server, params.server);
  assert.equal(state.proxySocketServer, null);
  assert.equal(state.proxySocket, '');
  assert.ok(mocks.logs.some((line) => line.includes(`Sub-Deck v${PKG_VERSION} 已启动`)));
  assert.ok(mocks.logs.some((line) => line.includes('访问地址: http://localhost:0')));
  assert.ok(mocks.logs.some((line) => line.includes(`数据目录: ${dataDir}`)));
  assert.ok(mocks.logs.some((line) => line.includes('AI 助手: 未配置')));
  assert.ok(
    mocks.logs.some((line) =>
      line.includes('订阅引擎: 未启动（缺少 sub-store.bundle.cjs，可设置 SUBSTORE_BUNDLE_PATH）'),
    ),
  );
  const stat = fs.statSync(keyFile);
  assert.equal(stat.size, 32);
  assert.equal(stat.mode & 0o777, 0o600);
  assert.deepEqual(mocks.errors, []);
  assert.deepEqual(mocks.exitCalls, []);
  assert.ok(
    mocks.logs.every((line) => !line.includes('[startup-trace]')),
    '未设置 SUB_DECK_STARTUP_TRACE 时不得输出分段信息',
  );
});

test('T11 启动错误：EADDRINUSE 与通用错误走 logger 且 exit(1)', async (t) => {
  const mocks = mockAll(t, { throwExit: true });
  const runError = async (error) => {
    const { lines, logger } = sinkLogger();
    const params = startParams([], { logger });
    await startApplication(params);
    assert.throws(() => params.server.emitError(error), /EXIT:1/);
    assert.deepEqual(mocks.exitCalls, [1]);
    mocks.exitCalls.length = 0;
    return parseLogs(lines);
  };
  const inUse = await runError({ code: 'EADDRINUSE' });
  assert.equal(inUse.length, 1);
  assert.equal(inUse[0].level, 'error');
  assert.equal(inUse[0].module, 'lifecycle');
  assert.match(inUse[0].message, /端口 0 已被占用，请设置 PORT 环境变量或停止占用进程/);
  const failed = await runError(new Error('listen boom'));
  assert.equal(failed.length, 1);
  assert.equal(failed[0].level, 'error');
  assert.equal(failed[0].module, 'lifecycle');
  assert.equal(failed[0].message, '启动失败');
  assert.equal(failed[0].context.error, 'listen boom');
  assert.deepEqual(mocks.errors, [], '启动错误不再走 console.error');
});

test('T14 SUB_DECK_STARTUP_TRACE=1：只新增固定阶段名+毫秒，编排结果不变', async (t) => {
  const mocks = mockAll(t);
  const events = [];
  process.env.SUB_DECK_STARTUP_TRACE = '1';
  try {
    const state = await startApplication(startParams(events));
    assert.deepEqual(Object.keys(state).sort(), ['proxySocket', 'proxySocketServer', 'server']);
    assert.equal(events.includes('ensureMcpProfiles'), true);
    const traceLines = mocks.logs.filter((line) => line.startsWith('[startup-trace] '));
    const phases = traceLines.map((line) => line.match(/^\[startup-trace\] ([A-Za-z]+) /)?.[1]);
    assert.deepEqual([...new Set(phases)].sort(), [
      'ensureAdminPassword',
      'ensureMcpProfiles',
      'getSecretKey',
      'listen',
      'setupTrustProxyHosts',
      'startEmbeddedEngine',
      'startProxySocket',
      'total',
    ]);
    for (const line of traceLines) {
      assert.match(line, /^\[startup-trace\] [A-Za-z]+ \d+(?:\.\d+)?ms$/);
      assert.ok(!line.includes(dataDir), 'trace 不得输出数据目录');
      assert.ok(!line.includes('secret'), 'trace 不得输出密钥信息');
    }
    assert.equal(mocks.errors.length, 0);
    assert.deepEqual(mocks.exitCalls, []);
  } finally {
    delete process.env.SUB_DECK_STARTUP_TRACE;
  }
});

test('T12/T13 导出面不变、无默认值/回退 import 与源码静态取证', () => {
  assert.deepEqual(Object.keys(lifecycleModule), ['startApplication']);
  assert.equal(typeof startApplication, 'function');
  assert.equal(startApplication.length, 1);
  assert.equal(startApplication.constructor.name, 'AsyncFunction');
  assert.deepEqual(Object.keys(shutdownModule), ['setupGracefulShutdown']);
  assert.equal(typeof setupGracefulShutdown, 'function');
  assert.equal(setupGracefulShutdown.length, 1);
  for (const source of [lifecycleSource, shutdownSource]) {
    assert.doesNotMatch(source, /await\s+import\s*\(/);
    assert.doesNotMatch(source, /\bcreateRequire\b|(?<![\w.])require\s*\(/);
    assert.doesNotMatch(source, /\b(startup|shutdown)\s*=\s*\{/);
  }
  assert.doesNotMatch(lifecycleSource, /from '\.\.\/(auth|mcp-server|settings|substore)\.js'/);
  assert.doesNotMatch(shutdownSource, /from '\.\.\/(db|logs|family)\.js'/);
  const lifecycleImports = [...lifecycleSource.matchAll(/^import .* from '(\.\/[^']+)';$/gm)];
  assert.equal(
    lifecycleImports
      .map((match) => match[1])
      .sort()
      .join(','),
    './background-tasks.js,./banners.js,./client-ip.js,./crypto.js,./logger.js,./proxy-socket.js,./substore-embedded.js',
  );
  const shutdownImports = [...shutdownSource.matchAll(/^import .* from '([^']+)';$/gm)];
  assert.equal(
    shutdownImports
      .map((match) => match[1])
      .sort()
      .join(','),
    './banners.js,./logger.js,./substore-embedded.js,node:fs',
  );
  for (const source of [lifecycleSource, shutdownSource]) {
    assert.doesNotMatch(source, /console\./, '运行期文件不得再有 console');
  }
  assert.match(shutdownSource, /\}, 5000\);/);
  assert.match(shutdownSource, /force\.unref\(\);/);
  assert.match(shutdownSource, /clearTimeout\(force\);/);
  assert.match(shutdownSource, /stopEmbeddedSubStore\(\)\s*\.catch\(\(\) => \{\}\)\s*\.finally\(/);
  assert.match(shutdownSource, /process\.platform !== 'win32'/);
  assert.match(shutdownSource, /process\.on\('SIGINT', handleShutdown\);/);
  assert.match(shutdownSource, /process\.on\('SIGTERM', handleShutdown\);/);
  assert.match(lifecycleSource, /startBackgroundTasks\(backgroundTasks\);/);
  assert.equal((lifecycleSource.match(/ensureMcpProfiles\(\)/g) || []).length, 1);
});
