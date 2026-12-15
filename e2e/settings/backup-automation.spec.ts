import { expect, test, type Page } from '../helpers/playwright';
import { expectNoPageOverflow, gotoHash, loginApi, themeInitScript } from '../helpers/e2e-helpers';

/*
 * 4.8.0 设置页「自动备份与异地副本」面板（AC-01/AC-09 UI 部分）。
 * 本面板不创建测试对象（约定前缀 R1-T-BACKUP-<uniqueSuffix>-，无需清理）；
 * 不点「立即备份」，避免产生真实备份或远程上传；只验证默认态、危险确认取消、
 * 恢复说明与 390/1440、深浅色布局。
 */

async function openPanel(
  page: Page,
  viewport: { width: number; height: number },
  theme: 'light' | 'dark',
) {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme));
  await gotoHash(page, '#/settings?section=service');
  const panel = page.getByTestId('panel-backup-auto');
  await expect(panel).toBeVisible();
  await panel.scrollIntoViewIfNeeded();
  return panel;
}

test('1440 浅色：默认关闭、未加密警告、打开并取消开启自动备份确认', async ({ page }) => {
  const panel = await openPanel(page, { width: 1440, height: 900 }, 'light');
  const overview = panel.getByTestId('backup-overview');
  await expect(overview).toBeVisible();
  await expect(overview).toContainText('自动备份');
  await expect(overview).toContainText('自动备份关闭');
  await expect(overview).toContainText('未配置');
  await expect(panel.getByTestId('backup-passphrase-status')).toHaveText(
    /已配置|未配置|不满足要求/,
  );
  await expect(
    panel.getByText('未加密包包含 secret.key 与密码哈希；泄露即可解密全部凭据。'),
  ).toBeVisible();
  await expect(panel.getByTestId('action-backup-run')).toBeEnabled();
  await expect(panel).not.toContainText('S3');
  await expect(panel).not.toContainText('测试连接');
  await expectNoPageOverflow(page);

  await panel.getByTestId('field-backup-auto-enabled').click();
  await panel.getByTestId('action-backup-save').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('开启自动备份？');
  await expect(dialog.getByRole('checkbox')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '确认保存' })).toBeDisabled();
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(panel.getByTestId('field-backup-auto-enabled')).toBeChecked();
  await expect(panel.getByTestId('action-backup-save')).toBeFocused();
  await expectNoPageOverflow(page);
});

test('1440 深色：恢复说明打开与关闭、无横向溢出', async ({ page }) => {
  const panel = await openPanel(page, { width: 1440, height: 900 }, 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const restore = panel.getByTestId('action-backup-restore');
  await restore.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('恢复说明');
  await expect(dialog).toContainText('管理端不提供恢复或解密下载。');
  await expect(dialog).toContainText('node dist/scripts/db-restore.js');
  await expect(dialog).toContainText('--force');
  await expect(dialog).toContainText('完整冷备');
  await expect(dialog).toContainText(
    '包内包含 subdeck.db、secret.key、manifest.json 与 SHA256SUMS；不含 substore/ 与 victoriametrics/。',
  );
  await expect(dialog).not.toContainText('db-restore.mjs');
  await expectNoPageOverflow(page);
  await dialog.getByTestId('action-backup-restore-close').click();
  await expect(dialog).not.toBeVisible();
  await expect(restore).toBeFocused();
});

test('390 深色：WebDAV 字段与全屏恢复说明不横向溢出', async ({ page }) => {
  const panel = await openPanel(page, { width: 390, height: 844 }, 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expectNoPageOverflow(page);
  await panel.getByTestId('field-backup-remote-enabled').click();
  await expect(panel.getByTestId('field-backup-remote-url')).toBeVisible();
  await expectNoPageOverflow(page);
  await panel.getByTestId('action-backup-restore').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(389);
  await expectNoPageOverflow(page);
  await dialog.getByTestId('action-backup-restore-close').click();
});

test('390 浅色：面板可见且无横向溢出', async ({ page }) => {
  const panel = await openPanel(page, { width: 390, height: 844 }, 'light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(panel.getByTestId('backup-overview')).toBeVisible();
  await expect(panel.getByTestId('action-backup-run')).toBeVisible();
  await expectNoPageOverflow(page);
});
