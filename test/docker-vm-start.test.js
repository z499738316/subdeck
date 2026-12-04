import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * docker-vm-start.sh（容器 PID 1 监督者）行为测试。
 * 用临时目录 + 假二进制（Node 脚本）覆盖：VM_ENABLED=0 直接 exec、
 * 双进程启动、健康等待/超时、失败不阻塞、TERM 转发、Node 退出码与孤儿回收。
 * 生产脚本硬编码 /usr/local/bin/victoria-metrics，测试通过等价替换该行为注入假二进制。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = fs.readFileSync(path.join(root, 'docker-vm-start.sh'), 'utf8');
const NODE = process.execPath;

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-vm-start-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeScript(file, body) {
  fs.writeFileSync(file, body);
  fs.chmodSync(file, 0o755);
}

function writeFakeVm(dir, mode) {
  const file = path.join(dir, 'fake-vm');
  writeScript(
    file,
    `#!${NODE}
const fs = require('fs');
const http = require('http');
const args = process.argv.slice(2);
const log = process.env.FAKE_VM_LOG;
const write = (line) => fs.appendFileSync(log, line + '\\n');
write('start ' + args.join(' '));
write('pid ' + process.pid);
const storage = args.find((a) => a.startsWith('-storageDataPath=')).split('=')[1];
fs.mkdirSync(storage, { recursive: true });
if ('${mode}' === 'exit') process.exit(1);
if ('${mode}' === 'record') { write('exit'); process.exit(0); }
process.on('SIGTERM', () => { write('term'); process.exit(0); });
if ('${mode}' === 'idle') { setInterval(() => {}, 1000); } else {
  const addr = args.find((a) => a.startsWith('-httpListenAddr=')).split('=')[1];
  const [host, port] = addr.split(':');
  http.createServer((req, res) => {
    if (req.url === '/health') { res.writeHead(200); res.end('OK'); }
    else { res.writeHead(404); res.end(); }
  }).listen(Number(port), host);
}
`,
  );
  return file;
}

function writeFakeNode(dir) {
  const file = path.join(dir, 'fake-node');
  writeScript(
    file,
    `#!${NODE}
const fs = require('fs');
const log = process.env.FAKE_NODE_LOG;
const mode = process.env.FAKE_NODE_MODE || 'sleep';
fs.appendFileSync(log, 'start ' + process.pid + '\\n');
if (mode === 'exit') process.exit(Number(process.env.FAKE_NODE_CODE || 0));
process.on('SIGTERM', () => { fs.appendFileSync(log, 'term\\n'); process.exit(0); });
setInterval(() => {}, 1000);
`,
  );
  return file;
}

function runSupervisor(t, dir, vm, node, env) {
  const script = path.join(dir, 'vm-start.sh');
  writeScript(script, SCRIPT.replace('VM_BIN=/usr/local/bin/victoria-metrics', `VM_BIN=${vm}`));
  const child = spawn('sh', [script, node], {
    detached: true,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  const closed = new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
  t.after(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // 已退出
    }
  });
  return { child, closed, output: () => output };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(check, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('等待条件超时');
}

function read(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function makeCase(t, vmMode = 'serve', extra = {}) {
  const dir = tempDir(t);
  return {
    dir,
    vm: writeFakeVm(dir, vmMode),
    node: writeFakeNode(dir),
    env: {
      DATA_DIR: path.join(dir, 'data'),
      FAKE_VM_LOG: path.join(dir, 'vm.log'),
      FAKE_NODE_LOG: path.join(dir, 'node.log'),
      ...extra,
    },
  };
}

test('VM_ENABLED=0 直接 exec：不建目录、不启动 VM、透传退出码', async (t) => {
  const { dir, vm, node, env } = makeCase(t, 'serve', {
    VM_ENABLED: '0',
    FAKE_NODE_MODE: 'exit',
    FAKE_NODE_CODE: '7',
  });
  const run = runSupervisor(t, dir, vm, node, env);
  const { code } = await run.closed;
  assert.equal(code, 7);
  assert.equal(fs.existsSync(path.join(env.DATA_DIR, 'victoriametrics')), false);
  assert.equal(fs.existsSync(env.FAKE_VM_LOG), false);
  assert.doesNotMatch(run.output(), /\[vm-start\] VictoriaMetrics/);
});

test('默认启动 VM 与 Node，TERM 转发给两者并返回 Node 退出码', async (t) => {
  const { dir, vm, node, env } = makeCase(t);
  env.VM_LISTEN_ADDR = `127.0.0.1:${await freePort()}`;
  const run = runSupervisor(t, dir, vm, node, env);
  await waitFor(
    () => fs.existsSync(env.FAKE_NODE_LOG) && run.output().includes('VictoriaMetrics 已就绪'),
  );
  assert.match(run.output(), /v1\.157\.0/);
  assert.match(run.output(), new RegExp(env.VM_LISTEN_ADDR.replace('.', '\\.')));
  assert.match(read(env.FAKE_VM_LOG), /-httpListenAddr=127\.0\.0\.1:\d+/);
  run.child.kill('SIGTERM');
  const { code } = await run.closed;
  assert.equal(code, 0);
  await waitFor(() => read(env.FAKE_VM_LOG).includes('term'));
  assert.match(read(env.FAKE_NODE_LOG), /term/);
});

test('Node 退出后终止 VM 并透传非零退出码', async (t) => {
  const { dir, vm, node, env } = makeCase(t, 'serve', {
    FAKE_NODE_MODE: 'exit',
    FAKE_NODE_CODE: '5',
  });
  env.VM_LISTEN_ADDR = `127.0.0.1:${await freePort()}`;
  const run = runSupervisor(t, dir, vm, node, env);
  const { code } = await run.closed;
  assert.equal(code, 5);
  await waitFor(() => read(env.FAKE_VM_LOG).includes('term'));
});

test('VM 启动即失败不阻塞 Node，日志记录原因', async (t) => {
  const { dir, vm, node, env } = makeCase(t, 'exit');
  const started = Date.now();
  const run = runSupervisor(t, dir, vm, node, env);
  await waitFor(() => fs.existsSync(env.FAKE_NODE_LOG));
  assert.ok(Date.now() - started < 5000);
  assert.match(run.output(), /VictoriaMetrics 启动失败（进程已退出）/);
  run.child.kill('SIGTERM');
  const { code } = await run.closed;
  assert.equal(code, 0);
});

test('VM 健康检查挂起时约 10 秒后继续启动 Node', async (t) => {
  const { dir, vm, node, env } = makeCase(t, 'idle');
  const started = Date.now();
  const run = runSupervisor(t, dir, vm, node, env);
  await waitFor(() => fs.existsSync(env.FAKE_NODE_LOG), 15000);
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 9000, `健康等待过短：${elapsed}ms`);
  assert.ok(elapsed <= 14000, `健康等待过长：${elapsed}ms`);
  assert.match(run.output(), /未在 10 秒内就绪/);
  run.child.kill('SIGTERM');
  const { code } = await run.closed;
  assert.equal(code, 0);
});

test('VM 运行中退出时记录日志、不自动重启，Node 继续运行', async (t) => {
  const { dir, vm, node, env } = makeCase(t);
  env.VM_LISTEN_ADDR = `127.0.0.1:${await freePort()}`;
  const run = runSupervisor(t, dir, vm, node, env);
  await waitFor(() => run.output().includes('VictoriaMetrics 已就绪'));
  const pid = Number(/pid (\d+)/.exec(read(env.FAKE_VM_LOG))[1]);
  process.kill(pid, 'SIGTERM');
  await waitFor(() => run.output().includes('已退出（不自动重启）'));
  assert.equal(run.child.exitCode, null);
  assert.equal(read(env.FAKE_VM_LOG).match(/^start /gm).length, 1);
  run.child.kill('SIGTERM');
  const { code } = await run.closed;
  assert.equal(code, 0);
});

test('Node 被 SIGKILL 时容器退出码 137，VM 随之终止', async (t) => {
  const { dir, vm, node, env } = makeCase(t);
  env.VM_LISTEN_ADDR = `127.0.0.1:${await freePort()}`;
  const run = runSupervisor(t, dir, vm, node, env);
  await waitFor(() => fs.existsSync(env.FAKE_NODE_LOG));
  const pid = Number(/start (\d+)/.exec(read(env.FAKE_NODE_LOG))[1]);
  process.kill(pid, 'SIGKILL');
  const { code } = await run.closed;
  assert.equal(code, 137);
  await waitFor(() => read(env.FAKE_VM_LOG).includes('term'));
});

test('非法监听/存储值回退默认且不执行注入内容', async (t) => {
  const marker = path.join(os.tmpdir(), `subdeck-vm-pwned-${process.pid}-${Date.now()}`);
  const { dir, vm, node, env } = makeCase(t, 'record', {
    FAKE_NODE_MODE: 'exit',
    VM_LISTEN_ADDR: '0.0.0.0:19999',
    VM_STORAGE_PATH: `$(touch ${marker})`,
  });
  const run = runSupervisor(t, dir, vm, node, env);
  const { code } = await run.closed;
  assert.equal(code, 0);
  assert.equal(fs.existsSync(marker), false);
  assert.match(run.output(), /VM_LISTEN_ADDR 非法/);
  assert.match(run.output(), /VM_STORAGE_PATH 不是绝对路径或含 \.\./);
  const vmLog = read(env.FAKE_VM_LOG);
  assert.match(vmLog, /-httpListenAddr=127\.0\.0\.1:8428/);
  assert.ok(vmLog.includes(`-storageDataPath=${env.DATA_DIR}/victoriametrics`));
});

test('VM 延迟参数：默认/合法值透传，非法值回退 10s 且只记类别', async (t) => {
  const cases = [
    [undefined, '10s', false],
    ['', '10s', false],
    ['   ', '10s', false],
    ['\t\n', '10s', false],
    ['5s', '5s', false],
    ['30s', '30s', false],
    [' 30s', '30s', false],
    ['30s ', '30s', false],
    ['\t1m\t', '1m', false],
    ['\r\n 5s \r\n', '5s', false],
    ['1m', '1m', false],
    ['5m', '5m', false],
    ['abc', '10s', true],
    [' abc ', '10s', true],
    ['10', '10s', true],
    [' 30 s ', '10s', true],
    ['0s', '10s', true],
    ['-5s', '10s', true],
    ['1.5s', '10s', true],
    ['500ms', '10s', true],
    ['301s', '10s', true],
    [' 301s ', '10s', true],
    ['1h', '10s', true],
  ];
  for (const [value, expected, invalid] of cases) {
    const { dir, vm, node, env } = makeCase(t, 'record', { FAKE_NODE_MODE: 'exit' });
    if (value === undefined) delete env.VM_LATENCY_OFFSET;
    else env.VM_LATENCY_OFFSET = value;
    const run = runSupervisor(t, dir, vm, node, env);
    const { code } = await run.closed;
    assert.equal(code, 0, `VM_LATENCY_OFFSET=${value}`);
    const vmLog = read(env.FAKE_VM_LOG);
    assert.match(
      vmLog,
      new RegExp(`-search\\.latencyOffset=${expected.replace('.', '\\.')}`),
      `VM_LATENCY_OFFSET=${value}`,
    );
    if (invalid) {
      assert.match(run.output(), /VM_LATENCY_OFFSET 延迟参数非法，已回退 10s/, value);
      if (value && !['10', '0s'].includes(value)) {
        assert.ok(!run.output().includes(value), `日志不得回显原始值：${value}`);
      }
    } else {
      assert.doesNotMatch(run.output(), /延迟参数非法/, `合法值不应告警：${value}`);
    }
  }
});

test('合法延迟值下 VM /health 就绪并携带启动参数', async (t) => {
  const { dir, vm, node, env } = makeCase(t, 'serve');
  env.VM_LATENCY_OFFSET = '5s';
  env.VM_LISTEN_ADDR = `127.0.0.1:${await freePort()}`;
  const run = runSupervisor(t, dir, vm, node, env);
  await waitFor(() => run.output().includes('VictoriaMetrics 已就绪'));
  assert.match(read(env.FAKE_VM_LOG), /-search\.latencyOffset=5s/);
  run.child.kill('SIGTERM');
  const { code } = await run.closed;
  assert.equal(code, 0);
});

test('VM 监听端口与 Subdeck 端口冲突时跳过 VM', async (t) => {
  const port = String(await freePort());
  const { dir, vm, node, env } = makeCase(t, 'serve', {
    FAKE_NODE_MODE: 'exit',
    PORT: port,
    VM_LISTEN_ADDR: `127.0.0.1:${port}`,
  });
  const run = runSupervisor(t, dir, vm, node, env);
  const { code } = await run.closed;
  assert.equal(code, 0);
  assert.match(run.output(), /端口冲突，跳过 VictoriaMetrics/);
  assert.equal(fs.existsSync(env.FAKE_VM_LOG), false);
});

test('VM_ENABLED 仅字面量 0 关闭，空值与 false 按开启处理', async (t) => {
  for (const value of [undefined, '', '1', 'false']) {
    const { dir, vm, node, env } = makeCase(t, 'record', { FAKE_NODE_MODE: 'exit' });
    if (value === undefined) delete env.VM_ENABLED;
    else env.VM_ENABLED = value;
    const run = runSupervisor(t, dir, vm, node, env);
    const { code } = await run.closed;
    assert.equal(code, 0);
    assert.match(read(env.FAKE_VM_LOG), /^start /m, `VM_ENABLED=${value} 应启动 VM`);
  }
});
