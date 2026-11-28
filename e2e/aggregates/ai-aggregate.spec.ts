import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  BASE_PATH,
  createAggregate,
  createResource,
  gotoHash,
  loginApi,
  uniqueSuffix,
  type AggregateFixture,
  type ResourceFixture,
} from '../helpers/e2e-helpers';

/*
 * AI 聚合 phase 2（01 AC-02/03/04、02 §3–§5）端到端：
 * - 一地址多类型、主备/常规、目标到模型行、按对外名/按顺序、接入信息（请求预览已按用户要求移除）；
 * - 390/900/1440 无横向溢出；主备隐藏权重、常规显示；
 * - 失效目标阻断保存。
 * 夹具全部为本文件创建（唯一前缀）并清理，不依赖全局 seed 的 AI 聚合。
 */

const PREFIX = `R1-T-AI2-${uniqueSuffix()}-`;
let api: APIRequestContext;
let chatA: ResourceFixture;
let chatB: ResourceFixture;
let primary: AggregateFixture;
let regular: AggregateFixture;

function aiResourceBody(name: string, slug: string, models: unknown[]) {
  return {
    name,
    slug,
    kind: 'ai_model',
    ai: {
      modelType: 'chat',
      model: 'mock-chat-up',
      baseUrl: 'https://api.example.com/v1',
      auth: 'none',
      models,
    },
    enabled: true,
  };
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL });
  await loginApi(api);
  chatA = await createResource(
    api,
    aiResourceBody(`${PREFIX}A 多模型`, `${PREFIX.toLowerCase()}ai-a`, [
      {
        model: 'mock-chat-up',
        mappings: ['demo-chat', 'demo-chat-latest'],
        type: 'chat',
        enabled: true,
      },
      { model: 'mock-embed-up', mappings: ['demo-emb'], type: 'embedding', enabled: true },
    ]),
  );
  chatB = await createResource(
    api,
    aiResourceBody(`${PREFIX}B 备选`, `${PREFIX.toLowerCase()}ai-b`, [
      { model: 'mock-chat-2', mappings: ['secondary-chat'], type: 'chat', enabled: true },
    ]),
  );
  primary = await createAggregate(api, {
    name: `${PREFIX}主备聚合`,
    slug: `${PREFIX.toLowerCase()}agg-primary`,
    kind: 'ai',
    config: {
      mode: 'primary_backup',
      targets: [
        { resourceId: chatA.id, model: 'mock-chat-up', type: 'chat', priority: 20, weight: 10 },
        { resourceId: chatB.id, model: 'mock-chat-2', type: 'chat', priority: 10, weight: 10 },
      ],
      scene: 'all',
    },
    accessToken: `R1-T-ai2-primary-${uniqueSuffix()}`,
  });
  regular = await createAggregate(api, {
    name: `${PREFIX}常规聚合`,
    slug: `${PREFIX.toLowerCase()}agg-regular`,
    kind: 'ai',
    config: {
      mode: 'regular',
      targets: [
        { resourceId: chatA.id, model: 'mock-chat-up', type: 'chat', priority: 10, weight: 30 },
        { resourceId: chatB.id, model: 'mock-chat-2', type: 'chat', priority: 10, weight: 70 },
      ],
      scene: 'all',
    },
    accessToken: `R1-T-ai2-regular-${uniqueSuffix()}`,
  });
});

test.afterAll(async () => {
  for (const aggregate of [primary, regular]) {
    if (!aggregate) continue;
    const response = await api.delete(`${BASE_PATH}/api/aggregates/${aggregate.id}`);
    expect([200, 204, 404], `清理 AI 聚合 #${aggregate.id}`).toContain(response.status());
  }
  for (const resource of [chatA, chatB]) {
    if (!resource) continue;
    const response = await api.delete(`${BASE_PATH}/api/resources/${resource.id}`);
    expect([200, 204, 404], `清理 AI 模型 #${resource.id}`).toContain(response.status());
  }
  await api?.dispose();
});

async function openAiPage(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await loginApi(page.request);
  await gotoHash(page, '#/aggregates?kind=ai');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
}

async function openEditor(page: Page, id: number) {
  await page.getByTestId(`card-ai-${id}`).getByTestId(`action-edit-${id}`).click();
  const dialog = page.getByTestId('dialog-aggregate');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function noPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }));
  expect(overflow.scroll, '页面无横向溢出').toBeLessThanOrEqual(overflow.inner + 1);
}

async function noElementOverflow(locator: import('@playwright/test').Locator, label: string) {
  const overflow = await locator.evaluate((element) => ({
    scroll: element.scrollWidth,
    client: element.clientWidth,
  }));
  expect(overflow.scroll, `${label}无横向溢出`).toBeLessThanOrEqual(overflow.client + 1);
}

test('AI 列表：概览/四段卡片/接入信息，1440 与 390', async ({ page }) => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await openAiPage(page, viewport.width, viewport.height);
    await expect(page.getByTestId('ai-aggregates-overview')).toBeVisible();
    await expect(page.getByTestId('ai-aggregates-overview')).toContainText('概览');
    const card = page.getByTestId(`card-ai-${primary.id}`);
    await expect(card).toBeVisible();
    await expect(card).toContainText('2 个目标');
    await expect(card).toContainText('3 个对外名');
    await expect(card).toContainText('主备');
    await expect(card).toContainText('健康 2/2');
    await expect(card).not.toContainText('默认筛选');
    await expect(card.getByTestId(`action-connect-${primary.id}`)).toHaveCount(0);
    await card.getByRole('button', { name: /接入信息/ }).click();
    const dialog = page.getByRole('dialog', { name: 'AI 聚合接入' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(`/cc/${primary.slug}`);
    await expect(dialog.getByTestId('ai-access-models')).toContainText('demo-chat');
    await expect(dialog.getByTestId('ai-access-models')).toContainText('secondary-chat');
    await expect(dialog).not.toContainText('优先级');
    await noElementOverflow(dialog, '接入弹窗');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await noPageOverflow(page);
  }
});

test('AI 编辑器：分组/顺序、权重、添加目标并保存', async ({ page }) => {
  await openAiPage(page, 1440, 900);
  const dialog = await openEditor(page, regular.id);
  await noElementOverflow(dialog, '编辑器弹窗');
  await expect(dialog).toContainText('常规');
  await expect(dialog).toContainText('2 个目标');
  await expect(dialog).toContainText('3 个对外名');
  await expect(dialog).toContainText('健康 2/2');
  await expect(dialog.getByTestId('ai-default-filter')).toHaveCount(0);
  await expect(dialog).not.toContainText('默认筛选');
  await expect(dialog.getByTestId('ai-target-group-demo-chat')).toBeVisible();
  await expect(dialog.getByTestId('ai-target-group-demo-chat-latest')).toBeVisible();
  await expect(dialog.locator('[data-testid^="ai-weight-"]')).toHaveCount(3);

  await dialog.locator('label').filter({ hasText: '按顺序' }).first().click();
  await expect(dialog.locator('[data-testid^="ai-target-row-ordered-"]')).toHaveCount(2);
  await expect(dialog.locator('[data-testid^="ai-weight-ordered-"]')).toHaveCount(2);
  const firstPriority = dialog.locator('[data-testid^="ai-priority-ordered-"]').first();
  await firstPriority.fill('30');
  await firstPriority.blur();
  const firstWeight = dialog.locator('[data-testid^="ai-weight-ordered-"]').first();
  await firstWeight.fill('40');
  await firstWeight.blur();

  await dialog.getByRole('button', { name: '添加目标' }).click();
  const picker = page.getByTestId('ai-target-picker');
  await expect(picker).toBeVisible();
  await picker.getByTestId(`ai-target-option-${chatA.id}-mock-embed-up-embedding`).click();
  await picker.getByRole('button', { name: '添加 1 个目标' }).click();
  await expect(picker).toBeHidden();
  await expect(dialog.locator('[data-testid^="ai-target-row-ordered-"]')).toHaveCount(3);
  // 2026-11-27 用户要求：编辑器不再渲染请求预览。
  await expect(dialog.getByTestId('ai-preview')).toHaveCount(0);
  await expect(dialog).not.toContainText('请求预览');

  await dialog.getByRole('button', { name: '保存并发布' }).click();
  await expect(dialog).toBeHidden();
  const response = await api.get(`${BASE_PATH}/api/aggregates/${regular.id}`);
  expect(response.status(), await response.text()).toBe(200);
  const saved = (
    (await response.json()) as {
      aggregate: AggregateFixture & {
        config: { mode: string; targets: Array<Record<string, unknown>> };
      };
    }
  ).aggregate;
  expect(saved.config.mode).toBe('regular');
  expect(saved.config).not.toHaveProperty('scene');
  expect(saved.config.targets).toHaveLength(3);
  expect(saved.config.targets[0]).toMatchObject({ priority: 30, weight: 40 });
  expect(saved.config.targets[2]).toMatchObject({
    resourceId: chatA.id,
    model: 'mock-embed-up',
    type: 'embedding',
  });
});

test('AI 编辑器：主备隐藏权重，390/900 可操作且无横向溢出', async ({ page }) => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 900, height: 900 },
  ]) {
    await openAiPage(page, viewport.width, viewport.height);
    const dialog = await openEditor(page, primary.id);
    await expect(dialog).toContainText('主备');
    await expect(dialog).toContainText('2 个目标');
    await expect(dialog.locator('[data-testid^="ai-weight-"]')).toHaveCount(0);
    await dialog.locator('label').filter({ hasText: '按顺序' }).first().click();
    await expect(dialog.locator('[data-testid^="ai-target-row-ordered-"]')).toHaveCount(2);
    await expect(dialog.locator('[data-testid^="ai-weight-"]')).toHaveCount(0);
    await noPageOverflow(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test('AI 编辑器：失效目标进入需要处理组并阻断保存', async ({ page }) => {
  const suffix = uniqueSuffix();
  const resource = await createResource(
    api,
    aiResourceBody(`${PREFIX}C 将删除`, `${PREFIX.toLowerCase()}ai-c-${suffix}`, [
      { model: 'mock-deleted-up', mappings: ['deleted-chat'], type: 'chat', enabled: true },
    ]),
  );
  const aggregate = await createAggregate(api, {
    name: `${PREFIX}失效聚合`,
    slug: `${PREFIX.toLowerCase()}agg-broken-${suffix}`,
    kind: 'ai',
    config: {
      mode: 'primary_backup',
      targets: [
        {
          resourceId: resource.id,
          model: 'mock-deleted-up',
          type: 'chat',
          priority: 10,
          weight: 10,
        },
      ],
      scene: 'all',
    },
    accessToken: `R1-T-ai2-broken-${suffix}`,
  });
  try {
    const deleted = await api.delete(`${BASE_PATH}/api/resources/${resource.id}`);
    expect([200, 204, 404]).toContain(deleted.status());
    await openAiPage(page, 1440, 900);
    const dialog = await openEditor(page, aggregate.id);
    await expect(dialog.getByTestId('ai-target-invalid-group')).toBeVisible();
    await expect(dialog).toContainText('目标已失效');
    await dialog.getByRole('button', { name: '移除全部失效目标' }).click();
    await expect(dialog.getByTestId('ai-targets-empty')).toBeVisible();
    await dialog.getByRole('button', { name: '保存并发布' }).click();
    await expect(dialog.getByRole('alert')).toContainText('请至少添加一个目标');
  } finally {
    const response = await api.delete(`${BASE_PATH}/api/aggregates/${aggregate.id}`);
    expect([200, 204, 404]).toContain(response.status());
  }
});
