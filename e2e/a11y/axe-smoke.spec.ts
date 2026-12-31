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
import {
  installPluginApi,
  makePluginZip,
  pluginId,
  uninstallPluginApi,
} from '../helpers/plugin-package';
import {
  EXTERNAL_TIMELINE_CONVERSATION_ID,
  EXTERNAL_TIMELINE_RUN_ID,
  FEEDBACK_CONVERSATION_ID,
  externalTimelineConversationOptions,
  feedbackConversationOptions,
  installConversationRoutes,
  installExternalToolsRoutes,
  installFeedbackRoutes,
  installHistoryRoutes,
  installToolCallsRoutes,
  uninstallExternalToolsRoutes,
  uninstallFeedbackRoutes,
  uninstallHistoryRoutes,
  uninstallToolCallsRoutes,
  installOutputRoutes,
  installPlanRoutes,
  installRunViewRoutes,
  monitorWidgetListFixture,
  outputFixture103,
  outputFixture105,
  PLAN_CONVERSATION_ID,
  planPendingOptions,
  planPendingView,
  planStoppedOptions,
  planStoppedView,
  readingsFixture103,
  readingsFixture105,
  TVBOX_CONVERSATION_ID,
  tvboxConversationOptions,
  tvboxMergeProposalFixture,
  tvboxRemoveProposalFixture,
  installTriggerRoutes,
  proposalFixture900,
  rollbackCompletedFixture903,
  rollbackConflictFixture904,
  rollbackResourceFixture901,
  rollbackRunFixture43,
  rollbackRunFixture7,
  runFixture42,
  triggerFixtureDetail,
  triggerFixtureList,
  uninstallConversationRoutes,
  uninstallOutputRoutes,
  uninstallPlanRoutes,
  uninstallRunViewRoutes,
  uninstallTriggerRoutes,
} from '../helpers/ai-workbench-fixtures';

/*
 * W3-3 axe 扩样（02-ui §6.1）+ 4b a11y 全站扩样（01 §3）：
 * - 页面默认态：原七页（login、/、aggregates、settings、logs、mcp、plugins）+
 *   新增页（ai、monitor 主机、monitor/services、stats 别名路由、plugins 详情、subscriptions/new 空态）
 *   × 1440×900 / 390×844 × 浅色 / 深色；
 * - 关键弹窗：聚合编辑、新建资源、资源设置、设置通知渠道编辑 × 1440 浅/深 + 390 浅；
 * - 表单错误态：新建资源校验错误、聚合表单校验错误 × 同上 3 组合；
 * 判定：critical/serious 与 BASELINE 精确比对（基线保持为空；新增键、节点数超出、未收敛、
 * 过期、impact 不一致均失败）；moderate/minor 只输出统计不阻断；
 * 不新增 axe exclude/include/disable、不隐藏 DOM；失败输出仅输出脱敏后的页面/视口/主题/状态/规则/target；
 * 插件详情页扫描宿主外壳（iframe 内部由插件自带，不扫）。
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
/** 4b 扩样夹具：监控主机/服务、插件详情页插件（插件详情扫描用，用例内安装、afterAll 卸载）。 */
let monitorHostId: number | null = null;
let monitorServiceId: number | null = null;
let pluginDetailId: string | null = null;

test.beforeAll(async ({ playwright, baseURL }) => {
  baseURLRef = baseURL;
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
  // 监控页默认态需要至少一条主机与服务，否则页面渲染空态（仍可扫，但与真实使用形态不符）。
  const host = await api.post('/api/v1/hosts', {
    data: { name: `${PREFIX}host`, group: 'e2e', tags: ['axe'] },
  });
  expect(host.status(), await host.text()).toBe(201);
  monitorHostId = (await host.json()).data.id;
  const monitor = await api.post('/api/v1/monitors', {
    data: {
      name: `${PREFIX}mon`,
      type: 'tcp',
      target: '192.0.2.10:9',
      intervalSeconds: 300,
      timeoutSeconds: 1,
      retries: 0,
      group: 'e2e',
    },
  });
  expect(monitor.status(), await monitor.text()).toBe(201);
  monitorServiceId = (await monitor.json()).data.id;
});

test.afterAll(async () => {
  if (pluginDetailId) await uninstallPluginApi(api, pluginDetailId).catch(() => undefined);
  if (monitorServiceId !== null) {
    const removed = await api.delete(
      `/api/v1/monitors/${monitorServiceId}?confirmName=${encodeURIComponent(`${PREFIX}mon`)}`,
    );
    expect([200, 204, 404], `删除监控服务失败：${await removed.text()}`).toContain(
      removed.status(),
    );
  }
  if (monitorHostId !== null) {
    const removed = await api.delete(
      `/api/v1/hosts/${monitorHostId}?confirmName=${encodeURIComponent(`${PREFIX}host`)}`,
    );
    expect([200, 204, 404], `删除监控主机失败：${await removed.text()}`).toContain(
      removed.status(),
    );
  }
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
  {
    name: 'AI 工作台 #/ai',
    hash: '#/ai',
    auth: true,
    ready: async (page: Page) => {
      await expect(page.getByTestId('page-ai')).toBeVisible();
      await expect(page.getByTestId('composer-input')).toBeVisible();
    },
  },
  {
    name: '监控主机 #/monitor',
    hash: '#/monitor',
    auth: true,
    ready: async (page: Page) => {
      // 进入 #/monitor 后自动跳到 #/monitor/hosts。
      await expect(page).toHaveURL(/#\/monitor\/hosts$/);
      await expect(page.getByTestId('page-monitor')).toBeVisible();
      await expect(page.getByTestId('page-monitor-hosts')).toBeVisible();
      await expect(page.getByTestId('hosts-tab')).toBeVisible();
    },
  },
  {
    name: '监控服务 #/monitor/services',
    hash: '#/monitor/services',
    auth: true,
    ready: async (page: Page) => {
      await expect(page.getByTestId('page-monitor')).toBeVisible();
      await expect(page.getByTestId('page-monitor-services')).toBeVisible();
    },
  },
  {
    name: '统计 #/stats',
    hash: '#/stats',
    auth: true,
    ready: async (page: Page) => {
      // 与 #/logs 同一 LogsPage 的别名路由；两路由都保留扫描以守住分叉。
      await expect(page.getByTestId('page-logs')).toBeVisible();
      await expect(page.getByTestId('tab-traffic')).toBeVisible();
      await expect(page.getByTestId('traffic-targets')).toBeVisible();
    },
  },
  {
    name: '订阅编辑器空态 #/subscriptions/new',
    hash: '#/subscriptions/new',
    auth: true,
    ready: async (page: Page) => {
      await expect(page.getByTestId('page-subscription')).toBeVisible();
      await expect(page.getByTestId('subscription-editor-title')).toBeVisible();
    },
  },
  {
    name: '资源编辑器 #/r/<id>',
    hash: () => `#/r/${fixtures.ruleProxy.id}`,
    scanHash: '#/r/<id>',
    auth: true,
    ready: async (page: Page) => {
      await expect(page.getByTestId('resource-editor-header')).toBeVisible();
      await expect(page.getByTestId('editor-save')).toBeVisible();
    },
  },
  {
    name: 'Profile 编辑器 #/profile/<id>',
    hash: () => `#/profile/${fixtures.aggProfile.id}`,
    scanHash: '#/profile/<id>',
    auth: true,
    ready: async (page: Page) => {
      await expect(page.getByTestId('page-profile')).toBeVisible();
    },
  },
];

for (const def of PAGE_DEFS) {
  test(`${def.name}：1440/390 × 浅/深默认态`, async ({ browser }) => {
    test.setTimeout(150_000);
    const hash = typeof def.hash === 'function' ? def.hash() : def.hash;
    const scanHash = def.scanHash ?? hash;
    for (const viewport of VIEWPORTS) {
      for (const theme of THEMES) {
        await withPage(
          browser,
          viewport,
          theme,
          hash,
          async (page) => {
            await def.ready(page);
            await scanPage(page, `${scanHash} ${viewport.key} ${theme}`, fixtures);
          },
          def.auth,
        );
      }
    }
  });
}

test('插件详情 #/plugins/<示例插件>：1440/390 × 浅/深默认态（宿主外壳，iframe 内部不扫）', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  // 官方示例形态的插件夹具：动态生成（文档口径：测试插件仅在测试运行时生成，不入仓库），
  // id 固定前缀便于清理；安装后启用并启动，扫描「运行中 + 已嵌入插件页」状态。
  const id = pluginId('e2e-axe');
  const name = 'E2E axe 详情插件';
  const installed = await installPluginApi(api, makePluginZip({ id, name, menuLabel: 'axe 菜单' }));
  expect(installed.status, JSON.stringify(installed.error)).toBe(201);
  pluginDetailId = id;

  try {
    for (const viewport of VIEWPORTS) {
      for (const theme of THEMES) {
        await withPage(browser, viewport, theme, `#/plugins/${id}`, async (page) => {
          // 就绪判定：页面外壳 + 插件 iframe 可见（正常运行并嵌入插件页，不是加载/停用/异常占位态）。
          await expect(page.getByTestId('page-plugin')).toBeVisible();
          const frame = page.getByTestId(`plugin-frame-${id}`);
          await expect(frame).toBeVisible();
          await scanPage(page, `#/plugins/<id> ${viewport.key} ${theme}`, fixtures);
        });
      }
    }
  } finally {
    await uninstallPluginApi(api, id).catch(() => undefined);
    pluginDetailId = null;
  }
});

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

async function openOutputDeepLink(page: Page, id: number): Promise<void> {
  await page.goto(new URL(`#/ai?output=${id}`, `${baseURLRef}/`).toString());
  await page.reload();
}

async function scanOutputReport(page: Page, label: string, fx: Fixtures): Promise<void> {
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
  await expect(page.getByTestId('output-report')).toContainText('周度 AI 费用报告');
  await scanPage(page, `drawer-output-report ${label}`, fx);
}

async function scanOutputPostmortem(page: Page, label: string, fx: Fixtures): Promise<void> {
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
  await expect(page.getByTestId('output-postmortem')).toContainText('上游连接池耗尽');
  await scanPage(page, `drawer-output-postmortem ${label}`, fx);
  await page.getByTestId('output-content-tabs').getByRole('tab', { name: '取证草稿' }).click();
  await expect(page.getByTestId('output-draft-banner')).toBeVisible();
  await scanPage(page, `drawer-output-draft ${label}`, fx);
}

async function scanOutputWidget(page: Page, label: string, fx: Fixtures): Promise<void> {
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
  await expect(page.locator('[role="img"][aria-label*="访问请求数"]')).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByTestId('output-readings-missing')).toBeVisible();
  await scanPage(page, `drawer-output-widget ${label}`, fx);
  await page.getByTestId('output-readings-tabs').getByRole('tab', { name: '数据表' }).click();
  await expect(page.getByTestId('output-readings-table')).toBeVisible();
  await scanPage(page, `drawer-output-widget-table ${label}`, fx);
}

async function scanOutputDrawerCombo(
  browser: Browser,
  combo: { viewport: Viewport; theme: Theme },
): Promise<void> {
  const label = `${combo.viewport.key} ${combo.theme}`;
  await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
    await installOutputRoutes(page);
    await openOutputDeepLink(page, 101);
    await scanOutputReport(page, label, fixtures);
    await openOutputDeepLink(page, 102);
    await scanOutputPostmortem(page, label, fixtures);
    await openOutputDeepLink(page, 103);
    await scanOutputWidget(page, label, fixtures);
  });
}

test('抽屉：产出详情（报表 / 复盘正文 / 取证草稿 / 看板 / 数据表）', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const combo of DIALOG_COMBOS) {
    await scanOutputDrawerCombo(browser, combo);
  }
});

test('弹窗：产出启停经提案', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
      await installOutputRoutes(page);
      await page.reload();
      await expect(page.getByTestId('page-ai')).toBeVisible();
      if (combo.viewport.width < 1200) {
        await page.getByTestId('open-rail').click();
        await expect(page.locator('[data-testid="output-section"]:visible')).toBeVisible();
      }
      await page.locator('[data-testid="output-switch"]:visible').first().click();
      await expect(page.getByTestId('output-toggle-dialog')).toBeVisible();
      await scanPage(page, `dialog-output-toggle ${combo.viewport.key} ${combo.theme}`, fixtures);
    });
  }
});

test('面板：自动运行', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(
      browser,
      combo.viewport,
      combo.theme,
      '#/settings?section=ai-workbench&panel=automation',
      async (page) => {
        await expect(page.getByTestId('automation-panel')).toBeVisible();
        await expect(page.getByTestId('automation-enabled')).toBeVisible();
        await scanPage(page, `panel-automation ${combo.viewport.key} ${combo.theme}`, fixtures);
      },
    );
  }
});

test('面板：角色管理', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(
      browser,
      combo.viewport,
      combo.theme,
      '#/settings?section=ai-workbench&panel=roles',
      async (page) => {
        await expect(page.getByTestId('roles-panel')).toBeVisible();
        await expect(page.locator('[data-testid="role-row"]').first()).toBeVisible({
          timeout: 10_000,
        });
        await scanPage(page, `panel-roles ${combo.viewport.key} ${combo.theme}`, fixtures);
      },
    );
  }
});

test('面板：外部 MCP 工具', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/settings', async (page) => {
      await installExternalToolsRoutes(page);
      await gotoHash(page, '#/settings?section=ai-workbench&panel=external-mcp');
      await page.reload();
      await expect(page.getByTestId('external-mcp-panel')).toBeVisible();
      await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
      expect(
        await page.locator('[data-testid="external-tool-row"]').count(),
      ).toBeGreaterThanOrEqual(4);
      await scanPage(page, `panel-external-mcp ${combo.viewport.key} ${combo.theme}`, fixtures);
      await uninstallExternalToolsRoutes(page);
    });
  }
});

test('弹窗：角色编辑（新建）', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(
      browser,
      combo.viewport,
      combo.theme,
      '#/settings?section=ai-workbench&panel=roles',
      async (page) => {
        await expect(page.getByTestId('roles-panel')).toBeVisible();
        await page.getByTestId('role-create').click();
        const dialog = page.getByTestId('role-dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByTestId('role-form-name')).toBeVisible();
        await scanPage(page, `dialog-role-create ${combo.viewport.key} ${combo.theme}`, fixtures);
      },
    );
  }
});

test('抽屉：历史搜索', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
      await installHistoryRoutes(page);
      await page.getByTestId('open-history').click();
      const box = page.getByRole('searchbox', { name: '搜索对话' });
      await expect(box).toBeVisible();
      await box.fill('403');
      await expect(page.locator('[data-testid="history-item"]')).toHaveCount(3);
      await scanPage(page, `drawer-history-search ${combo.viewport.key} ${combo.theme}`, fixtures);
      await uninstallHistoryRoutes(page);
    });
  }
});

test('时间线：回答反馈（点踩展开）', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
      await installConversationRoutes(page, feedbackConversationOptions());
      await installFeedbackRoutes(page);
      await openAiDeepLink(page, `#/ai?conversation=${FEEDBACK_CONVERSATION_ID}`);
      await expect(page.getByTestId('message-feedback-down')).toBeVisible();
      await page.getByTestId('message-feedback-down').click();
      await expect(page.getByTestId('message-feedback-detail')).toBeVisible();
      await scanPage(
        page,
        `timeline-answer-feedback ${combo.viewport.key} ${combo.theme}`,
        fixtures,
      );
      await uninstallFeedbackRoutes(page);
      await uninstallConversationRoutes(page);
    });
  }
});

test('时间线：外部 MCP 工具调用来源', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
      await installConversationRoutes(page, externalTimelineConversationOptions());
      await installToolCallsRoutes(page, { runId: EXTERNAL_TIMELINE_RUN_ID });
      await openAiDeepLink(page, `#/ai?conversation=${EXTERNAL_TIMELINE_CONVERSATION_ID}`);
      await expect(page.getByTestId('run-tools-toggle')).toBeVisible();
      await page.getByTestId('run-tools-toggle').click();
      await expect(page.getByTestId('tool-call-list')).toBeVisible();
      await expect(page.getByTestId('tool-call-external-badge')).toHaveCount(5);
      await scanPage(
        page,
        `timeline-external-tool-calls ${combo.viewport.key} ${combo.theme}`,
        fixtures,
      );
      await uninstallToolCallsRoutes(page);
      await uninstallConversationRoutes(page);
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

async function openAiDeepLink(page: Page, hash: string): Promise<void> {
  await page.goto(new URL(hash, `${baseURLRef}/`).toString());
  await page.reload();
}

test('抽屉：触发器详情', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
      await installTriggerRoutes(page, {
        list: triggerFixtureList,
        details: { 5: triggerFixtureDetail(5) },
        runs: [],
      });
      await openAiDeepLink(page, '#/ai?trigger=5');
      await expect(page.getByTestId('trigger-edit-in-chat')).toBeVisible();
      await expect(page.getByTestId('trigger-prompt-text')).toContainText('汇总上周流量');
      await scanPage(page, `drawer-trigger-detail ${combo.viewport.key} ${combo.theme}`, fixtures);
      await uninstallTriggerRoutes(page);
    });
  }
});

test('弹窗：触发器启停经提案', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
      await installTriggerRoutes(page, {
        list: triggerFixtureList,
        details: { 5: triggerFixtureDetail(5) },
      });
      await openAiDeepLink(page, '#/ai');
      await expect(page.getByTestId('page-ai')).toBeVisible();
      if (combo.viewport.width < 1200) {
        await page.getByTestId('open-rail').click();
      }
      await expect(page.locator('[data-testid="trigger-item"]:visible')).toHaveCount(1);
      await page.locator('[data-testid="trigger-switch"]:visible').first().click();
      await expect(page.getByTestId('trigger-toggle-dialog')).toBeVisible();
      await scanPage(page, `dialog-trigger-toggle ${combo.viewport.key} ${combo.theme}`, fixtures);
      await uninstallTriggerRoutes(page);
    });
  }
});

test('抽屉：运行视图', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
      await installRunViewRoutes(page, { run: runFixture42, proposals: [proposalFixture900] });
      await openAiDeepLink(page, '#/ai?run=42');
      await expect(page.getByTestId('run-context-bar')).toBeVisible();
      await expect(page.getByTestId('run-context-bar')).toContainText('触发器 #5 · 定时');
      await expect(page.getByTestId('run-result')).toContainText('上周流量平稳');
      await expect(page.getByTestId('proposal-primary')).toBeVisible();
      await scanPage(page, `drawer-run-view ${combo.viewport.key} ${combo.theme}`, fixtures);
      await uninstallRunViewRoutes(page);
      await installRunViewRoutes(page, {
        run: rollbackRunFixture43,
        proposals: [rollbackResourceFixture901],
      });
      await openAiDeepLink(page, '#/ai?run=43');
      await expect(page.getByTestId('proposal-rollback-badge')).toBeVisible();
      await page.getByTestId('proposal-toggle-content').click();
      await expect(page.getByTestId('proposal-rollback-counts')).toBeVisible();
      await scanPage(
        page,
        `drawer-run-view-rollback ${combo.viewport.key} ${combo.theme}`,
        fixtures,
      );
      await page.getByTestId('proposal-primary').click();
      await expect(page.getByTestId('proposal-confirm-dialog')).toBeVisible();
      await scanPage(
        page,
        `dialog-proposal-rollback-confirm ${combo.viewport.key} ${combo.theme}`,
        fixtures,
      );
      await uninstallRunViewRoutes(page);
    });
  }
});

const ROLLBACK_CONVERSATION = {
  id: 1,
  title: '回滚示例',
  status: 'active',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_050_000,
  lastMessageAt: 1_700_000_050_000,
};

async function scanRollbackTimeline(
  page: Page,
  combo: { viewport: Viewport; theme: Theme },
  proposalFixture: Record<string, unknown>,
  label: string,
  fixturesRef: Fixtures | null,
): Promise<void> {
  await installConversationRoutes(page, {
    conversation: ROLLBACK_CONVERSATION,
    messages: [
      {
        id: 1,
        runId: 7,
        role: 'user',
        content: '把示例规则回滚到版本 2',
        meta: null,
        interrupted: false,
        createdAt: 1_700_000_000_000,
      },
    ],
    runs: [rollbackRunFixture7],
    proposals: [proposalFixture],
  });
  await openAiDeepLink(page, '#/ai?conversation=1');
  await expect(page.getByTestId('proposal-card')).toHaveCount(1);
  if (label.includes('completed')) {
    await expect(page.getByTestId('proposal-exec-notes')).toContainText('回滚到版本 2');
  } else {
    await expect(page.getByText('对象在此期间有变更，需要重新生成提案')).toBeVisible();
    await expect(page.getByRole('button', { name: '重新生成' })).toBeVisible();
  }
  await scanPage(page, `${label} ${combo.viewport.key} ${combo.theme}`, fixturesRef);
  await uninstallConversationRoutes(page);
}

test('时间线：回滚提案（完成 / 冲突）', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
      await scanRollbackTimeline(
        page,
        combo,
        rollbackCompletedFixture903,
        'timeline-rollback-completed',
        fixtures,
      );
      await scanRollbackTimeline(
        page,
        combo,
        rollbackConflictFixture904,
        'timeline-rollback-conflict',
        fixtures,
      );
    });
  }
});

test('监控看板 #/monitor-widgets（1440 / 390 × 浅 / 深）', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/monitor', async (page) => {
      await installOutputRoutes(page, {
        list: monitorWidgetListFixture,
        details: { 103: outputFixture103, 105: outputFixture105 },
        readings: { 103: readingsFixture103, 105: readingsFixture105 },
      });
      await page.reload();
      await expect(page.getByTestId('monitor-widget')).toHaveCount(2);
      await expect(page.locator('[role="img"]').first()).toBeVisible({ timeout: 10_000 });
      await scanPage(page, `#/monitor-widgets ${combo.viewport.key} ${combo.theme}`, fixtures);
      await uninstallOutputRoutes(page);
    });
  }
});

test('时间线：计划卡与整体确认弹窗', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
      await installConversationRoutes(page, planStoppedOptions());
      await installPlanRoutes(page, { plan: planStoppedView });
      await openAiDeepLink(page, `#/ai?conversation=${PLAN_CONVERSATION_ID}`);
      await expect(page.getByTestId('plan-card')).toBeVisible();
      await scanPage(page, `timeline-plan-card ${combo.viewport.key} ${combo.theme}`, fixtures);
      await uninstallPlanRoutes(page);
      await uninstallConversationRoutes(page);

      await installConversationRoutes(page, planPendingOptions());
      await installPlanRoutes(page, { plan: planPendingView });
      await openAiDeepLink(page, `#/ai?conversation=${PLAN_CONVERSATION_ID}`);
      await expect(page.getByTestId('plan-approve-all')).toBeVisible();
      await page.getByTestId('plan-approve-all').click();
      await expect(page.getByTestId('plan-approve-dialog')).toBeVisible();
      await scanPage(page, `dialog-plan-approve ${combo.viewport.key} ${combo.theme}`, fixtures);
      await uninstallPlanRoutes(page);
      await uninstallConversationRoutes(page);
    });
  }
});

async function scanTvboxTimeline(
  page: Page,
  combo: { viewport: Viewport; theme: Theme },
  proposal: Record<string, unknown>,
  label: 'tvbox-merge' | 'tvbox-remove',
): Promise<void> {
  await installConversationRoutes(page, tvboxConversationOptions(proposal));
  await openAiDeepLink(page, `#/ai?conversation=${TVBOX_CONVERSATION_ID}`);
  const card = page.getByTestId('proposal-card');
  await expect(card).toHaveCount(1);
  await page.getByTestId('proposal-toggle-content').click();
  await expect(page.getByTestId('proposal-tvbox-counts')).toBeVisible();
  await scanPage(page, `timeline-${label} ${combo.viewport.key} ${combo.theme}`, fixtures);
  await page.getByTestId('proposal-primary').click();
  await expect(page.getByTestId('proposal-confirm-dialog')).toBeVisible();
  await scanPage(page, `dialog-${label}-confirm ${combo.viewport.key} ${combo.theme}`, fixtures);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('proposal-confirm-dialog')).toBeHidden();
  await uninstallConversationRoutes(page);
}

test('时间线：TVBox 合并 / 删除提案与确认弹窗', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
      await scanTvboxTimeline(page, combo, tvboxMergeProposalFixture, 'tvbox-merge');
      await scanTvboxTimeline(page, combo, tvboxRemoveProposalFixture, 'tvbox-remove');
    });
  }
});

test('抽屉：采用草稿超限禁用态', async ({ browser }) => {
  test.setTimeout(150_000);
  for (const combo of DIALOG_COMBOS) {
    await withPage(browser, combo.viewport, combo.theme, '#/ai', async (page) => {
      await installOutputRoutes(page);
      await openOutputDeepLink(page, 104);
      await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
      await page.getByTestId('output-content-tabs').getByRole('tab', { name: '取证草稿' }).click();
      await expect(page.getByTestId('output-adopt-draft')).toBeDisabled();
      await scanPage(
        page,
        `drawer-output-draft-adopt-disabled ${combo.viewport.key} ${combo.theme}`,
        fixtures,
      );
    });
  }
});
