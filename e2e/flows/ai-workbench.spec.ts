import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import {
  cleanupFixtures,
  deleteEntity,
  gotoHash,
  loginApi,
  seedFixtures,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * AI 工作台受控 e2e（批次 4）：本地 127.0.0.1 随机端口 OpenAI 兼容桩，
 * 临时实例 AI 三键指向桩；覆盖主流程（发消息→运行→提案→审批）、路由替换、
 * 澄清、四态抽测、XSS 浏览器层、设置分区、报表维度、权限与导航。
 * 不访问真实外部 AI 上游、不使用真实 key；结束恢复设置与能力覆盖并关闭桩。
 * （E9 axe 由既有 axe-smoke 新条目覆盖；E12 吊销断流见文末独立用例。）
 */
const STUB_KEY = `sk-e2e-stub-${uniqueSuffix()}`;
const STUB_MODEL = 'stub-model';
const ROLE = '通用助手';

let server: http.Server | null = null;
let stubPort = 0;
let api: APIRequestContext | null = null;
let stubToggleArgs: Record<string, unknown> = { id: 0, enabled: false, expectedRevision: 1 };
let stubResourceName = `e2e-b4-${uniqueSuffix()}`.slice(0, 24);
const slowTimers = new Set<NodeJS.Timeout>();
let fixturesRef: Fixtures | null = null;
let previousBaseUrl = '';
let previousModel = '';

function respondJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** 澄清 JSON 最终回答样本（候选 ≤5、带类型）。 */
function clarifyFixture(): string {
  return JSON.stringify({
    clarification: {
      prompt: '你要查看哪一个聚合？',
      candidates: [
        { id: '1', name: '聚合甲', type: 'aggregate' },
        { id: '2', name: '聚合乙', type: 'aggregate' },
      ],
    },
  });
}

/** XSS 注入样本：伪协议、脚本标签、事件属性、图片语法（原文应可见保留）。 */
function xssFixture(): string {
  return [
    '# 安全说明',
    '',
    '[正常链接](https://example.com/doc)',
    '',
    '[伪协议](javascript:alert(1))',
    '',
    '文本 <script>alert(1)</script> 与 <img src=x onerror=alert(2)> 保留原文',
    '',
    '![图片](https://example.com/x.png)',
  ].join('\n');
}

function toolCall(id: string, name: string, args: Record<string, unknown>): unknown {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

/** 按最后一条用户消息与工具声明生成桩响应载荷（纯函数）。 */
function stubPayloadFor(userText: string, wantsTools: boolean, lastRole: string): unknown {
  const base = {
    id: 'chatcmpl-e2e-b4',
    object: 'chat.completion',
    model: STUB_MODEL,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: '桩响应：已收到你的消息。',
        } as Record<string, unknown>,
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 4, completion_tokens: 4, total_tokens: 8 },
  };
  const choice = base.choices[0];
  if (userText.includes('E2E_UNSUPPORTED')) {
    return {
      error: { message: 'tools is not supported', code: 'unsupported_parameter', param: 'tools' },
    };
  }
  if (userText.includes('E2E_FAIL')) {
    return { error: { message: 'stub upstream failure' } };
  }
  if (userText.includes('E2E_CLARIFY')) {
    choice.message.content = clarifyFixture();
    return base;
  }
  if (userText.includes('E2E_XSS')) {
    choice.message.content = xssFixture();
    return base;
  }
  const fresh = lastRole === 'user';
  if (wantsTools && fresh && userText.includes('E2E_TOOL_TOGGLE')) {
    choice.message.content = null;
    choice.message.tool_calls = [toolCall('call_b4_1', 'toggle_aggregate', stubToggleArgs)];
    choice.finish_reason = 'tool_calls';
    return base;
  }
  if (wantsTools && fresh && userText.includes('E2E_TOOL_CREATE')) {
    choice.message.content = null;
    choice.message.tool_calls = [
      toolCall('call_b4_2', 'create_resource', {
        body: { name: stubResourceName, kind: 'rules', ruleType: 'proxy' },
      }),
    ];
    choice.finish_reason = 'tool_calls';
    return base;
  }
  return base;
}

/** 桩响应状态归类：unsupported_parameter → 400（明确拒绝 tools）、其余错误 → 500。 */
function stubStatusFor(payload: unknown): number {
  if (payload && typeof payload === 'object' && 'error' in (payload as Record<string, unknown>)) {
    const err = (payload as { error: { code?: string } }).error;
    return err.code === 'unsupported_parameter' ? 400 : 500;
  }
  return 200;
}

function handleStub(req: http.IncomingMessage, res: http.ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    const authorized = String(req.headers.authorization || '') === `Bearer ${STUB_KEY}`;
    let userText = '';
    let wantsTools = false;
    let lastRole = '';
    try {
      const parsed = JSON.parse(body) as {
        messages?: Array<{ role?: string; content?: unknown }>;
        tools?: unknown;
      };
      wantsTools = Array.isArray(parsed.tools) && parsed.tools.length > 0;
      const msgs = parsed.messages || [];
      lastRole = String(msgs[msgs.length - 1]?.role ?? '');
      const users = msgs.filter((m) => m.role === 'user');
      const last = users[users.length - 1];
      userText = typeof last?.content === 'string' ? last.content : '';
    } catch {
      // 解析失败按空输入处理
    }
    if (!String(req.url || '').includes('/chat/completions')) {
      respondJson(res, 404, { error: { message: 'stub not found' } });
      return;
    }
    if (!authorized) {
      respondJson(res, 401, { error: { message: 'stub auth' } });
      return;
    }
    if (userText.includes('E2E_SLOW_KEEP')) {
      const timer = setTimeout(() => {
        slowTimers.delete(timer);
        if (!res.destroyed) respondJson(res, 200, stubPayloadFor(userText, false, 'user'));
      }, 30000);
      slowTimers.add(timer);
      res.on('close', () => {
        clearTimeout(timer);
        slowTimers.delete(timer);
      });
      return;
    }
    const payload = stubPayloadFor(userText, wantsTools, lastRole);
    respondJson(res, stubStatusFor(payload), payload);
  });
}

async function startStub(): Promise<void> {
  server = http.createServer(handleStub);
  await new Promise<void>((resolve) => {
    server?.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo | null;
  if (!address || typeof address.port !== 'number') throw new Error('桩端口不可用');
  stubPort = address.port;
}

async function stopStub(): Promise<void> {
  for (const timer of slowTimers) clearTimeout(timer);
  slowTimers.clear();
  if (!server) return;
  const current = server;
  server = null;
  current.closeAllConnections();
  await new Promise<void>((resolve) => current.close(() => resolve()));
}

// 批次 5：模型三键唯一写入口为工作台配置端点（通用 PUT /settings 已移除三键字段）。
async function configureStub(apiCtx: APIRequestContext): Promise<void> {
  const configResponse = await apiCtx.get('/api/v1/ai-workbench/config');
  expect(configResponse.status()).toBe(200);
  const config = (await configResponse.json()).data as {
    aiBaseUrl?: string;
    aiModel?: string;
  };
  previousBaseUrl = config.aiBaseUrl || '';
  previousModel = config.aiModel || '';
  const put = await apiCtx.put('/api/v1/ai-workbench/config', {
    data: {
      aiBaseUrl: `http://127.0.0.1:${stubPort}/v1`,
      aiModel: STUB_MODEL,
      apiKey: STUB_KEY,
    },
  });
  expect(put.status()).toBe(200);
}

async function enableWrite(apiCtx: APIRequestContext, tool: string): Promise<void> {
  const patch = await apiCtx.patch(`/api/v1/ai-workbench/capabilities/${tool}`, {
    data: { enabled: true, roleVisibility: [ROLE] },
  });
  expect(patch.status(), await patch.text()).toBe(200);
}

async function disableWrite(apiCtx: APIRequestContext, tool: string): Promise<void> {
  const patch = await apiCtx.patch(`/api/v1/ai-workbench/capabilities/${tool}`, {
    data: { enabled: false },
  });
  expect(patch.status()).toBe(200);
}

async function openWorkbench(page: import('@playwright/test').Page): Promise<void> {
  await loginApi(page.request);
  await gotoHash(page, '#/ai');
  await expect(page.getByTestId('page-ai')).toBeVisible({ timeout: 15000 });
}

async function sendMessage(page: import('@playwright/test').Page, text: string): Promise<void> {
  const input = page.getByTestId('composer-input');
  await input.fill(text);
  await input.press('Enter');
}

/** 种子聚合并读取 revision，写入桩的 toggle 参数（beforeAll 收口）。 */
async function prepareToggleTarget(apiCtx: APIRequestContext): Promise<void> {
  const fixtures = await seedFixtures(apiCtx, 'B4-E-');
  fixturesRef = fixtures;
  const aggregateId = fixtures.aggRules.id;
  expect(aggregateId, '种子聚合 id').toBeGreaterThan(0);
  const detail = await apiCtx.get(`/api/v1/aggregates/${aggregateId}`);
  expect(detail.status()).toBe(200);
  const revision = ((await detail.json()) as { data: { revision: number } }).data.revision;
  stubToggleArgs = { id: aggregateId, enabled: false, expectedRevision: revision };
}

test.beforeAll(async ({ playwright, baseURL }) => {
  await startStub();
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  await configureStub(api);
  await prepareToggleTarget(api);
});

test.afterAll(async () => {
  if (api) {
    for (const tool of ['toggle_aggregate', 'create_resource']) {
      try {
        await disableWrite(api, tool);
      } catch {
        console.warn(`[ai-workbench-e2e] 恢复 ${tool} 覆盖失败`);
      }
    }
    try {
      await api.put('/api/v1/ai-workbench/config', {
        data: {
          aiBaseUrl: previousBaseUrl,
          aiModel: previousModel,
          clearKey: true,
          confirmClear: true,
        },
      });
    } catch {
      console.warn('[ai-workbench-e2e] 恢复 AI 设置失败');
    }
    try {
      const search = await api.get(`/api/v1/resources?q=${encodeURIComponent(stubResourceName)}`);
      const rows =
        ((await search.json()) as { data?: Array<{ id: number; name: string }> }).data ?? [];
      const created = rows.find((row) => row.name === stubResourceName);
      if (created) await deleteEntity(api, `/api/v1/resources/${created.id}`);
    } catch {
      console.warn('[ai-workbench-e2e] 清理 E1b 创建资源失败');
    }
    if (fixturesRef) {
      try {
        const leftovers = await cleanupFixtures(api, fixturesRef);
        if (leftovers.length > 0) console.warn('[ai-workbench-e2e] 夹具残留:', leftovers);
      } catch {
        console.warn('[ai-workbench-e2e] 夹具清理异常');
      }
    }
  }
  await stopStub();
});

test('E2 路由替换与旧接口下线', async ({ page }) => {
  await openWorkbench(page);
  await expect(page.getByTestId('composer')).toBeVisible();
  const nav = page.locator('nav, aside, [role="navigation"]');
  await expect(nav.getByText('AI 工作台').first()).toBeVisible();
  // 批次 5：旧助手接口真 404（标准未找到错误体，无兼容开关/转发，T24-01）。
  const legacy = await api!.post('/api/v1/ai/chat', {
    data: { messages: [{ role: 'user', content: '回归检查' }] },
  });
  expect(legacy.status(), await legacy.text()).toBe(404);
  const legacyBody = (await legacy.json()) as { error?: { code?: string } };
  expect(legacyBody.error?.code).toBe('not_found');
  const caps = await api!.get('/api/v1/ai-workbench/capabilities');
  const capsBody = (await caps.json()) as { data: unknown[] };
  // 能力数派生（不写死）：路由声明（aiCapabilityOperations）+ 非路由声明
  //（aiNonRouteCapabilityTools）之和，来自结构基线单一事实来源——批 2/3 增能力时
  // 基线随 npm run baseline:sync 更新，此处无需跟随。
  const baseline = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), '.quality/structure-baseline.json'), 'utf8'),
  ) as { routes: { aiCapabilityOperations: string[]; aiNonRouteCapabilityTools: string[] } };
  const expectedCapabilities =
    baseline.routes.aiCapabilityOperations.length +
    baseline.routes.aiNonRouteCapabilityTools.length;
  expect(capsBody.data.length).toBe(expectedCapabilities);
});

test('E3 澄清候选点选插入输入框', async ({ page }) => {
  await openWorkbench(page);
  await sendMessage(page, 'E2E_CLARIFY 帮我看看聚合');
  const group = page.getByTestId('clarification-group').first();
  await expect(group).toBeVisible({ timeout: 20000 });
  await group.getByTestId('clarification-candidate').first().click();
  await expect(page.getByTestId('composer-input')).toHaveValue('聚合甲');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByTestId('message-user').last()).toContainText('聚合甲', {
    timeout: 10000,
  });
});

test('E6 四态抽测：上游失败与不支持工具调用', async ({ page }) => {
  await openWorkbench(page);
  await sendMessage(page, 'E2E_FAIL 触发上游失败');
  await expect(page.getByTestId('run-failed-block').first()).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('run-retry').first()).toBeVisible();
  await sendMessage(page, 'E2E_UNSUPPORTED 触发不支持');
  const unsupportedCard = page
    .getByTestId('run-card')
    .filter({ hasText: 'E2E_UNSUPPORTED' })
    .last();
  await expect(unsupportedCard.getByTestId('run-change-model')).toBeVisible({ timeout: 20000 });
  await expect(unsupportedCard.getByTestId('run-retry')).toHaveCount(0);
});

test('E7 三视口深浅色无横向溢出', async ({ page }) => {
  await openWorkbench(page);
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 900, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const overflow = await page.evaluate(() => {
        const el = document.scrollingElement ?? document.documentElement;
        return el.scrollWidth - el.clientWidth;
      });
      expect(overflow, `${viewport.width}×${scheme}`).toBeLessThanOrEqual(1);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
});

test('E8 XSS 浏览器层：注入样本零执行', async ({ page }) => {
  let dialogCount = 0;
  page.on('dialog', () => {
    dialogCount += 1;
  });
  const external: string[] = [];
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)(?!localhost)/, (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  await openWorkbench(page);
  await sendMessage(page, 'E2E_XSS 展示注入样本');
  const assistant = page.getByTestId('message-assistant').last();
  await expect(assistant).toBeVisible({ timeout: 20000 });
  await expect(assistant).toContainText('<script>');
  await expect(assistant.locator('script, iframe, img')).toHaveCount(0);
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(dialogCount).toBe(0);
  expect(external).toEqual([]);
});

test('E10b 网关推理全局覆盖：表单补回、非法阈值拦截、保存生效', async ({ page }) => {
  await openWorkbench(page);
  await gotoHash(page, '#/settings?section=ai-workbench');
  const override = page.getByTestId('reasoning-override');
  await expect(override).toBeVisible({ timeout: 15000 });
  // 表单补回（批次 5 §5-19）：读取回填默认值。
  await expect(page.getByTestId('reasoning-mode')).toBeVisible();
  // 非法阈值客户端拦截，零保存请求。
  await page.getByTestId('reasoning-min-max').fill('abc');
  await page.getByTestId('reasoning-save').click();
  await expect(page.getByTestId('reasoning-error')).toBeVisible();
  // 合法保存生效并回读一致（紧急覆盖=始终注入，随后恢复）。
  await page.getByTestId('reasoning-override').selectOption('always');
  await page.getByTestId('reasoning-min-max').fill('2048');
  await page.getByTestId('reasoning-save').click();
  await expect(page.getByTestId('reasoning-result')).toContainText('已保存', { timeout: 10000 });
  const settings = await api!.get('/api/v1/settings');
  const body = (await settings.json()) as {
    data: { settings: { aiThinkingOverride: string; aiThinkingMinMaxTokens: string } };
  };
  expect(body.data.settings.aiThinkingOverride).toBe('always');
  expect(body.data.settings.aiThinkingMinMaxTokens).toBe('2048');
  // 复原（共享实例口径：改回原值）。
  await api!.put('/api/v1/settings', {
    data: { aiThinkingOverride: 'none', aiThinkingMode: '', aiThinkingMinMaxTokens: '' },
  });
});

test('E10 设置分区：改地址未重填密钥被拦', async ({ page }) => {
  await openWorkbench(page);
  await gotoHash(page, '#/settings?section=ai-workbench&panel=model');
  await expect(page.getByTestId('config-base-url')).toBeVisible({ timeout: 15000 });
  await page.getByTestId('config-base-url').fill(`http://127.0.0.1:${stubPort + 1}/v1`);
  await page.getByRole('button', { name: '保存' }).first().click();
  await expect(page.getByText('更换接口地址后需要重新填写 API Key').first()).toBeVisible({
    timeout: 10000,
  });
});

test('E11 报表工作台维度', async ({ page }) => {
  await openWorkbench(page);
  await gotoHash(page, '#/logs?tab=ai&budgetScope=workbench');
  await expect(page.getByText('工作台用量').first()).toBeVisible({ timeout: 15000 });
  expect(page.url()).toContain('budgetScope=workbench');
});

test('E13/E14 权限与导航回归', async ({ page }) => {
  await openWorkbench(page);
  const nav = page.locator('nav, aside, [role="navigation"]');
  await expect(nav.getByText('AI 工作台').first()).toBeVisible();
  await gotoHash(page, '#/ai?conversation=abc');
  await expect(page.getByTestId('page-ai')).toBeVisible();
});

test('E12 吊销断流：运行中登出，心跳周期内离开工作台', async ({ page }) => {
  await openWorkbench(page);
  await sendMessage(page, 'E2E_SLOW_KEEP 运行保持，稍后我会登出');
  await expect(page.getByTestId('run-card').first()).toBeVisible({ timeout: 20000 });
  await page.request.post('/api/v1/auth/logout');
  await page.waitForURL(/login|auth/, { timeout: 45000 }).catch(() => {});
  const url = page.url();
  const onLogin =
    /login|auth/.test(url) ||
    (await page
      .getByText('登录')
      .first()
      .isVisible()
      .catch(() => false));
  expect(onLogin, `吊销后应离开工作台（当前 URL: ${url}）`).toBe(true);
});

// 写能力启用 → 指定角色 → 提案生成 → 审批（AC-11-4 / AC-05；返工 P1 修复后转绿，
// 串行执行：E1 启用 toggle_aggregate、E1b 启用 create_resource）。
test.describe.serial('写能力启用全链（AC-11-4 / AC-05）', () => {
  test('E1 主流程：elevated 提案二次确认审批执行', async ({ page }) => {
    await enableWrite(api!, 'toggle_aggregate');
    await openWorkbench(page);
    await sendMessage(page, 'E2E_TOOL_TOGGLE 停用种子聚合');
    await expect(page.getByTestId('run-card').first()).toBeVisible({ timeout: 20000 });
    const proposal = page.getByTestId('proposal-card').first();
    await expect(proposal).toBeVisible({ timeout: 30000 });
    await expect(proposal.getByTestId('proposal-status-label')).toContainText('待审批');
    await proposal.getByTestId('proposal-primary').click();
    const dialog = page.getByTestId('proposal-confirm-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('proposal-confirm-accept').click();
    await expect(proposal.getByTestId('proposal-status-label')).toContainText('执行完成', {
      timeout: 20000,
    });
  });

  test('E1b 待确认提案主按钮直接批准（无弹窗）', async ({ page }) => {
    await enableWrite(api!, 'create_resource');
    stubResourceName = `e2e-b4-${uniqueSuffix()}`.slice(0, 24);
    await openWorkbench(page);
    await sendMessage(page, 'E2E_TOOL_CREATE 新建一个规则资源');
    const proposal = page.getByTestId('proposal-card').first();
    await expect(proposal).toBeVisible({ timeout: 30000 });
    await expect(proposal.getByTestId('proposal-status-label')).toContainText('待确认');
    await proposal.getByTestId('proposal-primary').click();
    await expect(proposal.getByTestId('proposal-status-label')).toContainText('执行完成', {
      timeout: 20000,
    });
    await expect(page.getByTestId('proposal-confirm-dialog')).toHaveCount(0);
  });
});
