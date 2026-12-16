/*
 * A15：MCP 内置工具 timeout_ms 夹取、AbortController 贯穿超时/客户端断连、正常完成清理与并发隔离。
 * 使用注入 AI 工具端口/IO，不真实外联。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createToolsCall } from '../src/modules/b5b/mcp/gateway/tools-call.js';
import {
  BUILTIN_TIMEOUT_DEFAULT_MS,
  BUILTIN_TIMEOUT_MAX_MS,
  BUILTIN_TIMEOUT_MIN_MS,
  resolveBuiltinTimeout,
  runBuiltinWithAbort,
  splitBuiltinArgs,
} from '../src/modules/b5b/mcp/gateway/builtin-runner.js';
import { createAiToolContext } from '../src/modules/ai-tools/core.js';

interface AuditCall {
  detail: Record<string, unknown>;
}

type ExecuteHook = (name: string, args: unknown, context: unknown) => Promise<unknown>;

function makeRequestCtx(signal?: AbortSignal) {
  return {
    endpoint: {
      type: 'resource',
      id: 0,
      slug: 'subdeck',
      name: 'subdeck',
      path: '/mcp',
      builtin: true,
      enabled: true,
      directEnabled: true,
    },
    token: { id: 7, profile: 'full', tool_scope: '[]', rate_limit: 600 },
    ip: '127.0.0.1',
    signal,
  };
}

function makeToolsCall({
  execute,
  createContext = (options: unknown) => options,
  signal,
  toolSchema = { type: 'object', properties: {} },
  toolReason = '',
}: {
  execute: ExecuteHook;
  createContext?: (options: unknown) => unknown;
  signal?: AbortSignal;
  toolSchema?: unknown;
  toolReason?: string;
}) {
  const audits: AuditCall[] = [];
  const deniedAudits: AuditCall[] = [];
  const touches: number[] = [];
  const aiTools = {
    createAiToolContext: createContext,
    executeAiTool: execute,
  };
  const admin = {
    builtin: {
      getBuiltinToolState: () => ({
        tool: { name: 'test_tool', inputSchema: toolSchema, risk: 'read' },
        reason: toolReason,
      }),
    },
    tokens: { touch: (id: number) => touches.push(id) },
  };
  const calls = createToolsCall({
    admin: admin as never,
    audit: {
      call: (_ctx: unknown, detail: AuditCall['detail']) => audits.push({ detail }),
      denied: (_ctx: unknown, detail: AuditCall['detail']) => deniedAudits.push({ detail }),
      rateLimited: (_ctx: unknown, detail: AuditCall['detail']) => deniedAudits.push({ detail }),
    } as never,
    state: { consumeRateLimit: () => ({ ok: true }) } as never,
    aiTools: aiTools as never,
    toolData: null,
    fetchImpl: async () => {
      throw new Error('not used');
    },
    clock: () => Date.now(),
  });
  const requestCtx = makeRequestCtx(signal);
  return {
    audits,
    deniedAudits,
    touches,
    run: (args: Record<string, unknown>) =>
      calls.executeBuiltinCall(requestCtx as never, 'test_tool', args as never),
  };
}

function abortedError() {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

test('timeout_ms 控制参数：1–300s 夹取/默认 60s，未知 schema 不透传', () => {
  assert.equal(resolveBuiltinTimeout({}), BUILTIN_TIMEOUT_DEFAULT_MS);
  assert.equal(resolveBuiltinTimeout({ timeout_ms: 0 }), BUILTIN_TIMEOUT_DEFAULT_MS);
  assert.equal(resolveBuiltinTimeout({ timeout_ms: -5 }), BUILTIN_TIMEOUT_DEFAULT_MS);
  assert.equal(resolveBuiltinTimeout({ timeout_ms: 'abc' as never }), BUILTIN_TIMEOUT_DEFAULT_MS);
  assert.equal(resolveBuiltinTimeout({ timeout_ms: 500 }), BUILTIN_TIMEOUT_MIN_MS);
  assert.equal(resolveBuiltinTimeout({ timeout_ms: 1001 }), 1001);
  assert.equal(resolveBuiltinTimeout({ timeout_ms: 300_000 }), BUILTIN_TIMEOUT_MAX_MS);
  assert.equal(resolveBuiltinTimeout({ timeout_ms: 999_999 }), BUILTIN_TIMEOUT_MAX_MS);

  const plain = splitBuiltinArgs(
    { name: 'x', inputSchema: { properties: {} } },
    { url: 'https://a.test', timeout_ms: 5000 },
  );
  assert.deepEqual(plain.validationArgs, { url: 'https://a.test' });
  assert.deepEqual(plain.callArgs, { url: 'https://a.test' });
  const declared = splitBuiltinArgs(
    { name: 'fetch_raw', inputSchema: { properties: { timeout_ms: { type: 'integer' } } } },
    { url: 'https://a.test', timeout_ms: 5000 },
  );
  assert.deepEqual(declared.validationArgs, { url: 'https://a.test' });
  assert.deepEqual(declared.callArgs, { url: 'https://a.test', timeout_ms: 5000 });
});

test('内置工具超时：触发 AbortController，返回既有超时形状且审计一次', async () => {
  const captured: Array<AbortSignal | null> = [];
  const lateResolvers: Array<() => void> = [];
  const caller = makeToolsCall({
    execute: (_name, _args, context) => {
      const io = (context as { io?: { signal?: AbortSignal } }).io;
      captured.push(io?.signal || null);
      return new Promise((resolve) => {
        lateResolvers.push(() => resolve({ ok: true, content: 'late' }));
        io?.signal?.addEventListener('abort', () => resolve({ ok: false, error_code: 'aborted' }), {
          once: true,
        });
      });
    },
  });
  const started = Date.now();
  const response = await caller.run({ timeout_ms: 1000 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 850 && elapsed < 1600, `超时应约 1s：${elapsed}ms`);
  assert.equal(captured[0]?.aborted, true, '底层工具 signal 必须被 abort');
  const structured = (response.result as { structuredContent: Record<string, unknown> })
    .structuredContent;
  assert.equal(structured.ok, false);
  assert.equal(structured.error_code, 'timeout');
  assert.equal(structured.error, '工具执行超过 1s，已中止本次调用');
  assert.equal((response.result as { isError?: boolean }).isError, true);
  assert.equal(caller.audits.length, 1);
  assert.equal(caller.audits[0].detail.errorCode, 'timeout');
  assert.deepEqual(caller.touches, [7]);
  // 底层迟到完成不得产生第二次审计或写回。
  lateResolvers[0]?.();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(caller.audits.length, 1);
});

test('客户端断开同样中止底层执行并快速返回，且不 touch、不写审计', async () => {
  const client = new AbortController();
  const captured: Array<AbortSignal | null> = [];
  const caller = makeToolsCall({
    signal: client.signal,
    execute: (_name, _args, context) => {
      const io = (context as { io?: { signal?: AbortSignal } }).io;
      captured.push(io?.signal || null);
      return new Promise(() => {});
    },
  });
  const pending = caller.run({ timeout_ms: 60000 });
  setTimeout(() => client.abort(), 30);
  const started = Date.now();
  const response = await pending;
  assert.ok(Date.now() - started < 800, '客户端断开应立即返回');
  assert.equal(captured[0]?.aborted, true);
  assert.equal(response.error?.error.data.error_code, 'cancelled');
  assert.equal(response.result, undefined);
  assert.equal(caller.audits.length, 0, '取消后不写成功/错误审计');
  assert.equal(caller.touches.length, 0, '取消后不更新 token lastUsed');
});

test('入口已取消：不执行工具、不写拒绝/限流审计、不 touch', async () => {
  const client = new AbortController();
  client.abort();
  let executed = 0;
  const caller = makeToolsCall({
    signal: client.signal,
    toolReason: 'tool_disabled',
    execute: async () => {
      executed += 1;
      return { ok: true, content: 'should-not-run' };
    },
  });
  const response = await caller.run({});
  assert.equal(executed, 0, '已取消不得启动内置工具');
  assert.equal(response.error?.error.data.error_code, 'cancelled');
  assert.equal(response.result, undefined);
  assert.equal(caller.audits.length, 0);
  assert.equal(caller.deniedAudits.length, 0, '入口取消不得写 denied/rateLimited 审计');
  assert.equal(caller.touches.length, 0);
});

test('执行返回时已取消：即使工具结果成功也不 touch、不写审计', async () => {
  const client = new AbortController();
  let executed = 0;
  const caller = makeToolsCall({
    signal: client.signal,
    execute: async () => {
      executed += 1;
      client.abort();
      return { ok: true, content: 'late-result' };
    },
  });
  const response = await caller.run({});
  assert.equal(executed, 1);
  assert.equal(response.error?.error.data.error_code, 'cancelled');
  assert.equal(response.result, undefined);
  assert.equal(caller.audits.length, 0);
  assert.equal(caller.touches.length, 0);
});

test('正常完成：清理定时器、不触发 abort、参数与控制参数剥离', async () => {
  const captured: Array<AbortSignal | null> = [];
  const received: Array<Record<string, unknown>> = [];
  const caller = makeToolsCall({
    toolSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
    },
    execute: (_name, args, context) => {
      const io = (context as { io?: { signal?: AbortSignal } }).io;
      captured.push(io?.signal || null);
      received.push(args as Record<string, unknown>);
      return Promise.resolve({ ok: true, content: 'done' });
    },
  });
  const response = await caller.run({ text: 'hi', timeout_ms: 5000 });
  assert.equal(captured[0]?.aborted, false);
  assert.deepEqual(received[0], { text: 'hi' });
  const structured = (response.result as { structuredContent: Record<string, unknown> })
    .structuredContent;
  assert.equal(structured.ok, true);
  assert.equal(caller.audits.length, 1);
  assert.notEqual(caller.audits[0].detail.errorCode, 'timeout');
  assert.deepEqual(caller.touches, [7]);

  // 非数字 timeout_ms 视为默认 60s，不进入参数校验错误且不透传工具。
  const fallback = await caller.run({ text: 'x', timeout_ms: 'abc' });
  assert.equal(fallback.error, undefined);
  assert.deepEqual(received[1], { text: 'x' });
  assert.equal(caller.audits.length, 2);
  assert.deepEqual(caller.touches, [7, 7]);
  assert.equal(caller.audits.length, 2);
  assert.deepEqual(caller.touches, [7, 7]);
});

test('并发调用互不串扰：各自独立 AbortController', async () => {
  const signals: AbortSignal[] = [];
  const results = await Promise.all([
    runBuiltinWithAbort({
      timeoutMs: 40,
      run: (signal) => {
        signals.push(signal);
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ ok: false, error_code: 'timeout' }), {
            once: true,
          });
        });
      },
    }),
    runBuiltinWithAbort({
      timeoutMs: 500,
      run: async (signal) => {
        signals.push(signal);
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { ok: true, content: 'fast' };
      },
    }),
  ]);
  assert.equal((results[0] as { error_code?: string }).error_code, 'timeout');
  assert.equal((results[1] as { ok?: boolean }).ok, true);
  assert.equal(signals.length, 2);
  assert.notEqual(signals[0], signals[1]);
  assert.equal(signals[1].aborted, false);
});

test('IO fetch 也随超时中止', async () => {
  const fetchSignals: Array<AbortSignal | null> = [];
  const hangingFetch = (_input: unknown, init?: { signal?: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      fetchSignals.push(init?.signal || null);
      init?.signal?.addEventListener('abort', () => reject(abortedError()), { once: true });
    });
  const result = await runBuiltinWithAbort({
    timeoutMs: 40,
    run: async (signal) => {
      const context = createAiToolContext({ io: { fetch: hangingFetch, signal } });
      await (context.io.fetch as unknown as (url: string) => Promise<unknown>)(
        'https://example.test/x',
      );
      return { ok: true };
    },
  });
  assert.equal((result as { error_code?: string }).error_code, 'timeout');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fetchSignals[0]?.aborted, true, 'fetch 注入的 signal 必须被中止');
});
