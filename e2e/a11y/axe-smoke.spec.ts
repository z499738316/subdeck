import AxeBuilder from '@axe-core/playwright';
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
 * S5-3 axe 六页冒烟（口径见 docs/coding-standards.md §24 / §24.1）。
 * 冻结口径：1440×900、页面默认主题、每页只扫默认态一次、page 级扫描（不收窄 DOM）。
 * 判定：critical/serious 与 BASELINE 精确比对（只减不增，新增/超出/未收敛/过期/
 * impact 不一致均失败）；moderate/minor 只输出“页面 × rule id × impact × 数量”，不阻断。
 * 基线是入库静态清单（docs/tech-debt.md §8 双向可检索），禁止运行时生成或环境变量开关。
 */

const VIEWPORT = { width: 1440, height: 900 };
const PREFIX = `R1-T-AX-${uniqueSuffix()}-`;

interface BaselineEntry {
  page: string;
  ruleId: string;
  impact: 'critical' | 'serious';
  target: string;
  count: number;
  debt: string;
  note: string;
}

/** 存量 critical/serious 精确基线；只减不增，修改须同步 docs/tech-debt.md §8。 */
const BASELINE: readonly BaselineEntry[] = [
  {
    page: '#/',
    ruleId: 'label-content-name-mismatch',
    impact: 'serious',
    target: '.xl\\:px-4',
    count: 1,
    debt: 'A11Y-01',
    note: '壳品牌链接 aria-label「订阅控制台首页」未包含可见文本 Sub-Deck',
  },
  {
    page: '#/aggregates',
    ruleId: 'label-content-name-mismatch',
    impact: 'serious',
    target: '.xl\\:px-4',
    count: 1,
    debt: 'A11Y-02',
    note: '壳品牌链接 aria-label「订阅控制台首页」未包含可见文本 Sub-Deck',
  },
  {
    page: '#/settings',
    ruleId: 'label-content-name-mismatch',
    impact: 'serious',
    target: '.xl\\:px-4',
    count: 1,
    debt: 'A11Y-03',
    note: '壳品牌链接 aria-label「订阅控制台首页」未包含可见文本 Sub-Deck',
  },
  {
    page: '#/settings',
    ruleId: 'label-content-name-mismatch',
    impact: 'serious',
    target: 'button[aria-label="关闭设置迁移提示"]',
    count: 1,
    debt: 'A11Y-04',
    note: '迁移提示关闭按钮 aria-label「关闭设置迁移提示」未包含可见文本「知道了」',
  },
  {
    page: '#/logs',
    ruleId: 'label-content-name-mismatch',
    impact: 'serious',
    target: '.xl\\:px-4',
    count: 1,
    debt: 'A11Y-05',
    note: '壳品牌链接 aria-label「订阅控制台首页」未包含可见文本 Sub-Deck',
  },
  {
    page: '#/mcp',
    ruleId: 'label-content-name-mismatch',
    impact: 'serious',
    target: '.px-3',
    count: 1,
    debt: 'A11Y-06',
    note: '壳品牌链接 aria-label「订阅控制台首页」未包含可见文本 Sub-Deck',
  },
  {
    page: '#/mcp',
    ruleId: 'label-content-name-mismatch',
    impact: 'serious',
    target: '.hover\\:underline',
    count: 1,
    debt: 'A11Y-07',
    note: '通知提示「去设置」链接 aria-label「前往通知设置勾选 MCP 告警事件」未包含可见文本「去设置」',
  },
];

interface AxeViolationLike {
  id: string;
  impact?: string | null;
  nodes: { target: string[] }[];
}

interface MeasuredEntry {
  page: string;
  ruleId: string;
  impact: string;
  target: string;
  count: number;
}

const TARGET_LIMIT = 160;

function truncate(text: string): string {
  return text.length > TARGET_LIMIT ? `${text.slice(0, TARGET_LIMIT)}…` : text;
}

/** 输出与基线都用同一份 target 串；本页夹具 slug/前缀替换为占位符，避免把测试数据写进产物。 */
function sanitizeTarget(target: string[], fixtures: Fixtures | null): string {
  let joined = target.join(' ');
  if (fixtures) {
    for (const value of [fixtures.prefix, fixtures.prefix.toLowerCase()]) {
      joined = joined.split(value).join('<fixture>');
    }
  }
  return joined;
}

function collectMeasured(
  pageName: string,
  violations: AxeViolationLike[],
  fixtures: Fixtures | null,
): MeasuredEntry[] {
  const buckets = new Map<string, MeasuredEntry>();
  for (const violation of violations) {
    const impact = violation.impact ?? 'unknown';
    for (const node of violation.nodes) {
      const target = sanitizeTarget(node.target, fixtures);
      const key = `${pageName}\u0000${violation.id}\u0000${impact}\u0000${target}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.count += 1;
      else buckets.set(key, { page: pageName, ruleId: violation.id, impact, target, count: 1 });
    }
  }
  return [...buckets.values()].sort(
    (left, right) =>
      left.ruleId.localeCompare(right.ruleId) || left.target.localeCompare(right.target),
  );
}

function gatingEntries(measured: MeasuredEntry[]): MeasuredEntry[] {
  return measured.filter((entry) => entry.impact === 'critical' || entry.impact === 'serious');
}

/** 与基线精确比对：新增键、节点数超出、未收敛、过期、impact 不一致都算失败。 */
function baselineFailures(pageName: string, measured: MeasuredEntry[]): string[] {
  const failures: string[] = [];
  const measuredMap = new Map(
    gatingEntries(measured).map((entry) => [
      `${entry.page}\u0000${entry.ruleId}\u0000${entry.target}`,
      entry,
    ]),
  );
  const baselineMap = new Map(
    BASELINE.filter((entry) => entry.page === pageName).map((entry) => [
      `${entry.page}\u0000${entry.ruleId}\u0000${entry.target}`,
      entry,
    ]),
  );
  for (const [key, entry] of measuredMap) {
    const base = baselineMap.get(key);
    if (!base) {
      failures.push(
        `新增违规：${entry.page} | ${entry.ruleId} | ${entry.impact} | ${truncate(entry.target)} | ${entry.count}`,
      );
      continue;
    }
    if (entry.impact !== base.impact) {
      failures.push(
        `impact 不一致：${entry.page} | ${entry.ruleId} | 基线 ${base.impact} / 实测 ${entry.impact} | ${truncate(entry.target)}`,
      );
    }
    if (entry.count > base.count) {
      failures.push(
        `节点数超出基线：${entry.page} | ${entry.ruleId} | 基线 ${base.count} / 实测 ${entry.count} | ${truncate(entry.target)}`,
      );
    } else if (entry.count < base.count) {
      failures.push(
        `基线未收敛：${entry.page} | ${entry.ruleId} | 基线 ${base.count} / 实测 ${entry.count} | ${truncate(entry.target)}（请更新基线并同步 tech-debt）`,
      );
    }
  }
  for (const [key, entry] of baselineMap) {
    if (!measuredMap.has(key)) {
      failures.push(
        `过期基线条目：${entry.page} | ${entry.ruleId} | ${entry.impact} | ${truncate(entry.target)} | 登记 ${entry.count}（实测 0，请删除条目并同步 tech-debt）`,
      );
    }
  }
  return failures;
}

/** 打印本页结果：先 critical/serious 明细（baseline 素材），再 moderate/minor 汇总。 */
function reportPage(pageName: string, measured: MeasuredEntry[], elapsedMs: number): void {
  const countOf = (impact: string) =>
    measured
      .filter((entry) => entry.impact === impact)
      .reduce((sum, entry) => sum + entry.count, 0);
  console.log(
    `[axe] ${pageName} 耗时 ${elapsedMs}ms | critical=${countOf('critical')} serious=${countOf('serious')} moderate=${countOf('moderate')} minor=${countOf('minor')}`,
  );
  for (const entry of gatingEntries(measured)) {
    console.log(
      `[axe] ${entry.page} | ${entry.ruleId} | ${entry.impact} | ${truncate(entry.target)} | ${entry.count}`,
    );
  }
  const advisory = new Map<string, { impact: string; count: number }>();
  for (const entry of measured) {
    if (entry.impact === 'critical' || entry.impact === 'serious') continue;
    const key = `${entry.ruleId}\u0000${entry.impact}`;
    const bucket = advisory.get(key);
    if (bucket) bucket.count += entry.count;
    else advisory.set(key, { impact: entry.impact, count: entry.count });
  }
  for (const [key, value] of [...advisory.entries()].sort()) {
    const [ruleId] = key.split('\u0000');
    console.log(`[axe] 清单 ${pageName} | ${ruleId} | ${value.impact} | ${value.count}`);
  }
}

async function scanPage(page: Page, pageName: string, fixtures: Fixtures | null): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const startedAt = Date.now();
  const results = (await new AxeBuilder({ page }).analyze()) as unknown as {
    violations: AxeViolationLike[];
  };
  const measured = collectMeasured(pageName, results.violations, fixtures);
  reportPage(pageName, measured, Date.now() - startedAt);
  expect(baselineFailures(pageName, measured), `${pageName} critical/serious 不得超出基线`).toEqual(
    [],
  );
}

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

async function openAuthenticated(page: Page, hash: string): Promise<void> {
  await page.setViewportSize(VIEWPORT);
  await loginApi(page.request);
  await gotoHash(page, hash);
}

test('登录页 #/login 未认证上下文', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ viewport: VIEWPORT, baseURL, locale: 'zh-CN' });
  const page = await context.newPage();
  try {
    await gotoHash(page, '#/login');
    await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
    await scanPage(page, '#/login', null);
  } finally {
    await context.close();
  }
});

test('资源列表 #/', async ({ page }) => {
  await openAuthenticated(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await expect(
    page.getByTestId(`card-${fixtures.ruleProxy.kind}-${fixtures.ruleProxy.id}`),
  ).toBeVisible();
  await scanPage(page, '#/', fixtures);
});

test('聚合列表 #/aggregates', async ({ page }) => {
  await openAuthenticated(page, '#/aggregates');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await expect(
    page.getByTestId(`card-${fixtures.aggRules.kind}-${fixtures.aggRules.id}`),
  ).toBeVisible();
  await scanPage(page, '#/aggregates', fixtures);
});

test('设置 #/settings', async ({ page }) => {
  await openAuthenticated(page, '#/settings');
  await expect(page.getByTestId('page-settings')).toBeVisible();
  await expect(page.getByTestId('settings-pane')).toBeVisible();
  await expect(page.getByTestId('section-service')).toBeVisible();
  await scanPage(page, '#/settings', fixtures);
});

test('日志 #/logs', async ({ page }) => {
  await openAuthenticated(page, '#/logs');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  await expect(page.getByTestId('tab-traffic')).toBeVisible();
  await expect(page.getByTestId('traffic-targets')).toBeVisible();
  await scanPage(page, '#/logs', fixtures);
});

test('MCP #/mcp', async ({ page }) => {
  await openAuthenticated(page, '#/mcp');
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  await expect(page.getByTestId(`mcp-server-card-${fixtures.mcp.serverId}`)).toBeVisible();
  await scanPage(page, '#/mcp', fixtures);
});
