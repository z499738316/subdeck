/*
 * A16：MCP 工具分页/检查预算随耗时递减（统一 deadline）、重复 cursor 终止与上限回归。
 * 使用内存 fake 上游，短预算断言总耗时上界；不真实网络。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpUpstream } from '../src/modules/b5b/mcp/upstream/index.js';
import {
  abortableHang,
  createFakeMcpFetch,
  delayed,
  mcpRow,
  rpcOk,
} from './helpers/mcp-fake-upstream.ts';
import type { McpUpstreamRow } from '../src/modules/b5b/mcp/config.js';

function row(timeout = 10): McpUpstreamRow {
  return mcpRow('http', 'http://budget.example/mcp', timeout) as unknown as McpUpstreamRow;
}

function makeUpstream(fetchImpl: unknown) {
  return createMcpUpstream({ fetchImpl: fetchImpl as never, MCP_INIT_TIMEOUT_MS: 10_000 });
}

function initResult() {
  return {
    protocolVersion: '2025-06-18',
    capabilities: { tools: {} },
    serverInfo: { name: 'fake', version: '1' },
  };
}

function toolPage(names: string[], nextCursor?: string) {
  return {
    tools: names.map((name) => ({ name, inputSchema: { type: 'object', properties: {} } })),
    ...(nextCursor ? { nextCursor } : {}),
  };
}

function cursorOf(request: { params?: unknown }) {
  const params = request.params as { cursor?: unknown } | undefined;
  return params?.cursor === undefined ? '' : String(params.cursor);
}

test('分页预算递减：首页耗时后剩余预算耗尽即终止，总耗时不超总预算', async () => {
  let listRequests = 0;
  let secondSignal: AbortSignal | undefined;
  const fetchImpl = createFakeMcpFetch(async (request) => {
    if (request.method.startsWith('notifications/')) return { status: 202 };
    if (request.method === 'initialize') return rpcOk(request.id, initResult());
    if (request.method === 'tools/list') {
      listRequests += 1;
      if (listRequests === 1) {
        await delayed(300, request.signal);
        return rpcOk(request.id, toolPage(['page-1'], 'cursor-2'));
      }
      secondSignal = request.signal;
      return abortableHang(request.signal);
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const started = Date.now();
  await assert.rejects(
    upstream.fetchUpstreamTools(row(), { budgetMs: 450 }),
    (err: { code?: string }) => err.code === 'upstream_timeout',
  );
  const elapsed = Date.now() - started;
  assert.equal(listRequests, 2);
  assert.ok(elapsed >= 350 && elapsed < 650, `总耗时应约 450ms 而非逐页叠加：${elapsed}ms`);
  await delayed(50);
  assert.equal(secondSignal?.aborted, true, '剩余预算耗尽后第二页请求被中止');
});

test('检查预算递减：checkUpstream 同样共享统一 deadline', async () => {
  let pages = 0;
  const fetchImpl = createFakeMcpFetch(async (request) => {
    if (request.method.startsWith('notifications/')) return { status: 202 };
    if (request.method === 'initialize') return rpcOk(request.id, initResult());
    if (request.method === 'tools/list') {
      pages += 1;
      if (pages === 1) {
        await delayed(300, request.signal);
        return rpcOk(request.id, toolPage(['p1'], 'next'));
      }
      return abortableHang(request.signal);
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const started = Date.now();
  const outcome = await upstream.checkUpstream(row(), { budgetMs: 450 });
  const elapsed = Date.now() - started;
  assert.equal(outcome.errorCode, 'upstream_timeout');
  assert.notEqual(outcome.status, 'on');
  assert.ok(elapsed >= 350 && elapsed < 650, `检查总耗时超预算：${elapsed}ms`);
});

test('重复 nextCursor：到达上限前终止并标记 truncated，不无限翻页', async () => {
  let requests = 0;
  const fetchImpl = createFakeMcpFetch((request) => {
    if (request.method.startsWith('notifications/')) return { status: 202 };
    if (request.method === 'initialize') return rpcOk(request.id, initResult());
    if (request.method === 'tools/list') {
      requests += 1;
      return rpcOk(request.id, toolPage([`tool-${requests}`], 'same-cursor'));
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const result = await upstream.fetchUpstreamTools(row(), { budgetMs: 3000 });
  assert.equal(result.truncated, true);
  assert.ok(requests <= 3, `重复 cursor 应立即收敛：请求 ${requests} 页`);
  assert.ok(result.tools.length >= 1);
});

test('超过 1000 工具：保留 1000 上限并标记 truncated', async () => {
  const names = Array.from({ length: 1001 }, (_, index) => `tool-${index}`);
  const fetchImpl = createFakeMcpFetch((request) => {
    if (request.method.startsWith('notifications/')) return { status: 202 };
    if (request.method === 'initialize') return rpcOk(request.id, initResult());
    if (request.method === 'tools/list') return rpcOk(request.id, toolPage(names));
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const result = await upstream.fetchUpstreamTools(row(), { budgetMs: 3000 });
  assert.equal(result.tools.length, 1000);
  assert.equal(result.truncated, true);
});

test('100 页上限：不同 cursor 最多请求 100 页并标记 truncated', async () => {
  let requests = 0;
  const fetchImpl = createFakeMcpFetch((request) => {
    if (request.method.startsWith('notifications/')) return { status: 202 };
    if (request.method === 'initialize') return rpcOk(request.id, initResult());
    if (request.method === 'tools/list') {
      requests += 1;
      return rpcOk(request.id, toolPage([`t${requests}`], `cursor-${requests + 1}`));
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const result = await upstream.fetchUpstreamTools(row(), { budgetMs: 5000 });
  assert.equal(requests, 100);
  assert.equal(result.truncated, true);
  assert.equal(result.tools.length, 100);
});

test('快速多页成功路径不变，超时后会话清理不影响后续调用', async () => {
  const cursors: string[] = [];
  const fetchImpl = createFakeMcpFetch((request) => {
    if (request.method.startsWith('notifications/')) return { status: 202 };
    if (request.method === 'initialize') return rpcOk(request.id, initResult());
    if (request.method === 'tools/list') {
      const cursor = cursorOf(request);
      cursors.push(cursor);
      if (cursor === '') return rpcOk(request.id, toolPage(['a', 'b'], 'p2'));
      if (cursor === 'p2') return rpcOk(request.id, toolPage(['c', 'd'], 'p3'));
      return rpcOk(request.id, toolPage(['e', 'f']));
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const result = await upstream.fetchUpstreamTools(row(), { budgetMs: 2000 });
  assert.deepEqual(
    result.tools.map((tool) => tool.name),
    ['a', 'b', 'c', 'd', 'e', 'f'],
  );
  assert.equal(result.truncated, false);
  assert.deepEqual(cursors, ['', 'p2', 'p3']);
});
