import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { gotoHash, loginApi, themeInitScript } from '../r1-helpers';
import {
  HEADING_TARGETS,
  OVERFLOW_CONTAINERS,
  TOUCH_TARGETS,
  helperSource,
  scanOverflow,
  scanTouch,
  scanVertical,
  type Exemption,
  type RawHit,
} from './scans';

/*
 * ui:check 布局自检：6 页 × 390/900/1440 × light/dark = 36 组合。
 * 用例只在“工具自身失败”（登录失败、页面没渲染、主题没生效）时失败；
 * 布局违规不让用例失败，而是逐组合写 JSON 到 UICHECK_REPORT_DIR，由 scripts/ui-check.mjs 汇总并决定 exit code。
 */

/**
 * 显式豁免清单：只登记“设计意图如此”的元素，真实缺陷不得豁免。
 * 每条 { selector（CSS，element.matches 判定）, type, reason }，会出现在输出摘要里。
 */
export const EXEMPTIONS: Exemption[] = [];

const PAGES = [
  { name: 'rules', hash: '#/rules', ready: '[data-testid^="card-"]' },
  { name: 'aggregates', hash: '#/aggregates', ready: '[data-testid^="card-"]' },
  { name: 'mcp', hash: '#/mcp', ready: '[data-testid^="mcp-server-card-"]' },
  { name: 'ai', hash: '#/ai', ready: '' },
  { name: 'logs', hash: '#/logs', ready: '' },
  { name: 'settings', hash: '#/settings', ready: '[data-testid="page-settings"]' },
] as const;

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 900, height: 900 },
  { width: 1440, height: 900 },
] as const;

const THEMES = ['light', 'dark'] as const;

type PageSpec = (typeof PAGES)[number];
type Viewport = (typeof VIEWPORTS)[number];
type Theme = (typeof THEMES)[number];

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

async function scanCombo(page: Page, viewport: Viewport): Promise<RawHit[]> {
  await page.evaluate(helperSource());
  const exemptions = EXEMPTIONS;
  const hits = await page.evaluate(scanOverflow, { exemptions, containers: OVERFLOW_CONTAINERS });
  if (viewport.width === 390) {
    hits.push(...(await page.evaluate(scanTouch, { exemptions, targets: TOUCH_TARGETS })));
  }
  hits.push(...(await page.evaluate(scanVertical, { exemptions, targets: HEADING_TARGETS })));
  return hits;
}

function writeCombo(spec: PageSpec, viewport: Viewport, theme: Theme, hits: RawHit[]): void {
  const file = path.join(reportDir(), `combo-${spec.name}-${viewport.width}-${theme}.json`);
  const record = { page: spec.hash, width: viewport.width, height: viewport.height, theme, hits };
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
      writeCombo(spec, viewport, theme, await scanCombo(page, viewport));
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
