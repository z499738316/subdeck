// B7-L1/L2：启动失败/强制关闭与正常关闭共用统一清理链。
// - L2：关闭在 5 秒预算内 await 通知/VM flush，flush 完成后才关库；慢 flush 有界退出。
// - L1：build/listen/proxy socket 失败与 5 秒兜底都停止内嵌 Sub-Store、删除 PROXY_SOCKET、
//   关闭 DB，不留下孤儿进程/socket。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

type ShutdownSeam = {
  app?: { close?: () => Promise<unknown> } | null;
  proxySocketServer?: { close?: () => unknown } | null;
  proxySocket?: string | null;
  db?: { close?: () => unknown } | null;
  tasks?: { stopAll?: () => unknown } | null;
  notifier?: { flush?: (timeoutMs: number) => unknown } | null;
  logger?: unknown;
  stopEmbedded?: (() => unknown) | null;
  flushVm?: (() => unknown) | null;
  forceMs?: number;
  exit?: (code: number) => void;
};
type SetupShutdown = (options: ShutdownSeam) => () => void;
type CleanupResources = (ctx: ShutdownSeam, options?: { budgetMs?: number }) => Promise<void>;
type ForceCleanupResources = (ctx: ShutdownSeam) => void;
type ExitInfo = { code: number | null; signal: NodeJS.Signals | null };
type FakeBundleOptions = { ignoreSigterm?: boolean; listen?: boolean };
type ChildSeam = { exitCode: number | null };

const root = path.resolve(import.meta.dirname, '..');

const { cleanupResources, forceCleanupResources, setupFastifyShutdown } =
  await import('../src/modules/b6a/lifecycle.js');

function makeTempDir(prefix = 'subdeck-b7-shutdown-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function freeTcpUrl() {
  return new Promise<{ server: net.Server; port: number }>((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, port });
    });
  });
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(
  check: () => Promise<T> | T,
  { timeoutMs = 20_000, intervalMs = 50 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await wait(intervalMs);
  }
  return null;
}

function pidAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function fakeBundleSource({ ignoreSigterm = false, listen = true }: FakeBundleOptions = {}) {
  // 不 listen 的变体必须有存活句柄，否则 Node 在只有信号监听时也会立刻退出，
  // 测不到“忽略 SIGTERM → 预算内 SIGKILL”的路径。
  const server = listen
    ? `const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('[]');
});
server.listen(Number(process.env.SUB_STORE_BACKEND_API_PORT), '127.0.0.1');`
    : `setInterval(() => {}, 1000);`;
  const signals = ignoreSigterm
    ? `process.on('SIGTERM', () => {});
process.on('SIGINT', () => {});`
    : `const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);`;
  return `import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const dataDir = process.env.SUB_STORE_DATA_BASE_PATH;
fs.writeFileSync(path.join(dataDir, 'fake.pid'), String(process.pid));
${server}
${signals}
`;
}

async function startFakeBundle(dataDir: string, options: FakeBundleOptions = {}) {
  const port = await freePort();
  const loader = path.join(dataDir, 'fake-bundle.mjs');
  fs.writeFileSync(loader, fakeBundleSource(options));
  return { loader, port };
}

async function spawnServer(env: Record<string, string>) {
  const child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  const exited = new Promise<ExitInfo>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  return { child, exited, getOutput: () => output };
}

async function waitForHealth(port: number, child: ChildSeam) {
  return waitFor(async () => {
    if (child.exitCode !== null) return null;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(1000),
      });
      return response.ok ? response : null;
    } catch {
      return null;
    }
  });
}

function baseEnv(dataDir: string, extra: Record<string, string> = {}) {
  return {
    DATA_DIR: dataDir,
    HOST: '127.0.0.1',
    SUBSTORE_EMBEDDED: 'true',
    SUB_DECK_HOLIDAY_SCHEDULER: '0',
    SUB_DECK_MCP_SCHEDULER: '0',
    VM_ENABLED: '0',
    ADMIN_PASSWORD: 'b7-shutdown-password',
    PROXY_SOCKET: path.join(dataDir, 'proxy.sock'),
    ...extra,
  };
}

test('L2 正常关闭：stopAll → app.close → 停内嵌 → flush 通知/VM → 关 socket → 关库 → exit(0)', async (t) => {
  const events: string[] = [];
  const socketPath = path.join(makeTempDir(), 'proxy.sock');
  fs.writeFileSync(socketPath, '');
  t.after(() => fs.rmSync(path.dirname(socketPath), { recursive: true, force: true }));
  const exits: number[] = [];
  t.mock.method(process, 'on', () => {});
  const shutdown = (setupFastifyShutdown as SetupShutdown)({
    app: { close: async () => events.push('app.close') },
    proxySocketServer: { close: () => events.push('proxy.close') },
    proxySocket: socketPath,
    db: { close: () => events.push('db.close') },
    tasks: { stopAll: () => events.push('tasks.stopAll') },
    notifier: {
      flush: async () => {
        await wait(10);
        events.push('notifier.flush');
      },
    },
    stopEmbedded: async () => events.push('stopEmbedded'),
    flushVm: async () => events.push('vm.flush'),
    forceMs: 2000,
    exit: (code) => exits.push(code),
  });
  shutdown();
  await waitFor(() => exits.length > 0);
  assert.deepEqual(events, [
    'tasks.stopAll',
    'app.close',
    'stopEmbedded',
    'notifier.flush',
    'vm.flush',
    'proxy.close',
    'db.close',
  ]);
  assert.deepEqual(exits, [0]);
  assert.equal(fs.existsSync(socketPath), false, 'PROXY_SOCKET 必须删除');
});

test('L2 快速 flush 不等待 5 秒预算；app.close 拒绝也完成其余清理且不产生未处理 rejection', async (t) => {
  const events: string[] = [];
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));
  const exits: number[] = [];
  t.mock.method(process, 'on', () => {});
  const started = Date.now();
  const shutdown = (setupFastifyShutdown as SetupShutdown)({
    app: {
      close: async () => {
        events.push('app.close');
        throw new Error('app.close 失败');
      },
    },
    proxySocketServer: null,
    proxySocket: '',
    db: { close: () => events.push('db.close') },
    tasks: { stopAll: () => events.push('tasks.stopAll') },
    notifier: null,
    stopEmbedded: async () => events.push('stopEmbedded'),
    flushVm: async () => events.push('vm.flush'),
    forceMs: 5000,
    exit: (code) => exits.push(code),
  });
  shutdown();
  await waitFor(() => exits.length > 0);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, `关闭耗时 ${elapsed}ms 不应接近 5s 预算`);
  assert.deepEqual(events, ['tasks.stopAll', 'app.close', 'stopEmbedded', 'vm.flush', 'db.close']);
  assert.deepEqual(exits, [0]);
  await wait(50);
  assert.deepEqual(rejections, []);
});

test('L2 慢 flush：预算内强制退出，仍关库/关 socket，且只 exit 一次', async (t) => {
  const events: string[] = [];
  const exits: number[] = [];
  const socketPath = path.join(makeTempDir(), 'proxy.sock');
  fs.writeFileSync(socketPath, '');
  t.after(() => fs.rmSync(path.dirname(socketPath), { recursive: true, force: true }));
  t.mock.method(process, 'on', () => {});
  const shutdown = (setupFastifyShutdown as SetupShutdown)({
    app: { close: async () => events.push('app.close') },
    proxySocketServer: { close: () => events.push('proxy.close') },
    proxySocket: socketPath,
    db: { close: () => events.push('db.close') },
    tasks: { stopAll: () => events.push('tasks.stopAll') },
    notifier: { flush: () => new Promise(() => {}) },
    stopEmbedded: async () => events.push('stopEmbedded'),
    flushVm: async () => events.push('vm.flush'),
    forceMs: 80,
    exit: (code) => exits.push(code),
  });
  shutdown();
  await waitFor(() => exits.length > 0, { timeoutMs: 5000 });
  await waitFor(() => fs.existsSync(socketPath) === false, { timeoutMs: 2000 });
  assert.deepEqual(exits, [0]);
  assert.equal(events.includes('db.close'), true, '强制路径必须关库');
  assert.equal(fs.existsSync(socketPath), false, '强制路径必须删除 PROXY_SOCKET');
});

test('L1 启动失败清理：停内嵌、关 socket/unlink、关库，幂等', async (t) => {
  const events: string[] = [];
  const socketPath = path.join(makeTempDir(), 'proxy.sock');
  fs.writeFileSync(socketPath, '');
  t.after(() => fs.rmSync(path.dirname(socketPath), { recursive: true, force: true }));
  const ctx: ShutdownSeam = {
    app: null,
    proxySocketServer: { close: () => events.push('proxy.close') },
    proxySocket: socketPath,
    db: { close: () => events.push('db.close') },
    tasks: { stopAll: () => events.push('tasks.stopAll') },
    notifier: null,
    stopEmbedded: async () => events.push('stopEmbedded'),
    flushVm: async () => events.push('vm.flush'),
  };
  await (cleanupResources as CleanupResources)(ctx, { budgetMs: 2000 });
  assert.deepEqual(events, [
    'tasks.stopAll',
    'stopEmbedded',
    'vm.flush',
    'proxy.close',
    'db.close',
  ]);
  assert.equal(fs.existsSync(socketPath), false);
});

test('L1 5 秒兜底清理：同步停子进程/关 socket/unlink/关库', (t) => {
  const events: string[] = [];
  const socketPath = path.join(makeTempDir(), 'proxy.sock');
  fs.writeFileSync(socketPath, '');
  t.after(() => fs.rmSync(path.dirname(socketPath), { recursive: true, force: true }));
  (forceCleanupResources as ForceCleanupResources)({
    proxySocketServer: { close: () => events.push('proxy.close') },
    proxySocket: socketPath,
    db: { close: () => events.push('db.close') },
    tasks: { stopAll: () => events.push('tasks.stopAll') },
    stopEmbedded: () => events.push('forceStopEmbedded'),
  });
  assert.deepEqual(events, ['tasks.stopAll', 'proxy.close', 'forceStopEmbedded', 'db.close']);
  assert.equal(fs.existsSync(socketPath), false);
});

test('L1 启动失败进程级：端口占用 → 退出码 1、固定文案、无 Sub-Store 孤儿/无 socket', async (t) => {
  const dataDir = makeTempDir();
  const blocker = await freeTcpUrl();
  t.after(async () => {
    await new Promise((resolve) => blocker.server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const fake = await startFakeBundle(dataDir);
  const child = await spawnServer(
    baseEnv(dataDir, {
      PORT: String(blocker.port),
      SUBSTORE_BUNDLE_PATH: fake.loader,
      SUBSTORE_EMBED_PORT: String(fake.port),
      SUBSTORE_DATA_DIR: path.join(dataDir, 'substore'),
    }),
  );
  const result = await Promise.race([child.exited, wait(30_000).then(() => 'timeout')]);
  if (result === 'timeout') child.child.kill('SIGKILL');
  assert.notEqual(result, 'timeout', '启动失败必须退出，不得挂起');
  assert.equal((result as ExitInfo).code, 1, child.getOutput());
  assert.match(child.getOutput(), /3\.0 入口启动失败，进程退出/);
  const pidPath = path.join(dataDir, 'substore', 'fake.pid');
  await waitFor(() => fs.existsSync(pidPath), { timeoutMs: 5000 });
  const fakePid = Number(fs.readFileSync(pidPath, 'utf8'));
  assert.equal(pidAlive(fakePid), false, 'Sub-Store 子进程必须已停止');
  assert.equal(fs.existsSync(path.join(dataDir, 'proxy.sock')), false, 'PROXY_SOCKET 必须清理');
});

test('L1 启动失败进程级：PROXY_SOCKET 父路径是普通文件 → 退出码 1、无孤儿/无半启动 socket', async (t) => {
  const dataDir = makeTempDir();
  const blockerPath = path.join(dataDir, 'blocker');
  fs.writeFileSync(blockerPath, 'x');
  const port = await freePort();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const fake = await startFakeBundle(dataDir);
  const child = await spawnServer(
    baseEnv(dataDir, {
      PORT: String(port),
      PROXY_SOCKET: path.join(blockerPath, 'proxy.sock'),
      SUBSTORE_BUNDLE_PATH: fake.loader,
      SUBSTORE_EMBED_PORT: String(fake.port),
      SUBSTORE_DATA_DIR: path.join(dataDir, 'substore'),
    }),
  );
  const result = await Promise.race([child.exited, wait(30_000).then(() => 'timeout')]);
  if (result === 'timeout') child.child.kill('SIGKILL');
  assert.notEqual(result, 'timeout');
  assert.equal((result as ExitInfo).code, 1, child.getOutput());
  assert.match(child.getOutput(), /3\.0 入口启动失败，进程退出/);
  const pidPath = path.join(dataDir, 'substore', 'fake.pid');
  await waitFor(() => fs.existsSync(pidPath), { timeoutMs: 5000 });
  const fakePid = Number(fs.readFileSync(pidPath, 'utf8'));
  assert.equal(pidAlive(fakePid), false, 'Sub-Store 子进程必须已停止');
  assert.equal(fs.existsSync(path.join(blockerPath, 'proxy.sock')), false);
});

test('L1 正常 SIGTERM 进程级：exit 0 ≤5s、无 Sub-Store 孤儿、socket 删除', async (t) => {
  const dataDir = makeTempDir();
  const port = await freePort();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const fake = await startFakeBundle(dataDir);
  const child = await spawnServer(
    baseEnv(dataDir, {
      PORT: String(port),
      SUBSTORE_BUNDLE_PATH: fake.loader,
      SUBSTORE_EMBED_PORT: String(fake.port),
      SUBSTORE_DATA_DIR: path.join(dataDir, 'substore'),
    }),
  );
  const health = await waitForHealth(port, child.child);
  if (!health) child.child.kill('SIGKILL');
  assert.ok(health, `服务未就绪：\n${child.getOutput()}`);
  const pidPath = path.join(dataDir, 'substore', 'fake.pid');
  assert.equal(fs.existsSync(pidPath), true, 'fake Sub-Store 应已就绪');
  const fakePid = Number(fs.readFileSync(pidPath, 'utf8'));
  const started = Date.now();
  child.child.kill('SIGTERM');
  const result = await Promise.race([child.exited, wait(8000).then(() => 'timeout')]);
  if (result === 'timeout') child.child.kill('SIGKILL');
  assert.notEqual(result, 'timeout', 'SIGTERM 必须在 5 秒预算附近退出');
  assert.equal((result as ExitInfo).code, 0, child.getOutput());
  assert.ok(Date.now() - started < 7000, 'SIGTERM 退出耗时过长');
  await waitFor(() => !pidAlive(fakePid), { timeoutMs: 5000 });
  assert.equal(pidAlive(fakePid), false, 'Sub-Store 子进程必须已停止');
  assert.equal(fs.existsSync(path.join(dataDir, 'proxy.sock')), false, 'PROXY_SOCKET 必须删除');
});

test('L1 启动失败进程级：子进程忽略 SIGTERM，启动失败预算内 SIGKILL 兜底、无孤儿/无 socket', async (t) => {
  const dataDir = makeTempDir();
  const blocker = await freeTcpUrl();
  t.after(async () => {
    await new Promise((resolve) => blocker.server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const fake = await startFakeBundle(dataDir, { ignoreSigterm: true });
  const started = Date.now();
  const child = await spawnServer(
    baseEnv(dataDir, {
      PORT: String(blocker.port),
      SUBSTORE_BUNDLE_PATH: fake.loader,
      SUBSTORE_EMBED_PORT: String(fake.port),
      SUBSTORE_DATA_DIR: path.join(dataDir, 'substore'),
    }),
  );
  const result = await Promise.race([child.exited, wait(30_000).then(() => 'timeout')]);
  if (result === 'timeout') child.child.kill('SIGKILL');
  assert.notEqual(result, 'timeout', '启动失败必须退出，不得挂起');
  assert.equal((result as ExitInfo).code, 1, child.getOutput());
  assert.match(child.getOutput(), /3\.0 入口启动失败，进程退出/);
  const pidPath = path.join(dataDir, 'substore', 'fake.pid');
  await waitFor(() => fs.existsSync(pidPath), { timeoutMs: 5000 });
  const fakePid = Number(fs.readFileSync(pidPath, 'utf8'));
  await waitFor(() => !pidAlive(fakePid), { timeoutMs: 5000 });
  assert.equal(pidAlive(fakePid), false, '忽略 SIGTERM 的子进程必须被 SIGKILL');
  assert.equal(fs.existsSync(path.join(dataDir, 'proxy.sock')), false, 'PROXY_SOCKET 必须清理');
  assert.ok(Date.now() - started < 8000, '启动失败清理超出预算窗口');
});

test('L1 启动中 SIGTERM 进程级：内嵌等待期间早停 → exit 0 ≤8s、无孤儿/无 socket', async (t) => {
  const dataDir = makeTempDir();
  const port = await freePort();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const fake = await startFakeBundle(dataDir, { ignoreSigterm: true, listen: false });
  const child = await spawnServer(
    baseEnv(dataDir, {
      PORT: String(port),
      SUBSTORE_BUNDLE_PATH: fake.loader,
      SUBSTORE_EMBED_PORT: String(fake.port),
      SUBSTORE_DATA_DIR: path.join(dataDir, 'substore'),
    }),
  );
  const pidPath = path.join(dataDir, 'substore', 'fake.pid');
  const pidReady = await waitFor(() => fs.existsSync(pidPath), { timeoutMs: 10_000 });
  if (!pidReady) child.child.kill('SIGKILL');
  assert.ok(pidReady, `内嵌子进程未启动：\n${child.getOutput()}`);
  assert.equal(child.child.exitCode, null, '入口应仍在等待内嵌启动');
  const fakePid = Number(fs.readFileSync(pidPath, 'utf8'));
  const started = Date.now();
  child.child.kill('SIGTERM');
  const result = await Promise.race([child.exited, wait(8000).then(() => 'timeout')]);
  if (result === 'timeout') child.child.kill('SIGKILL');
  assert.notEqual(result, 'timeout', '启动等待期间的 SIGTERM 必须走早停清理');
  assert.equal((result as ExitInfo).code, 0, child.getOutput());
  assert.ok(Date.now() - started < 8000, '早停路径必须在 8 秒内退出');
  await waitFor(() => !pidAlive(fakePid), { timeoutMs: 5000 });
  assert.equal(pidAlive(fakePid), false, 'Sub-Store 子进程必须已停止');
  assert.equal(fs.existsSync(path.join(dataDir, 'proxy.sock')), false, 'PROXY_SOCKET 必须删除');
});

test('L1 内嵌 ready 超时：忽略 SIGTERM 的子进程被回收，≤3s reject 且 running=false', async (t) => {
  const dataDir = makeTempDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const fake = await startFakeBundle(dataDir, { ignoreSigterm: true, listen: false });
  const envKeys = [
    'DATA_DIR',
    'SUBSTORE_EMBEDDED',
    'SUBSTORE_BUNDLE_PATH',
    'SUBSTORE_EMBED_PORT',
    'SUBSTORE_DATA_DIR',
  ];
  const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, {
    DATA_DIR: dataDir,
    SUBSTORE_EMBEDDED: 'true',
    SUBSTORE_BUNDLE_PATH: fake.loader,
    SUBSTORE_EMBED_PORT: String(fake.port),
    SUBSTORE_DATA_DIR: path.join(dataDir, 'substore'),
  });
  t.after(() => {
    for (const key of envKeys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  const [{ startEmbeddedSubStore, getEmbeddedSubStoreStatus }, { createLogger }] =
    await Promise.all([
      import('../src/infra/substore-embedded.js'),
      import('../src/infra/logger.js'),
    ]);
  const started = Date.now();
  await assert.rejects(
    () => startEmbeddedSubStore({ readyTimeoutMs: 1000, logger: createLogger({ sink: () => {} }) }),
    /内嵌订阅引擎启动超时/,
  );
  assert.ok(Date.now() - started <= 3000, 'ready 超时拒绝应在 3 秒内完成');
  const pidPath = path.join(dataDir, 'substore', 'fake.pid');
  const fakePid = Number(fs.readFileSync(pidPath, 'utf8'));
  await waitFor(() => !pidAlive(fakePid), { timeoutMs: 5000 });
  assert.equal(pidAlive(fakePid), false, '超时后子进程必须已退出');
  assert.equal(getEmbeddedSubStoreStatus().running, false);
});
