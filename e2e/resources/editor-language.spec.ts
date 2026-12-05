import fs from 'node:fs';
import path from 'node:path';
import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import {
  cleanupFixtures,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * S6-Opt-3 C2：CodeMirror 语言包按需加载。
 * text 编辑器不请求任何语言包 chunk；json 编辑器在打开后按需加载并生成语法高亮 token。
 * 语言包 chunk 名从构建产物 code-editor-*.js 的动态 import 清单读取，不硬编码哈希。
 */
const PREFIX = `R1-T-Opt3-Lang-${uniqueSuffix()}-`;
const ASSETS_DIR = path.resolve(import.meta.dirname, '..', '..', 'public', 'assets');
let api: APIRequestContext;
let fixtures: Fixtures;

function languageChunkNames(): string[] {
  const file = fs.readdirSync(ASSETS_DIR).find((name) => /^code-editor-.*\.js$/.test(name));
  if (!file) throw new Error('缺少 code-editor 构建产物');
  const source = fs.readFileSync(path.join(ASSETS_DIR, file), 'utf8');
  return [...source.matchAll(/import\(`\.\/(dist-[^`]+)`\)/g)].map((match) => match[1]);
}

function languageRequests(urls: string[], chunks: string[]): string[] {
  return urls.filter((url) => chunks.some((chunk) => url.endsWith(`/assets/${chunk}`)));
}

function collectAssetUrls(page: import('@playwright/test').Page): string[] {
  const urls: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/assets/')) urls.push(request.url());
  });
  return urls;
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
});

test.afterAll(async () => {
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

test('text 编辑器不加载任何语言包 chunk，内容可编辑', async ({ page }) => {
  const chunks = languageChunkNames();
  expect(chunks.length, '构建产物应至少拆出 3 个语言包 chunk').toBeGreaterThanOrEqual(3);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  const requests = collectAssetUrls(page);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  const content = page.locator('[data-testid="editor-codemirror"] .cm-content');
  await expect(content).toBeVisible();
  await expect(content).toHaveAttribute('contenteditable', 'true');
  await expect(content).toContainText('DOMAIN-SUFFIX');
  expect(languageRequests(requests, chunks), 'text 不得请求语言包').toEqual([]);
});

test('json 编辑器按需加载语言包，到达后高亮生效且内容不丢', async ({ page }) => {
  const chunks = languageChunkNames();
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  const requests = collectAssetUrls(page);
  await gotoHash(page, `#/r/${fixtures.tvbox.id}`);
  const content = page.locator('[data-testid="editor-codemirror"] .cm-content');
  await expect(content).toBeVisible();
  await expect(content).toHaveAttribute('contenteditable', 'true');
  await expect(content).toContainText('"sites"');
  await expect
    .poll(() => languageRequests(requests, chunks).length, { timeout: 5_000 })
    .toBeGreaterThan(0);
  const highlighted = page.locator(
    '[data-testid="editor-codemirror"] .cm-content .cm-line span[class*="ͼ"]',
  );
  await expect(highlighted.first()).toBeVisible();
  await expect(content).toContainText('"sites"');
});
