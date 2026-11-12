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

/* 生产同态 F-UI-2：AI 模型同时配置四个内置对话端点和两条长自定义端点，endpoint 徽标必然超宽。 */
const LONG_ENDPOINTS = [
  { type: 'anthropic', path: '/v1/messages', method: 'POST' },
  { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  { type: 'openai-response', path: '/v1/responses', method: 'POST' },
  { type: 'openai-response-compact', path: '/v1/responses/compact', method: 'POST' },
  { type: 'r4-long-endpoint-gateway-primary', path: '/v1/chat/completions', method: 'POST' },
  {
    type: 'r4-long-endpoint-gateway-failover-backup',
    path: '/v1/responses',
    method: 'POST',
  },
];
const LONG_ENDPOINT_LABEL =
  'Anthropic / Chat / Responses / Responses Compact / r4-long-endpoint-gateway-primary / r4-long-endpoint-gateway-failover-backup';

async function seedLongEndpointAiModels(
  request: Page['request'],
  count: number,
): Promise<{ prefix: string; resources: { id: number }[] }> {
  const prefix = `R4-LONG-${uniqueSuffix()}`;
  const suffix = uniqueSuffix().replaceAll('-', '').slice(-8);
  const resources: { id: number }[] = [];
  for (let index = 0; index < count; index += 1) {
    resources.push(
      await createResource(request, {
        name: `${prefix}-AI模型-${index}`,
        slug: `r4l${suffix}${index}`,
        kind: 'ai_model',
        ai: {
          modelType: 'chat',
          model: 'r4-long-endpoint-model',
          baseUrl: 'https://api.example.com/v1',
          auth: 'none',
          allowPrivate: true,
          endpoints: LONG_ENDPOINTS,
        },
        enabled: true,
      }),
    );
  }
  return { prefix, resources };
}

async function readAiModelSetting(request: Page['request']): Promise<string> {
  const response = await request.get(`${BASE_PATH}/api/settings`);
  expect(response.status()).toBe(200);
  const payload = (await response.json()) as { settings: { aiModel?: string } };
  return payload.settings.aiModel ?? '';
}

async function writeAiSettings(
  request: Page['request'],
  aiApiKey: string,
  aiModel: string,
): Promise<void> {
  const response = await request.put(`${BASE_PATH}/api/settings`, {
    data: { aiApiKey, aiModel },
  });
  expect(response.status(), await response.text()).toBe(200);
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

  // 其余 full 代表页 390 同档 128；MCP 类型筛选沿用聚合场景头；MCP「返回资源」必须保留且不独占一行。
  expect(await sceneFullHeight(page, '#/aggregates', 'page-aggregates')).toBeCloseTo(128, 1);
  expect(await sceneFullHeight(page, '#/aggregates?kind=mcp', 'page-aggregates')).toBeCloseTo(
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

test('场景头内容装得下：代表页在 390/800/1024/1440 均不裁切标题与操作', async ({ page }) => {
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  const pages = [
    ['#/', 'page-resources', '资源'],
    ['#/aggregates', 'page-aggregates', '聚合'],
    ['#/mcp', 'page-mcp', 'MCP 服务'],
    ['#/aggregates?kind=mcp', 'page-aggregates', '聚合 MCP 筛选'],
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

async function waitForCardsSettled(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('article[data-testid^="card-"]')).every((element) => {
      const transform = getComputedStyle(element).transform;
      return transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)';
    }),
  );
}

interface CardRect {
  top: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
}

async function readCardRects(page: Page): Promise<CardRect[]> {
  return page.locator('article[data-testid^="card-"]').evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        width: rect.width,
        height: rect.height,
      };
    }),
  );
}

test('1440×900：等宽网格首行 3 张完整，第 2 行顶部露出 ≥8px', async ({ page }) => {
  const resources: { id: number }[] = [];
  try {
    await loginApi(page.request);
    resources.push(...(await seedDensityResources(page.request)));
    // 补第 7 张同型资源：只记录露头高度（P1），不参与首屏 P0 判定。
    resources.push(
      await createResource(page.request, {
        name: `R4-T-${uniqueSuffix()}-密度补位`,
        slug: `r4x${uniqueSuffix().replaceAll('-', '').slice(-8)}`,
        kind: 'raw',
        content: 'R4-T raw\n',
        enabled: true,
      }),
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(themeInitScript('light'));
    await gotoHash(page, '#/');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await expect(page.locator('article[data-testid^="card-"]')).toHaveCount(8);
    await waitForCardsSettled(page);

    const rects = await readCardRects(page);
    const widths = rects.map((rect) => rect.width);
    expect(Math.max(...widths) - Math.min(...widths), '同断点等宽').toBeLessThanOrEqual(1);
    for (const rect of rects) {
      expect(rect.height, '≥1200 卡片高度 ≥200px').toBeGreaterThanOrEqual(199.5);
    }
    const rows = [...new Set(rects.map((rect) => Math.round(rect.top)))].sort((a, b) => a - b);
    expect(rows.length, '8 张卡至少 2 整行').toBeGreaterThanOrEqual(2);
    const firstRow = rects.filter((rect) => Math.round(rect.top) === rows[0]);
    const secondRow = rects.filter((rect) => Math.round(rect.top) === rows[1]);
    expect(firstRow).toHaveLength(3);
    expect(secondRow).toHaveLength(3);
    const footer = await page.getByTestId('shell-footer').boundingBox();
    expect(footer, '固定页脚可见').toBeTruthy();
    const footerTop = footer?.y ?? 0;
    // 2.4.0 固定 240px 卡高：首行完整可见；第 2 行只要求顶部露出 ≥8px（AC-H3 P1），
    // 第 2 行底部可延伸到页脚下方，页面纵向滚动仍是允许的。
    const firstRowBottom = Math.max(...firstRow.map((rect) => rect.bottom));
    expect(firstRowBottom, '首行 3 张完整可见').toBeLessThanOrEqual(footerTop - 8);
    const secondRowTop = Math.min(...secondRow.map((rect) => rect.top));
    expect(footerTop - secondRowTop, '第 2 行顶部露出 ≥8px').toBeGreaterThanOrEqual(8);
    expect(footerTop + (footer?.height ?? 0), '桌面页脚贴视口底').toBeCloseTo(900, 0);

    const header = await page.locator('[data-scene-header="full"]').first().boundingBox();
    expect(header?.height ?? 0, '1440 full 场景头固定 144').toBeCloseTo(144, 1);
  } finally {
    await cleanup(page.request, resources);
  }
});

async function assertScenePillReadOnly(page: Page): Promise<void> {
  const pill = page.locator('.sd-scene-pill');
  await expect(pill).toBeVisible();
  await expect(pill).toHaveAttribute('aria-hidden', 'true');
  await expect(pill).toContainText('3 条');
  await expect(pill).toContainText('个结果');
  const pointerEvents = await pill.evaluate((element) => getComputedStyle(element).pointerEvents);
  expect(pointerEvents, '状态胶囊只读，不拦截点击').toBe('none');

  // 2.4.0：胶囊移入 meta 行内，不再绝对定位覆盖场景头操作按钮。
  const pillBox = await pill.boundingBox();
  const actionsBox = await page.locator('.sd-scene-actions').first().boundingBox();
  expect(pillBox, '状态胶囊可量测').toBeTruthy();
  expect(actionsBox, '场景头操作区可量测').toBeTruthy();
  if (pillBox && actionsBox) {
    const overlapWidth =
      Math.min(pillBox.x + pillBox.width, actionsBox.x + actionsBox.width) -
      Math.max(pillBox.x, actionsBox.x);
    const overlapHeight =
      Math.min(pillBox.y + pillBox.height, actionsBox.y + actionsBox.height) -
      Math.max(pillBox.y, actionsBox.y);
    const overlapArea = Math.max(0, overlapWidth) * Math.max(0, overlapHeight);
    expect(overlapArea, '胶囊与操作按钮矩形零交集').toBe(0);
  }
}

test('1440：首行 3 张等宽等高纸感卡，胶囊只读 counts', async ({ page }) => {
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
    await expect(page.locator(PAPER_CARD)).toHaveCount(3);
    await waitForCardsSettled(page);

    const rects = await readCardRects(page);
    expect(rects).toHaveLength(3);
    const widths = rects.map((rect) => rect.width);
    const heights = rects.map((rect) => rect.height);
    const tops = rects.map((rect) => rect.top);
    expect(Math.max(...widths) - Math.min(...widths), '三张等宽').toBeLessThanOrEqual(1);
    expect(Math.max(...heights) - Math.min(...heights), '三张等高').toBeLessThanOrEqual(1);
    expect(Math.max(...tops) - Math.min(...tops), '首行三张同排').toBeLessThanOrEqual(1);

    const gridColumns = await page
      .locator('[data-testid="resources-grid"]')
      .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
    expect(gridColumns, '≥1200 使用 3 列等宽网格').toBe(3);

    const paper = await page
      .locator(PAPER_CARD)
      .first()
      .evaluate((element) => {
        const style = getComputedStyle(element);
        return { backgroundImage: style.backgroundImage, boxShadow: style.boxShadow };
      });
    expect(paper.backgroundImage, '纸感卡顶部 sheen').toContain('linear-gradient');
    expect(paper.boxShadow, '纸感卡柔和阴影').not.toBe('none');

    await assertScenePillReadOnly(page);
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
    // 2.3.1 起卡片高度收敛，1440×600 的 6 张卡最大可滚动约 240px；只验证窗口确实可滚。
    expect(scroll.scrollY, '页面可正常滚动').toBeGreaterThan(200);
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

interface AiHeaderGeometry {
  headerTop: number;
  headerBottom: number;
  rowHeight: number;
  titleTop: number;
  titleBottom: number;
  titleWidth: number;
  titleHeight: number;
  titleScrollWidth: number;
  titleClientWidth: number;
  titleText: string;
  titleFontSize: string;
  titleLineHeight: string;
  titleLines: number;
  innerOverflow: number;
  outOfBounds: { tag: string; name: string; topGap: number; bottomGap: number }[];
  whiteSpace: string;
}

async function measureAiCompactHeader(page: Page): Promise<AiHeaderGeometry | null> {
  return page
    .locator('[data-scene-header="compact"][data-scene-size="ai"]')
    .first()
    .evaluate((element) => {
      const h1 = element.querySelector('h1');
      const row = element.querySelector('.sd-header-row');
      const inner = element.querySelector('.sd-scene-inner');
      const bounds = element.getBoundingClientRect();
      const title = h1?.getBoundingClientRect();
      if (!h1 || !row || !inner || !title) return null;
      const style = getComputedStyle(h1);
      const range = document.createRange();
      range.selectNodeContents(h1);
      const outOfBounds: AiHeaderGeometry['outOfBounds'] = [];
      const nodes: Element[] = [
        h1,
        ...(element.querySelector('.sd-scene-actions')
          ? [element.querySelector('.sd-scene-actions') as Element]
          : []),
        ...element.querySelectorAll('button'),
      ];
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        const topGap = rect.top - bounds.top;
        const bottomGap = rect.bottom - bounds.bottom;
        if (topGap < -0.5 || bottomGap > 0.5) {
          outOfBounds.push({
            tag: node.tagName.toLowerCase(),
            name: node.getAttribute('aria-label') || (node.textContent || '').trim(),
            topGap: +topGap.toFixed(2),
            bottomGap: +bottomGap.toFixed(2),
          });
        }
      }
      return {
        headerTop: bounds.top,
        headerBottom: bounds.bottom,
        rowHeight: row.getBoundingClientRect().height,
        titleTop: title.top,
        titleBottom: title.bottom,
        titleWidth: title.width,
        titleHeight: title.height,
        titleScrollWidth: h1.scrollWidth,
        titleClientWidth: h1.clientWidth,
        titleText: (h1.textContent || '').trim(),
        titleFontSize: style.fontSize,
        titleLineHeight: style.lineHeight,
        titleLines: range.getClientRects().length,
        innerOverflow: inner.scrollHeight - inner.clientHeight,
        outOfBounds,
        whiteSpace: style.whiteSpace,
      };
    });
}

function expectAiCompactGeometry(geometry: AiHeaderGeometry | null): void {
  expect(geometry, '场景头几何可量测').toBeTruthy();
  if (!geometry) return;
  expect(geometry.titleText, 'h1 保持「AI 助手」').toBe('AI 助手');
  expect(geometry.titleLines, 'h1 单行（Range 行数）').toBe(1);
  expect(geometry.titleFontSize, 'h1 字号未缩小').toBe('26px');
  expect(geometry.titleLineHeight, 'h1 行高未缩小').toBe('31.2px');
  expect(geometry.titleTop, 'h1 不越过场景头顶部').toBeGreaterThanOrEqual(geometry.headerTop - 0.5);
  expect(geometry.titleBottom, 'h1 不越过场景头底部').toBeLessThanOrEqual(
    geometry.headerBottom + 0.5,
  );
  expect(geometry.titleWidth, 'h1 横向排布，不是竖排').toBeGreaterThan(geometry.titleHeight);
  expect(geometry.whiteSpace, 'h1 单行不换行').toBe('nowrap');
  expect(geometry.titleScrollWidth, 'h1 未被横向裁切').toBeLessThanOrEqual(
    geometry.titleClientWidth + 1,
  );
  expect(geometry.rowHeight, 'header row 不撑破 88px').toBeLessThanOrEqual(88);
  expect(geometry.innerOverflow, '.sd-scene-inner 不溢出').toBeLessThanOrEqual(1);
  expect(geometry.outOfBounds, '标题与操作都在 header 内').toEqual([]);
}

/** <720：长模型名 detail 视觉隐藏（title 仍保留），状态文字与两个操作仍可见、可访问。 */
async function expectAiHeaderActions(page: Page, modelName: string) {
  await expect(page.getByText(modelName, { exact: false })).toBeHidden();
  const clear = page.getByRole('button', { name: '清空对话' });
  await expect(clear).toBeVisible();
  await expect(clear).toHaveAttribute('title', '还没有对话记录');
  const settingsButton = page.getByRole('button', { name: 'AI 设置' });
  await expect(settingsButton).toBeVisible();
  await expect(settingsButton).toHaveAttribute('title', '打开 AI 设置');
  await settingsButton.click();
  await expect(page.getByTestId('dialog-ai-settings')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dialog-ai-settings')).toBeHidden();
  return { clear, settingsButton };
}

/*
 * F-UI-1 生产同态：AI 已配置（长模型名 detail）+ 状态灯 + 2 个操作按钮。
 * 390 下 compact AI 场景头必须固定 88px，标题单行完整可见，状态与操作仍可访问。
 */
test('390 AI 已配置：场景头 88px、标题不竖排不越界、状态与操作可访问', async ({ page }) => {
  await loginApi(page.request);
  const originalModel = await readAiModelSetting(page.request);
  const modelName = `R4-T-ai-model-${uniqueSuffix()}-deepseek-v4-reasoner-preview-2026`;
  try {
    await writeAiSettings(page.request, `r4-e2e-fake-ai-key-${uniqueSuffix()}`, modelName);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(themeInitScript('light'));
    await gotoHash(page, '#/ai');
    await expect(page.getByTestId('page-ai')).toBeVisible();
    const statusLabel = page.locator('[data-scene-header]').getByText('已配置', { exact: true });
    await expect(statusLabel).toBeVisible();

    const header = page.locator('[data-scene-header="compact"][data-scene-size="ai"]').first();
    expect((await header.boundingBox())?.height ?? 0, '390 AI compact 固定 88').toBeCloseTo(88, 1);
    expectAiCompactGeometry(await measureAiCompactHeader(page));

    const { clear, settingsButton } = await expectAiHeaderActions(page, modelName);
    await expectSceneContentInside(page, '#/ai', 'page-ai', 'AI 390（已配置）');
    await expectNoHorizontalOverflow(page, '390 AI 已配置');

    // ≥720：现有文案、状态 detail 与 112px 档位保持不变。
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(page.getByText(modelName, { exact: false })).toBeVisible();
    expect((await header.boundingBox())?.height ?? 0, '800 AI compact 固定 112').toBeCloseTo(
      112,
      1,
    );
    await expect(clear).toBeVisible();
    await expect(settingsButton).toBeVisible();
  } finally {
    await writeAiSettings(page.request, '', originalModel);
    expect(await readAiModelSetting(page.request), 'AI 模型设置已恢复').toBe(originalModel);
  }
});

async function expectEndpointMetaContained(page: Page, resources: { id: number }[]): Promise<void> {
  const escapedLabel = LONG_ENDPOINT_LABEL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const resource of resources) {
    const card = page.getByTestId(`card-ai_model-${resource.id}`);
    await expect(card).toBeVisible();
    const meta = card.locator('.sd-card-meta');
    await expect(meta).toBeVisible();
    await expect(meta).toHaveAttribute('title', new RegExp(escapedLabel));
    const metrics = await meta.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const cardRect = element.closest('article')?.getBoundingClientRect();
      const label = element.querySelector('span.truncate');
      const labelStyle = label ? getComputedStyle(label) : null;
      return {
        left: rect.left,
        right: rect.right,
        cardLeft: cardRect?.left ?? Number.NaN,
        cardRight: cardRect?.right ?? Number.NaN,
        truncated: label ? label.scrollWidth > label.clientWidth + 1 : false,
        whiteSpace: labelStyle?.whiteSpace ?? '',
        textOverflow: labelStyle?.textOverflow ?? '',
        text: (element.textContent || '').trim(),
      };
    });
    expect(metrics.left, '元信息行左边界在卡片内').toBeGreaterThanOrEqual(metrics.cardLeft - 0.5);
    expect(metrics.right, '元信息行右边界在卡片内').toBeLessThanOrEqual(metrics.cardRight + 0.5);
    expect(metrics.truncated, '长 endpoint 文案被截断而非撑破').toBe(true);
    expect(metrics.whiteSpace, '元信息单行').toBe('nowrap');
    expect(metrics.textOverflow, '元信息省略号').toBe('ellipsis');
    expect(metrics.text).toContain(LONG_ENDPOINT_LABEL);
  }
}

/** 统一标准卡：390/1440 的 article padding 必须只有一种密度。 */
async function aiCardPaddings(page: Page): Promise<Set<number>> {
  const paddings = await page
    .locator('article[data-testid^="card-ai_model-"]')
    .evaluateAll((elements) =>
      elements.map((element) => Math.round(parseFloat(getComputedStyle(element).paddingTop))),
    );
  return new Set(paddings);
}

/*
 * F-UI-2 生产同态：加载全量 AI 模型卡，长 endpoint 文案在元信息行内单行截断，不得撑破卡片/页面。
 * 2.4.0 起 endpoint 不再单独出徽标，合并进 `.sd-card-meta`。
 */
test('390/1440 长 endpoint AI 模型卡：元信息行内截断，页面无横向溢出', async ({ page }) => {
  let seeded: Awaited<ReturnType<typeof seedLongEndpointAiModels>> | null = null;
  try {
    await loginApi(page.request);
    seeded = await seedLongEndpointAiModels(page.request, 4);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(themeInitScript('light'));
    await gotoHash(page, `#/?q=${encodeURIComponent(seeded.prefix)}`);
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await expect(page.locator('article[data-testid^="card-ai_model-"]')).toHaveCount(4);
    expect((await aiCardPaddings(page)).size, '390 单一标准卡').toBe(1);
    await expectEndpointMetaContained(page, seeded.resources);
    await expectNoHorizontalOverflow(page, '390 长 endpoint 资源');

    // ≥1200 三列等宽：所有卡仍是同一标准卡，长徽标同样不得溢出。
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('article[data-testid^="card-ai_model-"]')).toHaveCount(4);
    expect((await aiCardPaddings(page)).size, '1440 单一标准卡').toBe(1);
    await expectEndpointMetaContained(page, seeded.resources);
    await expectNoHorizontalOverflow(page, '1440 长 endpoint 资源');
  } finally {
    if (seeded) await cleanup(page.request, seeded.resources);
  }
});
