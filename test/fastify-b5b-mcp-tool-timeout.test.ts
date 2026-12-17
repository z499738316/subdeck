/* A15 HTTP 端到端：tools/call 接受 timeout_ms 控制参数并使内置工具在超时后中止底层 fetch。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB5b, createB5bApp, rpc } from './helpers/b5b-app.ts';

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;

test('tools/call 携带 timeout_ms：内置 fetch_url 超时中止底层 fetch 并审计一次', async (t: TestContext) => {
  let fetchSignal: AbortSignal | undefined;
  let fetchCount = 0;
  const fetchImpl = (url: unknown, init?: { signal?: AbortSignal }) => {
    fetchCount += 1;
    fetchSignal = init?.signal;
    return new Promise((_resolve, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (init?.signal?.aborted) abort();
      init?.signal?.addEventListener('abort', abort, { once: true });
    });
  };
  const ctx = (await createB5bApp({
    withAdmin: true,
    seed: null,
    fetchImpl: fetchImpl as never,
    b5bToolAssertSafeUrl: async (url: unknown) => new URL(String(url)),
  })) as B5bContext;
  t.after(() => closeB5b(ctx));
  const created = await ctx.request('POST', '/api/v1/mcp/tokens', {
    body: { name: 'timeout-builtin', profile: 'full', rateLimit: 600 },
  });
  assert.equal(created.status, 201, created.text);
  const token = created.json.data.plaintext as string;
  const base = await ctx.listen();
  const started = Date.now();
  const response = await rpc(
    base,
    '/mcp',
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'fetch_url',
        arguments: { url: 'https://timeout.example/x', timeout_ms: 1000 },
      },
    },
    { token },
  );
  const elapsed = Date.now() - started;
  assert.equal(response.response.status, 200, response.text);
  const structured = response.json.result.structuredContent as Record<string, unknown>;
  assert.equal(structured.ok, false);
  assert.equal(structured.error_code, 'timeout');
  assert.equal(structured.error, '工具执行超过 1s，已中止本次调用');
  assert.ok(elapsed >= 850 && elapsed < 1800, `耗时 ${elapsed}ms`);
  assert.equal(fetchCount, 1);
  assert.equal(fetchSignal?.aborted, true);
  const audits = ctx.db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'mcp.call'")
    .all() as Array<{ detail: string }>;
  assert.equal(audits.length, 1);
  assert.match(audits[0].detail, /"errorCode":"timeout"/);
});
