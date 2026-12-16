import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import { BASE_PATH, gotoHash, loginApi, scanSecrets, uniqueSuffix } from '../helpers/e2e-helpers';

/*
 * AI 助手受控 e2e（W3-5 AC-12）：本地 127.0.0.1 随机端口 OpenAI 兼容桩，
 * 临时实例 AI 设置指向该桩；覆盖对话成功、失败/错误态、取消/中止。
 * 不访问真实外部 AI 上游、不使用真实 key；结束恢复设置并关闭桩。
 */
const STUB_KEY = `sk-e2e-stub-${uniqueSuffix()}`;
const STUB_MODEL = 'stub-model';
const REPLY_TEXT = '桩响应：已收到你的消息。';

interface StubRequest {
  path: string;
  authorized: boolean;
  body: string;
}

let server: http.Server | null = null;
let stubPort = 0;
let api: APIRequestContext | null = null;
let stubRequests: StubRequest[] = [];
let previousAi: { aiBaseUrl: string; aiModel: string } | null = null;
const slowTimers = new Set<NodeJS.Timeout>();

function respondJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(text);
}

function completionBody(content: string): unknown {
  return {
    id: 'chatcmpl-e2e-stub',
    object: 'chat.completion',
    model: STUB_MODEL,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 },
  };
}

function lastUserText(body: string): string {
  try {
    const parsed = JSON.parse(body) as { messages?: Array<{ role?: string; content?: unknown }> };
    const users = (parsed.messages || []).filter((item) => item.role === 'user');
    const last = users[users.length - 1];
    return typeof last?.content === 'string' ? last.content : '';
  } catch {
    return '';
  }
}

function handleStub(req: http.IncomingMessage, res: http.ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    const auth = String(req.headers.authorization || '');
    stubRequests.push({
      path: String(req.url || ''),
      authorized: auth === `Bearer ${STUB_KEY}`,
      body,
    });
    const text = lastUserText(body);
    if (
      !String(req.url || '').startsWith(`/v1/chat/completions`) &&
      !String(req.url || '').startsWith(`/chat/completions`)
    ) {
      respondJson(res, 404, { error: { message: 'not found' } });
      return;
    }
    if (text.includes('E2E_FAIL')) {
      respondJson(res, 500, { error: { message: 'stub upstream failure' } });
      return;
    }
    if (text.includes('E2E_SLOW')) {
      const timer = setTimeout(() => {
        slowTimers.delete(timer);
        if (!res.destroyed) respondJson(res, 200, completionBody('慢速桩响应应被中止'));
      }, 6000);
      slowTimers.add(timer);
      res.on('close', () => {
        clearTimeout(timer);
        slowTimers.delete(timer);
      });
      return;
    }
    respondJson(res, 200, completionBody(REPLY_TEXT));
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

async function configureStubSettings(): Promise<void> {
  if (!api) throw new Error('api context missing');
  const settingsResponse = await api.get(`${BASE_PATH}/api/v1/settings`);
  expect(settingsResponse.status(), await settingsResponse.text()).toBe(200);
  const settings = (await settingsResponse.json()).data.settings as {
    aiBaseUrl?: string;
    aiModel?: string;
  };
  previousAi = { aiBaseUrl: settings.aiBaseUrl || '', aiModel: settings.aiModel || '' };
  const put = await api.put(`${BASE_PATH}/api/v1/settings`, {
    data: {
      aiBaseUrl: `http://127.0.0.1:${stubPort}/v1`,
      aiModel: STUB_MODEL,
      aiApiKey: STUB_KEY,
    },
  });
  expect(put.status(), await put.text()).toBe(200);
}

async function restoreSettings(): Promise<void> {
  if (!api || !previousAi) return;
  try {
    const put = await api.put(`${BASE_PATH}/api/v1/settings`, {
      data: { aiBaseUrl: previousAi.aiBaseUrl, aiModel: previousAi.aiModel, aiApiKey: '' },
    });
    if (!put.ok()) console.warn('[ai-e2e] 恢复 AI 设置失败');
  } catch {
    console.warn('[ai-e2e] 恢复 AI 设置异常');
  }
}

async function openAi(page: import('@playwright/test').Page): Promise<void> {
  await loginApi(page.request);
  await gotoHash(page, '#/ai');
  await expect(page.getByTestId('page-ai')).toBeVisible();
  await expect(page.getByTestId('ai-status-chip')).toContainText('已配置');
}

async function sendMessage(page: import('@playwright/test').Page, text: string): Promise<void> {
  await page.getByLabel('给 AI 发送消息').fill(text);
  await page.getByTestId('action-send-ai').click();
}

test.beforeAll(async ({ playwright, baseURL }) => {
  await startStub();
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  await configureStubSettings();
});

test.afterAll(async () => {
  await restoreSettings();
  await api?.dispose();
  api = null;
  await stopStub();
  stubRequests = [];
});

test('AI-E2E-01 对话成功：本地桩返回并展示，DOM/存储无测试密钥', async ({ page }) => {
  await openAi(page);
  await sendMessage(page, '你好，E2E 成功');
  const reply = page.getByTestId('ai-message-assistant').last();
  await expect(reply).toContainText(REPLY_TEXT);
  expect(stubRequests.length).toBeGreaterThan(0);
  expect(stubRequests.every((item) => item.authorized)).toBe(true);
  expect(stubRequests.some((item) => item.body.includes(STUB_MODEL))).toBe(true);
  expect(stubRequests.every((item) => item.path.startsWith('/v1/chat/completions'))).toBe(true);
  const scan = await scanSecrets(page, [STUB_KEY]);
  expect(scan.hits).toEqual([]);
});

test('AI-E2E-02 上游失败：展示错误态并可重试', async ({ page }) => {
  await openAi(page);
  await sendMessage(page, '请触发失败 E2E_FAIL');
  const failed = page.getByTestId('ai-message-assistant').last();
  await expect(failed).toContainText('请求失败');
  await expect(failed).toContainText(/上游服务错误|AI 接口返回 500/);
  await expect(failed.getByRole('button', { name: '重试' })).toBeVisible();
});

test('AI-E2E-03 取消/中止：发送中点击停止，无失败消息残留', async ({ page }) => {
  await openAi(page);
  await sendMessage(page, '请慢速 E2E_SLOW');
  await expect(page.getByTestId('action-stop-ai')).toBeVisible();
  await page.getByTestId('action-stop-ai').click();
  await expect(page.getByTestId('action-stop-ai')).toHaveCount(0);
  await expect(page.getByTestId('action-send-ai')).toBeVisible();
  await expect(page.getByTestId('ai-message-user')).toHaveCount(1);
  await expect(page.getByTestId('ai-message-assistant')).toHaveCount(0);
  await expect(page.getByText('已停止生成')).toBeVisible();
  await expect(page.getByText('请求失败')).toHaveCount(0);
});
