import http from 'node:http';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { e2eApiContext, expect, test } from '../helpers/playwright';
import { gotoHash, loginApi, uniqueSuffix } from '../helpers/e2e-helpers';

/*
 * AI 工作台 Phase 4 批 5 e2e（角色管理 / 历史搜索 / 导出 / 用户反馈 / 390 工具条）：
 * - 真实后端 + 127.0.0.1 随机端口 OpenAI 兼容桩（不访问外网、不使用真实 key）；
 * - 临时 DATA_DIR；唯一前缀 E2E-P4B5-<run>-；afterAll 恢复 AI 配置与能力覆盖并清理自建数据。
 */

const RUN = uniqueSuffix();
const PREFIX = `E2E-P4B5-${RUN}-`;
const STUB_KEY = `sk-e2e-p4b5-${RUN}`;
const STUB_MODEL = 'stub-model';

let server: http.Server | null = null;
let stubPort = 0;
let api: APIRequestContext | null = null;
let previousBaseUrl = '';
let previousModel = '';
let deleteResourceCapabilityOriginal: { enabled: boolean; roleVisibility: string[] } | null = null;
const createdConversations: number[] = [];
const createdRoles: number[] = [];

function respondJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function startStub(): Promise<void> {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url?.endsWith('/chat/completions')) {
        respondJson(res, 200, {
          id: 'chatcmpl-e2e-p4b5',
          object: 'chat.completion',
          model: STUB_MODEL,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '桩回答：已收到。' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 4, completion_tokens: 4, total_tokens: 8 },
        });
        return;
      }
      respondJson(res, 404, { error: { message: 'not found' } });
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', () => resolve()));
  stubPort = (server?.address() as AddressInfo).port;
}

async function stopStub(): Promise<void> {
  if (!server) return;
  const current = server;
  server = null;
  current.closeAllConnections();
  await new Promise<void>((resolve) => current.close(() => resolve()));
}

async function configureStub(apiCtx: APIRequestContext): Promise<void> {
  const configResponse = await apiCtx.get('/api/v1/ai-workbench/config');
  expect(configResponse.status()).toBe(200);
  const config = (await configResponse.json()).data as { aiBaseUrl?: string; aiModel?: string };
  previousBaseUrl = config.aiBaseUrl || '';
  previousModel = config.aiModel || '';
  const put = await apiCtx.put('/api/v1/ai-workbench/config', {
    data: {
      aiBaseUrl: `http://127.0.0.1:${stubPort}/v1`,
      aiModel: STUB_MODEL,
      apiKey: STUB_KEY,
    },
  });
  expect(put.status(), await put.text()).toBe(200);
}

async function createConversation(apiCtx: APIRequestContext, title: string): Promise<number> {
  const res = await apiCtx.post('/api/v1/ai-workbench/conversations', { data: { title } });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { data: { id: number } }).data.id;
  createdConversations.push(id);
  return id;
}

async function waitRunDone(apiCtx: APIRequestContext, conversationId: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const res = await apiCtx.get(
      `/api/v1/ai-workbench/runs?conversationId=${conversationId}&limit=1`,
    );
    if (res.status() === 200) {
      const rows = ((await res.json()) as { data: Array<{ status: string }> }).data;
      if (rows[0] && rows[0].status !== 'running') return;
    }
    if (Date.now() > deadline) throw new Error('运行未在 15s 内终态');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function seedConversationWithMessage(
  apiCtx: APIRequestContext,
  title: string,
  content: string,
): Promise<number> {
  const id = await createConversation(apiCtx, title);
  const sent = await apiCtx.post(`/api/v1/ai-workbench/conversations/${id}/messages`, {
    data: { content, agent: '通用助手' },
  });
  expect(sent.status(), await sent.text()).toBe(202);
  await waitRunDone(apiCtx, id);
  return id;
}

async function openPage(page: Page, hash: string, readyTestId = 'page-ai'): Promise<void> {
  await loginApi(page.request);
  await gotoHash(page, hash);
  await expect(page.getByTestId(readyTestId)).toBeVisible({ timeout: 15_000 });
}

async function captureCapability(
  apiCtx: APIRequestContext,
  toolName: string,
): Promise<{ enabled: boolean; roleVisibility: string[] }> {
  const res = await apiCtx.get('/api/v1/ai-workbench/capabilities');
  expect(res.status()).toBe(200);
  const rows = (
    (await res.json()) as {
      data: Array<{ toolName: string; enabled: boolean; roleVisibility: string[] }>;
    }
  ).data;
  const row = rows.find((item) => item.toolName === toolName);
  if (!row) throw new Error(`能力 ${toolName} 缺失`);
  return { enabled: row.enabled, roleVisibility: row.roleVisibility };
}

async function patchCapability(
  apiCtx: APIRequestContext,
  toolName: string,
  data: Record<string, unknown>,
): Promise<void> {
  const res = await apiCtx.patch(`/api/v1/ai-workbench/capabilities/${toolName}`, { data });
  expect(res.status(), await res.text()).toBe(200);
}

test.beforeAll(async ({ playwright, baseURL }) => {
  await startStub();
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  deleteResourceCapabilityOriginal = await captureCapability(api, 'delete_resource');
  await configureStub(api);
});

test.afterAll(async () => {
  if (api) {
    if (deleteResourceCapabilityOriginal) {
      try {
        await patchCapability(api, 'delete_resource', deleteResourceCapabilityOriginal);
      } catch {
        console.warn('[p4b5-e2e] 恢复 delete_resource 能力失败');
      }
    }
    for (const id of createdRoles) {
      try {
        await api.delete(`/api/v1/ai-workbench/roles/${id}`);
      } catch {
        /* 已删除或未创建 */
      }
    }
    for (const id of createdConversations) {
      try {
        await api.delete(`/api/v1/ai-workbench/conversations/${id}`);
      } catch {
        /* 已删除 */
      }
    }
    try {
      if (previousBaseUrl.startsWith('http')) {
        await api.put('/api/v1/ai-workbench/config', {
          data: {
            aiBaseUrl: previousBaseUrl,
            aiModel: previousModel,
            clearKey: true,
            confirmClear: true,
          },
        });
      }
    } catch {
      console.warn('[p4b5-e2e] 恢复 AI 配置失败');
    }
  }
  await stopStub();
});

async function expectRoleDialogHints(dialog: Locator): Promise<void> {
  await expect(dialog).toContainText(
    '自定义角色不参与关键词自动匹配；在对话里说「用 角色名 视角」即可点名',
  );
  await expect(dialog).toContainText(
    '不能用纯数字编号；与内置角色形近或全半角不同的名称不做限制，请自行区分',
  );
  await expect(dialog).toContainText(
    '取消勾选只影响本角色的策略；内置角色的预设工具可能在下次启动被补回，想彻底停用请到写能力开关停用',
  );
}

async function expectPureNumberBlocked(page: Page, dialog: Locator): Promise<void> {
  const postRequests: string[] = [];
  const listener = (request: { method(): string; url(): string }): void => {
    if (request.method() === 'POST' && request.url().includes('/api/v1/ai-workbench/roles')) {
      postRequests.push(request.url());
    }
  };
  page.on('request', listener);
  await dialog.getByTestId('role-form-name').fill('123');
  await dialog.getByTestId('role-form-prompt').fill('翻译提示词');
  await dialog.getByTestId('role-form-save').click();
  await expect(dialog.getByTestId('role-form-name-error')).toContainText(
    '角色名称不能是纯数字编号',
  );
  expect(postRequests.length).toBe(0);
  page.off('request', listener);
}

async function dismissRoleDialog(page: Page, dialog: Locator): Promise<void> {
  await page.keyboard.press('Escape');
  const discard = page.getByRole('button', { name: '放弃修改' });
  if ((await discard.count()) > 0) await discard.click();
  await expect(dialog).toBeHidden();
}

async function createCustomRole(page: Page, dialog: Locator, roleName: string): Promise<number> {
  await page.getByTestId('role-create').click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('role-form-name').fill(roleName);
  await dialog.getByTestId('role-form-prompt').fill('翻译提示词');
  await dialog.getByTestId('role-form-save').click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await expect(page.getByTestId('roles-status')).toContainText('角色保存成功');
  const row = page.locator('[data-testid="role-row"]').filter({ hasText: roleName });
  await expect(row).toBeVisible();
  const roleId = Number(await row.getAttribute('data-role-id'));
  expect(roleId).toBeGreaterThan(0);
  createdRoles.push(roleId);
  await expect(row).toContainText('自定义');
  return roleId;
}

async function renameCustomRole(
  page: Page,
  dialog: Locator,
  roleName: string,
  renamed: string,
): Promise<void> {
  const row = page.locator('[data-testid="role-row"]').filter({ hasText: roleName });
  await row.getByTestId('role-edit').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`编辑角色「${roleName}」`);
  await dialog.getByTestId('role-form-name').fill(renamed);
  await dialog.getByTestId('role-form-save').click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await expect(page.locator('[data-testid="role-row"]').filter({ hasText: renamed })).toBeVisible();
}

async function expectBuiltinRolesAndGenericConfirm(page: Page): Promise<void> {
  const genericRow = page.locator('[data-testid="role-row"]').filter({ hasText: '通用助手' });
  await expect(genericRow.getByTestId('role-delete')).toHaveCount(0);
  const configuratorRow = page.locator('[data-testid="role-row"]').filter({ hasText: '配置师' });
  await expect(configuratorRow.getByTestId('role-delete')).toHaveCount(0);
  await genericRow.getByTestId('role-enabled').click();
  const confirm = page.getByTestId('role-toggle-confirm');
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('停用「通用助手」？');
  await expect(confirm).toContainText('未指定角色的触发器将不再运行；在途运行不受影响。');
  await confirm.getByRole('button', { name: '取消' }).click();
  await expect(confirm).toBeHidden();
}

async function toggleCustomRole(renamedRow: Locator): Promise<void> {
  await renamedRow.getByTestId('role-enabled').click();
  await expect(renamedRow).toContainText('停用', { timeout: 10_000 });
  await renamedRow.getByTestId('role-enabled').click();
  await expect(renamedRow).toContainText('启用', { timeout: 10_000 });
}

async function expectResidueCreateBlocked(
  page: Page,
  dialog: Locator,
  residueName: string,
): Promise<void> {
  await page.getByTestId('role-create').click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('role-form-name').fill(residueName);
  await dialog.getByTestId('role-form-prompt').fill('残留提示词');
  await dialog.getByTestId('role-form-save').click();
  await expect(dialog.getByTestId('role-form-name-error')).toContainText(
    '该名称仍有能力可见性残留，请先在能力面板清理',
  );
  await dismissRoleDialog(page, dialog);
}

async function removeResidueInCapabilityPanel(page: Page, residueName: string): Promise<void> {
  await gotoHash(page, '#/settings?section=ai-workbench&panel=capabilities');
  await expect(page.getByTestId('capability-panel')).toBeVisible();
  const capRow = page
    .locator('[data-testid="capability-row"]')
    .filter({ hasText: 'delete_resource' });
  await expect(capRow).toBeVisible({ timeout: 10_000 });
  await capRow.getByTestId('capability-edit').click();
  const capDialog = page.getByTestId('capability-dialog');
  await expect(capDialog).toBeVisible();
  await expect(capDialog.getByTestId('capability-visibility-residue')).toContainText(residueName);
  await capDialog.getByRole('button', { name: `移除 ${residueName}` }).click();
  await capDialog.getByTestId('capability-dialog-save').click();
  await expect(capDialog).toBeHidden({ timeout: 10_000 });
}

async function createResidueRoleAfterCleanup(
  page: Page,
  dialog: Locator,
  residueName: string,
): Promise<void> {
  await gotoHash(page, '#/settings?section=ai-workbench&panel=roles');
  await page.getByTestId('role-create').click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('role-form-name').fill(residueName);
  await dialog.getByTestId('role-form-prompt').fill('残留提示词');
  await dialog.getByTestId('role-form-save').click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  const residueRow = page.locator('[data-testid="role-row"]').filter({ hasText: residueName });
  await expect(residueRow).toBeVisible();
  const residueId = Number(await residueRow.getAttribute('data-role-id'));
  if (residueId > 0) createdRoles.push(residueId);
}

async function deleteCustomRole(page: Page, renamedRow: Locator, renamed: string): Promise<void> {
  await renamedRow.getByTestId('role-delete').click();
  const deleteDialog = page.getByTestId('role-delete-dialog');
  await expect(deleteDialog).toBeVisible();
  await expect(deleteDialog).toContainText(`删除角色「${renamed}」？`);
  await expect(deleteDialog).toContainText('删除后无法恢复；历史运行保留，但不再显示角色名。');
  await deleteDialog.getByTestId('role-confirm-accept').click();
  await expect(deleteDialog).toBeHidden({ timeout: 10_000 });
  await expect(page.locator('[data-testid="role-row"]').filter({ hasText: renamed })).toHaveCount(
    0,
  );
  await expect(page.getByTestId('roles-status')).toContainText('角色删除成功');
}

test('F-A/F-C：角色管理面板 CRUD、固定提示、纯数字名零请求、停用确认与残留清理', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openPage(page, '#/settings?section=ai-workbench&panel=roles', 'page-settings');
  await expect(page.getByTestId('roles-panel')).toBeVisible();
  await expect(page.locator('[data-testid="role-row"]').first()).toBeVisible({ timeout: 10_000 });
  expect(await page.locator('[data-testid="role-row"]').count()).toBeGreaterThanOrEqual(6);
  expect(page.url()).not.toContain('panel=roles');

  const roleName = `${PREFIX}翻译助手`;
  const renamed = `${PREFIX}翻译助手2`;
  const dialog = page.getByTestId('role-dialog');
  await page.getByTestId('role-create').click();
  await expect(dialog).toBeVisible();
  await expectRoleDialogHints(dialog);
  await expectPureNumberBlocked(page, dialog);
  // 凭据样式名称：后端 422 固定文案透传。
  await dialog.getByTestId('role-form-name').fill(`sk-${RUN.replaceAll('-', '')}abcdef`);
  await dialog.getByTestId('role-form-save').click();
  await expect(dialog.getByTestId('role-form-name-error')).toContainText(
    '角色名称不能包含密钥或令牌样式的内容',
  );
  await dismissRoleDialog(page, dialog);

  await createCustomRole(page, dialog, roleName);
  await renameCustomRole(page, dialog, roleName, renamed);
  await expectBuiltinRolesAndGenericConfirm(page);
  const renamedRow = page.locator('[data-testid="role-row"]').filter({ hasText: renamed });
  await toggleCustomRole(renamedRow);

  // 可见性残留：创建被 409 拦截 → 能力面板移除 → 再创建成功。
  const residueName = `${PREFIX}残留角色`;
  await patchCapability(page.request as unknown as APIRequestContext, 'delete_resource', {
    enabled: false,
    roleVisibility: [residueName],
  });
  await page.reload();
  await expectResidueCreateBlocked(page, dialog, residueName);
  await removeResidueInCapabilityPanel(page, residueName);
  await createResidueRoleAfterCleanup(page, dialog, residueName);

  // 删除自定义角色（二次确认）。
  await deleteCustomRole(page, renamedRow, renamed);
});

test('F-E：历史抽屉搜索防抖、清除、空结果与搜索态删除', async ({ page }) => {
  test.setTimeout(150_000);
  const apiCtx = api as APIRequestContext;
  const token = `H402${RUN.replaceAll('-', '')}`;
  await createConversation(apiCtx, `${token} 标题命中`);
  await seedConversationWithMessage(apiCtx, `${token} 正文会话`, `包含正文关键字 ${token}`);
  await createConversation(apiCtx, `无关会话 ${RUN}`);

  await openPage(page, '#/ai');
  const qRequests: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('/api/v1/ai-workbench/conversations') && url.includes('q=')) {
      qRequests.push(url);
    }
  });
  await page.getByTestId('open-history').click();
  const box = page.getByRole('searchbox', { name: '搜索对话' });
  await expect(box).toBeVisible();
  await box.pressSequentially(token, { delay: 10 });
  await expect(page.locator('[data-testid="history-item"]')).toHaveCount(2, { timeout: 10_000 });
  expect(qRequests.filter((url) => url.includes(encodeURIComponent(token))).length).toBe(1);

  // 清除 → 全量列表（>=3）。
  await page.getByRole('button', { name: '清除搜索' }).click();
  await expect(page.locator('[data-testid="history-item"]').first()).toBeVisible();
  await expect
    .poll(async () => page.locator('[data-testid="history-item"]').count())
    .toBeGreaterThanOrEqual(3);

  // 无结果空态 + 清除搜索。
  await box.fill(`zzzz-${RUN}`);
  await expect(page.getByTestId('history-search-empty')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('history-search-empty')).toContainText('没有找到相关对话');
  await page.getByTestId('history-search-clear').click();
  await expect(page.locator('[data-testid="history-item"]').first()).toBeVisible();

  // 搜索态删除一条：列表更新（失效重取）。
  await box.fill(token);
  await expect(page.locator('[data-testid="history-item"]')).toHaveCount(2, { timeout: 10_000 });
  await page.locator('[data-testid="history-delete"]').first().click();
  const deleteDialog = page.getByTestId('history-delete-dialog');
  await expect(deleteDialog).toBeVisible();
  await deleteDialog.getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.locator('[data-testid="history-item"]')).toHaveCount(1, { timeout: 10_000 });
});

async function exportConversationAndAssertRedaction(page: Page, convId: number): Promise<void> {
  const exportButton = page.locator('[data-testid="conversation-export"]:visible');
  await expect(exportButton).toBeVisible();
  await expect(exportButton).toHaveAttribute(
    'title',
    '导出前会把链接、密钥样式、内网地址与服务器路径替换为占位',
  );
  const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
  expect(download.suggestedFilename()).toMatch(
    new RegExp(`^subdeck-conversation-${convId}-[0-9]{8}\\.md$`),
  );
  const filePath = await download.path();
  const content = fs.readFileSync(filePath, 'utf8');
  expect(content).toContain(`# 对话 #${convId}：${PREFIX}＜b＞反馈导出＜/b＞`);
  expect(content).toContain('[链接已脱敏]');
  expect(content).toContain('[IP已脱敏]');
  expect(content).toContain('[路径]');
  expect(content).not.toContain('https://example.com/secret');
  expect(content).not.toContain('203.0.113.10');
  expect(content).not.toContain('/srv/app/id_rsa');
  await expect(page.getByText('对话导出完成').first()).toBeVisible({ timeout: 10_000 });
}

async function submitDownFeedback(page: Page): Promise<void> {
  await page.getByTestId('message-feedback-down').click();
  await expect(page.getByTestId('message-feedback-detail')).toBeVisible();
  await expect(page.getByTestId('message-feedback-down')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('message-feedback-reason-inaccurate').click();
  await expect(page.getByTestId('message-feedback-reason-inaccurate')).toHaveAttribute(
    'data-state',
    'checked',
  );
  await page.getByTestId('message-feedback-note').fill('答非所问');
  await page.getByTestId('message-feedback-submit').click();
  await expect(page.getByTestId('message-feedback-detail')).toBeHidden({ timeout: 10_000 });
}

async function assertFeedbackRoundTripAndSettings(page: Page, convId: number): Promise<void> {
  await page.reload();
  await expect(page.getByTestId('message-feedback-down')).toHaveAttribute('aria-pressed', 'true', {
    timeout: 15_000,
  });
  await page.getByTestId('message-feedback-up').click();
  await expect(page.getByTestId('message-feedback-up')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('message-feedback-up').click();
  await expect(page.getByTestId('message-feedback-up')).toHaveAttribute('aria-pressed', 'false');
  // 重新点踩保存一条差评供设置页回查。
  await submitDownFeedback(page);
  await gotoHash(page, '#/settings?section=ai-workbench&panel=roles');
  const genericRow = page.locator('[data-testid="role-row"]').filter({ hasText: '通用助手' });
  await expect(genericRow).toBeVisible({ timeout: 10_000 });
  await expect(genericRow.getByLabel(/踩 1/)).toBeVisible({ timeout: 10_000 });
  await genericRow.getByTestId('role-feedback').click();
  await expect(page.getByTestId('feedback-view')).toBeVisible();
  await expect(page.getByTestId('feedback-redacted-hint')).toContainText(
    '摘录中的链接、地址与密钥样式替换为占位',
  );
  const item = page.getByTestId('feedback-item').filter({ hasText: '答非所问' }).first();
  await expect(item).toBeVisible({ timeout: 10_000 });
  await expect(item).toContainText('不准确');
  await expect(item).toContainText('[链接已脱敏]');
  await expect(item).toContainText('[IP已脱敏]');
  await item.getByTestId('feedback-open-conversation').click();
  await expect(page).toHaveURL(new RegExp(`#/ai\\?conversation=${convId}`));
}

test('F-F/F-D：会话导出下载脱敏与回答反馈回显、设置页差评回查', async ({ page }) => {
  test.setTimeout(150_000);
  const apiCtx = api as APIRequestContext;
  const convId = await seedConversationWithMessage(
    apiCtx,
    `${PREFIX}<b>反馈导出</b>`,
    `检查 https://example.com/secret 与 203.0.113.10 以及 /srv/app/id_rsa`,
  );
  await openPage(page, `#/ai?conversation=${convId}`);
  await expect(page.getByTestId('message-feedback')).toBeVisible({ timeout: 15_000 });

  // 导出：按钮可见、悬停说明逐字、下载事件与脱敏内容。
  await exportConversationAndAssertRedaction(page, convId);
  // 回答反馈：点踩即时提交并展开 → 选原因 + 备注 → 提交回显 → 刷新保持 → 赞/清除。
  await submitDownFeedback(page);
  await assertFeedbackRoundTripAndSettings(page, convId);
});

test('F-F/H：禁用态、<720 工具条导出按钮与 404 提示', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, '#/ai');
  const toolbar = page.getByTestId('workbench-toolbar');
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByTestId('conversation-export')).toBeVisible();
  await expect(toolbar.locator('button')).toHaveCount(4);
  const disabledExport = page.locator('[data-testid="conversation-export"]:visible');
  await expect(disabledExport).toHaveAttribute('title', /先打开或新建一段对话/);
  await expect(disabledExport).toBeDisabled();

  // 404：删除会话后导出（页面仍保留当前会话视图）。
  const apiCtx = api as APIRequestContext;
  const convId = await seedConversationWithMessage(apiCtx, `${PREFIX}将删除导出`, `内容 ${RUN}`);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPage(page, `#/ai?conversation=${convId}`);
  await expect(page.locator('[data-testid="conversation-export"]:visible')).toBeEnabled({
    timeout: 15_000,
  });
  const deleted = await apiCtx.delete(`/api/v1/ai-workbench/conversations/${convId}`);
  expect(deleted.status()).toBe(204);
  await page.locator('[data-testid="conversation-export"]:visible').click();
  await expect(page.getByText('会话不存在').first()).toBeVisible({ timeout: 10_000 });
});
