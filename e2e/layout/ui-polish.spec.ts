import { expect, test, type Locator, type Page } from '../helpers/playwright';
import { gotoHash, loginApi, themeInitScript, uniqueSuffix } from '../helpers/e2e-helpers';

/*
 * 2.6.0 全站视觉/交互回归（替换旧粒子/聚光/场景头契约）：
 * - 空态：紧凑面板 max 560、无 canvas/粒子、无第二个创建按钮；
 * - 主题切换：light/dark 往返，无旧场景属性/canvas；
 * - 390 命中区、内容框内缘（原页面 gutter）、卡片左操作组不收缩；
 * - 资源卡 Switch pending 双点只发一次；
 * - danger 实底按钮对比度 ≥4.5:1（light/dark）；
 * - 360 近似 200% 缩放无横向滚动。
 * 空列表用只读路由桩模拟；其余使用临时 DATA_DIR 与 R7-T- 前缀资源，用后清理。
 */

const RESOURCES_ROUTE = /\/api\/v1\/resources(\?.*)?$/;
const AGGREGATES_ROUTE = /\/api\/v1\/aggregates(\?.*)?$/;
const MCP_AGGREGATIONS_ROUTE = /\/api\/v1\/mcp\/aggregations(\?.*)?$/;
const EMPTY_PAGINATION = { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false };

const EMPTY_RESOURCE_META = {
  stats: {
    total: 0,
    enabled: 0,
    disabled: 0,
    thirdParty: 0,
    kinds: { rules: 0, tvbox_json: 0, legado_book_source: 0, opml: 0, raw: 0, ai_model: 0 },
    ruleTypes: { proxy: 0, replace: 0, toc: 0 },
    aiTypes: {
      chat: 0,
      embedding: 0,
      rerank: 0,
      tts: 0,
      asr: 0,
      image: 0,
      video: 0,
      moderation: 0,
    },
    aiEnabled: { all: 0, on: 0, off: 0 },
  },
};
const EMPTY_AGGREGATE_META = {
  formats: [],
  stats: {
    total: 0,
    enabled: 0,
    protected: 0,
    expired: 0,
    kinds: { substore: 0, rules: 0, tvbox: 0, ai: 0, book_source: 0, profile: 0, file: 0 },
  },
};
const EMPTY_MCP_AGG_META = {
  baseUrl: '',
  urlSource: 'relative',
  publicUrlAvailable: false,
  warning: null,
  configuredInvalid: false,
  aggregationCount: 0,
  stats: { total: 0, enabled: 0, expired: 0, protected: 0 },
};
const EMPTY_LIST_STUBS: ReadonlyArray<readonly [RegExp, unknown]> = [
  [RESOURCES_ROUTE, { data: [], pagination: EMPTY_PAGINATION, meta: EMPTY_RESOURCE_META }],
  [AGGREGATES_ROUTE, { data: [], pagination: EMPTY_PAGINATION, meta: EMPTY_AGGREGATE_META }],
  [MCP_AGGREGATIONS_ROUTE, { data: [], pagination: EMPTY_PAGINATION, meta: EMPTY_MCP_AGG_META }],
];

async function stubEmptyLists(page: Page): Promise<void> {
  for (const [pattern, body] of EMPTY_LIST_STUBS) {
    await page.route(pattern, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    });
  }
}

async function createRuleResource(request: Page['request'], prefix: string) {
  const response = await request.post('/api/v1/resources', {
    data: {
      name: `${prefix}规则`,
      slug: `${prefix.toLowerCase().replace(/[^a-z0-9-]/g, '')}-${uniqueSuffix()}`,
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN-SUFFIX,r7.example.com,PROXY\n',
      enabled: true,
    },
  });
  expect([200, 201], await response.text()).toContain(response.status());
  const payload = (await response.json()) as {
    data: { resource: { id: number; name: string } };
  };
  return { id: payload.data.resource.id, name: payload.data.resource.name };
}

async function cleanup(request: Page['request'], resources: { id: number }[]): Promise<void> {
  for (const resource of resources) {
    const detail = await request.get(`/api/v1/resources/${resource.id}`);
    if (detail.status() === 404) continue;
    const revision = Number(
      ((await detail.json()) as { data?: { revision?: number } }).data?.revision,
    );
    const response = await request.delete(`/api/v1/resources/${resource.id}`, {
      headers: { 'If-Match': `"rev-${Number.isFinite(revision) && revision > 0 ? revision : 1}"` },
    });
    expect([200, 204, 404], '清理 R7-T- 测试资源').toContain(response.status());
  }
}

interface EmptyMetrics {
  panelWidth: number;
  centeredDelta: number;
  canvasCount: number;
  createButtons: number;
  overflowX: number;
}

function readEmptyMetrics(testId: string): EmptyMetrics {
  const host = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  const panel = host?.querySelector<HTMLElement>('[data-testid="empty-state-panel"]');
  const rect = panel?.getBoundingClientRect();
  const hostRect = host?.getBoundingClientRect();
  const center = hostRect
    ? hostRect.left + hostRect.width / 2
    : document.documentElement.clientWidth / 2;
  return {
    panelWidth: rect?.width ?? 0,
    centeredDelta: rect ? Math.abs(rect.left + rect.width / 2 - center) : 999,
    canvasCount: document.querySelectorAll('canvas').length,
    createButtons: host?.querySelectorAll('[data-testid^="action-create-first"]').length ?? 0,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
}

test('空态 390/1440：面板 ≤560 居中、无 canvas、无第二个创建按钮', async ({ page }) => {
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('light'));
  await stubEmptyLists(page);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [hash, testId] of [
      ['#/', 'state-empty'],
      ['#/aggregates', 'state-empty'],
      ['#/aggregates?kind=mcp', 'state-mcp-empty'],
    ] as const) {
      await gotoHash(page, hash);
      await expect(page.getByTestId(testId)).toBeVisible();
      const metrics = await page.evaluate(readEmptyMetrics, testId);
      expect(metrics.panelWidth, `${width} ${hash} 面板`).toBeLessThanOrEqual(560.5);
      expect(metrics.centeredDelta, `${width} ${hash} 居中`).toBeLessThanOrEqual(1);
      expect(metrics.canvasCount, `${width} ${hash} 无 canvas`).toBe(0);
      expect(metrics.createButtons, `${width} ${hash} 无重复创建`).toBe(0);
      expect(metrics.overflowX, `${width} ${hash} 无横向溢出`).toBeLessThanOrEqual(1);
    }
  }
});

test('主题切换：light/dark 往返，无旧场景属性/粒子 canvas', async ({ page }) => {
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('light'));
  await stubEmptyLists(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoHash(page, '#/');
  await expect(page.getByTestId('state-empty')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('canvas')).toHaveCount(0);
  await expect(page.locator('[data-sd-motion], [data-sd-spotlight]')).toHaveCount(0);

  const themeButton = page.getByRole('button', { name: /切换主题/ }).first();
  await themeButton.click();
  await page.getByRole('menuitemradio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await themeButton.click();
  await page.getByRole('menuitemradio', { name: '浅色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('canvas')).toHaveCount(0);
});

test('390/1440：--tap-min 命中区、内容框内缘与左操作组', async ({ page }) => {
  const resources: { id: number }[] = [];
  try {
    await loginApi(page.request);
    resources.push(await createRuleResource(page.request, `R7-T-${uniqueSuffix()}-tap`));
    await page.addInitScript(themeInitScript('light'));
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoHash(page, '#/rules');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await expect(page.locator('article[data-testid^="card-rules-"]').first()).toBeVisible();

    const createButton = await page.getByTestId('action-new-resource').boundingBox();
    expect(createButton?.height ?? 0, '390 新建按钮命中高 ≥40').toBeGreaterThanOrEqual(40);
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

    // 2.6.6：16px gutter 由壳层内容框承担。390/720 = margin 8 + border 1 + padding 7；
    // 900+ = margin 0 + border 1 + padding 15；左右内容内缘相对 shell-content 仍为 16。
    for (const width of [390, 720, 900, 1200, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const padding = await page.evaluate(() => {
        const frame = document.querySelector<HTMLElement>('[data-testid="shell-content-frame"]');
        if (!frame) return null;
        const style = getComputedStyle(frame);
        const px = (value: string) => Number.parseFloat(value) || 0;
        return [
          px(style.marginLeft) + px(style.borderLeftWidth) + px(style.paddingLeft),
          px(style.marginRight) + px(style.borderRightWidth) + px(style.paddingRight),
        ];
      });
      expect(padding, `${width} 内容框内缘`).toEqual([16, 16]);
    }
  } finally {
    await cleanup(page.request, resources);
  }
});

test('资源卡 Switch pending：延迟 PUT 下双点只发一次，完成后恢复', async ({ page }) => {
  const resources: { id: number }[] = [];
  const puts: string[] = [];
  const putBodies: Record<string, unknown>[] = [];
  try {
    await loginApi(page.request);
    const resource = await createRuleResource(page.request, `R7-T-${uniqueSuffix()}-pending`);
    resources.push(resource);
    await page.route(/\/api\/v1\/resources\/\d+(\?.*)?$/, async (route) => {
      if (route.request().method() !== 'PUT') {
        await route.continue();
        return;
      }
      puts.push(route.request().url());
      putBodies.push(route.request().postDataJSON() as Record<string, unknown>);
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
    // 3.0 strict schema：启停必须带必填 name；PUT 200 后开关落到停用态。
    expect(putBodies[0]).toMatchObject({ name: resource.name, enabled: false });
    await expect(toggle).toBeEnabled({ timeout: 5000 });
    await expect(toggle).toHaveAttribute('aria-checked', 'false', { timeout: 5000 });
  } finally {
    await cleanup(page.request, resources);
  }
});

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

/** 颜色过渡（disabled→可点击、默认→hover）在并行负载下可能晚于固定等待结束。 */
const COLOR_SETTLE_TIMEOUT = 15_000;

interface ButtonColors {
  color: string;
  backgroundColor: string;
  disabled: boolean;
}

/** 轮询直到按钮文字色/底色到达目标计算样式，再返回稳定快照（不固定等待）。 */
async function settleButtonColors(
  button: Locator,
  label: string,
  expected: { color: string; backgroundColor: string },
): Promise<ButtonColors> {
  await expect
    .poll(async () => (await readButtonColors(button)).color, {
      message: `${label} 文字色`,
      timeout: COLOR_SETTLE_TIMEOUT,
    })
    .toBe(expected.color);
  await expect
    .poll(async () => (await readButtonColors(button)).backgroundColor, {
      message: `${label} 底色`,
      timeout: COLOR_SETTLE_TIMEOUT,
    })
    .toBe(expected.backgroundColor);
  return readButtonColors(button);
}

async function expectDangerContrast(
  page: Page,
  confirm: Locator,
  expected: DangerCase,
): Promise<void> {
  const defaults = await settleButtonColors(confirm, `${expected.theme} 默认`, {
    color: expected.onDangerRgb,
    backgroundColor: expected.dangerStrongRgb,
  });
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
  const hovered = await settleButtonColors(confirm, `${expected.theme} hover`, {
    color: expected.onDangerRgb,
    backgroundColor: expected.dangerRgb,
  });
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
    const card = page.getByTestId(`card-rules-${resource.id}`);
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
