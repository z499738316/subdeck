import { expect, test } from '../helpers/playwright';
import {
  expectNoPageOverflow,
  gotoHash,
  loginViaUi,
  themeInitScript,
} from '../helpers/e2e-helpers';

/*
 * AI 采样标签与 AI 用量导出入口（4.11.0）：
 * - 默认关闭、字段禁用、关闭空态；
 * - 开关即时保存到开启，再关闭；
 * - 390/900/1440 无页面级横向溢出；
 * - AI 用量标签存在预算导出按钮。
 * 只操作本实例采样配置（临时 DATA_DIR），不产生 AI 请求样本。
 */

test.beforeEach(async ({ page }) => {
  await page.addInitScript(themeInitScript('light'));
});

test('AI 采样默认关闭、开关即时生效、三档视口无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoHash(page, '#/login');
  const loggedIn = page.waitForResponse(
    (response) => response.url().includes('/api/v1/auth/login') && response.ok(),
  );
  await loginViaUi(page);
  await loggedIn;
  await gotoHash(page, '#/logs?tab=sampling');

  await expect(page.getByTestId('tab-sampling')).toBeVisible();
  await expect(page.getByText('采样未开启，不会记录请求摘要')).toBeVisible();
  await expect(page.getByLabel('采样比例')).toBeDisabled();
  await expect(page.getByLabel('采样比例')).toHaveValue('10');
  await expect(page.getByLabel('每小时上限')).toHaveValue('100');
  await expect(page.getByLabel('保留期')).toHaveValue('24');

  for (const width of [390, 900, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoPageOverflow(page);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  const toggle = page.getByRole('switch', { name: '记录请求摘要' });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(page.getByText('按比例记录脱敏摘要；不含正文、工具参数与密钥。')).toBeVisible();
  await toggle.click();
  await expect(toggle).not.toBeChecked();

  await gotoHash(page, '#/logs?tab=ai');
  await expect(page.getByRole('button', { name: '导出预算与限额 CSV' })).toBeVisible();
});
