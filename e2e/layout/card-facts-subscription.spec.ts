import { expect, test, type Page } from '../helpers/playwright';
import { expectNoPageOverflow, gotoHash, loginApi } from '../helpers/e2e-helpers';

/*
 * 卡片事实区三列收尾（2026-11-28）：
 * - 订阅卡 390/900/1440 下 3 项事实三列同一行；
 * - 长流量值在窄格内换行、不横向溢出（`.sd-card-facts` 容器查询 290px 起三列）。
 * 本机无 Sub-Store 引擎，订阅体检数据用只读路由桩；不写库、不新增夹具。
 */

const CHECKS_ROUTE = /\/deck\/api\/v1\/subscription-checks\/overview(\?.*)?$/;
const PAGINATION = { page: 1, pageSize: 200, total: 1, totalPages: 1, hasMore: false };
const GB = 1024 ** 3;
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 900, height: 900 },
  { width: 1440, height: 900 },
] as const;

function subscriptionCheckItem(now: number) {
  return {
    subscriptionId: 'sub_mock-long-flow',
    name: 'mock-long-flow',
    displayName: '长流量订阅',
    remark: '',
    source: 'remote',
    host: 'sub.invalid',
    enabled: true,
    multiAddress: false,
    noFlow: false,
    engineReady: true,
    running: false,
    status: 'ok',
    statusLabel: '正常',
    checkState: 'ok',
    latest: {
      status: 'ok',
      statusLabel: '正常',
      httpStatus: 200,
      ttfbMs: 180,
      checkedAt: new Date(now - 3_600_000).toISOString(),
    },
    lastSuccessAt: new Date(now - 3_600_000).toISOString(),
    configChanged: false,
    currentSignature: '',
    ttfb: { recent: 180, median: 180, sampleCount: 3, sampleLimit: 20, medianAt: '' },
    traffic: {
      present: true,
      used: 999.9 * GB,
      total: 2048 * GB,
      percent: 0.488,
      noFlow: false,
      upload: null,
      download: null,
      stale: false,
      sourceAt: '',
    },
    expire: {
      known: true,
      expired: false,
      daysLeft: 300,
      noExpiry: false,
      value: now + 300 * 86_400_000,
      stale: false,
      sourceAt: '',
    },
    attention: { any: false, flowHit: false, expireHit: false, reasons: [] },
  };
}

function subscriptionChecksMeta(now: number) {
  return {
    engineReady: true,
    summary: {
      total: 1,
      ok: 1,
      failed: 0,
      unknown: 0,
      local: 0,
      attention: 0,
      flowWarn: 0,
      expireWarn: 0,
      never: 0,
      configChanged: 0,
      running: 0,
    },
    lastCheckedAt: new Date(now).toISOString(),
    settings: { autoEnabled: false, intervalHours: 24, flowThreshold: 80, expireDays: 3 },
    auto: { enabled: false, intervalHours: 24, lastRunAt: '', nextRunAt: '', dueInSeconds: null },
    activeRun: false,
    generatedAt: new Date(now).toISOString(),
  };
}

function subscriptionChecksBody() {
  const now = Date.now();
  return {
    data: [subscriptionCheckItem(now)],
    pagination: PAGINATION,
    meta: subscriptionChecksMeta(now),
  };
}

interface SubscriptionFactsMetrics {
  columns: number;
  rows: number;
  factsScroll: number;
  cardScroll: number;
  traffic: { text: string; lines: number; overflow: number };
}

/** 读取订阅卡事实区：列数、行数、横向溢出，以及首个事实（流量）的换行行数。 */
function readSubscriptionFacts(page: Page, selector: string): Promise<SubscriptionFactsMetrics> {
  return page.locator(selector).evaluate((node) => {
    const card = node as HTMLElement;
    const facts = card.querySelector('.sd-card-facts') as HTMLElement;
    const cells = Array.from(facts.children) as HTMLElement[];
    const trafficDd = facts.querySelector('dd') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(trafficDd);
    const lineTops = new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top)));
    return {
      columns: getComputedStyle(facts).gridTemplateColumns.split(' ').length,
      rows: new Set(cells.map((cell) => Math.round(cell.getBoundingClientRect().top))).size,
      factsScroll: facts.scrollWidth - facts.clientWidth,
      cardScroll: card.scrollWidth - card.clientWidth,
      traffic: {
        text: trafficDd.textContent ?? '',
        lines: lineTops.size,
        overflow: trafficDd.scrollWidth - trafficDd.clientWidth,
      },
    };
  });
}

test('订阅卡长流量值 390/900/1440：三列同一行、单行截断且无横向溢出', async ({ page }) => {
  await page.route(CHECKS_ROUTE, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(subscriptionChecksBody()),
    }),
  );
  await loginApi(page.request);
  const selector = '[data-testid="subscription-card-mock-long-flow"]';
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await gotoHash(page, '#/subscriptions');
    await expect(page.getByTestId('subscription-card-mock-long-flow')).toBeVisible();
    const metrics = await readSubscriptionFacts(page, selector);
    expect(metrics.columns, `${viewport.width}：3 项事实三列`).toBe(3);
    expect(metrics.rows, `${viewport.width}：3 项事实同一行`).toBe(1);
    expect(metrics.factsScroll, `${viewport.width}：事实区无横向溢出`).toBeLessThanOrEqual(1);
    expect(metrics.cardScroll, `${viewport.width}：卡片无横向溢出`).toBeLessThanOrEqual(1);
    expect(metrics.traffic.text, '长流量值包含已用/总量').toContain('/');
    // 2026-11-30 统一骨架：事实值一律单行截断，title 给全文，不再 wrap。
    expect(metrics.traffic.lines, `${viewport.width}：长流量值单行`).toBe(1);
    expect(metrics.traffic.overflow, `${viewport.width}：流量值被截断而非换行`).toBeGreaterThan(1);
    await expectNoPageOverflow(page);
  }
});
