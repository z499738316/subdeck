/*
 * AI 工作台配置与连通测试端点（Phase 1 批次 4，契约草案端点 24/25，T23-01/02、T20-04）：
 * - 鉴权矩阵：未登录 401、只读/读写 PAT 403（Cookie-only 逐条登记）；
 * - 读取只回四字段（地址/模型/密钥布尔/掩码），零明文零密钥回显；
 * - 保存：封闭请求体、空串 apiKey 422、clearKey 需 confirmClear 且与 apiKey 互斥、
 *   改地址须重填密钥（422 固定文案不回显提交值）、地址归一校验（http/https、禁 userinfo）；
 * - 连通测试：空请求体（带 body 422）、只测已存配置（未配置 400、受控回环桩 200）；
 * - 限流：保存每 subject 每分钟 10 次；测试继承旧口径每 IP 每分钟 5 次；
 * - 审计 ai.config.updated：地址脱敏、密钥只记变更/清除，detail 不含明文。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { closeB3a, createB3aApp, inject, setupAdmin } from './helpers/b3a-app.ts';
import { createPatContext } from './helpers/pat-app.ts';
import { maskUrl } from '../src/modules/audit-detail/core/sanitize.js';

const BASE = '/api/v1/ai-workbench';
const KEY_SENTINEL = 'sk-b4-config-sentinel-1234567890';

type AdminResult = { statusCode: number; payload: string; headers: Record<string, string> };

type JsonError = {
  error: { code: string; message: string; fieldErrors: Array<{ path: string; message: string }> };
};

function jsonOf(response: AdminResult): ReturnType<typeof JSON.parse> {
  return JSON.parse(response.payload) as ReturnType<typeof JSON.parse>;
}

function errorBody(response: AdminResult): JsonError {
  return jsonOf(response) as JsonError;
}

async function makeAdminApp(t: { after(fn: () => unknown): unknown }) {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { cookie } = await setupAdmin(context.app);
  return { ...context, cookie, admin: inject(context.app, cookie) };
}

test('鉴权矩阵：config 读写 / 连通测试 / 角色名单 未登录 401、只读/读写 PAT 403', async (t) => {
  const pat = await createPatContext(t);
  const readonlyToken = await pat.createToken({ name: 'ro', permission: 'readonly' });
  const readwriteToken = await pat.createToken({ name: 'rw', permission: 'readwrite' });
  const endpoints: Array<[string, string, boolean]> = [
    ['GET', `${BASE}/config`, false],
    ['PUT', `${BASE}/config`, true],
    ['POST', `${BASE}/config/test`, true],
    ['GET', `${BASE}/roles`, false],
  ];
  for (const [method, url, withBody] of endpoints) {
    const anonymous = await pat.inject(method, url, withBody ? { body: {} } : {});
    assert.equal(anonymous.statusCode, 401, `${method} ${url} 未登录应 401`);
    const ro = await pat.inject(method, url, {
      headers: { authorization: `Bearer ${readonlyToken.token}` },
      ...(withBody ? { body: {} } : {}),
    });
    assert.equal(ro.statusCode, 403, `${method} ${url} 只读 PAT 应 403`);
    const rw = await pat.inject(method, url, {
      headers: { authorization: `Bearer ${readwriteToken.token}` },
      ...(withBody ? { body: {} } : {}),
    });
    assert.equal(rw.statusCode, 403, `${method} ${url} 读写 PAT 应 403`);
  }
});

test('读取：只回四字段、no-store；初始未配置密钥', async (t) => {
  const { admin } = await makeAdminApp(t);
  const res = await admin('GET', `${BASE}/config`);
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['cache-control']), /no-store/);
  const data = jsonOf(res).data;
  assert.deepEqual(Object.keys(data).sort(), [
    'aiApiKeyMask',
    'aiApiKeySet',
    'aiBaseUrl',
    'aiModel',
  ]);
  assert.equal(data.aiApiKeySet, false);
  assert.equal(data.aiApiKeyMask, '');
  assert.equal(typeof data.aiBaseUrl, 'string');
  assert.equal(typeof data.aiModel, 'string');
});

test('保存：三键写入、掩码回读、响应即保存后投影、地址尾斜杠归一', async (t) => {
  const { admin, db } = await makeAdminApp(t);
  const res = await admin('PUT', `${BASE}/config`, {
    aiBaseUrl: 'https://ai.example.test/v1/',
    aiModel: 'stub-model',
    apiKey: KEY_SENTINEL,
  });
  assert.equal(res.statusCode, 200, res.payload);
  const data = jsonOf(res).data;
  assert.equal(data.aiBaseUrl, 'https://ai.example.test/v1', '尾斜杠应被归一去除');
  assert.equal(data.aiModel, 'stub-model');
  assert.equal(data.aiApiKeySet, true);
  assert.ok(data.aiApiKeyMask.length > 0);
  assert.ok(!data.aiApiKeyMask.includes(KEY_SENTINEL), '掩码不得包含明文');
  const get = await admin('GET', `${BASE}/config`);
  assert.deepEqual(jsonOf(get).data, data, '保存响应与回读一致');
  // 存储侧：加密值落库，明文不入库。
  const stored = db.prepare("SELECT value FROM settings WHERE key = 'ai_api_key'").get() as
    { value: unknown } | undefined;
  assert.ok(stored);
  assert.ok(!String(stored.value).includes(KEY_SENTINEL), '数据库不得存明文 key');
});

test('保存校验：空体 422 / 空串 apiKey 422 / clearKey 需 confirmClear 且与 apiKey 互斥', async (t) => {
  const { admin } = await makeAdminApp(t);
  const cases: Array<[Record<string, unknown>, string]> = [
    [{}, '空对象'],
    [{ apiKey: '   ' }, '纯空白 apiKey'],
    [{ apiKey: '' }, '空串 apiKey'],
    [{ clearKey: true }, 'clearKey 缺 confirmClear'],
    [{ clearKey: true, confirmClear: false }, 'confirmClear 非 true'],
    [{ clearKey: true, confirmClear: true, apiKey: KEY_SENTINEL }, 'clearKey 与 apiKey 互斥'],
    [{ aiModel: '   ' }, '纯空白模型名'],
    [{ nope: 1 }, '未知字段'],
  ];
  for (const [body, label] of cases) {
    const res = await admin('PUT', `${BASE}/config`, body);
    assert.equal(res.statusCode, 422, `${label} 应 422：${res.payload}`);
    assert.equal(errorBody(res).error.code, 'validation_failed');
  }
});

test('清除密钥：clearKey + confirmClear → 200，aiApiKeySet false、掩码空', async (t) => {
  const { admin } = await makeAdminApp(t);
  const save = await admin('PUT', `${BASE}/config`, {
    aiModel: 'stub-model',
    apiKey: KEY_SENTINEL,
  });
  assert.equal(save.statusCode, 200);
  const clear = await admin('PUT', `${BASE}/config`, { clearKey: true, confirmClear: true });
  assert.equal(clear.statusCode, 200, clear.payload);
  assert.equal(jsonOf(clear).data.aiApiKeySet, false);
  assert.equal(jsonOf(clear).data.aiApiKeyMask, '');
});

test('改地址须重填密钥：仅改地址 422 固定文案不回显提交值；地址未变可保存其他字段', async (t) => {
  const { admin } = await makeAdminApp(t);
  const save = await admin('PUT', `${BASE}/config`, {
    aiBaseUrl: 'https://old.example.test/v1',
    aiModel: 'stub-model',
    apiKey: KEY_SENTINEL,
  });
  assert.equal(save.statusCode, 200);
  const changed = await admin('PUT', `${BASE}/config`, {
    aiBaseUrl: 'https://new.example.test/v1',
  });
  assert.equal(changed.statusCode, 422, changed.payload);
  const body = errorBody(changed);
  assert.equal(body.error.code, 'validation_failed');
  assert.equal(body.error.fieldErrors.length, 1);
  assert.equal(body.error.fieldErrors[0].path, 'body.apiKey');
  assert.equal(body.error.fieldErrors[0].message, '更换接口地址后需要重新填写 API Key');
  assert.ok(!changed.payload.includes('new.example.test'), '错误体不得回显提交地址');
  // 地址未变：可只改模型（密钥保持）。
  const same = await admin('PUT', `${BASE}/config`, { aiModel: 'another-model' });
  assert.equal(same.statusCode, 200, same.payload);
  assert.equal(jsonOf(same).data.aiBaseUrl, 'https://old.example.test/v1');
  assert.equal(jsonOf(same).data.aiApiKeySet, true, '地址未变时密钥保持');
});

test('地址校验：仅 http/https、禁 userinfo、非法值 422', async (t) => {
  const { admin } = await makeAdminApp(t);
  for (const bad of [
    'ftp://ai.example.test',
    'https://user:pass@ai.example.test/v1',
    'not-a-url',
  ]) {
    const res = await admin('PUT', `${BASE}/config`, { aiBaseUrl: bad, apiKey: KEY_SENTINEL });
    assert.equal(res.statusCode, 422, `${bad} 应 422`);
    assert.ok(!res.payload.includes('user:pass'), '错误体不得回显 userinfo');
  }
});

test('审计：ai.config.updated 地址脱敏、密钥只记变更；清除记 cleared；detail 不含明文', async (t) => {
  const { admin, db } = await makeAdminApp(t);
  const save = await admin('PUT', `${BASE}/config`, {
    aiBaseUrl: 'https://ai.example.test/v1',
    aiModel: 'stub-model',
    apiKey: KEY_SENTINEL,
  });
  assert.equal(save.statusCode, 200);
  const rows = db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'ai.config.updated'")
    .all() as Array<{ detail: unknown }>;
  assert.equal(rows.length, 1);
  const detailText = String(rows[0].detail);
  assert.ok(!detailText.includes(KEY_SENTINEL), '审计不得含明文 key');
  const detail = JSON.parse(detailText) as {
    changes: Array<{
      field: string;
      type?: string;
      from?: unknown;
      to?: unknown;
      change?: string;
    }>;
  };
  const urlChange = detail.changes.find((item) => item.field === 'aiBaseUrl');
  assert.ok(urlChange, '地址变更应入审计');
  assert.equal(urlChange.type, 'url');
  assert.equal(urlChange.to, maskUrl('https://ai.example.test/v1'));
  const keyChange = detail.changes.find((item) => item.field === 'aiApiKey');
  assert.ok(keyChange, '密钥变更应入审计');
  assert.ok(['set', 'updated'].includes(String(keyChange.change)), '密钥只记状态不记值');
  // 清除后审计只记 cleared，仍不含明文。
  const clear = await admin('PUT', `${BASE}/config`, { clearKey: true, confirmClear: true });
  assert.equal(clear.statusCode, 200);
  const clearRow = db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'ai.config.updated' ORDER BY id DESC LIMIT 1",
    )
    .get() as { detail: unknown };
  const clearDetail = JSON.parse(String(clearRow.detail)) as {
    changes: Array<{ field: string; change?: string }>;
  };
  assert.equal(clearDetail.changes.find((item) => item.field === 'aiApiKey')?.change, 'cleared');
});

/** 受控上游桩：仅回环监听、随机端口，返回最小 Chat Completions 响应；用后关闭。 */
async function listenChatStub(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        model: 'stub-model',
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

test('连通测试失败路径：上游 500→502 固定文案不含上游原文/密钥/地址；超时→504（T25-04，自旧端点改指）', async (t) => {
  const ECHO = 'upstream-secret-echo-xyz';
  const KEY_SENTINEL = 'sk-b3a-config-test-sentinel-1234567890';
  let mode: 'fail' | 'timeout' | 'ok' = 'fail';
  const server = http.createServer((_request, response) => {
    if (mode === 'timeout') {
      // 连通测试超时注入 100ms；桩延迟 400ms 保证触发 504。
      void Promise.resolve().then(() => {
        setTimeout(() => {
          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify({ choices: [{ message: { content: 'late' } }] }));
        }, 400);
      });
      return;
    }
    response.setHeader('content-type', 'application/json');
    if (mode === 'fail') {
      response.end(JSON.stringify({ error: { message: ECHO } }));
      return;
    }
    response.end(
      JSON.stringify({ choices: [{ message: { content: 'ok' } }], model: 'late-model' }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const stubUrl = `http://127.0.0.1:${address.port}/v1`;
  const close = () =>
    new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );

  const context = await createB3aApp({ aiTestTimeoutMs: 100 });
  t.after(async () => {
    await close();
    await closeB3a(context);
  });
  const { cookie } = await setupAdmin(context.app);
  const admin = inject(context.app, cookie);
  const save = await admin('PUT', `${BASE}/config`, {
    aiBaseUrl: stubUrl,
    aiModel: 'stub-model-1',
    apiKey: KEY_SENTINEL,
  });
  assert.equal(save.statusCode, 200, save.payload);

  mode = 'fail';
  const failed = await admin('POST', `${BASE}/config/test`, {});
  assert.equal(failed.statusCode, 502);
  assert.equal(errorBody(failed).error.code, 'upstream_error');
  assert.ok(!failed.payload.includes(ECHO), '502 不得含上游原文');
  assert.ok(!failed.payload.includes(KEY_SENTINEL), '502 不得含密钥');
  assert.ok(!failed.payload.includes('127.0.0.1'), '502 不得含地址');

  mode = 'timeout';
  const timeout = await admin('POST', `${BASE}/config/test`, {});
  assert.equal(timeout.statusCode, 504);
  assert.equal(errorBody(timeout).error.code, 'timeout');
});

test('连通测试：带 body 422；未配置 400 ai_not_configured；受控桩 200 回显模型与延迟', async (t) => {
  const stub = await listenChatStub();
  const context = await createB3aApp();
  t.after(() => {
    void stub.close();
  });
  t.after(() => closeB3a(context));
  const { cookie } = await setupAdmin(context.app);
  const admin = inject(context.app, cookie);

  const withBody = await admin('POST', `${BASE}/config/test`, { model: 'x' });
  assert.equal(withBody.statusCode, 422, '连通测试只接受空请求体');
  assert.equal(errorBody(withBody).error.code, 'validation_failed');

  const unconfigured = await admin('POST', `${BASE}/config/test`, {});
  assert.equal(unconfigured.statusCode, 400);
  assert.equal(errorBody(unconfigured).error.code, 'ai_not_configured');

  const save = await admin('PUT', `${BASE}/config`, {
    aiBaseUrl: stub.url,
    aiModel: 'stub-model',
    apiKey: 'sk-stub-key-1234567890',
  });
  assert.equal(save.statusCode, 200, save.payload);
  const ok = await admin('POST', `${BASE}/config/test`, {});
  assert.equal(ok.statusCode, 200, ok.payload);
  const data = jsonOf(ok).data;
  assert.deepEqual(Object.keys(data).sort(), ['latencyMs', 'model', 'ok']);
  assert.equal(data.ok, true);
  assert.equal(data.model, 'stub-model');
  assert.ok(Number.isInteger(data.latencyMs) && data.latencyMs >= 0);
});

test('限流：保存每 subject 每分钟 10 次（第 11 次 429）；测试继承旧口径每 IP 5 次', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { cookie } = await setupAdmin(context.app);
  const admin = inject(context.app, cookie);
  for (let index = 0; index < 10; index += 1) {
    const res = await admin('PUT', `${BASE}/config`, { aiModel: `model-${index}` });
    assert.equal(res.statusCode, 200, `第 ${index + 1} 次保存应放行：${res.payload}`);
  }
  const eleventh = await admin('PUT', `${BASE}/config`, { aiModel: 'model-10' });
  assert.equal(eleventh.statusCode, 429, eleventh.payload);

  // 连通测试限流（未配置时也计数）。
  const context2 = await createB3aApp();
  t.after(() => closeB3a(context2));
  const { cookie: cookie2 } = await setupAdmin(context2.app);
  const admin2 = inject(context2.app, cookie2);
  for (let index = 0; index < 5; index += 1) {
    const res = await admin2('POST', `${BASE}/config/test`, {});
    assert.equal(res.statusCode, 400, `第 ${index + 1} 次测试未配置应 400`);
  }
  const sixth = await admin2('POST', `${BASE}/config/test`, {});
  assert.equal(sixth.statusCode, 429, '第 6 次连通测试应 429');
});

test('角色管理列表：管理员 200、全字段含停用、与角色表一致', async (t) => {
  const pat = await createPatContext(t);
  const res = await pat.request('GET', `${BASE}/roles`);
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['cache-control']), /no-store/);
  const data = jsonOf(res as AdminResult).data as { roles: Array<Record<string, unknown>> };
  const rows = pat.db
    .prepare('SELECT id, name, builtin, enabled, revision FROM ai_workbench_agents ORDER BY id')
    .all() as Array<Record<string, unknown>>;
  assert.equal(data.roles.length, rows.length, '含停用角色，与角色表逐行一致');
  for (let index = 0; index < rows.length; index += 1) {
    assert.equal(data.roles[index].id, Number(rows[index].id));
    assert.equal(data.roles[index].name, rows[index].name);
    assert.equal(data.roles[index].builtin, Number(rows[index].builtin) === 1);
    assert.equal(data.roles[index].enabled, Number(rows[index].enabled) === 1);
    assert.equal(Object.hasOwn(data.roles[index], 'description'), false);
    assert.deepEqual(
      [
        'modelOverride',
        'systemPrompt',
        'toolPolicy',
        'budgetPolicy',
        'revision',
        'createdAt',
        'updatedAt',
      ].filter((key) => !Object.hasOwn(data.roles[index], key)),
      [],
      '角色条目全字段',
    );
  }
  const names = data.roles.map((role) => role.name);
  assert.ok(names.includes('通用助手'));
  assert.ok(names.includes('值班诊断员'));
});
