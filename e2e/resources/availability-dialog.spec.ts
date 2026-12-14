import path from 'node:path';
import { Database } from 'node:sqlite';
import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import {
  cleanupFixtures,
  expectNoFixtureResidue,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  seedFixtures,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * S6-Opt-3 C1：资源列表页首屏静态依赖不含 chart-panel；打开「可用性」对话框时
 * 才按需加载 chart-panel 并渲染图表。图表数据用临时 E2E_DATA_DIR 里的一行合成
 * access_logs 触发（detail.resource_id 指向本测试创建的 AI 资源），用后删除。
 */
const PREFIX = `R1-T-Opt3-Avail-${uniqueSuffix()}-`;
let api: APIRequestContext;
let fixtures: Fixtures;
let seededRowId = 0;

function openE2eDb(): Database {
  const dataDir = process.env.E2E_DATA_DIR;
  if (!dataDir) throw new Error('缺少 E2E_DATA_DIR（由 e2e/playwright.config.ts 注入）');
  const db = new Database(path.join(dataDir, 'subdeck.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

function seedAvailabilityRow(resourceId: number): number {
  const db = openE2eDb();
  try {
    const result = db
      .prepare(
        `INSERT INTO access_logs
          (created_at, kind, target_type, target_id, target_name, method, path, status,
           bytes, duration_ms, ip, user_agent, detail, model, input_tokens, output_tokens,
           is_stream, first_byte_ms)
         VALUES (?, 'ai', 'ai_model', ?, ?, 'POST', '/ai/synthetic-channel/v1/messages', 200,
           100, 200, '192.0.2.10', 'synthetic-agent/1.0', ?, 'r1-test-model', 10, 20, 1, 120)`,
      )
      .run(
        new Date().toISOString(),
        resourceId,
        `${PREFIX}availability`,
        JSON.stringify({ resource_id: resourceId }),
      );
    return Number(result.lastInsertRowid);
  } finally {
    db.close();
  }
}

function removeAvailabilityRow(id: number): void {
  if (!id) return;
  const db = openE2eDb();
  try {
    db.prepare('DELETE FROM access_logs WHERE id = ?').run(id);
  } finally {
    db.close();
  }
}

function chartPanelRequests(urls: string[]): string[] {
  return urls.filter((url) => /\/assets\/chart-panel-[^/]+\.js$/.test(url));
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
  seededRowId = seedAvailabilityRow(fixtures.aiModel.id);
});

test.afterAll(async () => {
  removeAvailabilityRow(seededRowId);
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

test('资源列表首屏不加载 chart-panel；打开可用性对话框按需加载并渲染图表', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  const assetRequests: string[] = [];
  const legacyAssetRequests: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('/assets/')) assetRequests.push(url);
    if (url.includes('/deck/assets/')) legacyAssetRequests.push(url);
  });
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  expect(legacyAssetRequests, '不得再请求 /deck/assets/').toEqual([]);
  const trigger = page.getByRole('button', { name: `查看可用性 ${fixtures.aiModel.name}` });
  await expect(trigger).toBeVisible();
  expect(chartPanelRequests(assetRequests), '首屏不得请求 chart-panel').toEqual([]);

  await trigger.click();
  await expect(page.getByTestId('availability-dialog')).toBeVisible();
  await expect(page.getByTestId('availability-chart')).toBeVisible();
  await expect(page.getByTestId('availability-chart-availability')).toBeVisible();
  expect(
    chartPanelRequests(assetRequests).length,
    '打开对话框后应加载 chart-panel',
  ).toBeGreaterThan(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('availability-chart')).toBeVisible();
  await expectNoPageOverflow(page);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('availability-dialog')).toHaveCount(0);
  await expect(page.getByTestId('page-resources')).toBeVisible();
});
