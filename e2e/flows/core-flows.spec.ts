import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  cleanupFixtures,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 02 §9.4 关键交互路径。F01 登录/初始化由 r1-routes 覆盖，F06 MCP 由
 * r1-security SEC-07/08/09 覆盖，F10 横切由 r1-keyboard / r1-responsive /
 * r1-security 覆盖；本文件覆盖 F02–F05、F07–F09。
 * 所有对象均为 R1-T- 前缀测试自建对象，afterAll 统一删除。
 */

const PREFIX = `R1-T-F-${uniqueSuffix()}-`;
let api: APIRequestContext;
let fixtures: Fixtures;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL });
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
});

test.afterAll(async () => {
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

async function openPage(page: Page, hash: string, testId: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, hash);
  await expect(page.getByTestId(testId)).toBeVisible();
}

async function openAggregateEditor(page: Page, kind: string, id: number) {
  const card = page.getByTestId(`card-${kind}-${id}`);
  await expect(card).toBeVisible();
  await card.getByTestId(`action-edit-${id}`).click();
  const dialog = page.getByTestId('dialog-aggregate');
  await expect(dialog).toBeVisible();
  return dialog;
}

test('F02 规则编辑：脏标记、保存、历史版本、去聚合发布', async ({ page }) => {
  await openPage(page, `#/r/${fixtures.ruleProxy.id}`, 'page-editor');
  const marker = `R1-T-EDIT-${uniqueSuffix()}`;
  await page.getByTestId('editor-codemirror').locator('.cm-content').click();
  await page.keyboard.type(`\nDOMAIN,${marker},PROXY\n`);
  await expect(page.getByTestId('editor-dirty')).toBeVisible();
  await expect(page.getByTestId('editor-save')).toBeEnabled();
  await page.getByTestId('editor-save').click();
  await expect(page.getByTestId('editor-dirty')).toBeHidden();
  await expect(page.getByTestId('editor-codemirror')).toContainText(marker);

  await page.getByTestId('action-more').click();
  await page.getByRole('menuitem', { name: '历史版本' }).click();
  const versions = page.getByTestId('dialog-version-history');
  await expect(versions).toBeVisible();
  await expect(versions.getByRole('heading', { name: '历史版本' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(versions).toBeHidden();

  await expect(page.getByTestId('action-copy-public-link')).toHaveCount(0);
  await expect(page.getByTestId('action-editor-aggregate')).toBeVisible();
  await page.getByTestId('action-more').click();
  const aggregateItem = page.getByRole('menuitem', { name: '去聚合发布' });
  await expect(aggregateItem).toBeVisible();
  await aggregateItem.click();
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
});

test('F03 聚合发布：停用返回 404，恢复后带 token 返回 200', async ({ page }) => {
  const publicPath = `/rules/proxy/${fixtures.aggRules.slug}.list`;
  const withToken = `?token=${encodeURIComponent(fixtures.aggRules.accessToken)}`;
  await openPage(page, '#/aggregates', 'page-aggregates');
  const dialog = await openAggregateEditor(page, 'rules', fixtures.aggRules.id);
  const publish = dialog.getByRole('checkbox', { name: '发布到公开链接' });
  await expect(publish).toBeChecked();
  await publish.click();
  // 02 §2.3.3：发布开关为关时按钮文案为「保存」。
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect((await api.get(`${publicPath}${withToken}`)).status(), '停用后应 404').toBe(404);

  await openAggregateEditor(page, 'rules', fixtures.aggRules.id);
  await expect(publish).not.toBeChecked();
  await publish.click();
  await dialog.getByRole('button', { name: '保存并发布' }).click();
  await expect(dialog).toBeHidden();
  expect((await api.get(`${publicPath}${withToken}`)).status(), '恢复后应 200').toBe(200);
});

test('F04 书源体检分区与公开书源链接', async ({ page }) => {
  await openPage(page, `#/r/${fixtures.bookSource.id}`, 'resource-editor-header');
  const panel = page.getByTestId('panel-book-source-checks');
  // 默认在「内容」分区，体检面板未挂载；体检是渐进披露的第二分区。
  await expect(page.getByTestId('tab-content')).toHaveAttribute('data-state', 'active');
  await expect(panel).toHaveCount(0);
  await page.getByTestId('tab-checks').click();
  await expect(panel).toBeVisible();
  await page.getByTestId('tab-content').click();
  await expect(panel).toBeHidden();
  // 工具栏入口同样切到体检分区。
  await page.getByTestId('action-open-book-source-checks').click();
  await expect(panel).toBeVisible();
  // 资源直链已停用；书源通过书源聚合发布，聚合链接仍是公开出口。
  const resourceLink = await api.get(`/booksource/${fixtures.bookSource.slug}.json`);
  expect(resourceLink.status(), '资源直链应 404').toBe(404);
  const aggregateLink = await api.get(
    `/booksource/${fixtures.aggBookSource.slug}.json?token=${encodeURIComponent(
      fixtures.aggBookSource.accessToken,
    )}`,
  );
  expect(aggregateLink.status(), '书源聚合链接应 200').toBe(200);
});

test('F05a AI 集群编辑器：三个 Tab、模型卡片与模型映射可达', async ({ page }) => {
  await openPage(page, `#/r/${fixtures.aiModel.id}`, 'page-ai-cluster-editor');
  // 默认模型 Tab：卡片网格；连接区在「基础信息」Tab，不再常驻模型页。
  await expect(page.getByTestId('model-card-grid')).toBeVisible();
  await expect(page.getByTestId('model-table')).toHaveCount(0);
  await expect(page.getByTestId('connection-panel')).toHaveCount(0);
  await expect(page.getByTestId('tab-connection')).toHaveCount(0);
  await expect(page.getByTestId('tab-billing')).toHaveCount(0);
  await expect(page.getByTestId('tab-basic')).toContainText('基础信息');
  await expect(page.getByTestId('tab-models')).toContainText('模型');
  await expect(page.getByTestId('tab-mappings')).toContainText('模型映射');
  await expect(page.getByTestId('tab-test')).toHaveCount(0);
  await page.getByTestId('tab-basic').click();
  await expect(page.getByTestId('connection-panel')).toBeVisible();
  await expect(page.getByTestId('key-panel')).toBeVisible();
  await expect(page.getByTestId('key-panel')).toBeVisible();
  await expect(page.getByTestId('budget-panel')).toHaveCount(0);
  await expect(page.getByTestId('cluster-pricing-panel')).toHaveCount(0);
  for (const legacyText of [
    '计费与预算',
    '集群默认计费',
    '高级（旧数据兼容）',
    '协议（只读）',
    '允许访问本机与局域网',
    '类型配置',
    '上游映射',
    '集群旧默认类型',
    '计费作用域',
    '上游密钥池',
  ]) {
    await expect(page.getByText(legacyText), `旧文案不应出现：${legacyText}`).toHaveCount(0);
  }
  await expect(page.getByTestId('test-run')).toHaveCount(0);
  await page.getByTestId('tab-mappings').click();
  await expect(page.getByTestId('mapping-tab')).toBeVisible();
  await expect(page.getByTestId('mapping-search')).toBeVisible();
  await expect(page.getByTestId('mapping-row-0')).toBeVisible();
  await expect(page.getByTestId('mapping-original-0')).toBeVisible();
  await page.getByTestId('tab-models').click();
  await expect(page.getByTestId('model-card-grid')).toBeVisible();
  // 测试连接在模型卡片上，不再有测试 Tab/页头快捷入口。
  await expect(page.getByTestId('action-go-test')).toHaveCount(0);
  await expect(page.getByTestId('model-test-0')).toBeVisible();
  await page.getByTestId('model-test-0').click();
  await expect(page.getByTestId('model-test-dialog')).toBeVisible();
  await page.getByTestId('model-test-close').click();
  // 旧深链不兼容：?tab=billing / ?tab=connection 回退到模型 Tab。
  await gotoHash(page, `#/r/${fixtures.aiModel.id}?tab=billing`);
  await expect(page.getByTestId('model-card-grid')).toBeVisible();
  await expect(page).not.toHaveURL(/tab=/);
  await gotoHash(page, `#/r/${fixtures.aiModel.id}?tab=connection`);
  await expect(page.getByTestId('model-card-grid')).toBeVisible();
  // 新深链直达：?tab=mappings。
  await gotoHash(page, `#/r/${fixtures.aiModel.id}?tab=mappings`);
  await expect(page.getByTestId('mapping-tab')).toBeVisible();
});

test('F05b AI 聚合：接入弹窗不回显密钥，编辑器内轮换待保存', async ({ page }) => {
  await openPage(page, '#/aggregates?kind=ai', 'page-aggregates');
  const card = page.getByTestId(`card-ai-${fixtures.aggAi.id}`);
  await card.getByRole('button', { name: /接入信息/ }).click();
  const dialog = page.getByRole('dialog', { name: 'AI 聚合接入' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('访问密钥（必填，已设置）');
  await expect(dialog).not.toContainText(fixtures.aggAi.accessToken);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  const editor = await openAggregateEditor(page, 'ai', fixtures.aggAi.id);
  await expect(editor).toContainText('已保存的访问密钥');
  await editor.getByRole('button', { name: '轮换', exact: true }).click();
  const rotate = page.getByRole('alertdialog').filter({ hasText: '轮换访问密钥？' });
  await expect(rotate).toBeVisible();
  await rotate.getByRole('button', { name: '轮换密钥' }).click();
  await expect(editor).toContainText('访问密钥（待保存）');
  await expect(editor).not.toContainText(fixtures.aggAi.accessToken);
  await page.keyboard.press('Escape');
  const closeConfirm = page.getByRole('alertdialog').filter({ hasText: '放弃未保存的修改？' });
  await expect(closeConfirm).toBeVisible();
  await closeConfirm.getByRole('button', { name: '放弃修改' }).click();
  await expect(editor).toBeHidden();
});

test('F05c AI 聚合接入复制失败时提示检查剪贴板权限', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('R1-T clipboard denied')) },
    });
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => false,
    });
  });
  await openPage(page, '#/aggregates?kind=ai', 'page-aggregates');
  const card = page.getByTestId(`card-ai-${fixtures.aggAi.id}`);
  await card.getByRole('button', { name: /接入信息/ }).click();
  const dialog = page.getByRole('dialog', { name: 'AI 聚合接入' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '复制 Base URL' }).click();
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: '复制失败，请检查浏览器剪贴板权限' }),
  ).toBeVisible();
});

test('F05d 强制密钥聚合编辑器只有轮换，没有清除', async ({ page }) => {
  await openPage(page, '#/aggregates', 'page-aggregates');
  for (const [kind, id] of [
    ['ai', fixtures.aggAi.id],
    ['profile', fixtures.aggProfile.id],
  ] as const) {
    const dialog = await openAggregateEditor(page, kind, id);
    await expect(dialog).toContainText('已保存的访问密钥');
    await expect(dialog.getByRole('switch', { name: '启用访问密钥' })).toBeChecked();
    await expect(dialog.getByRole('button', { name: '轮换', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '清除', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test('F07a 家庭服务：检查与历史弹窗', async ({ page }) => {
  await openPage(page, '#/services/family', 'page-services');
  const serviceId = fixtures.family.serviceId;
  await expect(page.getByTestId(`family-service-${serviceId}`)).toBeVisible();
  const check = page.getByTestId(`action-check-service-${serviceId}`);
  await check.click();
  await expect(page.locator('[data-sonner-toast]').first()).toBeVisible({ timeout: 20_000 });
  await expect(check).toBeEnabled();
  await page.getByTestId(`action-history-service-${serviceId}`).click();
  const history = page.getByTestId('dialog-family-history');
  await expect(history).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(history).toBeHidden();
});

async function generateStatusToken(page: Page): Promise<void> {
  const panel = page.getByTestId('status-page-panel');
  await panel.getByRole('button', { name: /^(生成|轮换) token$/ }).click();
  const rotate = page.getByRole('alertdialog').filter({ hasText: '轮换访问密钥？' });
  await expect(rotate).toBeVisible();
  await rotate.getByRole('button', { name: '轮换 token' }).click();
  await expect(panel.getByLabel('状态页访问密钥，已掩码')).toBeVisible();
  await panel.getByRole('button', { name: '完成', exact: true }).click();
  const closeConfirm = page.getByRole('alertdialog').filter({ hasText: '尚未复制，确定关闭？' });
  await expect(closeConfirm).toBeVisible();
  await closeConfirm.getByRole('button', { name: '仍然关闭' }).click();
  await expect(panel.getByLabel('状态页访问密钥，已掩码')).toBeHidden();
}

test('F07b 状态页：生成一次性 token、启用、受保护复制、清除', async ({ page }) => {
  await openPage(page, '#/services/family', 'page-services');
  const panel = page.getByTestId('status-page-panel');
  try {
    await generateStatusToken(page);
    await panel.getByRole('switch', { name: '启用公开状态页' }).click();
    await panel.getByTestId('action-save-status-page').click();
    await expect(panel.getByText('启用', { exact: true })).toBeVisible();
    await panel.getByTestId('action-copy-status-link').click();
    const copyConfirm = page.getByRole('alertdialog').filter({ hasText: '复制受保护的链接？' });
    await expect(copyConfirm).toContainText('完整值只写入剪贴板');
    await expect(copyConfirm).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(copyConfirm).toBeHidden();

    // F3：预览含 token 的公开地址前必须确认；取消不打开新标签页，确认后才打开。
    const popups: Page[] = [];
    page.on('popup', (popup) => popups.push(popup));
    await panel.getByTestId('action-preview-status-page').click();
    const previewConfirm = page.getByRole('alertdialog').filter({
      hasText: '在浏览器中预览状态页？',
    });
    await expect(previewConfirm).toBeVisible();
    await expect(previewConfirm).toContainText('地址栏');
    await page.keyboard.press('Escape');
    await expect(previewConfirm).toBeHidden();
    await page.waitForTimeout(300);
    expect(popups.length, '取消预览不应打开新标签页').toBe(0);
    await panel.getByTestId('action-preview-status-page').click();
    const popupPromise = page.waitForEvent('popup', { timeout: 20_000 });
    await page
      .getByRole('alertdialog')
      .filter({ hasText: '在浏览器中预览状态页？' })
      .getByRole('button', { name: '打开预览' })
      .click();
    const popup = await popupPromise;
    expect(popup.url(), '确认后应打开公开状态页').toContain('/status/');
    await popup.close();

    await panel.getByTestId('action-clear-status-token').click();
    const clear = page.getByRole('alertdialog').filter({ hasText: '清除访问密钥？' });
    await clear.getByRole('button', { name: '清除并停用' }).click();
    await expect(panel.getByText('尚未生成').first()).toBeVisible();
  } finally {
    const clearButton = panel.getByTestId('action-clear-status-token');
    if (await clearButton.isEnabled().catch(() => false)) {
      await clearButton.click();
      const clear = page.getByRole('alertdialog').filter({ hasText: '清除访问密钥？' });
      await clear
        .getByRole('button', { name: '清除并停用' })
        .click()
        .catch(() => undefined);
    }
  }
});

test('F08 日志：访问/操作详情与日志设置', async ({ page }) => {
  const seeded = await api.get(
    `/rules/proxy/${fixtures.aggRules.slug}.list?token=${encodeURIComponent(
      fixtures.aggRules.accessToken,
    )}`,
  );
  expect(seeded.status(), '造访问日志应成功').toBe(200);
  await openPage(page, '#/logs?tab=access', 'page-logs');
  const accessRow = page.getByRole('button', { name: /查看访问日志 #/ }).first();
  await expect(accessRow).toBeVisible();
  await accessRow.click();
  await expect(page.getByTestId('sheet-access-log')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sheet-access-log')).toBeHidden();

  await page.getByTestId('logs-tab-audit').click();
  await expect(page.getByTestId('tab-audit')).toBeVisible();
  const auditRow = page.getByRole('button', { name: /查看操作日志 #/ }).first();
  await expect(auditRow).toBeVisible();
  await auditRow.click();
  await expect(page.getByTestId('sheet-audit-log')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sheet-audit-log')).toBeHidden();

  await page.getByTestId('logs-tab-notify').click();
  await expect(page.getByTestId('tab-notify')).toBeVisible();
  await page.getByRole('button', { name: '日志设置' }).click();
  await expect(page.getByTestId('dialog-log-settings')).toBeVisible();
  await expect(page.getByTestId('field-logRetentionDays')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dialog-log-settings')).toBeHidden();
});

test('F09 设置：公开地址校验、通知渠道、安全面板', async ({ page }) => {
  await openPage(page, '#/settings?section=service', 'page-settings');
  await expect(page.getByTestId('form-public-base')).toBeVisible();
  await page.getByTestId('action-run-validation').click();
  await expect(page.getByTestId('validation-summary')).toBeVisible({ timeout: 20_000 });

  await gotoHash(page, '#/settings?section=notify');
  await expect(page.getByTestId('section-notify')).toBeVisible();
  await page.getByTestId('action-add-channel').click();
  const channel = page.getByTestId('dialog-channel');
  await expect(channel).toBeVisible();
  await expect(channel.getByTestId('field-channel-name')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(channel).toBeHidden();

  await gotoHash(page, '#/settings?section=appearance');
  await expect(page.getByTestId('panel-theme')).toBeVisible();
  await expect(page.getByTestId('panel-password')).toBeVisible();
  await expect(page.getByTestId('action-save-password')).toBeVisible();
});
