import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  cleanupFixtures,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  captureShot,
  ensureVisualDir,
  browserVersion,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 02 §9.2 截图基线：16 个页面组 × 3 视口 × 2 主题 >= 96 张，
 * 另加 12 张状态图（见 r1-states.spec.ts）。截图全部使用临时 DATA_DIR 中的测试对象。
 */

const PREFIX = `R1-T-V-${uniqueSuffix()}-`;
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 900, height: 900 },
  { width: 1440, height: 900 },
] as const;
const THEMES = ['dark', 'light'] as const;

let api: APIRequestContext;
let fixtures: Fixtures;
let version = 'unknown';

test.beforeAll(async ({ playwright, baseURL, browser }) => {
  api = await playwright.request.newContext({ baseURL });
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
  version = await browserVersion(browser);
  ensureVisualDir();
});

test.afterAll(async () => {
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

interface GroupOptions {
  login?: boolean;
  route: (fx: Fixtures) => string;
  ready: (page: Page) => Promise<void>;
  prepare?: (page: Page, fx: Fixtures) => Promise<void>;
}

function visualGroup(group: string, fixture: string, options: GroupOptions) {
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      test(`${group} ${theme} ${viewport.width}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.addInitScript(themeInitScript(theme));
        if (!options.login) await loginApi(page.request);
        const route = options.route(fixtures);
        await gotoHash(page, route);
        await options.ready(page);
        if (options.prepare) await options.prepare(page, fixtures);
        await captureShot(
          page,
          {
            group,
            theme,
            viewport,
            route: route.startsWith('#/services') ? '#/services/family' : route,
            fixture,
            browserVersion: version,
          },
          `${group.toLowerCase()}-${theme}-${viewport.width}`,
        );
      });
    }
  }
}

test.describe('截图基线 A（G01-G06）', () => {
  visualGroup('G01', '未登录', {
    login: true,
    route: () => '#/login',
    ready: async (page) => {
      await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
    },
  });
  visualGroup('G02', '资源列表全部', {
    route: () => '#/',
    ready: async (page) => {
      await expect(page.getByTestId('page-resources')).toBeVisible();
    },
  });
  visualGroup('G03', '规则与子筛选', {
    route: () => '#/rules/proxy',
    ready: async (page) => {
      await expect(page.getByTestId('page-resources')).toBeVisible();
      await expect(page.getByTestId('filter-rule-proxy')).toBeVisible();
    },
  });
  visualGroup('G04', '规则编辑器', {
    route: (fx) => `#/r/${fx.ruleProxy.id}`,
    ready: async (page) => {
      await expect(page.getByTestId('page-editor')).toBeVisible();
      await expect(page.getByTestId('editor-codemirror')).toBeVisible();
    },
  });
  visualGroup('G05', 'OPML 编辑器', {
    route: (fx) => `#/r/${fx.opml.id}`,
    ready: async (page) => {
      await expect(page.getByTestId('page-opml')).toBeVisible();
    },
  });
  visualGroup('G06', '聚合列表全部', {
    route: () => '#/aggregates',
    ready: async (page) => {
      await expect(page.getByTestId('page-aggregates')).toBeVisible();
    },
  });
});

test.describe('截图基线 B（G07-G13）', () => {
  visualGroup('G07', '新建聚合并选择 AI 类型', {
    route: () => '#/aggregates',
    ready: async (page) => {
      await expect(page.getByTestId('page-aggregates')).toBeVisible();
    },
    prepare: async (page) => {
      await page.getByTestId('action-new-aggregate').click();
      await page.getByTestId('type-option-ai').click();
      await expect(page.getByTestId('dialog-aggregate')).toBeVisible();
      await expect(page.getByTestId('dialog-aggregate')).toContainText('新建 AI 聚合');
    },
  });
  visualGroup('G08', 'AI 聚合接入信息（掩码态）', {
    route: () => '#/aggregates?kind=ai',
    ready: async (page) => {
      await expect(page.getByTestId('page-aggregates')).toBeVisible();
    },
    prepare: async (page, fx) => {
      const card = page.getByTestId(`card-ai-${fx.aggAi.id}`);
      await card.getByRole('button', { name: /接入信息/ }).click();
      const gateway = page.getByRole('dialog').filter({ hasText: 'Base URL' });
      await expect(gateway).toBeVisible();
      await expect(gateway).not.toContainText(fx.aggAi.accessToken);
    },
  });
  visualGroup('G09', '整包编辑器', {
    route: (fx) => `#/profile/${fx.aggProfile.id}`,
    ready: async (page) => {
      await expect(page.getByTestId('page-profile')).toBeVisible();
    },
  });
  visualGroup('G10', 'MCP 页', {
    route: () => '#/mcp',
    ready: async (page) => {
      await expect(page.getByTestId('page-mcp')).toBeVisible();
    },
  });
});

test.describe('截图基线 C（G11-G13）', () => {
  visualGroup('G11', 'MCP Token 管理（掩码态）', {
    route: () => '#/mcp',
    ready: async (page) => {
      await expect(page.getByTestId('page-mcp')).toBeVisible();
    },
    prepare: async (page) => {
      await page
        .getByTestId('mcp-builtin-card')
        .getByRole('button', { name: 'Token', exact: true })
        .click();
      await expect(page.getByTestId('dialog-mcp-token')).toBeVisible();
      await expect(page.getByTestId('dialog-mcp-token')).toBeVisible();
    },
  });
  visualGroup('G12', '日志/流量', {
    route: () => '#/logs',
    ready: async (page) => {
      await expect(page.getByTestId('page-logs')).toBeVisible();
    },
  });
  visualGroup('G13', '日志/AI 用量', {
    route: () => '#/logs?tab=ai',
    ready: async (page) => {
      await expect(page.getByTestId('page-logs')).toBeVisible();
    },
  });
});

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`G14 ${theme} ${viewport.width} 访问/操作/通知`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.addInitScript(themeInitScript(theme));
      await loginApi(page.request);
      for (const [tab, label] of [
        ['access', '访问日志'],
        ['audit', '操作日志'],
        ['notify', '通知记录'],
      ] as const) {
        await gotoHash(page, `#/logs?tab=${tab}`);
        await expect(page.getByTestId('page-logs')).toBeVisible();
        await captureShot(
          page,
          {
            group: 'G14',
            theme,
            viewport,
            route: `#/logs?tab=${tab}`,
            fixture: label,
            browserVersion: version,
          },
          `g14-${tab}-${theme}-${viewport.width}`,
        );
      }
    });
  }
}

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`G15 ${theme} ${viewport.width} 家庭/客户端`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.addInitScript(themeInitScript(theme));
      await loginApi(page.request);
      for (const [route, name] of [
        ['#/services/family', 'family'],
        ['#/services/clients', 'clients'],
      ] as const) {
        await gotoHash(page, route);
        await expect(page.getByTestId('page-services')).toBeVisible();
        await captureShot(
          page,
          {
            group: 'G15',
            theme,
            viewport,
            route,
            fixture: name,
            browserVersion: version,
          },
          `g15-${name}-${theme}-${viewport.width}`,
        );
      }
    });
  }
}

for (const theme of THEMES) {
  // 每个主题独立 test/上下文：同一 page 重复 goto 相同 hash 不会重建文档，
  // 后加的 init script 不会执行，light 会误拍成深色。
  test(`G15 接入向导 1440 ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(themeInitScript(theme));
    await loginApi(page.request);
    await gotoHash(page, '#/aggregates');
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    // 独立上下文 + init script 必须让首屏即为目标主题；light 若被拍成深色会在此失败。
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.getByRole('button', { name: '接入' }).first().click();
    await expect(page.getByTestId('dialog-access-wizard')).toBeVisible();
    await captureShot(
      page,
      {
        group: 'G15',
        theme,
        viewport: { width: 1440, height: 900 },
        route: '#/aggregates',
        fixture: '接入向导',
        browserVersion: version,
      },
      `g15-wizard-${theme}-1440`,
    );
  });
}

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`G16 ${theme} ${viewport.width} 设置/AI`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.addInitScript(themeInitScript(theme));
      await loginApi(page.request);
      const shots = [
        {
          route: '#/settings',
          name: 'settings-service',
          fixture: '设置-服务与集成',
          testId: 'page-settings',
        },
        {
          route: `#/r/${fixtures.aiModel.id}`,
          name: 'ai-editor',
          fixture: 'AI 编辑器',
          testId: 'page-ai-cluster-editor',
        },
        { route: '#/ai', name: 'ai-assistant', fixture: 'AI 助手', testId: 'page-ai' },
      ];
      for (const shot of shots) {
        await gotoHash(page, shot.route);
        await expect(page.getByTestId(shot.testId)).toBeVisible();
        await captureShot(
          page,
          {
            group: 'G16',
            theme,
            viewport,
            route: shot.route,
            fixture: shot.fixture,
            browserVersion: version,
          },
          `g16-${shot.name}-${theme}-${viewport.width}`,
        );
      }
    });
  }
}

test('G02/G07 类型选择器：资源 8 项（390 深色全屏）与聚合 6 项（1440 深色）', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await page.getByTestId('action-new-resource').click();
  await expect(page.getByTestId('dialog-type-picker')).toBeVisible();
  await page.waitForTimeout(260);
  await captureShot(
    page,
    {
      group: 'G02',
      theme: 'dark',
      viewport: { width: 390, height: 844 },
      route: '#/',
      fixture: '资源类型选择',
      browserVersion: version,
    },
    'g02-type-picker-dark-390',
  );
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoHash(page, '#/aggregates');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await page.getByTestId('action-new-aggregate').click();
  await expect(page.getByTestId('dialog-type-picker')).toBeVisible();
  await page.waitForTimeout(260);
  await captureShot(
    page,
    {
      group: 'G07',
      theme: 'dark',
      viewport: { width: 1440, height: 900 },
      route: '#/aggregates',
      fixture: '聚合类型选择',
      browserVersion: version,
    },
    'g07-type-picker-dark-1440',
  );
});

const settingsSections = [
  ['notify', '通知', 'section-notify'],
  ['ai-billing', 'AI 计费', 'section-ai-billing'],
  ['ai-budget', 'AI 预算', 'section-ai-budget'],
  ['appearance', '外观与安全', 'section-appearance'],
  ['about', '关于', 'section-about'],
] as const;

for (const [section, label, testId] of settingsSections) {
  test(`G16 设置分区 ${label}（1440 dark）`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(themeInitScript('dark'));
    await loginApi(page.request);
    await gotoHash(page, `#/settings?section=${section}`);
    await expect(page.getByTestId('page-settings')).toBeVisible();
    await expect(page.getByTestId(testId)).toBeVisible();
    await captureShot(
      page,
      {
        group: 'G16',
        theme: 'dark',
        viewport: { width: 1440, height: 900 },
        route: `#/settings?section=${section}`,
        fixture: `设置-${label}`,
        browserVersion: version,
      },
      `g16-settings-${section}-dark-1440`,
    );
  });
}

const profileSections = [
  ['base', '基础'],
  ['subscriptions', '订阅'],
  ['rules', '规则集'],
  ['groups', '策略组'],
  ['settings', '设置'],
  ['final', '终局'],
  ['preview', '预览'],
] as const;

for (const [section, label] of profileSections) {
  test(`G09 整包分区 ${label}（1440 dark）`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(themeInitScript('dark'));
    await loginApi(page.request);
    await gotoHash(page, `#/profile/${fixtures.aggProfile.id}?section=${section}`);
    await expect(page.getByTestId('page-profile')).toBeVisible();
    await captureShot(
      page,
      {
        group: 'G09',
        theme: 'dark',
        viewport: { width: 1440, height: 900 },
        route: `#/profile/${fixtures.aggProfile.id}?section=${section}`,
        fixture: `整包-${label}`,
        browserVersion: version,
      },
      `g09-profile-${section}-dark-1440`,
    );
  });
}
