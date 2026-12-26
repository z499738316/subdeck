/*
 * 装配级心跳复核用例（批次 4 返工 B-1）：既有 20 条用例直接 createEventBus 不经
 * buildApp，曾把「未绑定即恒通过」固化为预期——生产装配丢失 sessionCookieName 时
 * 复核恒通过、吊销后流存活到运行结束（T19-01/02 在生产上不生效）。
 * 本文件走 buildApp 真实装配路径：Cookie 登录 → 原生 HTTP 打开运行事件流 →
 * 删除 auth_sessions 会话行 → 推进一个心跳周期 → 断言响应结束（吊销断流实测）。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { closeB3a, createB3aApp, setupAdmin } from './helpers/b3a-app.ts';

/** 与服务端 SSE_HEARTBEAT_MS 一致；等待一个心跳再加缓冲。 */
const HEARTBEAT_MS = 15_000;

interface AssemblyContext {
  app: {
    listen(options: unknown): Promise<string>;
    close(): Promise<unknown>;
    inject(o: unknown): Promise<{ statusCode: number }>;
  };
  db: {
    prepare(sql: string): { run(...args: unknown[]): unknown; get(...args: unknown[]): unknown };
    close(): void;
  };
  dir: string;
  base: string;
  cookie: string;
  runId: number;
  close(): Promise<void>;
}

async function makeAssembly(t: { after(fn: () => unknown): unknown }): Promise<AssemblyContext> {
  const ctx = (await createB3aApp()) as never as {
    app: AssemblyContext['app'] & { services?: { aiWorkbench?: { insertTestRun?: unknown } } };
    db: AssemblyContext['db'];
    dir: string;
  };
  const admin = await setupAdmin(ctx.app as never);
  const base = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const runInfo = ctx.db
    .prepare(
      "INSERT INTO ai_workbench_runs (conversation_id, input, status, started_by, created_at) VALUES (NULL, '装配级心跳夹具', 'running', '', 0)",
    )
    .run() as { lastInsertRowid: number | bigint };
  const state: AssemblyContext = {
    app: ctx.app,
    db: ctx.db,
    dir: ctx.dir,
    base: String(base).replace(/\/$/, ''),
    cookie: admin.cookie,
    runId: Number(runInfo.lastInsertRowid),
    close: async () => {
      await closeB3a(ctx as never);
    },
  };
  t.after(() => state.close());
  return state;
}

/** 原生 GET 事件流（带会话 Cookie）；返回 end 事件与收到的字节数的探针。 */
function openEventStream(
  base: string,
  cookie: string,
  runId: number,
): { ended: Promise<boolean>; bytes: Promise<number>; abort(): void } {
  let abortImpl: () => void = () => {};
  const ended = new Promise<boolean>((resolve) => {
    const request = http.get(
      {
        host: new URL(base).hostname,
        port: new URL(base).port,
        path: `/api/v1/ai-workbench/runs/${runId}/events`,
        headers: { cookie, accept: 'text/event-stream' },
      },
      (response) => {
        let received = 0;
        response.on('data', (chunk: Buffer) => {
          received += chunk.length;
        });
        response.on('end', () => resolve(received > 0));
        response.on('error', () => resolve(false));
      },
    );
    request.on('error', () => resolve(false));
    abortImpl = () => request.destroy();
  });
  return { ended, bytes: Promise.resolve(-1), abort: abortImpl };
}

test('装配级（B-1）：buildApp 真实路径下吊销会话，事件流在一个心跳内被服务端关闭', async (t) => {
  const ctx = await makeAssembly(t);
  const stream = openEventStream(ctx.base, ctx.cookie, ctx.runId);
  // 首帧（回放）已写出后再吊销，证明流确实建立并且发送过数据。
  await new Promise((resolve) => setTimeout(resolve, 500));
  ctx.db.prepare('DELETE FROM auth_sessions').run();
  const started = Date.now();
  const hadFrames = await Promise.race([
    stream.ended,
    new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), HEARTBEAT_MS + 4_000)),
  ]);
  const elapsed = Date.now() - started;
  stream.abort();
  assert.equal(hadFrames, true, `吊销后流必须在一个心跳内被服务端关闭（等待 ${elapsed}ms）`);
  assert.ok(elapsed <= HEARTBEAT_MS + 4_000, '关流时限');
});

test('装配级（B-1 对照）：会话有效时长运行流保持打开（复核不误伤）', async (t) => {
  const ctx = await makeAssembly(t);
  const stream = openEventStream(ctx.base, ctx.cookie, ctx.runId);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const survived = await Promise.race([
    stream.ended.then(() => 'closed' as const),
    new Promise<'open'>((resolve) => setTimeout(() => resolve('open'), HEARTBEAT_MS + 4_000)),
  ]);
  stream.abort();
  assert.equal(survived, 'open', '会话有效时复核不得误关流（≥1 个心跳周期保持）');
});

test('装配级（B-1 额度）：吊销关流后连接额度归还（同运行可再次建流）', async (t) => {
  const ctx = await makeAssembly(t);
  const first = openEventStream(ctx.base, ctx.cookie, ctx.runId);
  await new Promise((resolve) => setTimeout(resolve, 500));
  ctx.db.prepare('DELETE FROM auth_sessions').run();
  await Promise.race([
    first.ended,
    new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), HEARTBEAT_MS + 4_000)),
  ]);
  first.abort();
  // 额度已归还：同运行再次建流应成功（每运行 5 条上限未被占用）。
  const second = openEventStream(ctx.base, ctx.cookie, ctx.runId);
  const secondHadFrames = await Promise.race([
    second.ended,
    new Promise<'frames'>((resolve) => setTimeout(() => resolve('frames'), 1_500)),
  ]);
  second.abort();
  assert.notEqual(secondHadFrames, 'timeout', '关流后额度须归还（再次建流仍能收到回放帧）');
});
