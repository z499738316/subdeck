import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  FAKE_TOOLS,
  INIT_RESULT,
  closeWorld,
  createFakeChild,
  dataDir,
  installAutoExitKillStub,
  installFakeSpawn,
  installKillStub,
  killCalls,
  pidAlive,
  restoreKill,
  restoreSpawn,
  spawnCalls,
  standardResponder,
  waitFor,
  withShiftedClock,
} from './helpers/s420-mcp-world.js';

/*
 * S4-20 C1 矩阵②：stdio cwd / 环境白名单 / 并发 / 串行锁 / 冷却 / 进程组清理。
 *
 * - 结构断言（spawn 选项 / env 白名单 / kill 信号目标）用假 spawn + process.kill 桩；
 * - 行为断言（串行锁 / 崩溃 / 冷却 / SIGKILL 升级 / 进程组传播）按裁决 06-decision-01
 *   用固定合成 Node fixture 真实 spawn（临时 DATA_DIR 内临时脚本，零网络外呼）；
 * - 全部临时 DATA_DIR；结束后清理进程与临时文件；断言不输出敏感值。
 */

const {
  MCP_STDIO_MAX_CONCURRENCY,
  MCP_STDIO_MAX_RESTARTS,
  MCP_STDIO_RESTART_COOLDOWN_MS,
  callUpstreamTool,
  checkUpstream,
} = await import('../src/mcp-upstream.js');
const { db } = await import('../src/db.js');

const fixturesDir = path.join(dataDir, 's420-stdio-fixtures');
fs.mkdirSync(fixturesDir, { recursive: true });
const spawnPids = [];

test.after(async () => {
  restoreSpawn();
  restoreKill();
  for (const pid of spawnPids) {
    if (pidAlive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* 已退出 */
      }
    }
  }
  try {
    db.close();
  } catch {
    /* already closed */
  }
  await closeWorld();
});

/* --------------------------- 合成 fixture 脚本 --------------------------- */

function writeFixture(name, source) {
  const filePath = path.join(fixturesDir, name);
  fs.writeFileSync(filePath, source, { mode: 0o600 });
  return filePath;
}

const INIT_LITERAL = JSON.stringify(INIT_RESULT);

const LOCK_SCRIPT = `
import fs from 'node:fs';
const logPath = process.argv[2];
const delayMs = Number(process.argv[3] || 150);
function log(line) { fs.appendFileSync(logPath, line + '\\n'); }
log('START ' + process.pid);
process.on('SIGTERM', () => { log('END ' + process.pid); process.exit(0); });
const TOOLS = [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object' } }];
process.stdin.setEncoding('utf8');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf('\\n');
  while (index !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\\n');
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.id === undefined) continue;
    if (message.method === 'initialize') {
      setTimeout(() => process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: message.id, result: ${INIT_LITERAL},
      }) + '\\n'), delayMs);
      continue;
    }
    if (message.method === 'tools/list') {
      setTimeout(() => process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: message.id, result: { tools: TOOLS },
      }) + '\\n'), delayMs);
    }
  }
});
`;

const CRASH_SCRIPT = `
import fs from 'node:fs';
fs.appendFileSync(process.argv[2], 'START ' + process.pid + '\\n');
process.exit(3);
`;

const AFTER_INIT_CRASH_SCRIPT = `
import fs from 'node:fs';
fs.appendFileSync(process.argv[2], 'START ' + process.pid + '\\n');
const pidFile = process.argv[3];
process.stdin.setEncoding('utf8');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf('\\n');
  while (index !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\\n');
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.id === undefined || message.method !== 'initialize') continue;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: message.id, result: ${INIT_LITERAL},
    }) + '\\n');
    setTimeout(() => {
      if (pidFile) fs.writeFileSync(pidFile, String(process.pid));
      process.exit(3);
    }, 30);
  }
});
`;

const IGNORE_SIGTERM_SCRIPT = `
import fs from 'node:fs';
process.on('SIGTERM', () => { /* 故意忽略：验证 2s 后 SIGKILL 兜底 */ });
fs.writeFileSync(process.argv[2], String(process.pid));
process.stdin.setEncoding('utf8');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf('\\n');
  while (index !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\\n');
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.id === undefined || message.method !== 'initialize') continue;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: message.id, result: ${INIT_LITERAL},
    }) + '\\n');
  }
});
`;

const GRANDCHILD_SCRIPT = `
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const pidFile = process.argv[2];
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], {
  stdio: 'ignore',
});
fs.writeFileSync(pidFile, String(grandchild.pid));
process.on('SIGTERM', () => process.exit(0));
process.stdin.setEncoding('utf8');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf('\\n');
  while (index !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\\n');
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.id === undefined || message.method !== 'initialize') continue;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: message.id, result: ${INIT_LITERAL},
    }) + '\\n');
  }
});
`;

/* ------------------------------ 小工具 ------------------------------ */

function stdioRow(config) {
  return { transport: 'stdio', config };
}

async function settle(promise) {
  try {
    return { value: await promise, error: null };
  } catch (error) {
    return { value: null, error };
  }
}

function replyCall(child, text = 'ok') {
  const message = child.pendingCalls[0];
  assert.ok(message, '假 child 应收到 tools/call');
  child.reply({
    jsonrpc: '2.0',
    id: message.id,
    result: { content: [{ type: 'text', text }] },
  });
}

/** 断言失败也必须收尾：回放挂起的 tools/call 并等待所有在途调用结束，释放并发 slot。 */
async function drainFakeSessions(promises) {
  for (const call of spawnCalls) {
    if (call.child && call.child.pendingCalls.length) {
      try {
        replyCall(call.child, 'drain');
      } catch {
        /* 已失败 */
      }
    }
  }
  await Promise.all(promises.map((promise) => Promise.resolve(promise).catch(() => null)));
}

function logLines(logPath) {
  return fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
}

/** 立即挂上 fulfilled/rejected 处理：避免断言中途失败时出现未处理拒绝拖垮后续测试。 */
function track(calls, promise) {
  const outcome = promise.then(
    (value) => ({ status: 'fulfilled', value }),
    (reason) => ({ status: 'rejected', reason }),
  );
  calls.push(outcome);
  return outcome;
}

/* --------------------------- 结构：cwd / env / spawn --------------------------- */

test('stdio 默认 cwd=mcp-work(realpath)、spawn 选项固定、env 恰为白名单四键', async () => {
  installFakeSpawn(() => {
    const child = createFakeChild({ pid: 424201 });
    standardResponder(child);
    return child;
  });
  installAutoExitKillStub();
  const canaryKey = 'S420_STDIO_CANARY';
  const previousCanary = process.env[canaryKey];
  process.env[canaryKey] = 's420-canary-value';
  const calls = [];
  try {
    const outcome = track(
      calls,
      callUpstreamTool(stdioRow({ command: 's420-fake-cmd' }), 'echo', {}, { timeoutMs: 8000 }),
    );
    await waitFor(
      () => spawnCalls.length === 1 && spawnCalls[0].child.pendingCalls.length > 0,
      5000,
      '应完成握手并挂起 tools/call',
    );
    const call = spawnCalls[0];
    assert.equal(call.command, 's420-fake-cmd');
    assert.deepEqual(call.args, []);
    const workDir = path.join(dataDir, 'mcp-work');
    assert.equal(fs.existsSync(workDir), true, '默认 cwd 目录应被创建');
    assert.equal(call.options.cwd, fs.realpathSync(workDir), 'cwd 必须是 realpath 结果');
    assert.equal(call.options.shell, false);
    assert.equal(call.options.detached, true);
    assert.deepEqual(call.options.stdio, ['pipe', 'pipe', 'pipe']);
    const expectedEnv = {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: path.join(dataDir, 'mcp-home'),
      LANG: 'C.UTF-8',
      TZ: process.env.TZ || 'UTC',
    };
    assert.deepEqual(call.options.env, expectedEnv, 'env 必须恰为白名单，不继承进程环境');
    assert.equal(fs.existsSync(expectedEnv.HOME), true, 'HOME 目录应被创建');
    replyCall(call.child);
    const result = await outcome;
    assert.equal(result.status, 'fulfilled');
    assert.deepEqual(result.value, { content: [{ type: 'text', text: 'ok' }] });
  } finally {
    await drainFakeSessions(calls);
    if (previousCanary === undefined) delete process.env[canaryKey];
    else process.env[canaryKey] = previousCanary;
    restoreSpawn();
    restoreKill();
  }
});

test('stdio config.env 后写覆盖白名单键并追加新键，仍不继承进程环境', async () => {
  installFakeSpawn(() => {
    const child = createFakeChild({ pid: 424202 });
    standardResponder(child);
    return child;
  });
  installAutoExitKillStub();
  const calls = [];
  try {
    const row = stdioRow({
      command: 's420-fake-cmd-env',
      env: [
        { key: 'PATH', value: '/s420/custom/bin' },
        { key: 'S420_EXTRA', value: 'yes' },
      ],
    });
    const outcome = track(calls, callUpstreamTool(row, 'echo', {}, { timeoutMs: 8000 }));
    await waitFor(
      () => spawnCalls.length === 1 && spawnCalls[0].child.pendingCalls.length > 0,
      5000,
      '应完成握手并挂起 tools/call',
    );
    assert.deepEqual(spawnCalls[0].options.env, {
      PATH: '/s420/custom/bin',
      HOME: path.join(dataDir, 'mcp-home'),
      LANG: 'C.UTF-8',
      TZ: process.env.TZ || 'UTC',
      S420_EXTRA: 'yes',
    });
    replyCall(spawnCalls[0].child);
    assert.equal((await outcome).status, 'fulfilled');
  } finally {
    await drainFakeSessions(calls);
    restoreSpawn();
    restoreKill();
  }
});

test('stdio cwd 判定：不存在/超出 DATA_DIR/非目录三拒绝 + 符号链接 realpath 归一（不 spawn）', async () => {
  installFakeSpawn(() => {
    const child = createFakeChild({ pid: 424203 });
    standardResponder(child);
    return child;
  });
  installAutoExitKillStub();
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s420-outside-'));
  const plainFile = path.join(dataDir, 's420-plain-file');
  fs.writeFileSync(plainFile, 'not-a-dir');
  const insideTarget = path.join(dataDir, 's420-inside-target');
  fs.mkdirSync(insideTarget);
  const linkInside = path.join(dataDir, 's420-link-inside');
  fs.symlinkSync(insideTarget, linkInside);
  const linkOutside = path.join(dataDir, 's420-link-outside');
  fs.symlinkSync(outsideDir, linkOutside);
  const cases = [
    { cwd: path.join(dataDir, 's420-missing'), error: 'stdio cwd 不存在' },
    { cwd: outsideDir, error: 'stdio cwd 超出数据目录' },
    { cwd: plainFile, error: 'stdio cwd 不是目录' },
    { cwd: linkOutside, error: 'stdio cwd 超出数据目录' },
  ];
  try {
    for (const item of cases) {
      const result = await checkUpstream(stdioRow({ command: 's420-fake-cmd-cwd', cwd: item.cwd }));
      assert.equal(result.status, 'bad', item.error);
      assert.equal(result.errorCode, 'upstream_unavailable');
      assert.equal(result.error, item.error);
      assert.deepEqual(Object.keys(result), [
        'durationMs',
        'status',
        'tools',
        'toolCount',
        'error',
        'errorCode',
        'sessionReclaim',
      ]);
    }
    assert.equal(spawnCalls.length, 0, 'cwd 解析失败必须在 spawn 之前拒绝');
    const allowed = await checkUpstream(
      stdioRow({ command: 's420-fake-cmd-cwd-ok', cwd: linkInside }),
    );
    assert.equal(allowed.status, 'on');
    assert.deepEqual(
      allowed.tools.map((tool) => tool.name),
      [...FAKE_TOOLS.map((tool) => tool.name)].sort(),
    );
    assert.equal(spawnCalls.length, 1, '指向 DATA_DIR 内的符号链接应放行');
    assert.equal(spawnCalls[0].options.cwd, fs.realpathSync(insideTarget), '传入的必须是 realpath');
  } finally {
    await drainFakeSessions([]);
    fs.rmSync(outsideDir, { recursive: true, force: true });
    restoreSpawn();
    restoreKill();
  }
});

/* --------------------------- 结构：并发 / 串行锁 --------------------------- */

test('stdio 并发上限 8：第 9 个不同上游立即拒绝，会话结束后 slot 释放', async () => {
  installFakeSpawn(() => {
    const child = createFakeChild({ pid: 424210 + spawnCalls.length });
    standardResponder(child);
    return child;
  });
  installAutoExitKillStub();
  const calls = [];
  try {
    assert.equal(MCP_STDIO_MAX_CONCURRENCY, 8);
    const rows = Array.from({ length: 9 }, (_, index) =>
      stdioRow({ command: `s420-fake-conc-${index}` }),
    );
    for (const row of rows) {
      track(calls, callUpstreamTool(row, 'echo', {}, { timeoutMs: 8000 }));
    }
    await waitFor(
      () =>
        spawnCalls.length === 8 && spawnCalls.every((call) => call.child.pendingCalls.length > 0),
      5000,
      '前 8 个上游应完成握手并挂起 tools/call',
    );
    for (const call of spawnCalls) replyCall(call.child);
    const outcomes = await Promise.all(calls);
    const rejected = outcomes.filter((item) => item.status === 'rejected');
    assert.equal(rejected.length, 1, '只有第 9 个调用被拒绝');
    assert.equal(rejected[0].reason.code, 'upstream_unavailable');
    assert.equal(rejected[0].reason.message, 'stdio 并发已达上限');
    assert.equal(
      outcomes.findIndex((item) => item.status === 'rejected'),
      8,
      '被拒绝的必须是第 9 个调用',
    );
    assert.equal(outcomes.filter((item) => item.status === 'fulfilled').length, 8);
    const releaseOutcome = track(
      calls,
      callUpstreamTool(
        stdioRow({ command: 's420-fake-conc-release' }),
        'echo',
        {},
        { timeoutMs: 8000 },
      ),
    );
    await waitFor(() => spawnCalls.length === 9, 5000, 'slot 释放后应放行新会话');
    replyCall(spawnCalls[8].child);
    const release = await releaseOutcome;
    assert.equal(release.status, 'fulfilled');
  } finally {
    await drainFakeSessions(calls);
    restoreSpawn();
    restoreKill();
  }
});

test('stdio 同上游串行锁：第二个调用等第一个完整结束后才 spawn；不同上游不互斥', async () => {
  installFakeSpawn(() => {
    const child = createFakeChild({ pid: 424230 + spawnCalls.length });
    standardResponder(child);
    return child;
  });
  installAutoExitKillStub();
  const calls = [];
  try {
    const row = stdioRow({ command: 's420-fake-lock' });
    const firstOutcome = track(calls, callUpstreamTool(row, 'echo', {}, { timeoutMs: 8000 }));
    const secondOutcome = track(
      calls,
      callUpstreamTool({ ...row }, 'echo', {}, { timeoutMs: 8000 }),
    );
    await waitFor(
      () => spawnCalls.length === 1 && spawnCalls[0].child.pendingCalls.length > 0,
      5000,
      '第一个调用应先建立会话',
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(spawnCalls.length, 1, '同上游第二个调用不得提前 spawn');
    replyCall(spawnCalls[0].child);
    assert.equal((await firstOutcome).status, 'fulfilled');
    await waitFor(
      () => spawnCalls.length === 2 && spawnCalls[1].child.pendingCalls.length > 0,
      5000,
      '第一个会话结束后第二个才 spawn',
    );
    replyCall(spawnCalls[1].child);
    assert.equal((await secondOutcome).status, 'fulfilled');

    const otherA = track(
      calls,
      callUpstreamTool(stdioRow({ command: 's420-fake-lock-x' }), 'echo', {}, { timeoutMs: 8000 }),
    );
    const otherB = track(
      calls,
      callUpstreamTool(stdioRow({ command: 's420-fake-lock-y' }), 'echo', {}, { timeoutMs: 8000 }),
    );
    await waitFor(
      () =>
        spawnCalls.length === 4 &&
        spawnCalls.slice(2).every((call) => call.child.pendingCalls.length > 0),
      5000,
      '不同上游应并行 spawn',
    );
    replyCall(spawnCalls[2].child);
    replyCall(spawnCalls[3].child);
    assert.equal(
      (await Promise.all([otherA, otherB])).every((item) => item.status === 'fulfilled'),
      true,
    );
  } finally {
    await drainFakeSessions(calls);
    restoreSpawn();
    restoreKill();
  }
});

/* --------------------------- 结构：kill 信号目标 --------------------------- */

test('stdio kill：SIGTERM 打到进程组（负 pid），slot 释放；process.kill 失败回落 child.kill', async () => {
  installFakeSpawn(() => {
    const child = createFakeChild({ pid: 424250 });
    standardResponder(child);
    return child;
  });
  const calls = [];
  try {
    installKillStub();
    const timeout = await settle(
      callUpstreamTool(stdioRow({ command: 's420-fake-kill' }), 'echo', {}, { timeoutMs: 1200 }),
    );
    assert.equal(timeout.error.code, 'upstream_timeout');
    assert.equal(timeout.error.message, 'stdio 调用超时');
    assert.deepEqual(
      killCalls.filter((item) => item.signal === 'SIGTERM'),
      [{ pid: -424250, signal: 'SIGTERM' }],
      'SIGTERM 必须发给进程组（负 pid）',
    );
    assert.equal(spawnCalls[0].child.killLog.length, 0, 'process.kill 成功时不得回落 child.kill');
    spawnCalls[0].child.emitExit(0);
    const nextOutcome = track(
      calls,
      callUpstreamTool(stdioRow({ command: 's420-fake-kill-2' }), 'echo', {}, { timeoutMs: 8000 }),
    );
    await waitFor(
      () => spawnCalls.length === 2 && spawnCalls[1].child.pendingCalls.length > 0,
      5000,
      'kill 后 slot 应释放',
    );
    replyCall(spawnCalls[1].child);
    assert.equal((await nextOutcome).status, 'fulfilled');

    installKillStub(() => {
      throw new Error('ESRCH');
    });
    const fallback = await settle(
      callUpstreamTool(stdioRow({ command: 's420-fake-kill-3' }), 'echo', {}, { timeoutMs: 1200 }),
    );
    assert.equal(fallback.error.code, 'upstream_timeout');
    const child = spawnCalls[2].child;
    assert.deepEqual(child.killLog, ['SIGTERM'], 'process.kill 抛错时必须回落 child.kill(SIGTERM)');
    child.emitExit(0);
  } finally {
    await drainFakeSessions(calls);
    restoreSpawn();
    restoreKill();
  }
});

test('stdio 调用超时不计入冷却：第 4 次调用仍正常 spawn', async () => {
  installFakeSpawn(() => {
    const child = createFakeChild({ pid: 424260 + spawnCalls.length });
    standardResponder(child);
    return child;
  });
  installAutoExitKillStub();
  const calls = [];
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const row = stdioRow({ command: 's420-fake-timeout' });
      const result = await settle(callUpstreamTool(row, 'echo', {}, { timeoutMs: 1200 }));
      assert.equal(result.error.code, 'upstream_timeout', `第 ${attempt + 1} 次应超时`);
      assert.equal(spawnCalls.length, attempt + 1, '每次调用都应 spawn');
    }
    const fourthOutcome = track(
      calls,
      callUpstreamTool(stdioRow({ command: 's420-fake-timeout' }), 'echo', {}, { timeoutMs: 8000 }),
    );
    await waitFor(
      () => spawnCalls.length === 4 && spawnCalls[3].child.pendingCalls.length > 0,
      5000,
      '超时不计入冷却：第 4 次应重新 spawn',
    );
    replyCall(spawnCalls[3].child);
    const fourth = await fourthOutcome;
    assert.equal(fourth.status, 'fulfilled');
    assert.deepEqual(fourth.value, { content: [{ type: 'text', text: 'ok' }] });
  } finally {
    await drainFakeSessions(calls);
    restoreSpawn();
    restoreKill();
  }
});

test('stdio 超大输出不计入冷却：下一次调用仍正常 spawn', async () => {
  const hugeChild = createFakeChild({ pid: 424270 });
  installFakeSpawn(() => hugeChild);
  installAutoExitKillStub();
  const calls = [];
  try {
    hugeChild.setResponder((message) => {
      if (message.id === undefined) return;
      if (message.method === 'initialize') {
        hugeChild.reply({ jsonrpc: '2.0', id: message.id, result: INIT_RESULT });
        return;
      }
      if (message.method === 'tools/call') {
        hugeChild.stdout.write(`${'x'.repeat(1024 * 1024 + 64)}\n`);
      }
    });
    const huge = await settle(
      callUpstreamTool(stdioRow({ command: 's420-fake-huge' }), 'echo', {}, { timeoutMs: 8000 }),
    );
    assert.equal(huge.error.code, 'upstream_output_too_large');
    assert.equal(huge.error.message, 'stdio 输出超过 1 MB');
    // 换新假 child：hugeChild 的 kill 已安排 emitExit，复用会与下一个会话竞态。
    installFakeSpawn(() => {
      const child = createFakeChild({ pid: 424271 + spawnCalls.length });
      standardResponder(child);
      return child;
    });
    const afterHugeOutcome = track(
      calls,
      callUpstreamTool(stdioRow({ command: 's420-fake-huge-2' }), 'echo', {}, { timeoutMs: 8000 }),
    );
    await waitFor(
      () => spawnCalls.length === 1 && spawnCalls[0].child.pendingCalls.length > 0,
      5000,
      '超大输出不计入冷却：下一次应 spawn',
    );
    replyCall(spawnCalls[0].child);
    const afterHuge = await afterHugeOutcome;
    assert.equal(afterHuge.status, 'fulfilled');
    assert.deepEqual(afterHuge.value, { content: [{ type: 'text', text: 'ok' }] });
  } finally {
    await drainFakeSessions(calls);
    restoreSpawn();
    restoreKill();
  }
});

/* --------------------------- 行为：真实合成 fixture --------------------------- */

test('stdio 同上游串行锁（真实进程）：START/END 严格不重叠', async () => {
  const logPath = path.join(fixturesDir, 'lock.log');
  const script = writeFixture('lock.mjs', LOCK_SCRIPT);
  const row = stdioRow({
    command: process.execPath,
    args: [script, logPath, '150'],
  });
  const started = Date.now();
  const [one, two] = await Promise.all([checkUpstream(row), checkUpstream({ ...row })]);
  const elapsed = Date.now() - started;
  assert.equal(one.status, 'on');
  assert.equal(two.status, 'on');
  assert.ok(elapsed >= 280, `两个会话应串行执行（${elapsed}ms）`);
  const lines = logLines(logPath);
  assert.equal(lines.length, 4, lines.join(' | '));
  const [startOne, endOne, startTwo, endTwo] = lines;
  assert.match(startOne, /^START \d+$/);
  assert.match(startTwo, /^START \d+$/);
  assert.equal(endOne, `END ${startOne.slice('START '.length)}`);
  assert.equal(endTwo, `END ${startTwo.slice('START '.length)}`);
  assert.notEqual(startOne, startTwo);
});

test('stdio 连续 3 次启动失败进入 30s 冷却：第 4 次不 spawn 快速失败，冷却结束恢复', async () => {
  assert.equal(MCP_STDIO_MAX_RESTARTS, 3);
  assert.equal(MCP_STDIO_RESTART_COOLDOWN_MS, 30_000);
  const logPath = path.join(fixturesDir, 'crash.log');
  const script = writeFixture('crash.mjs', CRASH_SCRIPT);
  const row = stdioRow({ command: process.execPath, args: [script, logPath] });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await checkUpstream(row);
    assert.equal(result.status, 'bad');
    assert.equal(result.errorCode, 'upstream_unavailable');
  }
  assert.equal(logLines(logPath).length, 3);
  const started = Date.now();
  const cooled = await checkUpstream(row);
  assert.equal(cooled.status, 'bad');
  assert.equal(cooled.error, '该 stdio 上游连续启动失败，已暂停，请稍后重试');
  assert.ok(Date.now() - started < 1000, '冷却期应快速失败，不等待 30s');
  assert.equal(logLines(logPath).length, 3, '冷却期不得再 spawn');
  const recovered = await withShiftedClock(MCP_STDIO_RESTART_COOLDOWN_MS + 1, () =>
    checkUpstream(row),
  );
  assert.equal(recovered.status, 'bad', '恢复后应重新 spawn（仍崩溃但错误不再是冷却文案）');
  assert.notEqual(recovered.error, '该 stdio 上游连续启动失败，已暂停，请稍后重试');
  assert.equal(logLines(logPath).length, 4, '冷却结束后应恢复 spawn 并清零计数');
});

test('stdio initialize 后进程崩溃：调用失败但下一次 initialize 成功即清零计数（现状锁定）', async () => {
  /*
   * base 现状：openSession 在 initialize 成功后调用 recordStdioSuccess 清零连续失败
   * 计数（src/mcp-upstream.js 注释「initialize 成功即视为一次成功启动」）；调用期
   * 崩溃经 reportCrash 记 1 次失败，但下一次调用的成功握手会再次清零，因此「答完
   * initialize 后退出」不会累积到冷却。与 prep/test-plan §1.2 的假设不同，此处按
   * base 实际行为锁定，不修生产（差异记录在 03-dev.md）。
   */
  const logPath = path.join(fixturesDir, 'after-init-crash.log');
  const pidFile = path.join(fixturesDir, 'after-init-crash.pid');
  const script = writeFixture('after-init-crash.mjs', AFTER_INIT_CRASH_SCRIPT);
  const row = stdioRow({ command: process.execPath, args: [script, logPath, pidFile] });
  const collectPid = () => {
    if (!fs.existsSync(pidFile)) return;
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    if (Number.isInteger(pid) && pid > 0) spawnPids.push(pid);
    fs.rmSync(pidFile, { force: true });
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await settle(callUpstreamTool(row, 'echo', {}, { timeoutMs: 8000 }));
    assert.equal(result.error.code, 'upstream_unavailable');
    assert.equal(result.error.message, 'stdio 进程已退出');
    collectPid();
  }
  assert.equal(logLines(logPath).length, 3);
  const fourth = await settle(callUpstreamTool(row, 'echo', {}, { timeoutMs: 8000 }));
  assert.equal(fourth.error.code, 'upstream_unavailable');
  assert.equal(fourth.error.message, 'stdio 进程已退出', '第 4 次应重新 spawn 而不是冷却文案');
  assert.equal(logLines(logPath).length, 4, '成功握手清零计数：第 4 次仍应 spawn');
  collectPid();
});

test('stdio 忽略 SIGTERM：2s 后 SIGKILL 兜底回收进程', async () => {
  const pidFile = path.join(fixturesDir, 'ignore-sigterm.pid');
  const script = writeFixture('ignore-sigterm.mjs', IGNORE_SIGTERM_SCRIPT);
  const row = stdioRow({ command: process.execPath, args: [script, pidFile] });
  const result = await settle(callUpstreamTool(row, 'echo', {}, { timeoutMs: 1200 }));
  assert.equal(result.error.code, 'upstream_timeout');
  await waitFor(() => fs.existsSync(pidFile), 3000, 'fixture 应写入 pid 文件');
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  spawnPids.push(pid);
  assert.ok(Number.isInteger(pid) && pid > 0);
  await waitFor(() => !pidAlive(pid), 6000, '忽略 SIGTERM 的进程应在 2s SIGKILL 兜底后退出');
});

test('stdio 进程组清理：SIGTERM 同时终止同组孙进程', async () => {
  const pidFile = path.join(fixturesDir, 'grandchild.pid');
  const script = writeFixture('grandchild.mjs', GRANDCHILD_SCRIPT);
  const row = stdioRow({ command: process.execPath, args: [script, pidFile] });
  const result = await settle(callUpstreamTool(row, 'echo', {}, { timeoutMs: 1200 }));
  assert.equal(result.error.code, 'upstream_timeout');
  await waitFor(() => fs.existsSync(pidFile), 3000, 'fixture 应写入孙进程 pid');
  const grandchildPid = Number(fs.readFileSync(pidFile, 'utf8'));
  spawnPids.push(grandchildPid);
  assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
  await waitFor(() => !pidAlive(grandchildPid), 4000, '孙进程应随进程组 SIGTERM 一起退出');
});
