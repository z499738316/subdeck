import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  BASE_PATH,
  createResource,
  gotoHash,
  loginApi,
  uniqueSuffix,
} from '../helpers/e2e-helpers';

/*
 * R3 动效系统（02-ui §6）：
 * - 只验证时长/缓动/降级等可稳定断言的属性，不逐帧比对动画；
 * - reduced-motion 下所有动效关闭；
 * - 装饰 canvas 只允许出现在粒子层（data-sd-particle-state），无限动画只允许场景暖光漂移，
 *   CLS 与长任务在预算内。
 */

// 01 §3.2.2：只允许动画 transform/opacity；这些属性一律不得出现在 Toast 过渡里。
const TOAST_FORBIDDEN_TRANSITION_PROPERTIES = [
  'height',
  'width',
  'min-height',
  'max-height',
  'top',
  'left',
  'right',
  'bottom',
  'margin',
  'padding',
  'box-shadow',
  'border-color',
  'background-color',
  'filter',
];

function splitCssList(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

interface ToastTransition {
  property: string;
  duration: string;
  timing: string;
}

function expectToastTransition(
  actual: ToastTransition,
  expected: { duration: string; timing: string },
  label: string,
): void {
  const properties = splitCssList(actual.property);
  const durations = splitCssList(actual.duration);
  const labelWithActual = `${label}（property=${actual.property}；duration=${actual.duration}；timing=${actual.timing}）`;

  for (const forbidden of TOAST_FORBIDDEN_TRANSITION_PROPERTIES) {
    expect(properties, `${labelWithActual}：不得过渡 ${forbidden}`).not.toContain(forbidden);
  }
  expect(properties, `${labelWithActual}：只允许 transform/opacity`).toEqual([
    'transform',
    'opacity',
  ]);
  // transition-duration 只写一个值时，计算值可能保持单值（浏览器按属性循环使用），
  // 因此断言「列出的每个时长都等于 token」，而不是要求展开成两项。
  expect(durations.length, `${labelWithActual}：时长不能为空`).toBeGreaterThan(0);
  for (const duration of durations) {
    expect(duration, `${labelWithActual}：每个过渡时长都应为 ${expected.duration}`).toBe(
      expected.duration,
    );
  }
  // 缓动只写一个值时同样可能保持单值；cubic-bezier() 内部有逗号，不能按逗号拆分。
  expect(actual.timing, `${labelWithActual}：缓动应为 ${expected.timing}`).toBe(expected.timing);
}

async function readToastTransition(toast: Locator): Promise<ToastTransition> {
  return toast.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      property: style.transitionProperty,
      duration: style.transitionDuration,
      timing: style.transitionTimingFunction,
    };
  });
}

async function animationStyle(
  page: Page,
  selector: string,
): Promise<{ name: string; duration: string }> {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      return { name: style.animationName, duration: style.animationDuration };
    });
}

async function pseudoAnimationStyle(
  page: Page,
  selector: string,
  pseudo: string,
): Promise<{ name: string; duration: string; playState: string }> {
  return page
    .locator(selector)
    .first()
    .evaluate((element, pseudoElement) => {
      const style = getComputedStyle(element, pseudoElement);
      return {
        name: style.animationName,
        duration: style.animationDuration,
        playState: style.animationPlayState,
      };
    }, pseudo);
}

/** 装饰 canvas 只允许存在于粒子层；返回越界 canvas 数量。 */
async function strayCanvasCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      [...document.querySelectorAll('canvas')].filter(
        (canvas) => !canvas.closest('[data-sd-particle-state]'),
      ).length,
  );
}

async function collectPerf(page: Page): Promise<{ cls: number; maxLongTask: number }> {
  return page.evaluate(() => {
    const cls = Number((window as unknown as Record<string, unknown>).__r3Cls ?? 0);
    const longTasks = Number((window as unknown as Record<string, unknown>).__r3MaxLongTask ?? 0);
    return { cls, maxLongTask: longTasks };
  });
}

test('页面切换 200ms、导航可按压、弹窗 200/160ms', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();

  const pageEnter = await animationStyle(page, '.sd-page-enter');
  expect(pageEnter.name).toBe('sd-page-in');
  expect(pageEnter.duration).toBe('0.2s');

  const aggregateNav = page.locator('nav[aria-label="主导航"] a', { hasText: '聚合' }).first();
  expect(await aggregateNav.evaluate((element) => element.classList.contains('sd-pressable'))).toBe(
    true,
  );
  await aggregateNav.click();
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  expect((await animationStyle(page, '.sd-page-enter')).name).toBe('sd-page-in');

  await gotoHash(page, '#/mcp');
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  await page.getByRole('button', { name: '新建 MCP' }).click();
  await expect(page.getByTestId('dialog-mcp-editor')).toBeVisible();
  const dialog = await animationStyle(page, '.sd-dialog-content');
  expect(dialog.name).toBe('sd-dialog-in');
  expect(dialog.duration).toBe('0.2s');
  const overlay = await animationStyle(page, '.sd-dialog-overlay');
  expect(overlay.name).toBe('sd-fade-in');
  expect(overlay.duration).toBe('0.16s');
});

test('390px：页面切换 160ms、全屏弹窗 180ms 且不缩放', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  await gotoHash(page, '#/mcp');
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  expect((await animationStyle(page, '.sd-page-enter')).duration).toBe('0.16s');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await expect(page.getByRole('heading', { name: '资源配置', exact: true })).toBeVisible();
  await expect(page.locator('button:has([data-testid="filter-mcp"])')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('nav[aria-label="移动主导航"] a[aria-current="page"]')).toContainText(
    '资源',
  );

  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);

  await page.getByRole('button', { name: '新建 MCP' }).click();
  await expect(page.getByTestId('dialog-mcp-editor')).toBeVisible();
  const dialog = await animationStyle(page, '.sd-dialog-content');
  expect(dialog.name).toBe('sd-dialog-in-mobile');
  expect(dialog.duration).toBe('0.18s');
});

test('Toast 只过渡 transform/opacity：enter 200ms、exit 160ms', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  const prefix = `R3-T-${uniqueSuffix()}-`;
  const resource = await createResource(page.request, {
    name: `${prefix}Toast`,
    slug: `${prefix.toLowerCase()}toast`,
    kind: 'raw',
    content: 'R3 toast payload\n',
    enabled: true,
  });
  try {
    await gotoHash(page, `#/r/${resource.id}`);
    await expect(page.getByTestId('page-editor')).toBeVisible();
    // 编辑器工具栏「复制链接」必定产生 Toast（成功或剪贴板失败都走 toast）。
    await page.getByTestId('action-copy-public-link').click();
    const toast = page.locator('[data-sonner-toast]').first();
    await expect(toast).toBeVisible();

    // 入场：真实 Toast 挂载后的计算样式。修复前这里会读到 height/box-shadow/border-color。
    const enter = await readToastTransition(toast);
    expectToastTransition(
      enter,
      { duration: '0.2s', timing: 'cubic-bezier(0.05, 0.7, 0.1, 1)' },
      'Toast 入场',
    );

    // 出场：切到 Sonner 的移除态属性，读取同一真实元素的计算样式。
    // 关闭按钮会在 200ms 内卸载节点，直接用属性驱动可稳定命中 exit 规则；
    // 读到的仍是浏览器按真实级联计算的结果，不是源码字符串。
    const exit = await toast.evaluate((element) => {
      element.setAttribute('data-removed', 'true');
      const style = getComputedStyle(element);
      const transition = {
        property: style.transitionProperty,
        duration: style.transitionDuration,
        timing: style.transitionTimingFunction,
      };
      element.removeAttribute('data-removed');
      return transition;
    });
    expectToastTransition(
      exit,
      { duration: '0.16s', timing: 'cubic-bezier(0.3, 0, 0.8, 0.15)' },
      'Toast 出场',
    );
  } finally {
    const response = await page.request.delete(`${BASE_PATH}/api/resources/${resource.id}`);
    expect([200, 204, 404], '清理 R3-T- 测试资源').toContain(response.status());
  }
});

test('reduced-motion：页面、弹窗、按压过渡全部关闭', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  expect((await animationStyle(page, '.sd-page-enter')).name).toBe('none');
  // 2.2.0 B 方案：reduced-motion 下漂移、视差、聚光、粒子全部关闭。
  expect((await pseudoAnimationStyle(page, '.sd-scene-drift', '::before')).name).toBe('none');
  await expect(page.locator('html')).toHaveAttribute('data-sd-motion', 'static');
  await expect(page.locator('html')).toHaveAttribute('data-sd-spotlight', 'off');

  await gotoHash(page, '#/mcp');
  await expect(page.locator('[data-sd-particle-state]').first()).toHaveAttribute(
    'data-sd-particle-state',
    'off',
  );
  expect(await page.locator('[data-sd-particle-state] canvas').count()).toBe(0);
  await page.getByRole('button', { name: '新建 MCP' }).click();
  await expect(page.getByTestId('dialog-mcp-editor')).toBeVisible();
  expect((await animationStyle(page, '.sd-dialog-content')).name).toBe('none');
  expect((await animationStyle(page, '.sd-dialog-overlay')).name).toBe('none');
  const pressable = page.locator('.sd-pressable').first();
  // 全局 reduced-motion 用 0.01ms 等价关闭（避免 transitionend 卡死），计算值约 1e-05s。
  const pressDuration = Number.parseFloat(
    await pressable.evaluate((element) => getComputedStyle(element).transitionDuration),
  );
  expect(pressDuration, '按压过渡关闭').toBeLessThanOrEqual(0.00002);
});

test('无装饰 canvas / 无限动画，CLS 与长任务在预算内', async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as unknown as Record<string, number>;
    state.__r3Cls = 0;
    state.__r3MaxLongTask = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
        if (!shift.hadRecentInput) state.__r3Cls += shift.value ?? 0;
      }
    }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        state.__r3MaxLongTask = Math.max(state.__r3MaxLongTask, entry.duration);
      }
    }).observe({ type: 'longtask', buffered: true });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/mcp');
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  await page.waitForTimeout(600);

  // 2.2.0 B 方案：canvas 只允许出现在粒子层（登录 / 空状态），不得有第二类装饰 canvas。
  expect(await strayCanvasCount(page), '装饰 canvas 只允许存在于粒子层').toBe(0);
  const infinite = await page.evaluate(() =>
    document
      .getAnimations()
      .filter((animation) => {
        const timing = animation.effect?.getTiming();
        return timing?.iterations === Number.POSITIVE_INFINITY;
      })
      .map((animation) => (animation as CSSAnimation).animationName ?? ''),
  );
  expect(
    infinite.filter((name) => name !== 'sd-scene-drift'),
    '无限动画只允许场景暖光漂移',
  ).toEqual([]);

  // 浅色桌面启用漂移，页面隐藏时暂停（02-ui §2.9 / §2.10）。
  const drift = await pseudoAnimationStyle(page, '.sd-scene-drift', '::before');
  expect(drift.name, '浅色桌面启用暖光漂移').toBe('sd-scene-drift');
  expect(drift.duration).toBe('28s');
  expect(drift.playState).toBe('running');
  const pausedDrift = await page.evaluate(() => {
    document.documentElement.setAttribute('data-document-hidden', '');
    const glow = document.querySelector('.sd-scene-drift');
    const state = glow ? getComputedStyle(glow, '::before').animationPlayState : 'none';
    document.documentElement.removeAttribute('data-document-hidden');
    return state;
  });
  expect(pausedDrift, '页面隐藏时暂停漂移').toBe('paused');

  const perf = await collectPerf(page);
  expect(perf.cls, 'CLS 预算 0.05').toBeLessThanOrEqual(0.05);
  expect(perf.maxLongTask, '本次动效不引入 >100ms 长任务').toBeLessThanOrEqual(100);
});
