import AxeBuilder from '@axe-core/playwright';
import type { Browser } from '@playwright/test';
import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  cleanupFixtures,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * W3-3 axe 扩样（02-ui §6.1）：
 * - 六页默认态：1440×900 / 390×844 × 浅色 / 深色（24 次扫描）；
 * - 关键弹窗：聚合编辑、新建资源、资源设置、设置通知渠道编辑 × 1440 浅/深 + 390 浅；
 * - 表单错误态：新建资源校验错误、聚合表单校验错误 × 同上 3 组合；
 * 判定：critical/serious 与 BASELINE 精确比对（基线保持为空；新增键、节点数超出、未收敛、
 * 过期、impact 不一致均失败）；moderate/minor 只输出统计不阻断；
 * 不新增 axe exclude/include/disable、不隐藏 DOM；失败输出仅输出脱敏后的页面/视口/主题/状态/规则/target。
 */

const PREFIX = `R1-T-AX-${uniqueSuffix()}-`;
const VIEWPORTS = [
  { key: '1440x900', width: 1440, height: 900 },
  { key: '390x844', width: 390, height: 844 },
] as const;
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];
type Viewport = (typeof VIEWPORTS)[number];

interface BaselineEntry {
  page: string;
  ruleId: string;
  impact: 'critical' | 'serious';
  target: string;
  count: number;
  debt: string;
  note: string;
}

/** critical/serious 基线必须为 0；新增违规直接失败，不再登记存量。 */
const BASELINE: readonly BaselineEntry[] = [];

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

/** 输出与基线都用同一份 target 串；夹具前缀与密钥替换为占位符，避免把测试数据写进产物。 */
function sanitizeTarget(target: string[], fixtures: Fixtures | null): string {
  let joined = target.join(' ');
  if (fixtures) {
    for (const value of [fixtures.prefix, fixtures.prefix.toLowerCase()]) {
      if (value) joined = joined.split(value).join('<fixture>');
    }
    for (const secret of fixtures.secrets || []) {
      if (secret && secret.length >= 8) joined = joined.split(secret).join('<secret>');
    }
  }
  return joined
    .replace(/R1-T-AX-[a-z0-9-]+/gi, '<fixture>')
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, '<secret>');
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

async function waitStable(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await expect(page.locator('.sd-skeleton')).toHaveCount(0);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
}

async function scanPage(page: Page, pageName: string, fixtures: Fixtures | null): Promise<void> {
  await waitStable(page);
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
let baseURLRef: string | undefined;

test.beforeAll(async ({ playwright, baseURL }) => {
  baseURLRef = baseURL;
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
});

test.afterAll(async () => {
  if (api) await api.delete(`/api/v1/plugins/rules-append-example`);
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

async function withPage(
  browser: Browser,
  viewport: Viewport,
  theme: Theme,
  hash: string,
  run: (page: Page) => Promise<void>,
  authenticated = true,
): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    baseURL: baseURLRef,
    locale: 'zh-CN',
  });
  const page = await context.newPage();
  try {
    if (authenticated) await loginApi(page.request);
    await page.addInitScript(themeInitScript(theme));
    await gotoHash(page, hash);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await run(page);
  } finally {
    await context.close();
  }
}

const PAGE_DEFS = [
  {
    name: '登录页 #/login',
    hash: '#/login',
    auth: false,
    ready: async (page: Page) => {
      await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
    },
  },
  {
    name: '资源列表 #/',
    hash: '#/',
    auth: true,
    ready: async (page: Page) => {
      await expect(page.getByTestId('page-resources')).toBeVisible();
      await expect(
        page.getByTestId(`card-${fixtures.ruleProxy.kind}-${fixtures.ruleProxy.id}`),
      ).toBeVisible();
    },
  },
  {
    name: '聚合列表 #/aggregates',
    hash: '#/aggregates',
    auth: true,
    ready: async (page: Page) => {
      await expect(page.getByTestId('page-aggregates')).toBeVisible();
      await expect(
        page.getByTestId(`card-${fixtures.aggRules.kind}-${fixtures.aggRules.id}`),
      ).toBeVisible();
    },
  },
  {
    name: '设置 #/settings',
    hash: '#/settings',
    auth: true,
    ready: async (page: Page) => {
      await expect(page.getByTestId('page-settings')).toBeVisible();
      await expect(page.getByTestId('settings-pane')).toBeVisible();
      await expect(page.getByTestId('section-service')).toBeVisible();
    },
  },
  {
    name: '日志 #/logs',
    hash: '#/logs',
    auth: true,
    ready: async (page: Page) => {
      await expect(page.getByTestId('page-logs')).toBeVisible();
      await expect(page.getByTestId('tab-traffic')).toBeVisible();
      await expect(page.getByTestId('traffic-targets')).toBeVisible();
    },
  },
  {
    name: 'MCP #/mcp',
    hash: '#/mcp',
    auth: true,
    ready: async (page: Page) => {
      await expect(page.getByTestId('page-mcp')).toBeVisible();
      await expect(page.getByTestId(`mcp-server-card-${fixtures.mcp.serverId}`)).toBeVisible();
    },
  },
  {
    name: '插件管理 #/plugins',
    hash: '#/plugins',
    auth: true,
    ready: async (page: Page) => {
      await expect(page.getByTestId('page-plugins')).toBeVisible();
      await expect(page.getByTestId('plugins-add')).toBeVisible();
    },
  },
];

for (const def of PAGE_DEFS) {
  test(`${def.name}：1440/390 × 浅/深默认态`, async ({ browser }) => {
    test.setTimeout(150_000);
    for (const viewport of VIEWPORTS) {
      for (const theme of THEMES) {
        await withPage(
          browser,
          viewport,
          theme,
          def.hash,
          async (page) => {
            await def.ready(page);
            await scanPage(page, `${def.hash} ${viewport.key} ${theme}`, fixtures);
          },
          def.auth,
        );
      }
    }
  });
}

const DIALOG_COMBOS: Array<{ viewport: Viewport; theme: Theme }> = [
  { viewport: VIEWPORTS[0], theme: 'light' },
  { viewport: VIEWPORTS[0], theme: 'dark' },
  { viewport: VIEWPORTS[1], theme: 'light' },
];

test('弹窗：聚合编辑', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/aggregates', async (page) => {
      await expect(page.getByTestId('page-aggregates')).toBeVisible();
      const card = page.getByTestId(`card-${fixtures.aggRules.kind}-${fixtures.aggRules.id}`);
      await expect(card).toBeVisible();
      await card.getByTestId(`action-edit-${fixtures.aggRules.id}`).click();
      const dialog = page.getByTestId('dialog-aggregate');
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('#aggregate-name')).toBeVisible();
      await scanPage(page, `dialog-aggregate ${combo.viewport.key} ${combo.theme}`, fixtures);
    });
  }
});

test('弹窗：新建资源', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/rules', async (page) => {
      await expect(page.getByTestId('page-resources')).toBeVisible();
      await page.getByTestId('action-new-resource').click();
      const dialog = page.getByTestId('dialog-new-resource');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('field-name')).toBeVisible();
      await scanPage(page, `dialog-new-resource ${combo.viewport.key} ${combo.theme}`, fixtures);
    });
  }
});

test('弹窗：资源设置', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(
      browser,
      combo.viewport,
      combo.theme,
      `#/r/${fixtures.ruleProxy.id}`,
      async (page) => {
        await expect(page.getByTestId('resource-editor-header')).toBeVisible();
        await page.getByTestId('action-more').click();
        await page.getByRole('menuitem', { name: '资源设置' }).click();
        const dialog = page.getByTestId('dialog-resource-settings');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByTestId('field-name')).toBeVisible();
        await scanPage(
          page,
          `dialog-resource-settings ${combo.viewport.key} ${combo.theme}`,
          fixtures,
        );
      },
    );
  }
});

test('弹窗：设置通知渠道编辑', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(
      browser,
      combo.viewport,
      combo.theme,
      '#/settings?section=notify',
      async (page) => {
        await expect(page.getByTestId('section-notify')).toBeVisible();
        const edit = page.getByTestId(`action-edit-channel-${fixtures.channel.channelId}`);
        await expect(edit).toBeVisible();
        await edit.click();
        const dialog = page.getByTestId('dialog-channel');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByTestId('field-channel-name')).toBeVisible();
        await scanPage(page, `dialog-channel ${combo.viewport.key} ${combo.theme}`, fixtures);
      },
    );
  }
});

test('弹窗：添加插件', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/plugins', async (page) => {
      await expect(page.getByTestId('page-plugins')).toBeVisible();
      await page.getByTestId('plugins-add').click();
      const dialog = page.getByTestId('dialog-plugin-add');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('plugin-preview')).toBeVisible();
      await scanPage(page, `dialog-plugin-add ${combo.viewport.key} ${combo.theme}`, fixtures);
    });
  }
});

test('错误态：新建资源校验错误', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/rules', async (page) => {
      await expect(page.getByTestId('page-resources')).toBeVisible();
      await page.getByTestId('action-new-resource').click();
      const dialog = page.getByTestId('dialog-new-resource');
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: '创建并编辑' }).click();
      await expect(dialog.getByTestId('field-name')).toHaveAttribute('aria-invalid', 'true');
      await expect(dialog.getByRole('alert').first()).toBeVisible();
      await scanPage(page, `error-new-resource ${combo.viewport.key} ${combo.theme}`, fixtures);
    });
  }
});

test('错误态：聚合表单校验错误', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/aggregates', async (page) => {
      await expect(page.getByTestId('page-aggregates')).toBeVisible();
      const card = page.getByTestId(`card-${fixtures.aggRules.kind}-${fixtures.aggRules.id}`);
      await expect(card).toBeVisible();
      await card.getByTestId(`action-edit-${fixtures.aggRules.id}`).click();
      const dialog = page.getByTestId('dialog-aggregate');
      await expect(dialog).toBeVisible();
      const name = dialog.locator('#aggregate-name');
      await expect(name).toBeVisible();
      await name.fill('');
      await dialog.getByRole('button', { name: /^保存/ }).click();
      await expect(dialog.getByRole('alert').filter({ hasText: '请修正以下问题' })).toBeVisible();
      await scanPage(page, `error-aggregate ${combo.viewport.key} ${combo.theme}`, fixtures);
    });
  }
});

/* ---- 插件分区（L1）：空态/有插件/错误/安装/详情/绑定/试运行/卸载确认 axe 扫描 ---- */

const AX_PLUGIN_ID = 'rules-append-example';

type PluginCombo = { viewport: Viewport; theme: Theme };

async function scanPluginCombos(
  browser: Browser,
  combos: PluginCombo[],
  hash: string,
  label: string,
  setup: (page: Page) => Promise<void>,
): Promise<void> {
  for (const combo of combos) {
    await withPage(browser, combo.viewport, combo.theme, hash, async (page) => {
      await setup(page);
      await scanPage(page, `${label} ${combo.viewport.key} ${combo.theme}`, fixtures);
    });
  }
}

async function deleteAxPlugin(): Promise<void> {
  await api.delete(`/api/v1/plugins/${AX_PLUGIN_ID}`);
}

async function installAxPlugin(): Promise<void> {
  const example = await api.get('/api/v1/plugins/examples/official');
  expect(example.status()).toBe(200);
  const pkg = ((await example.json()) as { data: { manifest: unknown; source: string } }).data;
  const response = await api.post('/api/v1/plugins', {
    data: { ...pkg, acknowledgeRisk: true },
  });
  expect([201, 409]).toContain(response.status());
}

async function waitPluginList(page: Page): Promise<void> {
  await expect(page.getByTestId('section-plugins')).toBeVisible();
  await expect(page.locator('.sd-skeleton')).toHaveCount(0);
}

function axePluginRows(): Array<Record<string, unknown>> {
  const now = new Date().toISOString();
  const row = (index: number, extra: Record<string, unknown> = {}) => ({
    id: `ax-demo-${index}`,
    name: `演示插件 ${index}`,
    version: '1.0.0',
    apiVersion: 1,
    description: '仅用于 axe 扫描的演示插件',
    hook: 'rules.output.transform',
    enabled: false,
    autoDisabled: false,
    boundCount: 0,
    sourceBytes: 128,
    lastError: null,
    createdAt: now,
    updatedAt: now,
    ...extra,
  });
  const items = Array.from({ length: 20 }, (_, index) => row(index + 1));
  items[0] = row(1, { enabled: true, boundCount: 0 });
  items[1] = row(2, { autoDisabled: true, lastError: { category: 'timeout', at: now } });
  items[2] = row(3, { lastError: { category: 'crash', at: now } });
  return items;
}

const OPEN_DESKTOP: PluginCombo = { viewport: VIEWPORTS[0], theme: 'light' };
const OPEN_DESKTOP_DARK: PluginCombo = { viewport: VIEWPORTS[0], theme: 'dark' };
const OPEN_MOBILE: PluginCombo = { viewport: VIEWPORTS[1], theme: 'light' };
const OPEN_MOBILE_DARK: PluginCombo = { viewport: VIEWPORTS[1], theme: 'dark' };

test('插件列表：空态、有数据态（含自动停用/最近错误/20 上限）与错误态', async ({ browser }) => {
  test.setTimeout(180_000);
  await deleteAxPlugin();
  await scanPluginCombos(
    browser,
    [OPEN_DESKTOP, OPEN_MOBILE_DARK],
    '#/settings?section=plugins',
    'plugin-empty',
    async (page) => {
      await expect(page.getByTestId('plugin-empty-state')).toBeVisible();
    },
  );
  const items = axePluginRows();
  await scanPluginCombos(
    browser,
    [OPEN_DESKTOP_DARK, OPEN_MOBILE],
    '#/settings?section=plugins',
    'plugin-list-rich',
    async (page) => {
      await page.route('**/api/v1/plugins', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: items }),
        }),
      );
      await page.reload();
      await expect(page.getByTestId('plugin-list')).toBeVisible();
      await expect(page.getByTestId('section-plugins')).toContainText('达到 20 个插件上限');
    },
  );
  await scanPluginCombos(
    browser,
    [OPEN_DESKTOP_DARK],
    '#/settings?section=plugins',
    'plugin-error',
    async (page) => {
      await page.route('**/api/v1/plugins', (route) =>
        route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'internal_error',
              message: '服务器内部错误',
              fieldErrors: [],
              requestId: 'axe',
            },
          }),
        }),
      );
      await page.reload();
      await expect(page.getByText('插件读取失败')).toBeVisible();
    },
  );
});

async function openPluginInstallDialog(page: Page): Promise<void> {
  await waitPluginList(page);
  await page.getByTestId('action-install-plugin').click();
  await expect(page.getByTestId('dialog-plugin-install')).toBeVisible();
}

async function openPluginOfficialDialog(page: Page): Promise<void> {
  await waitPluginList(page);
  await page.getByTestId('action-install-official-example').click();
  const dialog = page.getByTestId('dialog-plugin-install');
  await expect(dialog.getByTestId('plugin-install-official-note')).toBeVisible();
  await expect(dialog.getByTestId('field-plugin-package')).toBeVisible();
}

async function openPluginDetail(page: Page): Promise<void> {
  await waitPluginList(page);
  await page.getByTestId(`plugin-detail-link-${AX_PLUGIN_ID}`).click();
  await expect(page.getByTestId('section-plugins-detail')).toBeVisible();
  await expect(page.getByTestId('panel-plugin-detail')).toBeVisible();
}

test('插件详情与安装/卸载确认对话框', async ({ browser }) => {
  test.setTimeout(180_000);
  await installAxPlugin();
  await scanPluginCombos(
    browser,
    [OPEN_DESKTOP, OPEN_MOBILE_DARK],
    '#/settings?section=plugins',
    'plugin-list',
    async (page) => {
      await expect(page.getByTestId(`plugin-row-${AX_PLUGIN_ID}`)).toBeVisible();
    },
  );
  await scanPluginCombos(
    browser,
    [OPEN_DESKTOP_DARK, OPEN_MOBILE],
    '#/settings?section=plugins',
    'plugin-detail',
    openPluginDetail,
  );
  await scanPluginCombos(
    browser,
    [OPEN_DESKTOP, OPEN_MOBILE_DARK],
    '#/settings?section=plugins',
    'plugin-install-dialog',
    openPluginInstallDialog,
  );
  await scanPluginCombos(
    browser,
    [OPEN_DESKTOP],
    '#/settings?section=plugins',
    'plugin-official-dialog',
    openPluginOfficialDialog,
  );
  await scanPluginCombos(
    browser,
    [OPEN_DESKTOP, OPEN_MOBILE],
    '#/settings?section=plugins',
    'plugin-uninstall-dialog',
    async (page) => {
      await openPluginDetail(page);
      await page.getByTestId('action-uninstall-plugin').click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
    },
  );
});

async function openPluginBindingsDialog(page: Page): Promise<void> {
  await openPluginDetail(page);
  await page.getByTestId('action-edit-bindings').click();
  const dialog = page.getByTestId('dialog-plugin-bindings');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('plugin-binding-options')).toBeVisible();
}

async function runPluginDryRun(page: Page): Promise<void> {
  await openPluginDetail(page);
  await page.getByTestId('field-dryrun-content').fill('DOMAIN,e2e.example,PROXY\n');
  await page.getByTestId('action-run-dryrun').click();
  await expect(page.getByTestId('plugin-dryrun-result')).not.toContainText('正在运行试运行');
  await expect(page.getByTestId('plugin-dryrun-change')).toBeVisible();
}

async function openPluginUpdateDialog(page: Page): Promise<void> {
  await openPluginDetail(page);
  await page.getByTestId('action-update-plugin').click();
  const dialog = page.getByTestId('dialog-plugin-install');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('更新后插件自动停用');
}

test('插件绑定/试运行/更新对话框 axe 扫描', async ({ browser }) => {
  test.setTimeout(180_000);
  await installAxPlugin();
  await scanPluginCombos(
    browser,
    [OPEN_DESKTOP, OPEN_MOBILE_DARK],
    '#/settings?section=plugins',
    'plugin-bindings-dialog',
    openPluginBindingsDialog,
  );
  await scanPluginCombos(
    browser,
    [OPEN_DESKTOP_DARK, OPEN_MOBILE],
    '#/settings?section=plugins',
    'plugin-dryrun',
    runPluginDryRun,
  );
  await scanPluginCombos(
    browser,
    [OPEN_DESKTOP],
    '#/settings?section=plugins',
    'plugin-update-dialog',
    openPluginUpdateDialog,
  );
  await deleteAxPlugin();
});
