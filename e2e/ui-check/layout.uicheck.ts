import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { gotoHash, loginApi, themeInitScript } from '../helpers/e2e-helpers';
import {
  HEADING_TARGETS,
  OVERFLOW_CONTAINERS,
  OVERLAP_TARGETS,
  TOUCH_TARGETS,
  helperSource,
  scanOverflow,
  scanOverlap,
  scanTouch,
  scanVertical,
  type Exemption,
  type RawHit,
} from './scans';

/*
 * ui:check 布局自检：6 页 × 390/900/1440 × light/dark = 36 组合；
 * 每个组合先测默认状态，再依次进入 STATES 里登记的交互状态（如日志页数据表展开）逐一复测。
 * 用例只在“工具自身失败”（登录失败、页面没渲染、主题没生效）时失败；
 * 布局违规不让用例失败，而是逐组合写 JSON 到 UICHECK_REPORT_DIR，由 scripts/ui-check.mjs 汇总并决定 exit code。
 */

/** 设置 · 插件：列表与安装弹窗（空库默认态；只读/只看，不提交）。 */
const SETTINGS_PLUGINS: ExtraState = {
  name: '插件列表',
  async enter(page) {
    await gotoHash(page, '#/settings?section=plugins');
    await expect(page.getByTestId('section-plugins')).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave() {},
};

const PLUGIN_INSTALL_DIALOG: ExtraState = {
  name: '安装插件弹窗',
  async enter(page) {
    await gotoHash(page, '#/settings?section=plugins');
    await expect(page.getByTestId('section-plugins')).toBeVisible();
    await page.getByTestId('action-install-plugin').click();
    const dialog = page.getByTestId('dialog-plugin-install');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('field-plugin-package')).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('dialog-plugin-install')).toBeHidden();
  },
};

/**
 * 显式豁免清单：只登记“设计意图如此”的元素，真实缺陷不得豁免。
 * 每条 { selector（CSS，element.matches 判定）, type, reason }，会出现在输出摘要里。
 */
export const EXEMPTIONS: Exemption[] = [];

interface ExtraState {
  /** 输出里的状态名，如 logs 的 "数据表展开"。 */
  name: string;
  enter(page: Page): Promise<void>;
  leave(page: Page): Promise<void>;
}

/** 日志页：展开所有趋势图「数据表」（S2-d：展开后表格曾把页面撑出横向溢出）。 */
const LOGS_DATATABLE: ExtraState = {
  name: '数据表展开',
  async enter(page) {
    const toggles = page.locator('[data-testid="chart-data-table"]');
    await expect(toggles.first(), '日志页应渲染「数据表」按钮').toBeVisible();
    for (const toggle of await toggles.all()) {
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    }
    await expect(page.locator('main table').first()).toBeVisible();
  },
  async leave(page) {
    for (const toggle of await page.locator('[data-testid="chart-data-table"]').all()) {
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    }
  },
};

/** 聚合：打开第一张卡的「访问密钥」弹窗（4.6.0 新面板；只看不操作）。 */
const AGGREGATE_KEYS_DIALOG: ExtraState = {
  name: '访问密钥弹窗',
  async enter(page) {
    const trigger = page.locator('[data-testid^="action-keys-"]').first();
    await expect(trigger, '聚合卡应有访问密钥入口').toBeVisible();
    await trigger.click();
    const dialog = page.locator('[data-testid="dialog-aggregate-keys"]');
    await expect(dialog, '访问密钥弹窗应打开').toBeVisible();
    await expect(dialog.locator('[data-testid="aggregate-keys-panel"]')).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="dialog-aggregate-keys"]')).toBeHidden();
  },
};

/** 聚合 · 版本历史：打开第一张卡的版本历史弹窗（D 批 3/3；只看不操作）。 */
const AGGREGATE_VERSIONS_DIALOG: ExtraState = {
  name: '版本历史弹窗',
  async enter(page) {
    const trigger = page.locator('[data-testid^="action-versions-"]').first();
    await expect(trigger, '聚合卡应有版本历史入口').toBeVisible();
    await trigger.click();
    const dialog = page.locator('[data-testid="dialog-version-history"]');
    await expect(dialog, '版本历史弹窗应打开').toBeVisible();
    await expect(dialog.getByRole('heading', { level: 2 })).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="dialog-version-history"]')).toBeHidden();
  },
};

/** 设置 · 通知：打开渠道编辑弹窗（夹具渠道为 webhook，「允许内网」可用；只看不存）。 */
const SETTINGS_CHANNEL_DIALOG: ExtraState = {
  name: '渠道编辑弹窗',
  async enter(page) {
    await gotoHash(page, '#/settings?section=notify');
    await page.locator('[data-testid^="action-edit-channel-"]').first().click();
    const dialog = page.locator('[data-testid="dialog-channel"]');
    await expect(dialog, '渠道编辑弹窗应打开').toBeVisible();
    await expect(dialog.locator('[data-testid="field-channel-allow-private"]')).toHaveCount(0);
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="dialog-channel"]')).toBeHidden();
  },
};

const PAGES = [
  { name: 'rules', hash: '#/rules', ready: '[data-testid^="card-"]', states: [] },
  {
    name: 'aggregates',
    hash: '#/aggregates',
    ready: '[data-testid^="card-"]',
    states: [AGGREGATE_KEYS_DIALOG, AGGREGATE_VERSIONS_DIALOG],
  },
  { name: 'mcp', hash: '#/mcp', ready: '[data-testid^="mcp-server-card-"]', states: [] },
  { name: 'ai', hash: '#/ai', ready: '', states: [] },
  { name: 'logs', hash: '#/logs', ready: '', states: [LOGS_DATATABLE] },
  {
    name: 'settings',
    hash: '#/settings',
    ready: '[data-testid="page-settings"]',
    states: [SETTINGS_CHANNEL_DIALOG, SETTINGS_PLUGINS, PLUGIN_INSTALL_DIALOG],
  },
] as const satisfies ReadonlyArray<{
  name: string;
  hash: string;
  ready: string;
  states: readonly ExtraState[];
}>;

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 900, height: 900 },
  { width: 1440, height: 900 },
] as const;

const THEMES = ['light', 'dark'] as const;

type PageSpec = (typeof PAGES)[number];
type Viewport = (typeof VIEWPORTS)[number];
type Theme = (typeof THEMES)[number];
type ComboScan = Awaited<ReturnType<typeof scanStates>>;

/** 跨行带重叠的“相邻”水平间距上限（px）：= --tap-min，一个命中区宽度内都算邻居。 */
const ROW_NEIGHBOR = 40;

/** 检测项；touch 与 overlap 只在 390 宽执行。 */
const CHECKS = ['overflow', 'touch', 'overlap', 'vertical'];
const CHECKS_390 = ['touch', 'overlap'];

function reportDir(): string {
  const dir = process.env.UICHECK_REPORT_DIR;
  if (!dir) throw new Error('缺少 UICHECK_REPORT_DIR：请通过 e2e/ui-check.config.ts 运行');
  return dir;
}

async function openCombo(page: Page, spec: PageSpec, viewport: Viewport, theme: Theme) {
  await page.setViewportSize(viewport);
  await page.goto('about:blank');
  await gotoHash(page, spec.hash);
  await expect(page.locator('main').first(), `${spec.hash} 应渲染主区域`).toBeVisible();
  await expect(page, `${spec.hash} 不应跳到登录页`).not.toHaveURL(/#\/login/);
  if (spec.ready) {
    await expect(page.locator(spec.ready).first(), `${spec.hash} 应渲染内容`).toBeVisible();
  }
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(250);
  const applied = await page.evaluate(() => document.documentElement.dataset.theme);
  expect(applied, `主题 ${theme} 应生效`).toBe(theme);
}

async function scanCombo(page: Page, viewport: Viewport, state?: string): Promise<RawHit[]> {
  await page.evaluate(helperSource());
  const exemptions = EXEMPTIONS;
  const hits = await page.evaluate(scanOverflow, { exemptions, containers: OVERFLOW_CONTAINERS });
  if (viewport.width === 390) {
    hits.push(...(await page.evaluate(scanTouch, { exemptions, targets: TOUCH_TARGETS })));
    const overlapArgs = { exemptions, targets: OVERLAP_TARGETS, rowNeighbor: ROW_NEIGHBOR };
    hits.push(...(await page.evaluate(scanOverlap, overlapArgs)));
  }
  hits.push(...(await page.evaluate(scanVertical, { exemptions, targets: HEADING_TARGETS })));
  return state ? hits.map((hit) => ({ ...hit, state })) : hits;
}

/** 默认状态 + 页面登记的交互状态逐一扫描；每个状态扫完即还原，不影响下一视口。 */
async function scanStates(page: Page, spec: PageSpec, viewport: Viewport) {
  const hits = await scanCombo(page, viewport);
  const states = ['默认'];
  for (const extra of spec.states as readonly ExtraState[]) {
    await extra.enter(page);
    hits.push(...(await scanCombo(page, viewport, extra.name)));
    await extra.leave(page);
    states.push(extra.name);
  }
  return { hits, states };
}

function writeCombo(spec: PageSpec, viewport: Viewport, theme: Theme, scan: ComboScan): void {
  const file = path.join(reportDir(), `combo-${spec.name}-${viewport.width}-${theme}.json`);
  const record = {
    page: spec.hash,
    width: viewport.width,
    height: viewport.height,
    theme,
    states: scan.states,
    checks: viewport.width === 390 ? CHECKS : CHECKS.filter((check) => !CHECKS_390.includes(check)),
    hits: scan.hits,
  };
  fs.writeFileSync(file, JSON.stringify(record));
}

async function runTheme(browser: Browser, spec: PageSpec, theme: Theme): Promise<void> {
  const context = await browser.newContext({
    baseURL: process.env.E2E_BASE_URL,
    viewport: VIEWPORTS[0],
    reducedMotion: 'reduce',
    locale: 'zh-CN',
  });
  try {
    await context.addInitScript(themeInitScript(theme));
    await loginApi(context.request);
    const page = await context.newPage();
    for (const viewport of VIEWPORTS) {
      await openCombo(page, spec, viewport, theme);
      writeCombo(spec, viewport, theme, await scanStates(page, spec, viewport));
    }
  } finally {
    await context.close();
  }
}

test.describe.configure({ mode: 'parallel' });

for (const spec of PAGES) {
  test(`ui:check ${spec.hash}`, async ({ browser }) => {
    for (const theme of THEMES) {
      await runTheme(browser, spec, theme);
    }
  });
}
