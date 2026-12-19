import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  createPluginHostContext,
  createPatToken,
  filesToZip,
  installUpload,
  pluginFiles,
  type HostCtx,
} from './helpers/plugin-host-fixtures.ts';
import { httpRequest, jsonBody, listenTestServer } from './helpers/plugin-host-http-fixtures.ts';
import { startMockUpstream, type MockUpstream } from './helpers/plugin-mock-sse-upstream.ts';
import {
  AI_ADAPTER_TEST_KEY,
  aiAdapterEntry,
  aiAdapterManifest,
} from './helpers/plugin-ai-adapter-fixture.ts';

async function setupAdapter(ctx: HostCtx, mock: MockUpstream, id = 'zz-ai') {
  const manifest = aiAdapterManifest(id, mock.port);
  const installed = await installUpload(
    ctx,
    filesToZip(
      pluginFiles({
        manifest,
        entry: aiAdapterEntry(mock.port),
        uiHtml: '<!doctype html><html><body>adapter</body></html>',
      }),
    ),
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  const port = await listenTestServer(ctx);
  return { port, id };
}

async function pluginAccounts(
  ctx: HostCtx,
  id: string,
  method: 'GET' | 'POST',
  accounts?: unknown[],
): Promise<{ status: number; data: Record<string, unknown> }> {
  const tokenRes = await ctx.request('GET', `/api/v1/extensions/plugins/${id}/ui-token`);
  assert.equal(tokenRes.statusCode, 200, tokenRes.payload);
  const token = String(
    ((JSON.parse(tokenRes.payload).data as Record<string, unknown>) || {}).token,
  );
  const res = await ctx.request(method, `/plugin-api/${id}/accounts`, {
    noCookie: true,
    headers: {
      authorization: `Bearer ${token}`,
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
    },
    ...(method === 'POST' ? { rawPayload: JSON.stringify({ accounts }) } : {}),
  });
  return { status: res.statusCode, data: JSON.parse(res.payload) as Record<string, unknown> };
}

function chatRequest(
  port: number,
  id: string,
  body: Record<string, unknown>,
  key: string | null = AI_ADAPTER_TEST_KEY,
  header: 'bearer' | 'x-api-key' = 'bearer',
): Promise<Awaited<ReturnType<typeof httpRequest>>> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (key) {
    if (header === 'bearer') headers.authorization = `Bearer ${key}`;
    else headers['x-api-key'] = key;
  }
  return httpRequest(port, 'POST', `/plugin-http/${id}/v1/chat/completions`, {
    headers,
    body: JSON.stringify(body),
  });
}

function modelsRequest(
  port: number,
  id: string,
  key: string | null = AI_ADAPTER_TEST_KEY,
  header: 'bearer' | 'x-api-key' = 'bearer',
): Promise<Awaited<ReturnType<typeof httpRequest>>> {
  const headers: Record<string, string> = {};
  if (key) {
    if (header === 'bearer') headers.authorization = `Bearer ${key}`;
    else headers['x-api-key'] = key;
  }
  return httpRequest(port, 'GET', `/plugin-http/${id}/v1/models`, { headers });
}

function openAiCode(result: { text: string }): string {
  const parsed = JSON.parse(result.text) as { error?: { code?: string; type?: string } };
  return String(parsed.error?.code || '');
}

function tableCounts(db: HostCtx['db']): Record<string, number> {
  const result: Record<string, number> = {};
  for (const table of ['ai_usage_counters', 'ai_request_samples', 'access_logs']) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
    result[table] = Number(row.n);
  }
  const aiLogs = db.prepare("SELECT COUNT(*) AS n FROM access_logs WHERE kind = 'ai'").get() as {
    n: number;
  };
  result.aiAccessLogs = Number(aiLogs.n);
  return result;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('AC-13 AI 适配器阶段 B：插件自管 Key、/v1/models 动态聚合与插件页脱敏摘要', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t);
  const { port, id } = await setupAdapter(ctx, mock);
  const noKey = await modelsRequest(port, id, null);
  assert.equal(noKey.status, 401);
  assert.equal(openAiCode(noKey), 'invalid_api_key');
  const wrongKey = await modelsRequest(port, id, 'wbk_wrong');
  assert.equal(wrongKey.status, 401);
  assert.equal(openAiCode(wrongKey), 'invalid_api_key');
  const pat = await createPatToken(ctx, 'readwrite');
  const patDenied = await modelsRequest(port, id, pat);
  assert.equal(patDenied.status, 401);
  const patError = JSON.parse(patDenied.text) as { error: { code: string; type: string } };
  assert.equal(patError.error.code, 'invalid_credential');
  assert.equal(patError.error.type, 'plugin_http_error');
  const models = await modelsRequest(port, id);
  assert.equal(models.status, 200, models.text);
  const modelList = jsonBody(models) as {
    object: string;
    data: Array<{ id: string; object: string; owned_by: string }>;
  };
  assert.equal(modelList.object, 'list');
  assert.deepEqual(modelList.data.map((item) => item.id).sort(), ['model-a', 'model-b']);
  assert.ok(
    modelList.data.every((item) => item.object === 'model' && typeof item.owned_by === 'string'),
  );
  const xKey = await modelsRequest(port, id, AI_ADAPTER_TEST_KEY, 'x-api-key');
  assert.equal(xKey.status, 200);
  const current = await pluginAccounts(ctx, id, 'GET');
  assert.equal(current.status, 200);
  const text = JSON.stringify(current.data);
  assert.equal(text.includes('secret'), false);
  assert.equal(text.includes('wk_test_upstream'), false);
  assert.ok(text.includes('quotaRemaining'));
  const future = Date.now() + 60_000;
  const updated = await pluginAccounts(ctx, id, 'POST', [
    { id: 'primary', models: ['model-c'], quotaRemaining: 10, coolingUntil: 0 },
    { id: 'cool', models: ['model-d'], quotaRemaining: 10, coolingUntil: future },
  ]);
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  const dynamic = await modelsRequest(port, id);
  const dynamicList = jsonBody(dynamic) as { data: Array<{ id: string }> };
  assert.deepEqual(
    dynamicList.data.map((item) => item.id),
    ['model-c'],
  );
  assert.equal(JSON.stringify(updated.data).includes('secret'), false);
  const empty = await pluginAccounts(ctx, id, 'POST', []);
  assert.equal(empty.status, 200);
  const emptyModels = await modelsRequest(port, id);
  assert.deepEqual((jsonBody(emptyModels) as { data: unknown[] }).data, []);
});

test('AC-13 流式/非流式 OpenAI 兼容面与无双重计费（不写 AI 用量/预算/日志）', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t);
  const { port, id } = await setupAdapter(ctx, mock, 'zz-ai-chat');
  const before = tableCounts(ctx.db);
  const nonStream = await chatRequest(port, id, {
    model: 'model-a',
    stream: false,
    messages: [{ role: 'user', content: 'hello' }],
  });
  assert.equal(nonStream.status, 200, nonStream.text);
  const payload = JSON.parse(nonStream.text) as {
    object: string;
    choices: Array<{ message: { content: string } }>;
    usage: { total_tokens: number };
  };
  assert.equal(payload.object, 'chat.completion');
  assert.equal(payload.choices[0].message.content, 'ok');
  assert.equal(payload.usage.total_tokens, 8);
  assert.equal(mock.hits.filter((hit) => hit.method === 'POST').length, 1);
  const streamed = await chatRequest(port, id, {
    model: 'model-a',
    stream: true,
    messages: [{ role: 'user', content: 'stream please' }],
  });
  assert.equal(streamed.status, 200, streamed.text);
  assert.ok(String(streamed.headers['content-type']).includes('text/event-stream'));
  assert.ok(streamed.text.includes('data: ') && streamed.text.includes('data: [DONE]'));
  assert.equal(mock.hits.filter((hit) => hit.method === 'POST').length, 2);
  assert.equal(ctx.audit('plugin_host.http_request').length, 1);
  assert.equal(ctx.audit('plugin_host.http_stream').length, 1);
  const after = tableCounts(ctx.db);
  assert.deepEqual(after, before);
  const auditText = JSON.stringify(ctx.audit());
  assert.equal(auditText.includes('model-a'), false);
  assert.equal(auditText.includes(AI_ADAPTER_TEST_KEY), false);
});

test('AC-13 错误分类映射：401/400/404/402/429/503/502/504/审核 且输出前不重放', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t, {
    timings: { httpStream: { headTimeoutMs: 120, hostCallWaitMs: 1000 } },
  });
  const { port, id } = await setupAdapter(ctx, mock, 'zz-ai-err');
  const base = { model: 'model-a', stream: true, messages: [{ role: 'user', content: 'x' }] };
  const badBody = await chatRequest(port, id, { model: 'model-a' });
  assert.equal(badBody.status, 400);
  assert.equal(openAiCode(badBody), 'invalid_request_error');
  const unknownModel = await chatRequest(port, id, { ...base, model: 'missing-model' });
  assert.equal(unknownModel.status, 404);
  assert.equal(openAiCode(unknownModel), 'model_not_found');
  const cases: Array<[string, number, string]> = [
    ['client-moderation', 400, 'content_policy_violation'],
    ['client-quota', 402, 'quota_exceeded'],
    ['client-429', 429, 'rate_limit_exceeded'],
    ['client-no-account', 503, 'service_unavailable'],
    ['upstream-500', 502, 'upstream_error'],
    ['upstream-moderation', 400, 'content_policy_violation'],
    ['upstream-quota', 402, 'quota_exceeded'],
    ['upstream-429', 429, 'rate_limit_exceeded'],
    ['upstream-unauth', 503, 'service_unavailable'],
    ['upstream-error-hang', 504, 'upstream_timeout'],
  ];
  const hitsBefore = mock.hits.length;
  for (const [prompt, status, code] of cases) {
    const actualPrompt = prompt === 'upstream-error-hang' ? 'upstream-hang' : prompt;
    const res = await chatRequest(port, id, {
      ...base,
      messages: [{ role: 'user', content: `${actualPrompt} please` }],
    });
    assert.equal(res.status, status, `${prompt}: ${res.status} ${res.text}`);
    assert.equal(openAiCode(res), code, `${prompt}: ${res.text}`);
  }
  assert.equal(mock.hits.length, hitsBefore + 6, 'client prechecks must not hit upstream');
  assert.equal(mock.hits.filter((hit) => hit.url === '/v1/chat/completions').length, 6);
});

test('AC-13 输出前换号允许（mock 命中 2）、输出后错误写 SSE 错误帧且零重放', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t);
  const { port, id } = await setupAdapter(ctx, mock, 'zz-ai-switch');
  const beforeSwitch = mock.hits.length;
  const switched = await chatRequest(port, id, {
    model: 'model-a',
    stream: true,
    messages: [{ role: 'user', content: 'switch-primary' }],
  });
  assert.equal(switched.status, 200, switched.text);
  assert.ok(switched.text.includes('data: [DONE]'));
  assert.equal(mock.hits.length - beforeSwitch, 2);
  assert.equal(mock.hits[beforeSwitch].headers['x-account'], 'primary');
  assert.equal(mock.hits[beforeSwitch + 1].headers['x-account'], 'backup');
  const beforeCut = mock.hits.length;
  const cut = await chatRequest(port, id, {
    model: 'model-a',
    stream: true,
    messages: [{ role: 'user', content: 'cut-after-first' }],
  });
  assert.equal(cut.status, 200, cut.text);
  assert.ok(cut.text.includes('partial'));
  assert.ok(cut.text.includes('upstream_error'));
  assert.equal(cut.text.includes('[DONE]'), false);
  await wait(50);
  assert.equal(mock.hits.length - beforeCut, 1, 'no retry/replay after output');
});

test('AC-13 客户端取消传播中止 mock 上游且后续请求恢复，无重试', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t);
  const { port, id } = await setupAdapter(ctx, mock, 'zz-ai-cancel');
  const hitsBefore = mock.hits.length;
  await new Promise<void>((resolve, reject) => {
    const body = JSON.stringify({
      model: 'model-a',
      stream: true,
      messages: [{ role: 'user', content: 'slow-stream' }],
    });
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method: 'POST',
        path: `/plugin-http/${id}/v1/chat/completions`,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${AI_ADAPTER_TEST_KEY}`,
          'content-length': String(Buffer.byteLength(body)),
        },
      },
      (res) => {
        res.once('data', () => {
          req.destroy();
          res.destroy();
          resolve();
        });
      },
    );
    req.on('error', () => resolve());
    req.setTimeout(4000, () => {
      req.destroy();
      reject(new Error('cancel timeout'));
    });
    req.end(body);
  });
  const deadline = Date.now() + 3000;
  while (
    mock.aborted.filter((path) => path === '/v1/chat/completions').length === 0 &&
    Date.now() < deadline
  ) {
    await wait(20);
  }
  assert.ok(mock.aborted.includes('/v1/chat/completions'));
  assert.equal(mock.hits.length - hitsBefore, 1);
  const recovered = await modelsRequest(port, id);
  assert.equal(recovered.status, 200);
  const rows = ctx
    .audit('plugin_host.http_request')
    .map((row) => row.detail as Record<string, unknown>);
  assert.ok(rows.some((detail) => detail.result === 'aborted'));
});
