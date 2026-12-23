import { expect, test, type Page } from '../helpers/playwright';
import { gotoHash, loginApi, themeInitScript } from '../helpers/e2e-helpers';

/*
 * AI 聚合列表页像素锚点（01 AC-04 / 02 §13.2）：
 * 2 视口 × 2 主题 = 4 张入库基线。固定夹具通过 API 路由 stub 注入，
 * 避免随机 slug / 相对时间导致基线漂移；只动 AI 列表，其他页面锚点不变。
 */

type Theme = 'light' | 'dark';

const VIEWPORTS = [
  { key: '1280x800', width: 1280, height: 800 },
  { key: '390x844', width: 390, height: 844 },
] as const;

function fixedUpdatedAt() {
  // <10s → formatRelative 输出「刚刚」，不随运行时间漂移。
  return new Date(Date.now() - 1000).toISOString();
}

interface AnchorAggregate {
  id: number;
  slug: string;
  name: string;
  mode: 'primary_backup' | 'regular';
  targets: Array<Record<string, unknown>>;
  stats: Record<string, unknown>;
}

function aggregateRecord(input: AnchorAggregate, updatedAt: string) {
  return {
    id: input.id,
    slug: input.slug,
    name: input.name,
    kind: 'ai',
    collection: '',
    config: { mode: input.mode, targets: input.targets, scene: 'all' },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    cachedAt: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
    subscriptions: [],
    publicPath: `/ai/${input.slug}`,
    stats: input.stats,
    ruleCount: 0,
    cachedBytes: 0,
  };
}

function primaryTargets() {
  return [
    {
      resourceId: 9201,
      model: 'gpt-5',
      type: 'chat',
      mapping: 'family-chat',
      priority: 20,
      weight: 10,
    },
    {
      resourceId: 9202,
      model: 'claude-5',
      type: 'chat',
      mapping: 'family-backup',
      priority: 10,
      weight: 10,
    },
  ];
}

function regularTargets() {
  return [
    {
      resourceId: 9201,
      model: 'gpt-5',
      type: 'chat',
      mapping: 'family-chat',
      priority: 10,
      weight: 60,
    },
    {
      resourceId: 9201,
      model: 'text-embed-3',
      type: 'embedding',
      mapping: 'family-embed',
      priority: 10,
      weight: 30,
    },
    {
      resourceId: 9202,
      model: 'claude-5',
      type: 'chat',
      mapping: 'family-backup',
      priority: 10,
      weight: 10,
    },
  ];
}

function aggregateList() {
  const updatedAt = fixedUpdatedAt();
  return {
    data: [
      aggregateRecord(
        {
          id: 9101,
          slug: 'ai-anchor-primary',
          name: '家庭 AI 聚合',
          mode: 'primary_backup',
          targets: primaryTargets(),
          stats: { targets: 2, names: 2, healthy: 1, hasAccessToken: true },
        },
        updatedAt,
      ),
      aggregateRecord(
        {
          id: 9102,
          slug: 'ai-anchor-regular',
          name: '备用 AI 聚合',
          mode: 'regular',
          targets: regularTargets(),
          stats: { targets: 3, names: 3, healthy: 2, hasAccessToken: true },
        },
        updatedAt,
      ),
    ],
    pagination: { page: 1, pageSize: 50, total: 2, totalPages: 1, hasMore: false },
    meta: {
      formats: [],
      stats: {
        total: 2,
        enabled: 2,
        protected: 0,
        expired: 0,
        kinds: { substore: 0, rules: 0, tvbox: 0, ai: 2, book_source: 0, profile: 0, file: 0 },
      },
    },
  };
}

function resourceBase() {
  return {
    slug: '',
    ruleType: '',
    behavior: '',
    format: '',
    interval: 0,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: true,
    sourceInterval: 21600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    tvbox: null,
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    stats: {},
  };
}

function modelRow(model: string, mappings: string[], type: string) {
  return { model, mappings, enabled: true, type, endpoints: [] };
}

function modelResource(input: {
  id: number;
  slug: string;
  name: string;
  model: string;
  models: unknown[];
  auth: 'none' | 'auto';
}) {
  return {
    ...resourceBase(),
    id: input.id,
    slug: input.slug,
    name: input.name,
    kind: 'ai_model',
    enabled: true,
    ai: {
      protocol: 'anthropic',
      endpoints: [],
      baseUrl: '',
      model: input.model,
      models: input.models,
      modelType: 'chat',
      auth: input.auth,
      hasKey: false,
    },
  };
}

function resourceList() {
  return {
    data: [
      modelResource({
        id: 9201,
        slug: 'ai-anchor-model-a',
        name: '家庭模型渠道',
        model: 'gpt-5',
        auth: 'none',
        models: [
          modelRow('gpt-5', ['family-chat', 'family-chat-fast'], 'chat'),
          modelRow('text-embed-3', ['family-embed'], 'embedding'),
        ],
      }),
      modelResource({
        id: 9202,
        slug: 'ai-anchor-model-b',
        name: '备用渠道',
        model: 'claude-5',
        auth: 'auto',
        models: [modelRow('claude-5', ['family-backup'], 'chat')],
      }),
    ],
    pagination: { page: 1, pageSize: 50, total: 2, totalPages: 1, hasMore: false },
    meta: {
      stats: {
        total: 2,
        enabled: 2,
        disabled: 0,
        thirdParty: 0,
        kinds: { rules: 0, tvbox_json: 0, legado_book_source: 0, opml: 0, raw: 0, ai_model: 2 },
        ruleTypes: { proxy: 0, replace: 0, toc: 0 },
        aiTypes: {
          chat: 2,
          embedding: 2,
          rerank: 0,
          tts: 0,
          asr: 0,
          image: 0,
          video: 0,
          moderation: 0,
        },
        aiEnabled: { all: 2, on: 2, off: 0 },
      },
    },
  };
}

async function stubAiListApis(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/aggregates(\?.*)?$/, (route) =>
    route.fulfill({ json: aggregateList() }),
  );
  await page.route(/\/api\/v1\/resources(\?.*)?$/, (route) =>
    route.fulfill({ json: resourceList() }),
  );
  await page.route(/\/api\/v1\/mcp\/aggregations(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        data: [],
        pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
        meta: {
          baseUrl: '',
          urlSource: 'relative',
          publicUrlAvailable: false,
          warning: null,
          configuredInvalid: false,
          aggregationCount: 0,
          stats: { total: 0, enabled: 0, expired: 0, protected: 0 },
        },
      },
    }),
  );
  await page.route(/\/api\/v1\/subscriptions\/overview$/, (route) =>
    route.fulfill({
      json: {
        data: {
          configured: false,
          reachable: false,
          collections: [],
          subscriptions: [],
          error: '',
        },
      },
    }),
  );
  await page.route(/\/api\/v1\/subscriptions(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        data: [],
        pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
      },
    }),
  );
}

test.use({ reducedMotion: 'reduce' });

async function expectStableFrame(page: Page, theme: Theme, width: number, height: number) {
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  const reducedMotion = await page.evaluate(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  expect(reducedMotion).toBe(true);
  const fonts = await page.evaluate(() => document.fonts.ready.then(() => document.fonts.status));
  expect(fonts).toBe('loaded');
  await page.evaluate(() => window.scrollTo(0, 0));
  const frame = await page.evaluate(() => ({
    scrollY: window.scrollY,
    width: window.innerWidth,
    height: window.innerHeight,
    scrollerTop: (() => {
      const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
      if (!scroller) return null;
      scroller.scrollTop = 0;
      return scroller.scrollTop;
    })(),
  }));
  expect(frame.scrollY).toBe(0);
  expect(frame.scrollerTop === null || frame.scrollerTop === 0).toBe(true);
  expect(frame.width).toBe(width);
  expect(frame.height).toBe(height);
}

for (const viewport of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`AI 聚合列表 ${viewport.key} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.addInitScript(themeInitScript(theme));
      await loginApi(page.request);
      await stubAiListApis(page);
      await gotoHash(page, '#/aggregates?kind=ai');
      await expect(page.getByTestId('page-aggregates')).toBeVisible();
      await expect(page.getByTestId('ai-aggregates-overview')).toBeVisible();
      await expect(page.getByTestId('card-ai-9101')).toBeVisible();
      await expect(page.getByTestId('card-ai-9102')).toBeVisible();
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await expectStableFrame(page, theme, viewport.width, viewport.height);
      await expect(page).toHaveScreenshot(`ai-aggregates-${viewport.key}-${theme}.png`, {
        animations: 'disabled',
        caret: 'hide',
      });
    });
  }
}
