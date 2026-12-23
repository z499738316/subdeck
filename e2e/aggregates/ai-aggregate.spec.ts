import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from '../helpers/playwright';
import {
  BASE_PATH,
  createAggregate,
  createResource,
  deleteEntity,
  gotoHash,
  loginApi,
  uniqueSuffix,
  type AggregateFixture,
  type ResourceFixture,
} from '../helpers/e2e-helpers';

/*
 * AI 聚合 phase 2（01 AC-02/03/04、02 §3–§5）端到端：
 * - 一地址多类型、主备/常规，目标到模型行；视图由模式派生（主备按顺序、常规按分组），
 *   接入信息（请求预览已按用户要求移除）；
 * - 390/900/1440 无横向溢出；主备隐藏权重、常规显示；
 * - 失效目标阻断保存。
 * 夹具全部为本文件创建（唯一前缀）并清理，不依赖全局 seed 的 AI 聚合。
 */

const PREFIX = `R1-T-AI2-${uniqueSuffix()}-`;
let api: APIRequestContext;
let chatA: ResourceFixture;
let chatB: ResourceFixture;
let longList: ResourceFixture;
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

/**
 * 长列表夹具的 24 条 chat 模型行。先于 chatA/chatB 创建（id 最小、updated_at 最早），
 * 使其在选择器分组中排最后，滚到底部时最后一行就是 mock-long-24；
 * 不改动 chatA/chatB 的模型列表。
 */
function longListModels() {
  return Array.from({ length: 24 }, (_, index) => {
    const serial = String(index + 1).padStart(2, '0');
    return {
      model: `mock-long-${serial}`,
      mappings: [`long-chat-${serial}`],
      type: 'chat',
      enabled: true,
    };
  });
}

function target(
  resourceId: number,
  model: string,
  mapping: string,
  type = 'chat',
  priority = 10,
  weight = 10,
) {
  return { resourceId, model, type, mapping, priority, weight };
}

function chatARow(name: string, slug: string) {
  return aiResourceBody(name, slug, [
    {
      model: 'mock-chat-up',
      mappings: ['demo-chat', 'demo-chat-latest'],
      type: 'chat',
      enabled: true,
    },
    { model: 'mock-embed-up', mappings: ['demo-emb'], type: 'embedding', enabled: true },
  ]);
}

function aggregatePayload(
  name: string,
  slug: string,
  mode: 'primary_backup' | 'regular',
  targets: ReturnType<typeof target>[],
) {
  return {
    name,
    slug,
    kind: 'ai' as const,
    config: { mode, targets },
    accessToken: `R1-T-ai2-${slug}-${uniqueSuffix()}`,
  };
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  longList = await createResource(
    api,
    aiResourceBody(`${PREFIX}L 长列表`, `${PREFIX.toLowerCase()}ai-long`, longListModels()),
  );
  chatA = await createResource(api, chatARow(`${PREFIX}A 多模型`, `${PREFIX.toLowerCase()}ai-a`));
  chatB = await createResource(
    api,
    aiResourceBody(`${PREFIX}B 备选`, `${PREFIX.toLowerCase()}ai-b`, [
      { model: 'mock-chat-2', mappings: ['secondary-chat'], type: 'chat', enabled: true },
    ]),
  );
  primary = await createAggregate(
    api,
    aggregatePayload(`${PREFIX}主备聚合`, `${PREFIX.toLowerCase()}agg-primary`, 'primary_backup', [
      target(chatA.id, 'mock-chat-up', 'demo-chat', 'chat', 20),
      target(chatB.id, 'mock-chat-2', 'secondary-chat'),
    ]),
  );
  regular = await createAggregate(
    api,
    aggregatePayload(`${PREFIX}常规聚合`, `${PREFIX.toLowerCase()}agg-regular`, 'regular', [
      target(chatA.id, 'mock-chat-up', 'demo-chat', 'chat', 10, 30),
      target(chatB.id, 'mock-chat-2', 'secondary-chat', 'chat', 10, 70),
    ]),
  );
});

test.afterAll(async () => {
  for (const aggregate of [primary, regular]) {
    if (!aggregate) continue;
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${aggregate.id}`);
    expect([200, 204, 404], `清理 AI 聚合 #${aggregate.id}`).toContain(response.status);
  }
  for (const resource of [chatA, chatB, longList]) {
    if (!resource) continue;
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${resource.id}`);
    expect([200, 204, 404], `清理 AI 模型 #${resource.id}`).toContain(response.status);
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

/** 等作用域内有限时长动效结束；无限动画（如 spinner）跳过，避免挂起。 */
async function waitForAnimations(scope: Locator): Promise<void> {
  await scope.evaluate(async (element) => {
    const animations = element.getAnimations({ subtree: true }).filter((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return timing?.iterations !== Infinity;
    });
    await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
  });
}

/*
 * 2.6.4：编辑器底栏主/次按钮统一 lg 档（44px）。删除、取消与保存并发布
 * 必须等高、垂直中心对齐，底栏本身不横向溢出。
 * 弹窗入场动画会平移内容，先等动效结束再量盒子，避免把动画位移算成错位。
 */
async function expectEditorFooterAligned(dialog: Locator, label: string): Promise<void> {
  await waitForAnimations(dialog);
  const buttons = [
    dialog.getByRole('button', { name: '保存并发布', exact: true }),
    dialog.getByRole('button', { name: '删除', exact: true }),
    dialog.getByRole('button', { name: '取消', exact: true }),
  ];
  for (const button of buttons) await expect(button).toBeVisible();
  const [saveBox, ...otherBoxes] = await Promise.all(buttons.map((button) => button.boundingBox()));
  expect(saveBox, `${label}：保存按钮应有布局盒`).not.toBeNull();
  if (!saveBox) return;
  for (const [index, box] of otherBoxes.entries()) {
    const name = ['删除', '取消'][index];
    expect(box, `${label}：${name}按钮应有布局盒`).not.toBeNull();
    if (!box) continue;
    expect(Math.abs(box.height - 44), `${label}：${name}高度应为 44±1`).toBeLessThanOrEqual(1);
    expect(
      Math.abs(box.height - saveBox.height),
      `${label}：${name}与保存按钮高度差 ≤1px`,
    ).toBeLessThanOrEqual(1);
    const centerDelta = Math.abs(box.y + box.height / 2 - (saveBox.y + saveBox.height / 2));
    expect(centerDelta, `${label}：${name}与保存按钮垂直中心差 ≤1px`).toBeLessThanOrEqual(1);
  }
  await noElementOverflow(buttons[0].locator('..'), `${label}底栏`);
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
    // 统一骨架：描述两行（描述 + 模式），目标/对外名/健康在数据区一行 3 格。
    await expect(card).toContainText('主备');
    const facts = card.getByTestId(`card-facts-${primary.id}`);
    await expect(facts).toContainText('目标');
    await expect(facts).toContainText('对外名');
    await expect(facts).toContainText('健康');
    await expect(facts).toContainText('2/2');
    await expect(card).not.toContainText('默认筛选');
    await expect(card.getByTestId(`action-connect-${primary.id}`)).toHaveCount(0);
    await card.getByRole('button', { name: /接入信息/ }).click();
    const dialog = page.getByRole('dialog', { name: 'AI 聚合接入' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(`/ai/${primary.slug}`);
    await expect(dialog.getByTestId('ai-access-models')).toContainText('demo-chat');
    await expect(dialog.getByTestId('ai-access-models')).toContainText('secondary-chat');
    await expect(dialog).not.toContainText('优先级');
    await noElementOverflow(dialog, '接入弹窗');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await noPageOverflow(page);
  }
});

test('AI 编辑器：常规 390/900 分组与数值输入可达且无横向溢出', async ({ page }) => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 900, height: 900 },
  ]) {
    await openAiPage(page, viewport.width, viewport.height);
    const dialog = await openEditor(page, regular.id);
    await expect(dialog.getByTestId('ai-target-list')).toHaveAttribute('data-view', 'grouped');
    await expect(dialog.locator('[data-testid^="ai-priority-"]')).toHaveCount(2);
    await expect(dialog.locator('[data-testid^="ai-weight-"]')).toHaveCount(2);
    await expect(dialog.locator('[data-testid^="ai-target-up-"]')).toHaveCount(0);
    await expect(dialog.getByTestId('ai-target-mode-note')).toContainText('按对外名分组');
    const weight = dialog.locator('[data-testid^="ai-weight-"]').first();
    await weight.scrollIntoViewIfNeeded();
    await expect(weight).toBeVisible();
    await noElementOverflow(dialog, `常规编辑器 ${viewport.width}`);
    await noPageOverflow(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

async function expectGroupedEditorSummary(dialog: Locator): Promise<void> {
  await expect(dialog).toContainText('常规');
  await expect(dialog).toContainText('2 个目标');
  await expect(dialog).toContainText('2 个对外名');
  await expect(dialog).toContainText('健康 2/2');
  await expect(dialog.getByTestId('ai-default-filter')).toHaveCount(0);
  await expect(dialog).not.toContainText('默认筛选');
  await expect(dialog.getByTestId('ai-target-list')).toHaveAttribute('data-view', 'grouped');
  await expect(dialog.getByTestId('ai-target-mode-note')).toContainText('按对外名分组');
  await expect(dialog.locator('[data-testid^="ai-target-view-"]')).toHaveCount(0);
  await expect(dialog.locator('[data-testid^="ai-target-up-"]')).toHaveCount(0);
  await expect(dialog.locator('[data-testid^="ai-target-down-"]')).toHaveCount(0);
  await expect(dialog.getByTestId('ai-target-group-demo-chat')).toBeVisible();
  await expect(dialog.getByTestId('ai-target-group-secondary-chat')).toBeVisible();
  // 未添加为目标的其他对外名（demo-chat-latest）不出现分组。
  await expect(dialog.getByTestId('ai-target-group-demo-chat-latest')).toHaveCount(0);
  await expect(dialog.locator('[data-testid^="ai-weight-"]')).toHaveCount(2);
}

test('AI 编辑器：常规按对外名分组，优先级/权重与添加目标并保存', async ({ page }) => {
  await openAiPage(page, 1440, 900);
  const dialog = await openEditor(page, regular.id);
  await noElementOverflow(dialog, '编辑器弹窗');
  await expectEditorFooterAligned(dialog, 'AI 编辑器 1440');
  await expectGroupedEditorSummary(dialog);

  const firstPriority = dialog.getByTestId(
    `ai-priority-demo-chat-${chatA.id}-mock-chat-up-chat-demo-chat`,
  );
  await firstPriority.fill('30');
  await firstPriority.blur();
  const firstWeight = dialog.getByTestId(
    `ai-weight-demo-chat-${chatA.id}-mock-chat-up-chat-demo-chat`,
  );
  await firstWeight.fill('40');
  await firstWeight.blur();

  await dialog.getByRole('button', { name: '添加目标' }).click();
  const picker = page.getByTestId('ai-target-picker');
  await expect(picker).toBeVisible();
  await picker.getByTestId(`ai-target-option-${chatA.id}-mock-embed-up-embedding-demo-emb`).click();
  await picker.getByRole('button', { name: '添加 1 个目标' }).click();
  await expect(picker).toBeHidden();
  await expect(dialog.locator('[data-testid^="ai-target-row-"]')).toHaveCount(3);
  // 2026-11-27 用户要求：编辑器不再渲染请求预览。
  await expect(dialog.getByTestId('ai-preview')).toHaveCount(0);
  await expect(dialog).not.toContainText('请求预览');

  await dialog.getByRole('button', { name: '保存并发布' }).click();
  await expect(dialog).toBeHidden();
  const response = await api.get(`${BASE_PATH}/api/v1/aggregates/${regular.id}`);
  expect(response.status(), await response.text()).toBe(200);
  const saved = (
    (await response.json()) as {
      data: AggregateFixture & {
        config: { mode: string; targets: Array<Record<string, unknown>> };
      };
    }
  ).data;
  expect(saved.config.mode).toBe('regular');
  expect(saved.config).not.toHaveProperty('scene');
  expect(saved.config.targets).toHaveLength(3);
  expect(saved.config.targets[0]).toMatchObject({ priority: 30, weight: 40 });
  expect(saved.config.targets[2]).toMatchObject({
    resourceId: chatA.id,
    model: 'mock-embed-up',
    type: 'embedding',
    mapping: 'demo-emb',
  });
});

test('AI 编辑器：模式切换视图跟随并保留搜索与数值', async ({ page }) => {
  await openAiPage(page, 1440, 900);
  const dialog = await openEditor(page, regular.id);
  const search = dialog.getByTestId('ai-target-search');
  await search.fill('demo-chat');
  await expect(dialog).toContainText('1 / 3');
  const weight = dialog.getByTestId(`ai-weight-demo-chat-${chatA.id}-mock-chat-up-chat-demo-chat`);
  await weight.fill('55');
  await weight.blur();

  await dialog.locator('label').filter({ hasText: '主备' }).first().click();
  await expect(dialog.getByTestId('ai-target-list')).toHaveAttribute('data-view', 'ordered');
  await expect(dialog.getByTestId('ai-target-mode-note')).toContainText('按顺序');
  await expect(dialog.locator('[data-testid^="ai-priority-"]')).toHaveCount(0);
  await expect(dialog.getByTestId('ai-target-search')).toHaveValue('demo-chat');
  await expect(dialog).toContainText('1 / 3');
  await expect(dialog.getByTestId('ai-announcer')).toContainText('已切换为主备模式');

  await dialog.locator('label').filter({ hasText: '常规' }).first().click();
  await expect(dialog.getByTestId('ai-target-list')).toHaveAttribute('data-view', 'grouped');
  await expect(dialog.getByTestId('ai-target-search')).toHaveValue('demo-chat');
  await expect(
    dialog.getByTestId(`ai-weight-demo-chat-${chatA.id}-mock-chat-up-chat-demo-chat`),
  ).toHaveValue('55');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '放弃修改' }).click();
  await expect(dialog).toBeHidden();
});

test('AI 添加目标：长列表自身滚动到最后一行并勾选', async ({ page }) => {
  await openAiPage(page, 1568, 1226);
  const dialog = await openEditor(page, regular.id);
  await dialog.getByRole('button', { name: '添加目标' }).click();
  const picker = page.getByTestId('ai-target-picker');
  await expect(picker).toBeVisible();

  const list = picker.getByTestId('ai-target-picker-list');
  await expect(list).toBeVisible();
  const geometry = await list.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(geometry.scrollHeight, '长列表内容应超过列表可见高度').toBeGreaterThan(
    geometry.clientHeight,
  );

  await list.hover();
  await page.mouse.wheel(0, 5000);
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop), {
      message: '滚轮应让列表自身向下滚动',
    })
    .toBeGreaterThan(0);

  const lastOption = picker.getByTestId(
    `ai-target-option-${longList.id}-mock-long-24-chat-long-chat-24`,
  );
  await expect(lastOption).toBeInViewport();
  await expect(lastOption).toBeEnabled();
  // 列表滚动时搜索框与底栏固定可见。
  await expect(picker.getByLabel('搜索对外名')).toBeVisible();
  await expect(picker.getByRole('button', { name: '添加 0 个目标' })).toBeVisible();

  await lastOption.click();
  await expect(picker).toContainText('已选 1 个');
  await expect(picker.getByRole('button', { name: '添加 1 个目标' })).toBeVisible();

  // 过滤到唯一一行：短列表按内容高度收缩，不被 flex 拉满弹窗、无空白边框。
  await picker.getByLabel('搜索对外名').fill('mock-long-24');
  await expect(picker.locator('[data-testid^="ai-target-option-"]')).toHaveCount(1);
  const collapsed = await list.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    height: element.getBoundingClientRect().height,
  }));
  expect(collapsed.scrollHeight, '短列表不应出现可滚动溢出').toBeLessThanOrEqual(
    collapsed.clientHeight + 1,
  );
  expect(collapsed.height, '短列表按内容高度收缩，不被拉满弹窗').toBeLessThan(200);

  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await noPageOverflow(page);
});

test('AI 编辑器：主备仅按顺序视图，隐藏优先级/权重，390/900 可操作', async ({ page }) => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 900, height: 900 },
  ]) {
    await openAiPage(page, viewport.width, viewport.height);
    const dialog = await openEditor(page, primary.id);
    await expect(dialog).toContainText('主备');
    await expect(dialog).toContainText('2 个目标');
    await expectEditorFooterAligned(dialog, `AI 编辑器 ${viewport.width}`);
    await expect(dialog.getByTestId('ai-target-list')).toHaveAttribute('data-view', 'ordered');
    await expect(dialog.getByTestId('ai-target-list')).toHaveAttribute(
      'data-mode',
      'primary_backup',
    );
    await expect(dialog.getByTestId('ai-target-mode-note')).toContainText('按顺序');
    await expect(dialog.locator('[data-testid^="ai-priority-"]')).toHaveCount(0);
    await expect(dialog.locator('[data-testid^="ai-weight-"]')).toHaveCount(0);
    await expect(dialog.locator('[data-testid^="ai-target-view-"]')).toHaveCount(0);
    await expect(dialog.locator('[data-testid^="ai-target-row-ordered-"]')).toHaveCount(2);
    await expect(
      dialog.getByTestId(`ai-target-up-ordered-${chatA.id}-mock-chat-up-chat-demo-chat`),
    ).toBeDisabled();
    await expect(
      dialog.getByTestId(`ai-target-down-ordered-${chatB.id}-mock-chat-2-chat-secondary-chat`),
    ).toBeDisabled();
    await expect(
      dialog.getByTestId(`ai-target-row-ordered-${chatA.id}-mock-chat-up-chat-demo-chat`),
    ).toContainText('demo-chat');
    await expect(
      dialog.getByTestId(`ai-target-row-ordered-${chatB.id}-mock-chat-2-chat-secondary-chat`),
    ).toContainText('secondary-chat');
    await noPageOverflow(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test('AI 编辑器：主备失效目标留在原顺序并阻断保存', async ({ page }) => {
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
          mapping: 'deleted-chat',
          priority: 10,
          weight: 10,
        },
      ],
    },
    accessToken: `R1-T-ai2-broken-${suffix}`,
  });
  try {
    const deleted = await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${resource.id}`);
    expect([200, 204, 404]).toContain(deleted.status);
    await openAiPage(page, 1440, 900);
    const dialog = await openEditor(page, aggregate.id);
    await expect(dialog.getByTestId('ai-target-list')).toHaveAttribute('data-view', 'ordered');
    await expect(dialog.getByTestId('ai-target-invalid-group')).toHaveCount(0);
    await expect(dialog).toContainText('目标已失效');
    await expect(dialog).toContainText('资源已删除或不是 AI 模型');
    await dialog.getByRole('button', { name: '移除全部失效目标' }).click();
    await expect(dialog.getByTestId('ai-targets-empty')).toBeVisible();
    await dialog.getByRole('button', { name: '保存并发布' }).click();
    await expect(dialog.getByRole('alert')).toContainText('请至少添加一个目标');
  } finally {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${aggregate.id}`);
    expect([200, 204, 404]).toContain(response.status);
  }
});
