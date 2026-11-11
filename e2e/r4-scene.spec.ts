import crypto from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  BASE_PATH,
  createResource,
  gotoHash,
  loginApi,
  themeInitScript,
  uniqueSuffix,
} from './r1-helpers';

/*
 * R4 场景层（02-ui §2、§2.11）：
 * - 390 场景头密度上限 ≤140，无横向溢出，状态胶囊隐藏；
 * - 1440 首行 3 张不等宽纸感卡，胶囊只读 counts；
 * - 登录粒子四态：浅色桌面启用，深色 / reduced-motion / 390 关闭；
 * - 特效不劫持滚动、不影响返回导航与卡片操作。
 */

const PAPER_CARD = '[data-sd-spotlight="true"]';

async function createRuleResource(request: Page['request'], prefix: string) {
  return createResource(request, {
    name: `${prefix}规则`,
    slug: `${prefix.toLowerCase()}-${crypto.randomBytes(3).toString('hex')}`,
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,r4-example.com,PROXY\n',
    accessToken: crypto.randomBytes(16).toString('hex'),
    enabled: true,
  });
}

async function cleanup(request: Page['request'], resources: { id: number }[]): Promise<void> {
  for (const resource of resources) {
    const response = await request.delete(`${BASE_PATH}/api/resources/${resource.id}`);
    expect([200, 204, 404], '清理 R4-T- 测试资源').toContain(response.status());
  }
}

/* 与 04 密度对比同一套 7 类 fixture（短 slug，避免路径换行影响卡片高度）。 */
const DENSITY_DEFS: { label: string; body: Record<string, unknown> }[] = [
  {
    label: '代理规则',
    body: {
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN-SUFFIX,r4d-example.com,PROXY\n',
      accessToken: crypto.randomBytes(16).toString('hex'),
    },
  },
  {
    label: '净化规则',
    body: {
      kind: 'rules',
      ruleType: 'replace',
      content:
        '[{"id":1,"name":"R4-T-替换","pattern":"r4d","replacement":"r4db","isRegex":false,"enable":true}]',
      accessToken: crypto.randomBytes(16).toString('hex'),
    },
  },
  { label: 'TVBox源', body: { kind: 'tvbox_json', content: '{"sites":[],"lives":[]}' } },
  {
    label: '书源合集',
    body: {
      kind: 'legado_book_source',
      content: JSON.stringify([
        {
          bookSourceName: 'R4-T-书源',
          bookSourceUrl: 'https://example.com/r4d',
          bookSourceGroup: 'R4-T',
        },
      ]),
    },
  },
  {
    label: 'OPML清单',
    body: {
      kind: 'opml',
      content: JSON.stringify({
        version: 1,
        title: 'R4-T',
        feeds: [{ title: 'R4-T', xmlUrl: 'https://example.com/r4d.xml' }],
      }),
    },
  },
  { label: '其他资源', body: { kind: 'raw', content: 'R4-T raw\n' } },
  {
    label: 'AI模型',
    body: {
      kind: 'ai_model',
      ai: {
        modelType: 'chat',
        model: 'r4d-model',
        baseUrl: 'https://api.example.com/v1',
        auth: 'none',
        allowPrivate: true,
      },
    },
  },
];

async function seedDensityResources(request: Page['request']): Promise<{ id: number }[]> {
  const suffix = uniqueSuffix().replaceAll('-', '').slice(-8);
  const namePrefix = `R4-T-${uniqueSuffix()}`;
  const created: { id: number }[] = [];
  for (let index = 0; index < DENSITY_DEFS.length; index += 1) {
    created.push(
      await createResource(request, {
        name: `${namePrefix}-${DENSITY_DEFS[index].label}`,
        slug: `r4d${suffix}${index}`,
        enabled: true,
        ...DENSITY_DEFS[index].body,
      }),
    );
  }
  return created;
}

async function sceneFullHeight(page: Page, hash: string, testId: string): Promise<number> {
  await gotoHash(page, hash);
  await expect(page.getByTestId(testId)).toBeVisible();
  return (await page.locator('[data-scene-header="full"]').first().boundingBox())?.height ?? 0;
}

async function sceneCompactHeight(
  page: Page,
  hash: string,
  testId: string,
  size?: 'ai',
): Promise<number> {
  await gotoHash(page, hash);
  await expect(page.getByTestId(testId)).toBeVisible();
  const locator = size
    ? page.locator('[data-scene-header="compact"][data-scene-size="ai"]').first()
    : page.locator('[data-scene-header="compact"]').first();
  return (await locator.boundingBox())?.height ?? 0;
}

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth, `${label} 无横向溢出`).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

/* 固定高度必须装得下内容：标题与可交互元素不得越过场景头上下边界或被自裁切。 */
async function expectSceneContentInside(
  page: Page,
  hash: string,
  testId: string,
  label: string,
): Promise<void> {
  await gotoHash(page, hash);
  await expect(page.getByTestId(testId)).toBeVisible();
  const h1Count = await page.locator('h1').count();
  expect(h1Count, `${label} 场景头只保留 1 个 h1`).toBe(1);
  const header = page.locator('[data-scene-header]').first();
  const violations = await header.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const nodes = [element.querySelector('h1'), ...element.querySelectorAll('a, button')].filter(
      (node): node is HTMLElement => node instanceof HTMLElement,
    );
    return nodes
      .map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          text: (node.textContent || '').trim().slice(0, 16),
          top: rect.top - bounds.top,
          bottom: rect.bottom - bounds.bottom,
          clipped: node.scrollHeight > node.clientHeight + 1,
        };
      })
      .filter((item) => item.top < -0.5 || item.bottom > 0.5 || item.clipped);
  });
  expect(violations, `${label} 场景头内容不被裁切`).toEqual([]);
}

async function openLogin(
  page: Page,
  viewport: { width: number; height: number },
  theme: 'light' | 'dark',
) {
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme));
  await gotoHash(page, '#/login');
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
}

test('场景头固定高度：1440/1024/800/390 full 与 compact 分档', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);

  // full：≥1200 144、900–1199 152、720–899 144、<720 128（00-request 返工决策）。
  expect(await sceneFullHeight(page, '#/', 'page-resources')).toBeCloseTo(144, 1);
  await page.setViewportSize({ width: 1024, height: 900 });
  expect(await sceneFullHeight(page, '#/', 'page-resources')).toBeCloseTo(152, 1);
  await page.setViewportSize({ width: 800, height: 900 });
  expect(await sceneFullHeight(page, '#/', 'page-resources')).toBeCloseTo(144, 1);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await sceneFullHeight(page, '#/', 'page-resources')).toBeCloseTo(128, 1);
  await expectNoHorizontalOverflow(page, '390 资源');
  await expect(page.locator('.sd-scene-pill')).toBeHidden();

  // 其余 full 代表页 390 同档 128；MCP「返回资源」必须保留且不独占一行。
  expect(await sceneFullHeight(page, '#/aggregates', 'page-aggregates')).toBeCloseTo(128, 1);
  expect(await sceneFullHeight(page, '#/aggregates/mcp', 'page-mcp-aggregations')).toBeCloseTo(
    128,
    1,
  );
  const mcpHeight = await sceneFullHeight(page, '#/mcp', 'page-mcp');
  expect(mcpHeight).toBeCloseTo(128, 1);
  const back = page.getByRole('link', { name: '返回资源' });
  await expect(back).toBeVisible();
  const backBox = await back.boundingBox();
  expect(backBox, '返回资源链接可见').toBeTruthy();
  expect(backBox?.height ?? 0, '返回资源内联，不再独占 40px 一行').toBeLessThanOrEqual(24);
  await expectNoHorizontalOverflow(page, '390 MCP');

  // compact：<720 统一 88。
  expect(await sceneCompactHeight(page, '#/settings', 'page-settings')).toBeCloseTo(88, 1);
  expect(await sceneCompactHeight(page, '#/logs?tab=notify', 'page-logs')).toBeCloseTo(88, 1);
  expect(await sceneCompactHeight(page, '#/ai', 'page-ai', 'ai')).toBeCloseTo(88, 1);
  await expectNoHorizontalOverflow(page, '390 compact');

  // compact：≥720 设置/日志 96、AI 112；AI 不再用 min-height 冒充固定高度。
  await page.setViewportSize({ width: 800, height: 900 });
  expect(await sceneCompactHeight(page, '#/settings', 'page-settings')).toBeCloseTo(96, 1);
  expect(await sceneCompactHeight(page, '#/logs?tab=notify', 'page-logs')).toBeCloseTo(96, 1);
  expect(await sceneCompactHeight(page, '#/ai', 'page-ai', 'ai')).toBeCloseTo(112, 1);
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(await sceneCompactHeight(page, '#/settings', 'page-settings')).toBeCloseTo(96, 1);
  expect(await sceneCompactHeight(page, '#/logs?tab=notify', 'page-logs')).toBeCloseTo(96, 1);
  expect(await sceneCompactHeight(page, '#/ai', 'page-ai', 'ai')).toBeCloseTo(112, 1);

  // MCP full 在 1024/800 也要回到 152/144，不能被「返回资源」撑高。
  await page.setViewportSize({ width: 1024, height: 900 });
  expect(await sceneFullHeight(page, '#/mcp', 'page-mcp')).toBeCloseTo(152, 1);
  await page.setViewportSize({ width: 800, height: 900 });
  expect(await sceneFullHeight(page, '#/mcp', 'page-mcp')).toBeCloseTo(144, 1);
});

test('场景头内容装得下：7 个代表页在 390/800/1024/1440 均不裁切标题与操作', async ({ page }) => {
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  const pages = [
    ['#/', 'page-resources', '资源'],
    ['#/aggregates', 'page-aggregates', '聚合'],
    ['#/mcp', 'page-mcp', 'MCP 服务'],
    ['#/aggregates/mcp', 'page-mcp-aggregations', 'MCP 聚合'],
    ['#/settings', 'page-settings', '设置'],
    ['#/ai', 'page-ai', 'AI'],
    ['#/logs', 'page-logs', '日志'],
  ];
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 800, height: 900 },
    { width: 1024, height: 900 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    for (const [hash, testId, label] of pages) {
      await expectSceneContentInside(page, hash, testId, `${label} ${viewport.width}`);
    }
  }
});

test('1440×900：首屏可见资源卡不少于 2.1.0 基线的 7 张', async ({ page }) => {
  const resources: { id: number }[] = [];
  try {
    await loginApi(page.request);
    resources.push(...(await seedDensityResources(page.request)));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(themeInitScript('light'));
    await gotoHash(page, '#/');
    await expect(page.getByTestId('page-resources')).toBeVisible();

    const cards = page.locator('[data-testid^="card-"]');
    await expect(cards).toHaveCount(7);
    const visible = await cards.evaluateAll(
      (elements) =>
        elements.filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.top < window.innerHeight && rect.bottom > 0;
        }).length,
    );
    expect(visible, '1440 首屏 7 张资源卡可见').toBeGreaterThanOrEqual(7);

    const header = await page.locator('[data-scene-header="full"]').first().boundingBox();
    expect(header?.height ?? 0, '1440 full 场景头固定 144').toBeCloseTo(144, 1);
  } finally {
    await cleanup(page.request, resources);
  }
});

test('1440：首行 3 张不等宽纸感卡，胶囊只读 counts', async ({ page }) => {
  const resources: { id: number }[] = [];
  try {
    await loginApi(page.request);
    const prefix = `R4-T-${uniqueSuffix()}`;
    for (let index = 0; index < 3; index += 1) {
      resources.push(await createRuleResource(page.request, `${prefix}-${index}`));
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(themeInitScript('light'));
    await gotoHash(page, '#/');
    await expect(page.getByTestId('page-resources')).toBeVisible();

    const cards = page.locator(PAPER_CARD);
    await expect(cards).toHaveCount(3);
    const boxes = await Promise.all([0, 1, 2].map(async (index) => cards.nth(index).boundingBox()));
    expect(boxes.every(Boolean), '三张纸感卡可见').toBe(true);
    // 用 offsetTop 判断同排：列表入场动画的 translateY 会污染 boundingBox。
    const tops = await Promise.all(
      [0, 1, 2].map(async (index) => cards.nth(index).evaluate((element) => element.offsetTop)),
    );
    expect(Math.max(...tops) - Math.min(...tops), '首行三张同排').toBeLessThanOrEqual(2);
    expect(boxes[0]?.width ?? 0, '5/12 > 4/12').toBeGreaterThan((boxes[1]?.width ?? 0) + 20);
    expect(boxes[1]?.width ?? 0, '4/12 > 3/12').toBeGreaterThan((boxes[2]?.width ?? 0) + 20);

    const gridColumns = await cards.first().evaluate((element) => {
      const grid = element.parentElement;
      return grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0;
    });
    expect(gridColumns, '≥1200 使用 12 栅').toBe(12);

    const paper = await cards.first().evaluate((element) => {
      const style = getComputedStyle(element);
      return { backgroundImage: style.backgroundImage, boxShadow: style.boxShadow };
    });
    expect(paper.backgroundImage, '纸感卡顶部 sheen').toContain('linear-gradient');
    expect(paper.boxShadow, '纸感卡柔和阴影').not.toBe('none');

    const pill = page.locator('.sd-scene-pill');
    await expect(pill).toBeVisible();
    await expect(pill).toHaveAttribute('aria-hidden', 'true');
    await expect(pill).toContainText('3 条');
    await expect(pill).toContainText('个结果');
    const pointerEvents = await pill.evaluate((element) => getComputedStyle(element).pointerEvents);
    expect(pointerEvents, '状态胶囊只读，不拦截点击').toBe('none');
  } finally {
    await cleanup(page.request, resources);
  }
});

test('登录浅色 1440：粒子 canvas 启用且在背景层', async ({ page }) => {
  await openLogin(page, { width: 1440, height: 900 }, 'light');
  const host = page.locator('[data-sd-particle-state]').first();
  await expect(host).toHaveAttribute('data-sd-particle-state', 'on');
  await expect(page.getByTestId('warm-particles')).toBeVisible();
  const stats = await host.evaluate((element) => {
    const canvas = element.querySelector('canvas');
    return {
      pointerEvents: getComputedStyle(element).pointerEvents,
      cssWidth: element.clientWidth,
      pixelWidth: canvas?.width ?? 0,
    };
  });
  expect(stats.pointerEvents, '粒子层不拦事件').toBe('none');
  expect(stats.pixelWidth, 'DPR ≤2').toBeLessThanOrEqual(stats.cssWidth * 2 + 1);
});

test('登录深色 1440：无粒子 canvas', async ({ page }) => {
  await openLogin(page, { width: 1440, height: 900 }, 'dark');
  const host = page.locator('[data-sd-particle-state]').first();
  await expect(host).toHaveAttribute('data-sd-particle-state', 'off');
  expect(await page.getByTestId('warm-particles').count()).toBe(0);
});

test('登录 reduced-motion：粒子关闭', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openLogin(page, { width: 1440, height: 900 }, 'light');
  const host = page.locator('[data-sd-particle-state]').first();
  await expect(host).toHaveAttribute('data-sd-particle-state', 'off');
  expect(await page.getByTestId('warm-particles').count()).toBe(0);
});

test('登录 390：粒子关闭', async ({ page }) => {
  await openLogin(page, { width: 390, height: 844 }, 'light');
  const host = page.locator('[data-sd-particle-state]').first();
  await expect(host).toHaveAttribute('data-sd-particle-state', 'off');
  expect(await page.getByTestId('warm-particles').count()).toBe(0);
});

test('特效不劫持滚动：body 不锁、可滚动、返回与卡片操作正常', async ({ page }) => {
  const resources: { id: number }[] = [];
  try {
    await loginApi(page.request);
    const prefix = `R4-T-${uniqueSuffix()}`;
    for (let index = 0; index < 6; index += 1) {
      resources.push(await createRuleResource(page.request, `${prefix}-${index}`));
    }
    await page.setViewportSize({ width: 1440, height: 600 });
    await page.addInitScript(themeInitScript('light'));
    await gotoHash(page, '#/');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await expect(page.locator(PAPER_CARD)).toHaveCount(6);

    const scroll = await page.evaluate(() => {
      window.scrollTo(0, 400);
      const bodyStyle = getComputedStyle(document.body);
      return {
        scrollY: window.scrollY,
        bodyOverflow: bodyStyle.overflow,
        scrollSnap: getComputedStyle(document.documentElement).scrollSnapType,
        hash: window.location.hash,
      };
    });
    expect(scroll.scrollY, '页面可正常滚动').toBeGreaterThan(300);
    expect(scroll.bodyOverflow, '不锁 body').not.toBe('hidden');
    expect(scroll.scrollSnap, '不做滚动吸附').toBe('none');
    expect(scroll.hash, '滚动不改路由').toBe('#/');

    // 聚光层 pointer-events:none，卡片菜单仍可点击。
    await page.getByTestId(`action-more-resource-${resources[0].id}`).click();
    await expect(page.getByRole('menuitem').first()).toBeVisible();
    await page.keyboard.press('Escape');

    await gotoHash(page, '#/mcp');
    await expect(page.getByTestId('page-mcp')).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('page-resources')).toBeVisible();
  } finally {
    await cleanup(page.request, resources);
  }
});
