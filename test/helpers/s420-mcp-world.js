/* S4-20 C1 公共 world：临时 DATA_DIR、假 spawn / kill / 时钟、合成秘密登记与回环 recorder。
 * 只经 base 公共入口观察行为（三个根门面 + upstream-http 既有导出 + HTTP 端点），
 * 不 import 未来私有目录；断言失败消息只输出头名/键名/长度，不输出敏感值。 */
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { syncBuiltinESMExports } from 'node:module';

const previous = {
  dataDir: process.env.DATA_DIR,
  scheduler: process.env.SUB_DECK_HOLIDAY_SCHEDULER,
  spawn: childProcess.spawn,
  kill: process.kill,
  now: Date.now,
  fetch: globalThis.fetch,
};

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s420-mcp-'), {
  mode: 0o700,
});
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

/* ---------------------------- 合成秘密登记 ---------------------------- */

const secrets = new Map();

export function secret(label) {
  const value = `s420-${label}-${secrets.size.toString(36)}-3f9c1d`;
  secrets.set(value, `[S420_${label.toUpperCase()}]`);
  return value;
}

export function registerSecret(value, label) {
  if (typeof value === 'string' && value) secrets.set(value, `[S420_${label.toUpperCase()}]`);
}

function redactText(text) {
  let output = String(text).split(dataDir).join('[S420_DATA_DIR]');
  for (const [marker, replacement] of secrets) {
    output = output.split(marker).join(replacement);
  }
  return output
    .replace(/\bsk-[A-Za-z0-9]{48}\b/g, '[S420_TOKEN]')
    .replace(/\bsk-[A-Za-z0-9]{9}\b/g, '[S420_PREFIX12]')
    .replace(/sdk_[0-9a-f]{8}_[0-9a-f]{48}/g, '[S420_TOKEN]')
    .replace(/sdk_[0-9a-f]{8}/g, '[S420_PREFIX12]')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '[S420_ISO]');
}

/** 递归脱敏：deepEqual 前投影、失败消息兜底、快照落盘前统一走这里。 */
export function redactSecrets(value) {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(redactSecrets);
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [redactText(key), redactSecrets(item)]),
  );
}

/** 敏感值断言：值绝不进入断言消息，只输出布尔/键名。 */
export function assertNoSecretLeak(value, label) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const marker of secrets.keys()) {
    if (text.includes(marker)) {
      assertFailSecret(label, '包含未登记脱敏的合成秘密');
    }
  }
}

function assertFailSecret(label, reason) {
  assert.fail(`${label}: ${reason}（值已抑制）`);
}

/* ------------------------------ 假 spawn ------------------------------ */

export const spawnCalls = [];

/** 替换 node:child_process.spawn；factory(command, args, options) 返回假 child。 */
export function installFakeSpawn(factory) {
  spawnCalls.length = 0;
  childProcess.spawn = (command, args, options) => {
    const child = factory(command, args, options);
    spawnCalls.push({ command, args, options, child });
    return child;
  };
  syncBuiltinESMExports();
}

export function restoreSpawn() {
  childProcess.spawn = previous.spawn;
  syncBuiltinESMExports();
}

export function spawnCount() {
  return spawnCalls.length;
}

/** 假 ChildProcess：EventEmitter + PassThrough 三管道 + 可编程应答/退出/kill 记录。 */
export function createFakeChild({ pid = 424242, behavior } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.killed = false;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killLog = [];
  child.kill = (signal) => {
    child.killLog.push(String(signal || 'SIGTERM'));
    child.killed = true;
    return true;
  };
  child.reply = (payload) => {
    child.stdout.write(`${JSON.stringify(payload)}\n`);
  };
  child.pendingCalls = [];
  child.emitExit = (code = 0) => {
    child.exitCode = code;
    child.emit('exit', code, null);
  };
  let buffer = '';
  let responder = null;
  child.setResponder = (fn) => {
    responder = fn;
  };
  child.stdin.setEncoding('utf8');
  child.stdin.on('data', (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message && responder) responder(message, child);
      else if (message && message.method === 'tools/call') child.pendingCalls.push(message);
    }
  });
  if (behavior) behavior(child);
  return child;
}

export const INIT_RESULT = {
  protocolVersion: '2025-06-18',
  capabilities: { tools: {} },
  serverInfo: { name: 's420-fake', version: '1.0.0' },
};

export const FAKE_TOOLS = [
  { name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: {} } },
  { name: 'sum', description: 'Sum', inputSchema: { type: 'object', properties: {} } },
  { name: 'info', description: 'Info', inputSchema: { type: 'object', properties: {} } },
];

/** 标准应答器：initialize/tools/list 立即回，tools/call 挂起进 pendingCalls。 */
export function standardResponder(child) {
  child.setResponder((message) => {
    if (message.id === undefined) return;
    if (message.method === 'initialize') {
      child.reply({ jsonrpc: '2.0', id: message.id, result: INIT_RESULT });
      return;
    }
    if (message.method === 'tools/list') {
      child.reply({ jsonrpc: '2.0', id: message.id, result: { tools: FAKE_TOOLS } });
      return;
    }
    if (message.method === 'tools/call') child.pendingCalls.push(message);
  });
}

/* ---------------------------- process.kill 桩 ---------------------------- */

export const killCalls = [];

export function installKillStub(impl) {
  killCalls.length = 0;
  process.kill = (pid, signal) => {
    killCalls.push({ pid, signal: String(signal || 'SIGTERM') });
    if (impl) return impl(pid, signal);
    return true;
  };
}

/** SIGTERM 打到假 child 时模拟真实子进程退出（避免 2s SIGKILL 兜底误伤后续断言）。 */
export function installAutoExitKillStub() {
  installKillStub((pid, signal) => {
    if (signal !== 'SIGTERM') return true;
    const target = spawnCalls
      .map((call) => call.child)
      .find((child) => child && child.pid === Math.abs(Number(pid)));
    if (target) setTimeout(() => target.emitExit(0), 5);
    return true;
  });
}

export function restoreKill() {
  process.kill = previous.kill;
}

/** 真实探测 pid 是否已退出（绕过 kill 桩，signal 0 不发送信号）。 */
export function pidAlive(pid) {
  try {
    previous.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitFor(predicate, timeoutMs, message) {
  const deadline = previous.now() + timeoutMs;
  while (previous.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(message);
}

/* ------------------------------- 时钟 ------------------------------- */

/** 在 run 期间把 Date.now 前移 shiftMs（冷却/到期判定用，不真实等待）。 */
export async function withShiftedClock(shiftMs, run) {
  Date.now = () => previous.now() + shiftMs;
  try {
    return await run();
  } finally {
    Date.now = previous.now;
  }
}

/* ---------------------------- 回环 recorder ---------------------------- */

export async function readBody(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
}

/** 起一个回环 http recorder：每个请求记录 {server,method,path,headers,body} 后交给 handler。 */
export async function startRecorder(name, handler, { host = '127.0.0.1', port = 0 } = {}) {
  const hits = [];
  const server = http.createServer(async (req, res) => {
    const body = req.method === 'GET' ? '' : await readBody(req);
    const hit = {
      server: name,
      method: req.method,
      path: req.url,
      headers: { ...req.headers },
      body,
    };
    hits.push(hit);
    try {
      await handler(req, res, hit);
    } catch {
      res.destroy();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const actualPort = server.address().port;
  return {
    hits,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

export function rpcMessage(hit) {
  try {
    return JSON.parse(hit.body);
  } catch {
    return null;
  }
}

/* ------------------------------ 清理 ------------------------------ */

export async function closeWorld() {
  restoreSpawn();
  restoreKill();
  globalThis.fetch = previous.fetch;
  Date.now = previous.now;
  try {
    const { db } = await import('../src/db.js');
    db.close();
  } catch {
    /* 尚未打开或已关闭 */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  for (const [key, value] of [
    ['DATA_DIR', previous.dataDir],
    ['SUB_DECK_HOLIDAY_SCHEDULER', previous.scheduler],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
