// 真库副本 helper 的失败清理与 preload 放行校验：不需要真实 master/DB。
// 红线：失败注入只作用于临时目录；断言只检查目录是否存在，不输出任何真实值。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { requestFailureMessage } from './helpers/p2cd-instance.ts';
import { REALTEST_PRELOAD_FILE, startRealCopyInstance } from './helpers/realtest-instance.ts';

const helpersDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers');
const MASTER_BEFORE = {
  dbBytes: 1,
  dbSha256: 'a'.repeat(64),
  dbMtimeMs: 1,
  keySha256: 'b'.repeat(64),
  keyBytes: 32,
  keyMtimeMs: 1,
};

type CopyFixture = ReturnType<typeof createFakeCopy>;
type FakeStart = () => Promise<unknown>;
type FakeOverridesOptions = {
  start?: FakeStart;
  snapshot?: () => typeof MASTER_BEFORE;
};
type ProbeEnvOptions = { allowOrigin?: string; probeUrl: string; netLog: string; stubLog: string };
type ProbeOptions = { allowOrigin?: string; probeUrl: string };
type ProbeResult = { status: number | null; signal: NodeJS.Signals | null; stderr: string };

function createFakeCopy() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p2cd-real-'));
  fs.chmodSync(dataDir, 0o700);
  const dbPath = path.join(dataDir, 'subdeck.db');
  const db = new Database(dbPath);
  try {
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('admin_username', 'admin');
  } finally {
    db.close();
  }
  fs.writeFileSync(path.join(dataDir, 'secret.key'), '');
  return { dataDir, dbPath, before: MASTER_BEFORE, initialCounts: {}, isolation: {} };
}

function fakeOverrides({ start, snapshot = () => MASTER_BEFORE }: FakeOverridesOptions = {}) {
  const copy = createFakeCopy();
  return {
    copy,
    overrides: {
      masterDir: '/test/master',
      copyMasterToTemp: () => copy,
      startSyntheticInstance: start,
      snapshotMaster: snapshot,
    },
  };
}

function removeFakeCopy(copy: CopyFixture) {
  fs.rmSync(copy.dataDir, { recursive: true, force: true });
}

test('启动失败时删除临时副本目录', async () => {
  const { copy, overrides } = fakeOverrides({
    start: async () => {
      throw new Error('injected-start-failure');
    },
  });
  try {
    await assert.rejects(startRealCopyInstance({ overrides }), /injected-start-failure/);
    assert.equal(fs.existsSync(copy.dataDir), false, '启动失败后临时目录必须删除');
  } finally {
    removeFakeCopy(copy);
  }
});

test('读取管理员名失败时删除临时副本目录', async () => {
  const { copy, overrides } = fakeOverrides({
    start: async () => {
      throw new Error('start-must-not-run');
    },
  });
  copy.dbPath = path.join(copy.dataDir, 'missing.db');
  try {
    await assert.rejects(startRealCopyInstance({ overrides }));
    assert.equal(fs.existsSync(copy.dataDir), false, '读取管理员名失败后临时目录必须删除');
  } finally {
    removeFakeCopy(copy);
  }
});

test('登录失败且 dispose 抛错时仍删除临时副本目录', async () => {
  let disposeCalled = false;
  const { copy, overrides } = fakeOverrides({
    start: async () => ({
      login: async () => {
        throw new Error('injected-login-failure');
      },
      dispose: async () => {
        disposeCalled = true;
        throw new Error('injected-dispose-failure');
      },
    }),
  });
  try {
    await assert.rejects(startRealCopyInstance({ overrides }), /injected-login-failure/);
    assert.equal(disposeCalled, true, '启动成功后的失败路径必须调用 dispose');
    assert.equal(fs.existsSync(copy.dataDir), false, '登录失败后临时目录必须删除');
  } finally {
    removeFakeCopy(copy);
  }
});

test('dispose 停进程失败时仍删除临时副本目录', async () => {
  const { copy, overrides } = fakeOverrides({
    start: async () => ({
      login: async () => {},
      dispose: async () => {
        throw new Error('injected-dispose-failure');
      },
    }),
  });
  try {
    const real = await startRealCopyInstance({ overrides });
    assert.ok(real);
    await assert.rejects(real.dispose(), /injected-dispose-failure/);
    assert.equal(fs.existsSync(copy.dataDir), false, 'dispose 失败后临时目录必须删除');
  } finally {
    removeFakeCopy(copy);
  }
});

test('master 快照断言失败时仍删除临时副本目录', async () => {
  const { copy, overrides } = fakeOverrides({
    start: async () => ({ login: async () => {}, dispose: async () => {} }),
    snapshot: () => ({ ...MASTER_BEFORE, dbBytes: 2 }),
  });
  try {
    const real = await startRealCopyInstance({ overrides });
    assert.ok(real);
    await assert.rejects(real.dispose(), /在测试期间发生变化/);
    assert.equal(fs.existsSync(copy.dataDir), false, '快照失败后临时目录必须删除');
  } finally {
    removeFakeCopy(copy);
  }
});

test('netAttempts > 0 时报错且临时副本目录仍删除', async () => {
  const { copy, overrides } = fakeOverrides({
    start: async () => ({ login: async () => {}, dispose: async () => {} }),
  });
  try {
    const real = await startRealCopyInstance({ overrides });
    assert.ok(real);
    fs.appendFileSync(real.netLogPath, 'x');
    await assert.rejects(real.dispose(), /真库副本发生被阻断的网络尝试/);
    assert.equal(fs.existsSync(copy.dataDir), false, 'netAttempts 报错后临时目录必须删除');
  } finally {
    removeFakeCopy(copy);
  }
});

test('copyMasterToTemp 在 mkdtemp 之后的失败路径删除临时目录（静态断言）', () => {
  const source = fs.readFileSync(path.join(helpersDir, 'realtest-instance.ts'), 'utf8');
  const start = source.indexOf('function copyMasterToTemp');
  const end = source.indexOf('function readNetAttempts');
  assert.ok(start > 0 && end > start, '必须能定位 copyMasterToTemp');
  const body = source.slice(start, end);
  assert.match(
    body,
    /catch \(err\) \{\s*fs\.rmSync\(dataDir, \{ recursive: true, force: true \}\);\s*throw err;/,
  );
});

test('请求失败消息只含 method 与错误类型，不含路径/真实值', () => {
  const message = requestFailureMessage('GET', new Error('sentinel-host.example'));
  assert.equal(message, '请求 GET 失败（Error）');
  assert.equal(message.includes('sentinel-host.example'), false, '失败消息不得包含原始错误内容');
});

const PRELOAD_PROBE_SCRIPT = `
  const finish = (code) => process.exit(code);
  try {
    fetch(process.env.PROBE_URL).then(
      () => finish(0),
      () => finish(11),
    );
  } catch {
    finish(10);
  }
`;

function buildProbeEnv({ allowOrigin, probeUrl, netLog, stubLog }: ProbeEnvOptions) {
  const env = { ...process.env };
  for (const key of [
    'NODE_OPTIONS',
    'SUBDECK_REALTEST_ALLOW_ORIGIN',
    'SUBDECK_REALTEST_NET_LOG',
    'SUBDECK_REALTEST_STUB_LOG',
    'PROBE_URL',
  ]) {
    delete env[key];
  }
  env.SUBDECK_REALTEST_NET_LOG = netLog;
  env.SUBDECK_REALTEST_STUB_LOG = stubLog;
  env.PROBE_URL = probeUrl;
  if (allowOrigin !== undefined) env.SUBDECK_REALTEST_ALLOW_ORIGIN = allowOrigin;
  return env;
}

function sizeOfFile(file: string) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

// 必须异步 spawn：spawnSync 会阻塞父进程事件循环，父进程里的回环 stub 服务无法应答。
function spawnProbe(env: NodeJS.ProcessEnv) {
  return new Promise<ProbeResult>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--no-warnings',
        '--import',
        pathToFileURL(REALTEST_PRELOAD_FILE).href,
        '-e',
        PRELOAD_PROBE_SCRIPT,
      ],
      { env, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stderr });
    });
  });
}

/** 在 700 私有临时目录运行 preload 探针：返回退出码、阻断计数与放行计数。 */
async function runPreloadProbe({ allowOrigin, probeUrl }: ProbeOptions) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p3-preload-'));
  fs.chmodSync(dir, 0o700);
  const netLog = path.join(dir, 'net.log');
  const stubLog = path.join(dir, 'stub.log');
  try {
    const result = await spawnProbe(buildProbeEnv({ allowOrigin, probeUrl, netLog, stubLog }));
    return { ...result, netAttempts: sizeOfFile(netLog), stubAttempts: sizeOfFile(stubLog) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('preload 忽略非回环/无端口 origin（fail-closed），本机探测仍被阻断并计数', async () => {
  const invalidOrigins = [
    'http://example.com:8080',
    'http://192.0.2.1:8080',
    'https://127.0.0.1:8443',
    'http://127.0.0.1',
    'not-a-url',
  ];
  for (const origin of invalidOrigins) {
    const probe = await runPreloadProbe({
      allowOrigin: origin,
      probeUrl: 'http://127.0.0.1:1/probe',
    });
    assert.equal(probe.status, 10, '非法 ALLOW_ORIGIN 不得放行任何请求');
    assert.equal(probe.netAttempts, 1, '被阻断的请求必须计数');
    assert.equal(probe.stubAttempts, 0);
    assert.equal(probe.stderr.includes(origin), false, '错误输出不得回显原始 origin');
  }
  // 回环但非法（无端口 / 非 http）也不能被自身放行；连接失败属异步错误（11）。
  for (const origin of ['http://127.0.0.1', 'https://127.0.0.1:8443']) {
    const probe = await runPreloadProbe({ allowOrigin: origin, probeUrl: origin });
    assert.equal(probe.status, 10, '非法回环 origin 自身不得放行');
    assert.equal(probe.netAttempts, 1);
  }
});

test('preload 精确放行回环 stub origin，其他目标仍阻断', async () => {
  const server = http.createServer((req, res) => res.end('ok'));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const allowed = await runPreloadProbe({ allowOrigin: origin, probeUrl: `${origin}/probe` });
    assert.equal(allowed.status, 0, '回环 stub origin 必须放行');
    assert.equal(allowed.netAttempts, 0, '放行请求不得计入阻断数');
    assert.ok(allowed.stubAttempts >= 1, '放行请求必须计入 stub 计数');
    const blocked = await runPreloadProbe({
      allowOrigin: origin,
      probeUrl: 'http://127.0.0.1:1/probe',
    });
    assert.equal(blocked.status, 10, '其他回环端口仍必须阻断');
    assert.equal(blocked.netAttempts, 1);
    assert.equal(blocked.stubAttempts, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('preload 支持 localhost/[::1] 回环写法且未设置时默认全阻断', async () => {
  const source = fs.readFileSync(REALTEST_PRELOAD_FILE, 'utf8');
  assert.match(source, /'localhost'/);
  assert.match(source, /'\[::1\]'/);
  assert.match(source, /parsed\.port/);
  const unset = await runPreloadProbe({ probeUrl: 'http://127.0.0.1:1/probe' });
  assert.equal(unset.status, 10, '未设置 ALLOW_ORIGIN 时必须全部阻断');
  assert.equal(unset.netAttempts, 1);
});
