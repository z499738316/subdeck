import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * MCP 上游韧性测试（测试返工：D-02 / D-05 / D-06 / D-07）
 * - 健康检查 warn/bad 语义与工具名冲突；
 * - stdio 同上游并发上限 1、重启上限/冷却；
 * - SSE 调用内断线重连（Last-Event-ID）与重连耗尽；
 * - SSE endpoint 事件 SSRF 复检。
 *
 * 全部使用临时 DATA_DIR + 127.0.0.1 随机端口，不依赖外网。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-upstream-resilience-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const stdioFixture = path.join(dataDir, 'mcp-mock-stdio.mjs');
fs.copyFileSync(path.join(root, 'test/fixtures/mcp-mock-stdio.mjs'), stdioFixture);

const {
  checkUpstream,
  fetchUpstreamTools,
  callUpstreamTool,
  normalizeUpstreamTools,
  SseSession,
  MCP_STDIO_MAX_RESTARTS,
  MCP_STDIO_RESTART_COOLDOWN_MS,
  MCP_SSE_MAX_RECONNECTS,
} = await import('../src/mcp-upstream.js');
const { db } = await import('../src/db.js');

const stdioMarkers = [];

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  for (const marker of stdioMarkers) {
    try {
      const listing = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
      for (const line of listing.split('\n')) {
        if (!line.includes(stdioFixture) || !line.includes(marker)) continue;
        const pid = Number(line.trim().split(/\s+/)[0]);
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            /* ignore */
          }
        }
      }
    } catch {
      /* ignore */
    }
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ------------------------------ 测试工具 ------------------------------ */

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
}

async function startHttpServer(handler) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function sendJson(res, payload, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function httpRow(url) {
  return {
    transport: 'http',
    config: { url, headers: [], allowPrivate: true },
  };
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

/* ------------------------------- D-02 -------------------------------- */

test('D-02 健康检查：initialize 成功但 tools/list 失败为 warn；连接/initialize 失败为 bad', async () => {
  const mock = await startHttpServer(async (req, res) => {
    const message = JSON.parse(await readBody(req));
    if (message.method === 'initialize') {
      sendJson(res, rpcResult(message.id, {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-list-error', version: '1.0.0' },
      }));
      return;
    }
    if (message.method === 'tools/list') {
      sendJson(res, {
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32603, message: 'list exploded' },
      });
      return;
    }
    res.writeHead(202).end();
  });
  try {
    const result = await checkUpstream(httpRow(`${mock.url}/mcp`));
    assert.equal(result.status, 'warn', JSON.stringify(result));
    assert.equal(result.tools, null);
    assert.equal(result.toolCount, 0);
    assert.ok(result.error, 'list 失败应记录脱敏原因');
    assert.equal(result.errorCode, 'upstream_protocol_error');
  } finally {
    await mock.close();
  }

  const failing = await startHttpServer(async (req, res) => {
    await readBody(req);
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end('{}');
  });
  try {
    const result = await checkUpstream(httpRow(`${failing.url}/mcp`));
    assert.equal(result.status, 'bad', JSON.stringify(result));
    assert.equal(result.tools, null);
    assert.ok(result.errorCode);
  } finally {
    await failing.close();
  }

  const closedPort = await freePort();
  const unreachable = await checkUpstream(httpRow(`http://127.0.0.1:${closedPort}/mcp`), {
    budgetMs: 3000,
  });
  assert.equal(unreachable.status, 'bad', JSON.stringify(unreachable));
  assert.equal(unreachable.tools, null);
  assert.ok(unreachable.errorCode);
});

test('D-02 工具名冲突：按原始名升序保留首个，冲突写入 conflicts 且顺序稳定', async () => {
  const tools = [
    { name: 'a.b', description: 'dot', inputSchema: { type: 'object', properties: {} } },
    { name: 'normal', description: 'normal', inputSchema: { type: 'object', properties: {} } },
    { name: 'a b', description: 'space', inputSchema: { type: 'object', properties: {} } },
  ];
  const mock = await startHttpServer(conflictUpstreamHandler(tools));
  try {
    const result = await checkUpstream(httpRow(`${mock.url}/mcp`));
    assertConflictCheckResult(result);

    const fetched = await fetchUpstreamTools(httpRow(`${mock.url}/mcp`));
    assertConflictFetchResult(fetched);
  } finally {
    await mock.close();
  }
  assertNormalizeOrderStable();
});

function conflictUpstreamHandler(tools) {
  return async (req, res) => {
    const message = JSON.parse(await readBody(req));
    if (message.method === 'initialize') {
      sendJson(res, rpcResult(message.id, {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-conflict', version: '1.0.0' },
      }));
      return;
    }
    if (message.method === 'tools/list') {
      sendJson(res, rpcResult(message.id, { tools }));
      return;
    }
    res.writeHead(202).end();
  };
}

function assertConflictCheckResult(result) {
  assert.equal(result.status, 'warn', JSON.stringify(result));
  assert.equal(result.error, 'tool_name_conflict');
  assert.equal(result.toolCount, 2);
  assert.deepEqual(
    result.tools.map((tool) => tool.name),
    ['a_b', 'normal']
  );
  const kept = result.tools.find((tool) => tool.name === 'a_b');
  assert.equal(kept.originalName, 'a b', '应保留原始名升序第一个（a b 早于 a.b）');
  assert.equal(result.tools.some((tool) => tool.originalName === 'a.b'), false);
  assert.equal(result.conflicts.length, 1);
  assert.deepEqual(result.conflicts[0], {
    name: 'a_b',
    originalName: 'a.b',
    keptOriginalName: 'a b',
  });
}

function assertConflictFetchResult(fetched) {
  assert.deepEqual(
    fetched.tools.map((tool) => [tool.name, tool.originalName]),
    [
      ['a_b', 'a b'],
      ['normal', 'normal'],
    ]
  );
  assert.equal(fetched.conflicts.length, 1);
}

function assertNormalizeOrderStable() {
  // 打乱输入顺序，结果（含冲突顺序）必须一致。
  const orderA = normalizeUpstreamTools([
    { name: 'a.b' },
    { name: 'normal' },
    { name: 'a b' },
  ]);
  const orderB = normalizeUpstreamTools([
    { name: 'normal' },
    { name: 'a b' },
    { name: 'a.b' },
  ]);
  assert.deepEqual(
    orderA.tools.map((tool) => [tool.name, tool.originalName]),
    orderB.tools.map((tool) => [tool.name, tool.originalName])
  );
  assert.deepEqual(orderA.conflicts, orderB.conflicts);
  assert.deepEqual(orderA.conflicts, [
    { name: 'a_b', originalName: 'a.b', keptOriginalName: 'a b' },
  ]);
}

/* ------------------------------- D-06 -------------------------------- */

function sseWrite(res, { event = 'message', data, id = '' }) {
  if (!res || res.writableEnded) return;
  let frame = '';
  if (id) frame += `id: ${id}\n`;
  frame += `event: ${event}\ndata: ${data}\n\n`;
  res.write(frame);
}

async function startSseUpstream({ getEndpoint, onMessage, onConnection } = {}) {
  const state = {
    connections: 0,
    lastEventIdHeaders: [],
    posts: [],
    sessions: new Map(),
  };
  const ctx = { state, getEndpoint, onMessage, onConnection, sessionSeq: 0 };
  const server = http.createServer(async (req, res) => {
    await handleSseUpstreamRequest(ctx, req, res);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    state,
    close: async () => {
      for (const session of state.sessions.values()) {
        try {
          session.res.end();
        } catch {
          /* ignore */
        }
      }
      state.sessions.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

async function handleSseUpstreamRequest(ctx, req, res) {
  const { state, getEndpoint, onConnection, onMessage } = ctx;
  try {
    if (req.method === 'GET') {
      state.connections += 1;
      const connectionIndex = state.connections;
      const sessionId = String(++ctx.sessionSeq);
      const lastEventId = String(req.headers['last-event-id'] || '');
      state.lastEventIdHeaders.push(lastEventId);
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      const endpointPath =
        typeof getEndpoint === 'function'
          ? getEndpoint({ req, sessionId, connectionIndex, lastEventId })
          : `/messages?session=${sessionId}`;
      res.write(`event: endpoint\ndata: ${endpointPath}\n\n`);
      state.sessions.set(sessionId, { res, sessionId, connectionIndex });
      req.on('close', () => state.sessions.delete(sessionId));
      if (typeof onConnection === 'function') {
        await onConnection({ req, res, sessionId, connectionIndex, lastEventId, state });
      }
      return;
    }
    if (req.method === 'POST') {
      const raw = await readBody(req);
      let message = null;
      try {
        message = JSON.parse(raw);
      } catch {
        message = null;
      }
      const url = new URL(req.url, 'http://127.0.0.1');
      const sessionId = url.searchParams.get('session') || '';
      const session =
        state.sessions.get(sessionId) || [...state.sessions.values()].at(-1) || null;
      state.posts.push({ message, url: req.url, sessionId });
      res.writeHead(202).end();
      if (typeof onMessage === 'function') {
        await onMessage({ message, session, state, url, sessionId });
      }
      return;
    }
    res.writeHead(405).end();
  } catch {
    try {
      res.destroy();
    } catch {
      /* ignore */
    }
  }
}

test('D-06 SSE 调用内断线：带 Last-Event-ID 有界重连并续传 pending 响应', async () => {
  let stored = null;
  const mock = await startSseUpstream({
    onConnection: ({ res, connectionIndex }) => {
      if (connectionIndex > 1 && stored) {
        const replay = stored;
        stored = null;
        setTimeout(() => {
          if (res.writableEnded) return;
          sseWrite(res, { data: JSON.stringify(replay), id: '2' });
        }, 25);
      }
    },
    onMessage: ({ message, session }) => {
      if (!message) return;
      if (message.method === 'initialize') {
        sseWrite(session.res, {
          id: '1',
          data: JSON.stringify(
            rpcResult(message.id, {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'mock-sse', version: '1.0.0' },
            })
          ),
        });
        return;
      }
      if (message.method === 'tools/call') {
        // 收到调用后不回应，直接断开事件流；等待客户端重连后用 Last-Event-ID 重放。
        stored = rpcResult(message.id, {
          content: [{ type: 'text', text: 'reconnected-ok' }],
        });
        session.res.end();
      }
    },
  });
  const session = new SseSession(mock.url, { allowPrivate: true, headers: [] }, 5000);
  try {
    const initialized = await session.initialize(3000);
    assert.equal(initialized.serverInfo.name, 'mock-sse');
    const response = await session.request(
      'tools/call',
      { name: 'echo', arguments: { text: 'x' } },
      { timeoutMs: 4000 }
    );
    assert.equal(response.result.content[0].text, 'reconnected-ok');
    assert.equal(mock.state.connections, 2, '应重连一次');
    assert.deepEqual(mock.state.lastEventIdHeaders, ['', '1'], '重连必须带 Last-Event-ID');
    assert.ok(mock.state.posts.some((item) => item.message?.method === 'tools/call'));
  } finally {
    session.close();
    await mock.close();
  }
});

test('D-06 SSE 重连耗尽：有界失败且不挂起，状态被清空', async () => {
  const mock = await startSseUpstream({
    onConnection: ({ res, connectionIndex }) => {
      if (connectionIndex > 1) {
        setTimeout(() => {
          try {
            res.end();
          } catch {
            /* ignore */
          }
        }, 20);
      }
    },
    onMessage: ({ message, session }) => {
      if (!message) return;
      if (message.method === 'initialize') {
        sseWrite(session.res, {
          id: '1',
          data: JSON.stringify(
            rpcResult(message.id, {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'mock-sse-drop', version: '1.0.0' },
            })
          ),
        });
        return;
      }
      if (message.method === 'tools/call') {
        session.res.end();
      }
    },
  });
  const session = new SseSession(mock.url, { allowPrivate: true, headers: [] }, 5000);
  try {
    await session.initialize(3000);
    const started = Date.now();
    await assert.rejects(
      session.request('tools/call', { name: 'echo', arguments: {} }, { timeoutMs: 1500 }),
      (err) => {
        assert.ok(
          err.code === 'upstream_unavailable' || err.code === 'upstream_timeout',
          `意外错误码：${err.code}`
        );
        return true;
      }
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 5000, `重连耗尽耗时 ${elapsed}ms，疑似挂起`);
    assert.equal(session.postUrl, '');
    assert.equal(session.initialized, false);
    assert.equal(session.lastEventId, '');
    assert.equal(mock.state.connections, 1 + MCP_SSE_MAX_RECONNECTS);
  } finally {
    session.close();
    await mock.close();
  }
});

test('D-06 SSE close()：拒绝 pending 且不触发重连', async () => {
  const mock = await startSseUpstream({
    onMessage: ({ message, session }) => {
      if (!message) return;
      if (message.method === 'initialize') {
        sseWrite(session.res, {
          id: '1',
          data: JSON.stringify(
            rpcResult(message.id, {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'mock-sse-close', version: '1.0.0' },
            })
          ),
        });
        return;
      }
      // tools/call 故意不回应且保持流打开：由客户端 close() 主动中断。
    },
  });
  const session = new SseSession(mock.url, { allowPrivate: true, headers: [] }, 5000);
  try {
    await session.initialize(3000);
    const pending = session.request('tools/call', { name: 'echo', arguments: {} }, { timeoutMs: 4000 });
    pending.catch(() => null);
    const deadline = Date.now() + 2000;
    while (
      !mock.state.posts.some((item) => item.message?.method === 'tools/call') &&
      Date.now() < deadline
    ) {
      await delay(5);
    }
    session.close();
    await assert.rejects(pending, (err) => {
      assert.equal(err.code, 'upstream_unavailable');
      assert.match(err.message, /关闭/);
      return true;
    });
    await delay(250); // 超过一次重连退避，确认 close() 没有触发重连
    assert.equal(mock.state.connections, 1);
  } finally {
    session.close();
    await mock.close();
  }
});

/* ------------------------------- D-07 -------------------------------- */

test('D-07 SSE endpoint 事件复检：私网/协议/内嵌凭据全部拒绝且不 POST', async () => {
  for (const malicious of [
    'http://10.255.255.1:9/messages',
    'file:///etc/passwd',
    'http://user:pass@127.0.0.1:1/x',
  ]) {
    const mock = await startSseUpstream({ getEndpoint: () => malicious });
    const session = new SseSession(`${mock.url}/sse`, { allowPrivate: false, headers: [] }, 1000);
    try {
      await assert.rejects(session.initialize(1000), (err) => {
        assert.ok(
          err.code === 'upstream_unavailable' || err.code === 'upstream_protocol_error',
          `${malicious} 返回意外错误码 ${err.code}`
        );
        return true;
      });
      assert.equal(session.postUrl, '', `${malicious} 不得被写入 postUrl`);
      assert.equal(mock.state.posts.length, 0, `${malicious} 不得收到任何 POST`);
    } finally {
      session.close();
      await mock.close();
    }
  }
});

/* ------------------------------- D-05 -------------------------------- */

function countStdioProcesses(marker) {
  const listing = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
  return listing
    .split('\n')
    .filter(
      (line) =>
        line.includes(marker) && line.includes('mcp-mock-stdio.mjs') && !line.includes('ps -eo')
    ).length;
}

test('D-05 stdio 同上游并发：同时最多 1 个在途进程，两次调用都成功且无残留', async () => {
  const marker = `stdio-lock-${process.pid}-${Date.now()}`;
  stdioMarkers.push(marker);
  const row = {
    transport: 'stdio',
    config: { command: process.execPath, args: [stdioFixture, 'normal', marker], env: [] },
  };
  let polling = true;
  let maxSeen = 0;
  const poll = (async () => {
    while (polling) {
      maxSeen = Math.max(maxSeen, countStdioProcesses(marker));
      await delay(5);
    }
  })();
  try {
    const [first, second] = await Promise.all([
      callUpstreamTool(row, 'echo', { text: 'first' }, { timeoutMs: 5000 }),
      callUpstreamTool(row, 'echo', { text: 'second' }, { timeoutMs: 5000 }),
    ]);
    polling = false;
    await poll;
    assert.equal(first.content[0].text, 'first');
    assert.equal(second.content[0].text, 'second');
    assert.ok(maxSeen <= 1, `同一 stdio 上游观察到 ${maxSeen} 个并发进程`);
    const deadline = Date.now() + 3000;
    let remaining = countStdioProcesses(marker);
    while (remaining > 0 && Date.now() < deadline) {
      await delay(50);
      remaining = countStdioProcesses(marker);
    }
    assert.equal(remaining, 0, '调用结束后不得残留 stdio 进程');
  } finally {
    polling = false;
    await poll.catch(() => null);
  }
});

test('D-05 stdio 重启上限：连续启动失败后冷却期快速失败，不同配置不受影响', async () => {
  assert.equal(MCP_STDIO_MAX_RESTARTS, 3);
  assert.ok(MCP_STDIO_RESTART_COOLDOWN_MS >= 1000);
  const marker = `stdio-restart-${process.pid}-${Date.now()}`;
  stdioMarkers.push(marker);
  const missingA = path.join(dataDir, `missing-cwd-a-${Date.now()}`);
  const missingB = path.join(dataDir, `missing-cwd-b-${Date.now()}`);
  const rowA = {
    transport: 'stdio',
    config: { command: process.execPath, args: [stdioFixture, 'normal', marker], cwd: missingA, env: [] },
  };
  for (let attempt = 0; attempt < MCP_STDIO_MAX_RESTARTS; attempt += 1) {
    await assert.rejects(
      callUpstreamTool(rowA, 'echo', { text: String(attempt) }),
      (err) => err.code === 'upstream_unavailable'
    );
  }
  const started = Date.now();
  await assert.rejects(
    callUpstreamTool(rowA, 'echo', { text: 'blocked' }),
    (err) => {
      assert.equal(err.code, 'upstream_unavailable');
      assert.match(err.message, /暂停|稍后/, `冷却提示缺少暂停语义：${err.message}`);
      return true;
    }
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1000, `冷却期内失败耗时 ${elapsed}ms，未快速失败`);

  // 不同 command/args/cwd/env 即不同 key：不受上一个配置的冷却影响。
  const rowB = {
    transport: 'stdio',
    config: { command: process.execPath, args: [stdioFixture, 'normal', `${marker}-b`], cwd: missingB, env: [] },
  };
  await assert.rejects(
    callUpstreamTool(rowB, 'echo', { text: 'x' }),
    (err) => {
      assert.equal(err.code, 'upstream_unavailable');
      assert.match(err.message, /cwd/, `应是一次正常启动失败：${err.message}`);
      assert.doesNotMatch(err.message, /暂停/);
      return true;
    }
  );
});
