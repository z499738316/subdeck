import { expect, test } from '../helpers/playwright';
import { expectNoPageOverflow, gotoHash, loginApi } from '../helpers/e2e-helpers';

/*
 * F12 日志标签 URL range 规范化：非法/不支持范围 replace 清理并保留其他筛选，
 * 采样使用独立 sampleRange，访问日志切到流量时移除 90d；390 无横向溢出。
 */

test('日志范围参数规范化：非法范围清理且保留筛选，切换标签移除不支持的 range', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);

  await gotoHash(page, '#/logs?tab=traffic&range=90d&q=keep');
  await expect(page.getByTestId('tab-traffic')).toBeVisible();
  await expect(page).not.toHaveURL(/range=90d/);
  await expect(page).toHaveURL(/q=keep/);

  await gotoHash(page, '#/logs?tab=sampling&range=90d&sampleRange=6h');
  await expect(page.getByTestId('tab-sampling')).toBeVisible();
  await expect(page).not.toHaveURL(/range=90d/);
  await expect(page).toHaveURL(/sampleRange=6h/);

  await gotoHash(page, '#/logs?tab=access&range=90d');
  await expect(page.getByTestId('tab-access')).toBeVisible();
  await expect(page).toHaveURL(/tab=access/);
  await page.getByTestId('logs-tab-traffic').click();
  await expect(page.getByTestId('tab-traffic')).toBeVisible();
  await expect(page).not.toHaveURL(/range=90d/);

  await gotoHash(page, '#/logs?tab=audit&range=bad');
  await expect(page.getByTestId('tab-audit')).toBeVisible();
  await expect(page).not.toHaveURL(/range=bad/);
  await expectNoPageOverflow(page);
});
