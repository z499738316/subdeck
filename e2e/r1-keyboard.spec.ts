import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  ADMIN_PASSWORD,
  cleanupFixtures,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  uniqueSuffix,
  type Fixtures,
} from './r1-helpers';

/*
 * 02 §7.2 / §9.5 键盘 12 项（K-01…K-12）。
 * 说明：02 §7.4 的“跳到主要内容”链接在实现中不存在，K-01 按 AC-R1-12 的
 * “Tab 可达 + 焦点可见”验证，并在 04 报告中登记该 UI 偏差。
 */

const PREFIX = `R1-T-K-${uniqueSuffix()}-`;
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

async function focusedInfo(page: Page) {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    const style = element ? getComputedStyle(element) : null;
    return {
      tag: element?.tagName ?? '',
      label: element?.getAttribute('aria-label') ?? '',
      testId: element?.getAttribute('data-testid') ?? '',
      text: (element?.textContent ?? '').trim().slice(0, 60),
      outlineStyle: style?.outlineStyle ?? '',
      outlineWidth: Number.parseFloat(style?.outlineWidth ?? '0'),
    };
  });
}

test('K-01 首 Tab 进入壳控件且焦点可见，导航可达', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await page.keyboard.press('Tab');
  const info = await focusedInfo(page);
  expect(info.label, '首 Tab 应落在壳控件').toContain('切换主题');
  expect(info.outlineStyle).not.toBe('none');
  expect(info.outlineWidth).toBeGreaterThan(0);
  let reachedNav = false;
  for (let index = 0; index < 10; index += 1) {
    await page.keyboard.press('Tab');
    const focused = await focusedInfo(page);
    if (focused.label === 'Sub-Deck 首页') {
      reachedNav = true;
      break;
    }
  }
  expect(reachedNav, 'Tab 应能到达品牌/导航').toBe(true);
});

test('K-02 390 首 Tab 到品牌，底栏 6 项可达', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await page.keyboard.press('Tab');
  expect((await focusedInfo(page)).label).toBe('Sub-Deck 首页');
  let reachedMobileNav = false;
  for (let index = 0; index < 200; index += 1) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => {
      const element = document.activeElement;
      return Boolean(element?.closest('nav[aria-label="移动主导航"]'));
    });
    if (inside) {
      reachedMobileNav = true;
      break;
    }
  }
  expect(reachedMobileNav, 'Tab 应能到达移动底栏').toBe(true);
});

test('K-03 导航 Enter 激活、aria-current 与主区域聚焦', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const link = page.locator('nav[aria-label="主导航"] a', { hasText: '聚合' }).first();
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await expect(page).toHaveURL(/#\/aggregates/);
  const current = page.locator('nav[aria-label="主导航"] a[aria-current="page"]');
  await expect(current).toHaveCount(1);
  await expect(current).toContainText('聚合');
  expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('main-content');
  await expect(page).toHaveTitle(/聚合 · Sub-Deck/);
});

test('K-04 Tabs 方向键 / Home / End', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/logs');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const traffic = page.getByTestId('logs-tab-traffic');
  await traffic.focus();
  await page.keyboard.press('ArrowRight');
  const ai = page.getByTestId('logs-tab-ai');
  await expect(ai).toBeFocused();
  await expect(ai).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/tab=ai/);
  await page.keyboard.press('End');
  const notify = page.getByTestId('logs-tab-notify');
  await expect(notify).toBeFocused();
  await expect(notify).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(traffic).toBeFocused();
  await expect(traffic).toHaveAttribute('aria-selected', 'true');
});

test('K-05 Dialog focus trap、Esc 关闭并回焦', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/aggregates');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  const trigger = page.getByRole('button', { name: '新建聚合' }).first();
  await trigger.click();
  const dialog = page.getByTestId('dialog-aggregate');
  await expect(dialog).toBeVisible();
  expect(
    await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))),
  ).toBe(true);
  for (let index = 0; index < 25; index += 1) {
    await page.keyboard.press('Tab');
    const trapped = await page.evaluate(() =>
      Boolean(document.activeElement?.closest('[role="dialog"]')),
    );
    expect(trapped, 'Tab 不应逃出弹窗').toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();

  // F-C：编辑入口（卡片按钮）关闭后同样回到触发按钮。
  const card = page.getByTestId(`card-rules-${fixtures.aggRules.id}`);
  const editTrigger = card.getByRole('button', { name: '编辑', exact: true });
  await editTrigger.click();
  const editDialog = page.getByTestId('dialog-aggregate');
  await expect(editDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editDialog).toBeHidden();
  await expect(editTrigger).toBeFocused();
});

test('K-06 危险确认默认取消、Esc 不执行', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('editor-bar')).toBeVisible();
  await page.getByTestId('action-more').click();
  await page.getByRole('menuitem', { name: '删除资源' }).click();
  const alert = page.getByRole('alertdialog');
  await expect(alert).toBeVisible();
  await expect(alert.getByRole('button', { name: '取消' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(alert).toBeHidden();
  const still = await api.get(`/deck/api/resources/${fixtures.ruleProxy.id}`);
  expect(still.status(), 'Esc 取消后资源仍存在').toBe(200);
});

test('K-07 SecretField 已存值不回显、轮换/清除/复制均确认', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('editor-bar')).toBeVisible();
  await page.getByTestId('action-more').click();
  await page.getByRole('menuitem', { name: '资源设置' }).click();
  const dialog = page.getByTestId('dialog-resource-settings');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('服务端已保存密钥，值不会回显。')).toBeVisible();
  await expect(dialog.getByLabel('访问密钥已设置，已隐藏')).toBeVisible();
  const html = await dialog.evaluate((element) => element.outerHTML);
  expect(html).not.toContain(fixtures.ruleProxy.accessToken);

  await dialog.getByRole('button', { name: '轮换', exact: true }).click();
  const rotateConfirm = page.getByRole('alertdialog');
  await expect(rotateConfirm).toBeVisible();
  await expect(rotateConfirm).toContainText('旧密钥立即失效');
  // 这里用“取消”撤销确认，验证确认框文案与父弹窗存活；Esc 关闭弹窗的语义由 K-05/K-06 覆盖。
  await rotateConfirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(rotateConfirm).toBeHidden();
  await expect(dialog).toBeVisible();

  await dialog.getByRole('button', { name: '清除', exact: true }).click();
  const clearConfirm = page.getByRole('alertdialog');
  await expect(clearConfirm).toBeVisible();
  await expect(clearConfirm).toContainText('清除访问密钥？');
  await clearConfirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(clearConfirm).toBeHidden();
  await expect(dialog).toBeVisible();

  await dialog.getByRole('button', { name: '复制受保护链接' }).click();
  const copyConfirm = page.getByRole('alertdialog');
  await expect(copyConfirm).toContainText('复制受保护的链接？');
  await expect(copyConfirm).toContainText('链接包含访问密钥，请勿公开分享；完整值只写入剪贴板。');
  await copyConfirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(copyConfirm).toBeHidden();
  await expect(dialog).toBeVisible();
});

test('K-08 表单错误聚焦首个字段并播报', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await page.getByTestId('action-new-resource').click();
  await expect(page.getByTestId('dialog-new-resource')).toBeVisible();
  await page.getByRole('button', { name: '创建并编辑' }).click();
  const name = page.getByTestId('field-name');
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert').first()).toContainText('名称');
  expect(await name.getAttribute('aria-describedby')).toBeTruthy();
});

test('K-09 表格滚动容器可聚焦、行操作 Tab 可达', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  await gotoHash(page, '#/mcp');
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  const card = page.getByTestId(`mcp-server-card-${fixtures.mcp.serverId}`);
  await card.getByRole('button', { name: 'Token', exact: true }).click();
  const dialog = page.getByTestId('dialog-mcp-token');
  await expect(dialog).toBeVisible();
  const region = dialog.getByRole('region', { name: /MCP Token 列表.*可横向滚动/ });
  await expect(region).toBeVisible();
  await expect(region).toHaveAttribute('tabindex', '0');
  await region.focus();
  expect(await region.evaluate((element) => document.activeElement === element)).toBe(true);
  await page.keyboard.press('Tab');
  const label = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
  expect(['轮换 Token', '撤销 Token', '预览工具']).toContain(label);
});

test('K-10 代码编辑器 Ctrl+S 保存', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  const before = await api.get(`/deck/api/resources/${fixtures.ruleProxy.id}`);
  const beforePayload = (await before.json()) as { resource: { revision: number } };
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('editor-codemirror')).toBeVisible();
  await page.locator('[data-testid="editor-codemirror"] .cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('\nDOMAIN,r1-kbd.example,DIRECT');
  await expect(page.getByTestId('editor-dirty')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByTestId('editor-dirty')).toHaveCount(0);
  await expect
    .poll(async () => {
      const response = await api.get(`/deck/api/resources/${fixtures.ruleProxy.id}`);
      const payload = (await response.json()) as { resource: { revision: number } };
      return payload.resource.revision;
    })
    .toBeGreaterThan(beforePayload.resource.revision);
});

test('K-11 数据 API 401 回登录并保留 returnHash，登录后返回原页', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/rules');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  // 模拟“会话在使用中失效”：数据接口 401，随后 /auth/me 以 200 authenticated:false
  // 告知会话已失效（后端 /auth/me 正常语义不会返回 401）。
  const resourcesPattern = /\/deck\/api\/resources.*$/;
  const mePattern = /\/deck\/api\/auth\/me$/;
  await page.route(resourcesPattern, async (route) => {
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: { message: 'R1-T 模拟登录失效' } }),
    });
  });
  await page.route(mePattern, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        authenticated: false,
        initialized: true,
        version: 'r1-e2e',
        icpNumber: '',
        policeNumber: '',
        username: '',
      }),
    });
  });
  // 触发一次数据写请求（资源启停），401 应由统一处理回登录。
  const menu = page.locator('[data-testid^="action-more-resource-"]').first();
  await menu.click();
  await page
    .getByRole('menuitem', { name: /停用资源|启用资源/ })
    .first()
    .click();
  await expect(page).toHaveURL(/#\/login/);
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  const returnHash = await page.evaluate(() => sessionStorage.getItem('subdeck:return-hash'));
  expect(returnHash).toBe('#/rules');
  await page.unroute(resourcesPattern);
  await page.unroute(mePattern);
  await page.locator('input[name="username"]').fill('admin');
  await page.locator('#login-password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).toHaveURL(/#\/rules/);
  await expect(page.getByTestId('page-resources')).toBeVisible();
});

test('K-12 图表有摘要且数据表可键盘打开', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  const publicUrl = `/rules/proxy/${fixtures.ruleProxy.slug}.list?token=${encodeURIComponent(
    fixtures.ruleProxy.accessToken,
  )}`;
  const access = await api.get(publicUrl);
  expect(access.status(), '公开链接应可访问以生成流量记录').toBe(200);
  await gotoHash(page, '#/logs');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const panel = page.locator('section[aria-label="请求趋势"]');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('chart-empty')).toHaveCount(0);
  const summary = await panel.innerText();
  expect(summary.length, '图表应有文字摘要').toBeGreaterThan(0);
  const dataTable = panel.getByTestId('chart-data-table');
  await dataTable.focus();
  await page.keyboard.press('Enter');
  await expect(dataTable).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByRole('table')).toBeVisible();
});
