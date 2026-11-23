import crypto from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  BASE_PATH,
  createResource,
  gotoHash,
  loginApi,
  themeInitScript,
  uniqueSuffix,
} from '../helpers/e2e-helpers';

/*
 * UI 整改回归（20261113030403）：
 * - 空态粒子宿主页面化、面板 640 居中实底、四周可见带（AC-06/07/08/13）；
 * - 聚光只命中卡片、不写 html、每帧 ≤1 次布局读取、leave/scroll 清理（AC-09/10/14）；
 * - 深色 CSS 兜底、主题切换与路由卸载复位（AC-13/15）；
 * - `--tap-min` 消费、页面 gutter 与左操作组（AC-20/21）。
 * 空列表全部用只读路由桩模拟，不写业务数据；其余使用临时 DATA_DIR 内置夹具。
 */

const RESOURCES_ROUTE = /\/deck\/api\/resources(\?.*)?$/;
const AGGREGATES_ROUTE = /\/deck\/api\/aggregates(\?.*)?$/;
const MCP_AGGREGATIONS_ROUTE = /\/deck\/api\/mcp\/aggregations(\?.*)?$/;

async function stubEmptyLists(page: Page): Promise<void> {
  await page.route(RESOURCES_ROUTE, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [] }),
    });
  });
  await page.route(AGGREGATES_ROUTE, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [], formats: [] }),
    });
  });
  await page.route(MCP_AGGREGATIONS_ROUTE, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [] }),
    });
  });
}

async function createRuleResource(request: Page['request'], prefix: string) {
  return createResource(request, {
    name: `${prefix}规则`,
    slug: `${prefix.toLowerCase()}-${crypto.randomBytes(3).toString('hex')}`,
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,r7-example.com,PROXY\n',
    accessToken: crypto.randomBytes(16).toString('hex'),
    enabled: true,
  });
}

async function cleanup(request: Page['request'], resources: { id: number }[]): Promise<void> {
  for (const resource of resources) {
    const response = await request.delete(`${BASE_PATH}/api/resources/${resource.id}`);
    expect([200, 204, 404], '清理 R7-T- 测试资源').toContain(response.status());
  }
}

interface EmptyStateMetrics {
  hostWidth: number;
  hostHeight: number;
  panelWidth: number;
  panelHeight: number;
  centeredDelta: number;
  bands: { left: number; right: number; top: number; bottom: number };
  visibleRatio: number;
  panelBgAlpha: number;
  canvasCount: number;
  canvasPointerEvents: string;
  particlesDisplay: string;
  particlesAriaHidden: string | null;
  hitOutsidePanel: boolean[];
  overflowX: number;
}

function readEmptyStateMetrics(hostTestId: string): EmptyStateMetrics {
  const host = document.querySelector<HTMLElement>(`[data-testid="${hostTestId}"]`);
  if (!host) throw new Error(`未找到空态宿主 ${hostTestId}`);
  const panel = host.querySelector<HTMLElement>('[data-testid="empty-state-panel"]');
  if (!panel) throw new Error('未找到空态面板');
  const particles = host.querySelector<HTMLElement>('.sd-particles');
  const hostRect = host.getBoundingClientRect();
  const panelRect = panel.getBoundingClientRect();
  const bg = getComputedStyle(panel).backgroundColor;
  const rgba = bg.match(/rgba?\(([^)]+)\)/);
  const parts = rgba ? rgba[1].split(',').map((value) => Number.parseFloat(value.trim())) : [];
  const alpha = parts.length >= 4 ? parts[3] : 1;
  const bands = {
    left: panelRect.left - hostRect.left,
    right: hostRect.right - panelRect.right,
    top: panelRect.top - hostRect.top,
    bottom: hostRect.bottom - panelRect.bottom,
  };
  const hostArea = hostRect.width * hostRect.height;
  const panelArea = panelRect.width * panelRect.height;
  const centerY = hostRect.top + hostRect.height / 2;
  const centerX = hostRect.left + hostRect.width / 2;
  const points: [number, number][] = [
    [hostRect.left + bands.left / 2, centerY],
    [hostRect.right - bands.right / 2, centerY],
    [centerX, hostRect.top + bands.top / 2],
    [centerX, hostRect.bottom - bands.bottom / 2],
  ];
  const hitOutsidePanel = points.map(([x, y]) => {
    const element = document.elementFromPoint(x, y);
    return Boolean(element && panel.contains(element));
  });
  return {
    hostWidth: hostRect.width,
    hostHeight: hostRect.height,
    panelWidth: panelRect.width,
    panelHeight: panelRect.height,
    centeredDelta: Math.abs(bands.left - bands.right),
    bands,
    visibleRatio: hostArea > 0 ? 1 - panelArea / hostArea : 0,
    panelBgAlpha: alpha,
    canvasCount: host.querySelectorAll('canvas').length,
    canvasPointerEvents: particles ? getComputedStyle(particles).pointerEvents : '',
    particlesDisplay: particles ? getComputedStyle(particles).display : '',
    particlesAriaHidden: particles?.getAttribute('aria-hidden') ?? null,
    hitOutsidePanel,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
}

async function openEmpty(page: Page, hash: string, hostTestId: string): Promise<void> {
  await gotoHash(page, hash);
  await expect(page.getByTestId(hostTestId)).toBeVisible();
  await expect(page.getByTestId('empty-state-panel')).toBeVisible();
}

async function expectEmptyPage(
  page: Page,
  width: number,
  hash: string,
  hostTestId: string,
  label: string,
  minSideBand: number,
): Promise<void> {
  await openEmpty(page, hash, hostTestId);
  await page.waitForTimeout(80);
  const metrics = await page.evaluate(readEmptyStateMetrics, hostTestId);
  expect(metrics.canvasCount, `${label} ${width} 粒子 canvas`).toBe(1);
  expect(metrics.panelWidth, `${label} ${width} 面板 ≤640`).toBeLessThanOrEqual(640.5);
  expect(metrics.centeredDelta, `${label} ${width} 面板居中`).toBeLessThanOrEqual(1);
  expect(metrics.bands.left, `${label} ${width} 左可见带`).toBeGreaterThanOrEqual(minSideBand);
  expect(metrics.bands.right, `${label} ${width} 右可见带`).toBeGreaterThanOrEqual(minSideBand);
  expect(metrics.bands.top, `${label} ${width} 上可见带`).toBeGreaterThanOrEqual(16);
  expect(metrics.bands.bottom, `${label} ${width} 下可见带`).toBeGreaterThanOrEqual(16);
  expect(metrics.visibleRatio, `${label} ${width} 可见面积`).toBeGreaterThanOrEqual(0.15);
  expect(metrics.panelBgAlpha, `${label} ${width} 面板实底`).toBe(1);
  expect(metrics.canvasPointerEvents, `${label} ${width} 粒子不拦事件`).toBe('none');
  expect(metrics.particlesAriaHidden, `${label} ${width} 粒子装饰层`).toBe('true');
  expect(metrics.hitOutsidePanel, `${label} ${width} 面板外四点不命中面板`).toEqual([
    false,
    false,
    false,
    false,
  ]);
  expect(metrics.overflowX, `${label} ${width} 无横向溢出`).toBeLessThanOrEqual(1);
}

test('900/1200/1440 浅色：资源/聚合/MCP 面板 640 居中、粒子可见带达标', async ({ page }) => {
  test.slow();
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('light'));
  await stubEmptyLists(page);

  const pages = [
    ['#/', 'state-empty', '资源'],
    ['#/aggregates', 'state-empty', '聚合'],
    ['#/aggregates?kind=mcp', 'state-mcp-empty', 'MCP'],
  ] as const;
  const minSideBand: Record<number, number> = { 900: 64, 1200: 120, 1440: 200 };

  for (const width of [900, 1200, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [hash, hostTestId, label] of pages) {
      await expectEmptyPage(page, width, hash, hostTestId, label, minSideBand[width]);
    }
  }
});

test('390/720 浅色与 1440 深色：空态无 canvas，MCP 搜索空态不挂粒子', async ({ page }) => {
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('light'));
  await stubEmptyLists(page);

  for (const width of [390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await openEmpty(page, '#/', 'state-empty');
    const metrics = await page.evaluate(readEmptyStateMetrics, 'state-empty');
    expect(metrics.canvasCount, `${width} 浅色无 canvas`).toBe(0);
    expect(metrics.panelWidth, `${width} 面板 ≤640`).toBeLessThanOrEqual(640.5);
    expect(metrics.centeredDelta, `${width} 面板居中`).toBeLessThanOrEqual(1);
    expect(metrics.overflowX, `${width} 无横向溢出`).toBeLessThanOrEqual(1);
  }

  // MCP 带搜索词：面板仍在，但不挂粒子（避免把搜索无命中误判成全空态）。
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEmpty(page, '#/aggregates?kind=mcp&q=no-match-r7', 'state-mcp-empty');
  const searched = await page.evaluate(readEmptyStateMetrics, 'state-mcp-empty');
  expect(searched.panelWidth).toBeLessThanOrEqual(640.5);
  expect(searched.canvasCount).toBe(0);
  expect(searched.particlesDisplay).toBe('');
});

test('1440 深色：空态面板仍 640 居中，粒子 CSS 兜底隐藏', async ({ page }) => {
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('dark'));
  await stubEmptyLists(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEmpty(page, '#/', 'state-empty');
  const metrics = await page.evaluate(readEmptyStateMetrics, 'state-empty');
  expect(metrics.canvasCount).toBe(0);
  expect(metrics.panelWidth).toBeLessThanOrEqual(640.5);
  expect(metrics.centeredDelta).toBeLessThanOrEqual(1);
  expect(metrics.particlesDisplay).toBe('none');
  await expect(page.locator('html')).toHaveAttribute('data-sd-motion', 'static');
  await expect(page.locator('html')).toHaveAttribute('data-sd-spotlight', 'off');
});

async function expectSpotlightIgnoresNonCard(page: Page): Promise<void> {
  const sceneHeader = page.locator('[data-scene-header]').first();
  await sceneHeader.evaluate((element) => {
    element.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        clientX: 40,
        clientY: 40,
        pointerType: 'mouse',
      }),
    );
  });
  await page.waitForTimeout(80);
  expect(
    await page.evaluate(() => ({
      x: document.documentElement.style.getPropertyValue('--sd-spot-x'),
      y: document.documentElement.style.getPropertyValue('--sd-spot-y'),
      on: document.documentElement.style.getPropertyValue('--sd-spot-on'),
      headerX: document
        .querySelector<HTMLElement>('[data-scene-header]')
        ?.style.getPropertyValue('--sd-spot-x'),
    })),
  ).toEqual({ x: '', y: '', on: '', headerX: '' });
}

async function expectSpotlightHover(card: Locator): Promise<void> {
  const spotlight = await card.evaluate(async (element) => {
    const target = element.querySelector<HTMLElement>('span') ?? element;
    const rect = target.getBoundingClientRect();
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;
    const counter = window as unknown as { __sdSpotRectCalls: number };
    counter.__sdSpotRectCalls = 0;
    for (let index = 0; index < 10; index += 1) {
      target.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          clientX: clientX + (index % 3),
          clientY: clientY + (index % 2),
          pointerType: 'mouse',
        }),
      );
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const style = element.style;
    return {
      rectCalls: counter.__sdSpotRectCalls,
      x: Number.parseFloat(style.getPropertyValue('--sd-spot-x')),
      y: Number.parseFloat(style.getPropertyValue('--sd-spot-y')),
      on: style.getPropertyValue('--sd-spot-on'),
      width: element.clientWidth,
      height: element.clientHeight,
    };
  });
  expect(spotlight.rectCalls, '同帧 10 次 pointermove 只读 1 次卡片 rect').toBeLessThanOrEqual(1);
  expect(spotlight.on).toBe('1');
  expect(spotlight.x).toBeGreaterThanOrEqual(0);
  expect(spotlight.x).toBeLessThanOrEqual(spotlight.width);
  expect(spotlight.y).toBeGreaterThanOrEqual(0);
  expect(spotlight.y).toBeLessThanOrEqual(spotlight.height);
}

async function expectSpotlightCleared(card: Locator): Promise<void> {
  await card.evaluate((element) => {
    element.dispatchEvent(
      new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }),
    );
  });
  const left = await card.evaluate((element) => ({
    on: element.style.getPropertyValue('--sd-spot-on'),
    x: element.style.getPropertyValue('--sd-spot-x'),
    y: element.style.getPropertyValue('--sd-spot-y'),
  }));
  expect(left).toEqual({ on: '0', x: '', y: '' });

  await card.evaluate(async (element) => {
    const target = element.querySelector<HTMLElement>('span') ?? element;
    const rect = target.getBoundingClientRect();
    target.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        pointerType: 'mouse',
      }),
    );
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    window.scrollBy(0, 120);
    document.dispatchEvent(new Event('scroll'));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(await card.evaluate((element) => element.style.getPropertyValue('--sd-spot-on'))).toBe(
    '0',
  );
  expect(await card.evaluate((element) => element.style.getPropertyValue('--sd-spot-x'))).toBe('');
}

test('聚光：只命中卡片、每帧 ≤1 次 rect、leave/scroll 清理', async ({ page }) => {
  const resources: { id: number }[] = [];
  try {
    await loginApi(page.request);
    const prefix = `R7-T-${uniqueSuffix()}`;
    resources.push(await createRuleResource(page.request, `${prefix}-A`));
    resources.push(await createRuleResource(page.request, `${prefix}-B`));
    await page.addInitScript(themeInitScript('light'));
    await page.addInitScript(() => {
      const original = Element.prototype.getBoundingClientRect;
      (window as unknown as { __sdSpotRectCalls: number }).__sdSpotRectCalls = 0;
      Element.prototype.getBoundingClientRect = function (this: Element) {
        if (this.matches?.('[data-sd-spotlight="true"]')) {
          (window as unknown as { __sdSpotRectCalls: number }).__sdSpotRectCalls += 1;
        }
        return original.call(this);
      };
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoHash(page, '#/');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    const card = page.locator('article[data-sd-spotlight="true"]').first();
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await expect(page.locator('html')).toHaveAttribute('data-sd-spotlight', 'on');

    await expectSpotlightIgnoresNonCard(page);
    await expectSpotlightHover(card);
    await expectSpotlightCleared(card);
  } finally {
    await cleanup(page.request, resources);
  }
});

async function expectCssFallback(page: Page): Promise<void> {
  // 手动改 html[data-theme] 不经过 React：CSS 兜底必须先隐藏粒子，canvas 仍在。
  const fallback = await page.evaluate(() => {
    const root = document.documentElement;
    const host = document.querySelector<HTMLElement>('.sd-particles');
    root.setAttribute('data-theme', 'dark');
    const darkDisplay = host ? getComputedStyle(host).display : '';
    const canvasWhileDark = host?.querySelectorAll('canvas').length ?? 0;
    root.setAttribute('data-theme', 'light');
    const lightDisplay = host ? getComputedStyle(host).display : '';
    return { darkDisplay, canvasWhileDark, lightDisplay };
  });
  expect(fallback.darkDisplay).toBe('none');
  expect(fallback.canvasWhileDark).toBe(1);
  expect(fallback.lightDisplay).not.toBe('none');
}

async function expectLogoutUnmount(page: Page): Promise<void> {
  const appParticles = await page.locator('.sd-particles').first().elementHandle();
  expect(appParticles, '应用内粒子宿主存在').not.toBeNull();
  await page.getByRole('button', { name: /账号/ }).first().click();
  await page.getByRole('menuitem', { name: '退出登录' }).click();
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-sd-motion', 'static');
  await expect(page.locator('html')).toHaveAttribute('data-sd-spotlight', 'off');
  expect(
    await appParticles?.evaluate((element) => element.isConnected),
    '旧 AppShell 粒子宿主已卸载',
  ).toBe(false);
  // 登录页自带独立场景粒子（R4 既有行为）；这里只保证 AppShell 实例不再复用。
  await expect(page.locator('.sd-particles')).toHaveCount(1);
}

test('主题切换深色 CSS 兜底，卸载回登录页复位场景属性', async ({ page }) => {
  test.slow();
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('light'));
  await stubEmptyLists(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEmpty(page, '#/', 'state-empty');
  await expect(page.getByTestId('warm-particles')).toBeVisible();

  await expectCssFallback(page);

  const themeButton = page.getByRole('button', { name: /切换主题/ }).first();
  await themeButton.click();
  await page.getByRole('menuitemradio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByTestId('warm-particles')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-sd-motion', 'static');
  await expect(page.locator('html')).toHaveAttribute('data-sd-spotlight', 'off');
  expect(
    await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>('.sd-particles');
      return host ? getComputedStyle(host).display : '';
    }),
  ).toBe('none');

  await themeButton.click();
  await page.getByRole('menuitemradio', { name: '浅色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByTestId('warm-particles')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-sd-motion', 'full');
  await expect(page.locator('html')).toHaveAttribute('data-sd-spotlight', 'on');

  await expectLogoutUnmount(page);

  // 重新登录并整页进入应用：场景恢复 full/on 与 canvas。
  await loginApi(page.request);
  await page.goto('about:blank');
  await gotoHash(page, '#/');
  await expect(page.getByTestId('state-empty')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-sd-motion', 'full');
  await expect(page.locator('html')).toHaveAttribute('data-sd-spotlight', 'on');
  await expect(page.getByTestId('warm-particles')).toBeVisible();
});

test('390/1440：--tap-min 命中区、页面 gutter 与左操作组', async ({ page }) => {
  const resources: { id: number }[] = [];
  try {
    await loginApi(page.request);
    resources.push(await createRuleResource(page.request, `R7-T-${uniqueSuffix()}-tap`));
    await page.addInitScript(themeInitScript('light'));
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoHash(page, '#/');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await expect(page.locator('article[data-sd-spotlight="true"]').first()).toBeVisible();

    const createButton = await page.getByRole('button', { name: '新建资源' }).boundingBox();
    expect(createButton?.height ?? 0, '390 普通按钮命中高 40').toBeCloseTo(40, 1);
    const themeButton = await page
      .getByRole('button', { name: /切换主题/ })
      .first()
      .boundingBox();
    expect(themeButton?.height ?? 0, '390 图标按钮命中高 40').toBeCloseTo(40, 1);
    expect(themeButton?.width ?? 0, '390 图标按钮命中宽 40').toBeCloseTo(40, 1);

    const toggle = page.locator('[data-testid^="action-toggle-"]').first();
    const toggleBox = await toggle.boundingBox();
    expect(toggleBox?.height ?? 0, 'Switch 卡片命中区 40').toBeCloseTo(40, 1);
    expect(toggleBox?.width ?? 0, 'Switch 卡片命中区 40').toBeCloseTo(40, 1);

    const leftActions = await page.evaluate(() => {
      const element = document.querySelector<HTMLElement>('.sd-card-actions-left');
      const style = element ? getComputedStyle(element) : null;
      return style
        ? { grow: style.flexGrow, shrink: style.flexShrink, basis: style.flexBasis }
        : null;
    });
    expect(leftActions).toEqual({ grow: '0', shrink: '0', basis: 'auto' });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);

    const gutters: [number, number][] = [
      [390, 16],
      [720, 24],
      [900, 24],
      [1200, 32],
      [1440, 32],
    ];
    for (const [width, expected] of gutters) {
      await page.setViewportSize({ width, height: 900 });
      const padding = await page.evaluate(() => {
        const gutter = document.querySelector<HTMLElement>('.sd-page-gutter');
        if (!gutter) return null;
        const style = getComputedStyle(gutter);
        return [Number.parseFloat(style.paddingLeft), Number.parseFloat(style.paddingRight)];
      });
      expect(padding, `${width} gutter`).toEqual([expected, expected]);
    }
  } finally {
    await cleanup(page.request, resources);
  }
});

test('资源卡 Switch pending：延迟 PUT 下双点只发一次，完成后恢复', async ({ page }) => {
  const resources: { id: number }[] = [];
  const puts: string[] = [];
  try {
    await loginApi(page.request);
    const resource = await createRuleResource(page.request, `R7-T-${uniqueSuffix()}-pending`);
    resources.push(resource);
    await page.route(/\/deck\/api\/resources\/\d+(\?.*)?$/, async (route) => {
      if (route.request().method() !== 'PUT') {
        await route.continue();
        return;
      }
      puts.push(route.request().url());
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await route.continue();
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoHash(page, '#/');
    const toggle = page.getByTestId(`action-toggle-${resource.id}`);
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(toggle).toBeDisabled();
    await toggle.dispatchEvent('click');
    await expect.poll(() => puts.length, { timeout: 3000 }).toBe(1);
    await expect(toggle).toBeEnabled({ timeout: 5000 });
  } finally {
    await cleanup(page.request, resources);
  }
});

/*
 * AC-01 渲染后回归：danger 实底按钮的 computed color 必须来自 `--color-on-danger`，
 * 不能被 globals.css 的按钮 reset 覆盖；浅/深 × 默认/hover 四组对比度 ≥4.5:1。
 * 通过真实表格视图打开删除确认框，不 mock 按钮组件，也不发送删除请求。
 */
interface DangerCase {
  theme: 'light' | 'dark';
  onDangerHex: string;
  onDangerRgb: string;
  dangerStrongHex: string;
  dangerStrongRgb: string;
  dangerHex: string;
  dangerRgb: string;
}

const DANGER_CASES: DangerCase[] = [
  {
    theme: 'light',
    onDangerHex: '#f4f9ff',
    onDangerRgb: 'rgb(244, 249, 255)',
    dangerStrongHex: '#8d1622',
    dangerStrongRgb: 'rgb(141, 22, 34)',
    dangerHex: '#ae1f2d',
    dangerRgb: 'rgb(174, 31, 45)',
  },
  {
    theme: 'dark',
    onDangerHex: '#1b120c',
    onDangerRgb: 'rgb(27, 18, 12)',
    dangerStrongHex: '#ff5c66',
    dangerStrongRgb: 'rgb(255, 92, 102)',
    dangerHex: '#f2777f',
    dangerRgb: 'rgb(242, 119, 127)',
  },
];

function parseRgb(value: string): { r: number; g: number; b: number } {
  const match = /rgba?\(([^)]+)\)/.exec(value);
  if (!match) throw new Error(`无法解析颜色：${value}`);
  const [r, g, b] = match[1].split(',').map((part) => Number.parseFloat(part.trim()));
  return { r, g, b };
}

function relativeLuminance({ r, g, b }: { r: number; g: number; b: number }): number {
  const channel = (value: number) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(foreground: string, background: string): number {
  const high = Math.max(
    relativeLuminance(parseRgb(foreground)),
    relativeLuminance(parseRgb(background)),
  );
  const low = Math.min(
    relativeLuminance(parseRgb(foreground)),
    relativeLuminance(parseRgb(background)),
  );
  return (high + 0.05) / (low + 0.05);
}

async function openDangerConfirm(page: Page, resourceName: string): Promise<Locator> {
  await gotoHash(page, '#/?view=table');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await page.getByRole('button', { name: `更多操作：${resourceName}` }).click();
  await page.getByRole('menuitem', { name: '删除资源' }).click();
  const dialog = page.getByRole('alertdialog', { name: '删除资源' });
  await expect(dialog).toBeVisible();
  await dialog.locator('#confirm-checkbox').click();
  const confirm = dialog.getByRole('button', { name: '删除资源' });
  await expect(confirm).toBeEnabled();
  // 勾选后按钮从 disabled 过渡到 danger 实底（--duration-fast=120ms），等过渡结束再量默认态。
  await page.waitForTimeout(220);
  return confirm;
}

function readButtonColors(button: Locator): Promise<{
  color: string;
  backgroundColor: string;
  disabled: boolean;
}> {
  return button.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      color: style.color,
      backgroundColor: style.backgroundColor,
      disabled: (element as HTMLButtonElement).disabled,
    };
  });
}

async function expectDangerContrast(
  page: Page,
  confirm: Locator,
  expected: DangerCase,
): Promise<void> {
  const defaults = await readButtonColors(confirm);
  expect(defaults.disabled, `${expected.theme} 默认态可点击`).toBe(false);
  expect(defaults.color, `${expected.theme} 默认文字色 = on-danger`).toBe(expected.onDangerRgb);
  expect(defaults.backgroundColor, `${expected.theme} 默认底色 = danger-strong`).toBe(
    expected.dangerStrongRgb,
  );
  expect(
    contrastRatio(defaults.color, defaults.backgroundColor),
    `${expected.theme} 默认对比度`,
  ).toBeGreaterThanOrEqual(4.5);

  await confirm.hover();
  await page.waitForTimeout(250);
  const hovered = await readButtonColors(confirm);
  expect(hovered.color, `${expected.theme} hover 文字色仍由 on-danger 控制`).toBe(
    expected.onDangerRgb,
  );
  expect(hovered.backgroundColor, `${expected.theme} hover 底色 = danger`).toBe(expected.dangerRgb);
  expect(
    contrastRatio(hovered.color, hovered.backgroundColor),
    `${expected.theme} hover 对比度`,
  ).toBeGreaterThanOrEqual(4.5);

  const tokens = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return {
      onDanger: style.getPropertyValue('--color-on-danger').trim(),
      danger: style.getPropertyValue('--color-danger').trim(),
      dangerStrong: style.getPropertyValue('--color-danger-strong').trim(),
    };
  });
  expect(tokens).toEqual({
    onDanger: expected.onDangerHex,
    danger: expected.dangerHex,
    dangerStrong: expected.dangerStrongHex,
  });
}

for (const expected of DANGER_CASES) {
  test(`${expected.theme}：danger 实底按钮默认/hover 计算样式与对比度 ≥4.5:1`, async ({ page }) => {
    const resources: { id: number }[] = [];
    const deleteRequests: string[] = [];
    try {
      await loginApi(page.request);
      const resource = await createRuleResource(
        page.request,
        `R7-T-${uniqueSuffix()}-danger-${expected.theme}`,
      );
      resources.push(resource);
      await page.addInitScript(themeInitScript(expected.theme));
      await page.setViewportSize({ width: 1440, height: 900 });
      page.on('request', (request) => {
        if (request.method() === 'DELETE') deleteRequests.push(request.url());
      });

      const confirm = await openDangerConfirm(page, resource.name);
      await expectDangerContrast(page, confirm, expected);

      await page.keyboard.press('Escape');
      await expect(page.getByRole('alertdialog', { name: '删除资源' })).toBeHidden();
      expect(deleteRequests, '量测过程未触发删除请求').toEqual([]);
    } finally {
      await cleanup(page.request, resources);
    }
  });
}

test('360 视口近似 200% 缩放：右操作组不越界且无横向滚动', async ({ page }) => {
  const resources: { id: number }[] = [];
  try {
    await loginApi(page.request);
    const resource = await createRuleResource(page.request, `R7-T-${uniqueSuffix()}-zoom`);
    resources.push(resource);
    await page.addInitScript(themeInitScript('light'));
    await page.setViewportSize({ width: 360, height: 800 });
    await gotoHash(page, '#/');
    const card = page.getByTestId(`card-${resource.kind}-${resource.id}`);
    const rightGroup = card.locator('.sd-card-actions-right');
    await expect(rightGroup).toBeVisible();
    const [cardBox, rightBox] = await Promise.all([card.boundingBox(), rightGroup.boundingBox()]);
    expect(cardBox).not.toBeNull();
    expect(rightBox).not.toBeNull();
    expect(rightBox!.x + rightBox!.width, '右组右边缘不超出卡片').toBeLessThanOrEqual(
      cardBox!.x + cardBox!.width + 1,
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
      '360 无横向滚动',
    ).toBeLessThanOrEqual(1);
  } finally {
    await cleanup(page.request, resources);
  }
});
