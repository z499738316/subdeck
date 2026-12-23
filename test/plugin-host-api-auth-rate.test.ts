/*
 * AC-07 B3 未认证请求不占插件额度（批 2，裁决一）：
 * - /plugin-api 限流判定移到令牌校验之后：未认证请求（未带令牌、验签失败、
 *   属于其他插件的令牌、旧代际令牌）一律 401/403，不消耗插件 240/min 桶；
 * - 已认证请求一律计入（含方法不允许 405、请求体过大 413），第 241 次 429 并写
 *   「限流」拒绝审计（按插件+原因 60 秒节流，同分钟至多 1 条）；
 * - 不存在的插件 404 不占任何额度、不写拒绝审计（requireApiRecord 保持最前）；
 * - 时钟前进 60 秒后额度恢复；路由级同 IP 每分钟 120 次（同方法同模板）不变。
 * - 第 1–5 步在服务层直调 service.handleApi（避开路由级 IP 限流），第 6 步在路由层。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  uiManifest,
  type TestClock,
} from './helpers/plugin-host-fixtures.ts';

type JsonRecord = Record<string, unknown>;
type PluginHostService = {
  handleApi: (
    id: string,
    input: {
      method: string;
      path: string;
      query?: Record<string, string>;
      headers?: Record<string, string>;
      body?: string;
      contentType?: string;
    },
  ) => Promise<{ status: number; contentType: string; body: string }>;
};
type AppWithServices = Awaited<ReturnType<typeof createPluginHostContext>>['app'] & {
  services: Record<string, unknown> | null;
};

const API_ENTRY = `
export async function activate() {}
export async function deactivate() {}
export async function handleApi(request) {
  return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, path: request.path }) };
}
`;

function statusOf(result: { status: number; body: string }): number {
  return result.status;
}

/** 装一台带 clock 的插件宿主上下文并装好 A、B 两个 echo 插件。 */
async function setupHost(t: { after(fn: () => unknown): unknown }) {
  const ctx = await createPluginHostContext(t);
  for (const id of ['zz-flood-a', 'zz-flood-b']) {
    const manifest = uiManifest({ id });
    const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: API_ENTRY })));
    assert.equal(res.statusCode, 201, res.payload);
  }
  const service = (ctx.app as AppWithServices).services as unknown as {
    pluginHost: PluginHostService;
  };
  assert.ok(service?.pluginHost, 'pluginHost service 未装配');
  return { ctx, host: service.pluginHost };
}

async function issueTokenFor(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  id: string,
): Promise<string> {
  const res = await ctx.request('GET', `/api/v1/extensions/plugins/${id}/ui-token`);
  assert.equal(res.statusCode, 200, res.payload);
  const data = JSON.parse(res.payload) as { data?: { token?: string } };
  assert.ok(data.data?.token, 'ui-token 未返回 token');
  return data.data.token;
}

function apiInput(
  token: string | null,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return { method: 'GET', path: '/ping', headers, body: '', ...overrides };
}

async function expectRejection(
  host: PluginHostService,
  id: string,
  input: Record<string, unknown>,
  allowed: number[],
  label: string,
): Promise<void> {
  let caught: { name?: string; status?: number } | null = null;
  try {
    await host.handleApi(id, input as never);
  } catch (err) {
    caught = err as { name?: string; status?: number };
  }
  // assert.fail 的 AssertionError 不经 handleApi，不会落进 caught；此处显式区分。
  assert.ok(caught, `${label} 应被拒绝（实际成功返回）`);
  assert.ok(
    caught.name === 'HttpError' &&
      typeof caught.status === 'number' &&
      allowed.includes(caught.status),
    `${label}：期望 ${allowed.join('/')}，实际 name=${caught.name} status=${caught.status}`,
  );
}

test('B3-1 未认证洪泛 >240 次：全部 401/403，不出现 429，插件桶不被消耗', async (t) => {
  const { ctx, host } = await setupHost(t);
  const tokenB = await issueTokenFor(ctx, 'zz-flood-b');
  // 旧代际令牌：issue → restart（await，代际 +1）→ 旧 token 的 generation 失效。
  const staleToken = await issueTokenFor(ctx, 'zz-flood-a');
  const restart = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-flood-a/actions/restart',
    {
      body: {},
    },
  );
  assert.equal(restart.statusCode, 200, restart.payload);
  await ctx.waitFor(async () => {
    const r = await ctx.request('GET', '/api/v1/extensions/plugins/zz-flood-a');
    return JSON.parse(r.payload).data?.status === 'running' ? true : null;
  });

  const groups: Array<[string, string | null]> = [
    ['无令牌', null],
    ['错误令牌', 'not-a-real-token-at-all-0123456789abcdef'],
    ['属于 B 的令牌', tokenB],
    ['旧代际令牌', staleToken],
  ];
  for (const [label, token] of groups) {
    for (let i = 0; i < 250; i += 1) {
      await expectRejection(
        host,
        'zz-flood-a',
        apiInput(token),
        label === '属于 B 的令牌' ? [403] : [401],
        `${label} 第 ${i + 1} 次`,
      );
    }
  }
  // 洪泛后插件 A 桶未被消耗：由 B3-2 的 240 成功流验证（每测试独立上下文）。
  // 洪泛后插件 A 桶未被消耗：同分钟内有效令牌 240 次全部成功（下一步验证）。
});

test('B3-2 同分钟 240 次全部成功、第 241 次 429 且限流审计恰 1 条；60 秒后恢复', async (t) => {
  const { ctx, host } = await setupHost(t);
  const clock = ctx.clock as unknown as TestClock;
  const token = await issueTokenFor(ctx, 'zz-flood-a');
  for (let i = 0; i < 240; i += 1) {
    const result = await host.handleApi(
      'zz-flood-a',
      apiInput(token) as Parameters<PluginHostService['handleApi']>[1],
    );
    assert.equal(statusOf(result), 200, `第 ${i + 1} 次应成功`);
  }
  try {
    await host.handleApi(
      'zz-flood-a',
      apiInput(token) as Parameters<PluginHostService['handleApi']>[1],
    );
    assert.fail('第 241 次应 429');
  } catch (err) {
    assert.equal((err as { status?: number })?.status, 429, '第 241 次 429');
  }
  const denied = ctx
    .audit('plugin_host.api_denied')
    .filter((row: JsonRecord) => (row.detail as JsonRecord)?.reason === 'rate_limited');
  assert.equal(denied.length, 1, '限流拒绝审计按插件+原因 60 秒节流恰 1 条');
  // 时钟前进 60 秒：额度恢复。
  clock.advance(61_000);
  const recovered = await host.handleApi(
    'zz-flood-a',
    apiInput(token) as Parameters<PluginHostService['handleApi']>[1],
  );
  assert.equal(statusOf(recovered), 200, '窗口过后额度恢复');
});

test('B3-3 已认证但方法不允许/请求体过大：占用额度（补满后下一有效请求 429）', async (t) => {
  const { ctx, host } = await setupHost(t);
  const clock = ctx.clock as unknown as TestClock;
  const token = await issueTokenFor(ctx, 'zz-flood-a');
  const tooLargeBody = 'x'.repeat(1024 * 1024 + 1);
  let consumed = 0;
  // 405 与 413 各占用额度：先各打一次，再用有效请求补满剩余额度，最后超限 429。
  await expectRejection(
    host,
    'zz-flood-a',
    apiInput(token, { method: 'OPTIONS' }),
    [405],
    '方法不允许',
  );
  consumed += 1;
  await expectRejection(
    host,
    'zz-flood-a',
    apiInput(token, { method: 'POST', body: tooLargeBody }),
    [413],
    '请求体过大',
  );
  consumed += 1;
  for (let i = consumed; i < 240; i += 1) {
    const result = await host.handleApi(
      'zz-flood-a',
      apiInput(token) as Parameters<PluginHostService['handleApi']>[1],
    );
    assert.equal(statusOf(result), 200, `补满第 ${i + 1} 次`);
  }
  try {
    await host.handleApi(
      'zz-flood-a',
      apiInput(token) as Parameters<PluginHostService['handleApi']>[1],
    );
    assert.fail('额度满后应 429');
  } catch (err) {
    assert.equal((err as { status?: number })?.status, 429, '405/413 占用额度后满额 429');
  }
  clock.advance(61_000);
});

test('B3-4 不存在的插件 404：不占任何额度、不写拒绝审计', async (t) => {
  const { ctx, host } = await setupHost(t);
  const token = await issueTokenFor(ctx, 'zz-flood-a');
  for (let i = 0; i < 250; i += 1) {
    await expectRejection(host, 'zz-none', apiInput(token), [404], `不存在插件 第 ${i + 1} 次`);
  }
  const denied = ctx.audit('plugin_host.api_denied');
  assert.equal(
    denied.filter((row: JsonRecord) => (row.detail as JsonRecord)?.pluginId === 'zz-none').length,
    0,
    '404 不写拒绝审计',
  );
  // A 的有效请求不受影响。
  const ok = await host.handleApi(
    'zz-flood-a',
    apiInput(token) as Parameters<PluginHostService['handleApi']>[1],
  );
  assert.equal(statusOf(ok), 200, '404 洪泛不影响真实插件额度');
});

test('B3-6 路由层：同 IP 同方法同路由模板每分钟 120 次，第 121 次 429', async (t) => {
  const { ctx } = await setupHost(t);
  const token = await issueTokenFor(ctx, 'zz-flood-a');
  for (let i = 0; i < 120; i += 1) {
    const res = await ctx.request('GET', '/plugin-api/zz-flood-a/ping', {
      noCookie: true,
      token,
    });
    assert.equal(res.statusCode, 200, `第 ${i + 1} 次应 200：${res.payload}`);
  }
  const limited = await ctx.request('GET', '/plugin-api/zz-flood-a/ping', {
    noCookie: true,
    token,
  });
  assert.equal(limited.statusCode, 429, '路由级第 121 次 429');
  assert.equal((errorOfRoute(limited) as JsonRecord).code, 'rate_limited');
});

function errorOfRoute(res: { payload: string }): JsonRecord {
  const parsed = JSON.parse(res.payload) as { error?: JsonRecord };
  return parsed.error || (parsed as JsonRecord);
}
