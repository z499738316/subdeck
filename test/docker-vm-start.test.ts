import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  parseLatencyOffset,
  parseVmEnabled,
  readVmConfig,
} from '../src/modules/vm-metrics/config.js';

/*
 * docker-vm-start.sh（容器 PID 1 监督者）行为测试。
 * 用临时目录 + 假二进制（Node 脚本）覆盖：VM_ENABLED 启停分支、
 * 双进程启动、健康等待/超时、失败不阻塞、TERM 转发、Node 退出码与孤儿回收。
 * 生产脚本硬编码 /usr/local/bin/victoria-metrics，测试通过等价替换该行为注入假二进制。
 * AC-06/AC-08 在同一矩阵里对照 shell 实际参数与 Node 解析结果（差分）。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = fs.readFileSync(path.join(root, 'docker-vm-start.sh'), 'utf8');
const NODE = process.execPath;

type ExitInfo = { code: number | null; signal: NodeJS.Signals | null };
type VmCase = { dir: string; vm: string; node: string; env: Record<string, string> };
type LatencyCase = [
  value: string | undefined,
  expectedArg: string,
  expectedSeconds: number,
  invalid: boolean,
];
type VmEnabledCase = [value: string | undefined, expectEnabled: boolean, expectInvalidLog: boolean];

const NBSP = '\u00a0';
const IDEOGRAPHIC_SPACE = '\u3000';
const BOM = '\ufeff';
const FIGURE_SPACE = '\u2007';
const NARROW_NBSP = '\u202f';

// [输入, 期望 VM 参数, 期望 JS 秒数, 是否非法（预期类别日志）]
const LATENCY_CASES: LatencyCase[] = [
  [undefined, '10s', 10, false],
  ['', '10s', 10, false],
  ['   ', '10s', 10, false],
  ['\t\n', '10s', 10, false],
  ['5s', '5s', 5, false],
  ['30s', '30s', 30, false],
  [' 30s', '30s', 30, false],
  ['30s ', '30s', 30, false],
  ['\t1m\t', '1m', 60, false],
  ['\r\n 5s \r\n', '5s', 5, false],
  ['\v1m\f', '1m', 60, false],
  ['1m', '1m', 60, false],
  ['5m', '5m', 300, false],
  ['abc', '10s', 10, true],
  [' abc ', '10s', 10, true],
  ['10', '10s', 10, true],
  [' 30 s ', '10s', 10, true],
  ['0s', '10s', 10, true],
  ['-5s', '10s', 10, true],
  ['1.5s', '10s', 10, true],
  ['500ms', '10s', 10, true],
  ['301s', '10s', 10, true],
  [' 301s ', '10s', 10, true],
  ['1h', '10s', 10, true],
  // AC-06：非 ASCII 空白不 trim，shell 与 JS 一致按非法回退 10（不出现 10/30 分歧）。
  [`${NBSP}30s`, '10s', 10, true],
  [`30s${NBSP}`, '10s', 10, true],
  [`${IDEOGRAPHIC_SPACE}30s`, '10s', 10, true],
  [`30s${IDEOGRAPHIC_SPACE}`, '10s', 10, true],
  [`${BOM}30s`, '10s', 10, true],
  [`30s${BOM}`, '10s', 10, true],
  [`${FIGURE_SPACE}30s`, '10s', 10, true],
  [`${NARROW_NBSP}30s`, '10s', 10, true],
  [` ${NBSP}30s `, '10s', 10, true],
  [`${NBSP}`, '10s', 10, true],
  [`${IDEOGRAPHIC_SPACE}`, '10s', 10, true],
  [`${BOM}`, '10s', 10, true],
];

// [输入, shell/JS 是否启用, 是否记非法类别日志]
const VM_ENABLED_CASES: VmEnabledCase[] = [
  [undefined, true, false],
  ['', true, true],
  ['   ', true, true],
  ['\t\n', true, true],
  ['1', true, false],
  [' 1 ', true, false],
  ['\t1\r\n', true, false],
  ['\v1\f', true, false],
  ['0', false, false],
  [' 0 ', false, false],
  ['\t0\n', false, false],
  ['\v0\f', false, false],
  ['false', true, true],
  ['true', true, true],
  ['00', true, true],
  ['2', true, true],
  [`${NBSP}0`, true, true],
  [`0${NBSP}`, true, true],
  [`${IDEOGRAPHIC_SPACE}1${IDEOGRAPHIC_SPACE}`, true, true],
  [`${BOM}0`, true, true],
];

function tempDir(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-vm-start-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeScript(file: string, body: string) {
  fs.writeFileSync(file, body);
  fs.chmodSync(file, 0o755);
}

function writeFakeVm(dir: string, mode: string) {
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

function writeFakeNode(dir: string) {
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

function runSupervisor(
  t: TestContext,
  dir: string,
  vm: string,
  node: string,
  env: Record<string, string>,
) {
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
  const closed = new Promise<ExitInfo>((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
  t.after(() => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
    } catch {
      // 已退出
    }
  });
  return { child, closed, output: () => output };
}

function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(check: () => boolean, timeout: number = 8000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('等待条件超时');
}

function read(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function makeCase(
  t: TestContext,
  vmMode: string = 'serve',
  extra: Record<string, string> = {},
): VmCase {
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

async function assertLatencyCase(
  t: TestContext,
  [value, expectedArg, expectedSeconds, invalid]: LatencyCase,
) {
  const { dir, vm, node, env } = makeCase(t, 'record', { FAKE_NODE_MODE: 'exit' });
  if (value === undefined) delete env.VM_LATENCY_OFFSET;
  else env.VM_LATENCY_OFFSET = value;
  const run = runSupervisor(t, dir, vm, node, env);
  const { code } = await run.closed;
  const label = JSON.stringify(value);
  assert.equal(code, 0, `VM_LATENCY_OFFSET=${label}`);
  assert.match(
    read(env.FAKE_VM_LOG),
    new RegExp(`-search\\.latencyOffset=${expectedArg.replace('.', '\\.')}`),
    `VM_LATENCY_OFFSET=${label}`,
  );
  // 差分：Node 侧解析与 shell 实际参数必须同一结论。
  const parsed = parseLatencyOffset(value);
  assert.equal(parsed.seconds, expectedSeconds, `JS 秒数与 shell 不一致：${label}`);
  assert.equal(parsed.valid, !invalid, `JS 是否合法与 shell 不一致：${label}`);
  if (invalid) {
    assert.match(run.output(), /VM_LATENCY_OFFSET 延迟参数非法，已回退 10s/, label);
    if (value && !['10', '0s'].includes(value)) {
      assert.ok(!run.output().includes(value), `日志不得回显原始值：${label}`);
    }
  } else {
    assert.doesNotMatch(run.output(), /延迟参数非法/, `合法值不应告警：${label}`);
  }
}

async function assertVmEnabledCase(
  t: TestContext,
  [value, expectEnabled, expectInvalidLog]: VmEnabledCase,
) {
  const { dir, vm, node, env } = makeCase(t, 'record', { FAKE_NODE_MODE: 'exit' });
  if (value === undefined) delete env.VM_ENABLED;
  else env.VM_ENABLED = value;
  const run = runSupervisor(t, dir, vm, node, env);
  const { code } = await run.closed;
  const label = JSON.stringify(value);
  assert.equal(code, 0, `VM_ENABLED=${label}`);
  assert.equal(
    fs.existsSync(env.FAKE_VM_LOG),
    expectEnabled,
    `shell 是否启动 VM 与预期不一致：${label}`,
  );
  // 差分：Node 侧同一输入必须给出相同的启用结论。
  const parsed = parseVmEnabled(value);
  assert.equal(parsed.enabled, expectEnabled, `JS 启用结论与 shell 不一致：${label}`);
  assert.equal(parsed.valid, !expectInvalidLog, `JS 是否非法与 shell 日志不一致：${label}`);
  const jsConfig = readVmConfig({
    VM_URL: 'http://127.0.0.1:8428',
    ...(value === undefined ? {} : { VM_ENABLED: value }),
  });
  assert.equal(jsConfig.enabled, expectEnabled, `readVmConfig 与 shell 不一致：${label}`);
  if (expectEnabled) {
    assert.match(read(env.FAKE_VM_LOG), /^start /m, label);
  } else {
    assert.equal(
      fs.existsSync(path.join(env.DATA_DIR, 'victoriametrics')),
      false,
      `禁用时不得创建 VM 目录：${label}`,
    );
    assert.doesNotMatch(run.output(), /VM_ENABLED/, `禁用路径不应输出 VM_ENABLED 日志：${label}`);
  }
  if (expectInvalidLog) {
    assert.match(run.output(), /VM_ENABLED 值非法，按默认启用 VictoriaMetrics/, label);
    const categoryLine =
      run
        .output()
        .split('\n')
        .find((line) => line.includes('VM_ENABLED 值非法')) || '';
    if (String(value).length > 0) {
      assert.ok(!categoryLine.includes(String(value)), `类别日志不得回显原始值：${label}`);
    }
  } else if (value !== undefined) {
    assert.doesNotMatch(run.output(), /VM_ENABLED 值非法/, `合法值不应告警：${label}`);
  }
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
  const pidMatch = /pid (\d+)/.exec(read(env.FAKE_VM_LOG));
  assert.ok(pidMatch, 'VM 日志必须包含 pid');
  const pid = Number(pidMatch[1]);
  process.kill(pid, 'SIGTERM');
  await waitFor(() => run.output().includes('已退出（不自动重启）'));
  assert.equal(run.child.exitCode, null);
  assert.equal((read(env.FAKE_VM_LOG).match(/^start /gm) ?? []).length, 1);
  run.child.kill('SIGTERM');
  const { code } = await run.closed;
  assert.equal(code, 0);
});

test('Node 被 SIGKILL 时容器退出码 137，VM 随之终止', async (t) => {
  const { dir, vm, node, env } = makeCase(t);
  env.VM_LISTEN_ADDR = `127.0.0.1:${await freePort()}`;
  const run = runSupervisor(t, dir, vm, node, env);
  await waitFor(() => fs.existsSync(env.FAKE_NODE_LOG));
  const pidMatch = /start (\d+)/.exec(read(env.FAKE_NODE_LOG));
  assert.ok(pidMatch, 'Node 日志必须包含 pid');
  const pid = Number(pidMatch[1]);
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

test('VM 延迟参数：ASCII 空白 trim 后透传，非 ASCII 空白/非法值回退 10s 且只记类别', async (t) => {
  for (const entry of LATENCY_CASES) await assertLatencyCase(t, entry);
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

test('VM_ENABLED：ASCII trim 后仅 1/0 有效，两侧一致；空/非法按默认启用并只记类别', async (t) => {
  for (const entry of VM_ENABLED_CASES) await assertVmEnabledCase(t, entry);
});
