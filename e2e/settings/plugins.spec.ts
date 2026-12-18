import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  loginApi,
  createAggregate,
  createResource,
  deleteEntity,
  expectNoPageOverflow,
  gotoHash,
  themeInitScript,
  uniqueSuffix,
  type AggregateFixture,
  type ResourceFixture,
} from '../helpers/e2e-helpers';

const OFFICIAL_ID = 'rules-append-example';
const OFFICIAL_RULES = [
  'DOMAIN-SUFFIX,ads.example.com,REJECT',
  'DOMAIN-SUFFIX,track.example.com,REJECT',
];
const SUFFIX = uniqueSuffix().toLowerCase();
const PREFIX = `R1-T-PLUG-${SUFFIX}-`;

let api: APIRequestContext;
const createdPluginIds = new Set<string>();
const createdAggregates: AggregateFixture[] = [];
const createdResources: ResourceFixture[] = [];
let mainAggregate: AggregateFixture | null = null;

function slugOf(label: string) {
  return `r1-t-plug-${SUFFIX}-${label}`;
}

async function cleanupPlugin(id: string) {
  const response = await api.delete(`/api/v1/plugins/${id}`);
  expect([204, 404]).toContain(response.status());
  createdPluginIds.delete(id);
}

async function createRulesFixture(
  label: string,
  ruleType: 'proxy' | 'replace' | 'toc',
  format: 'text' | 'yaml' = 'text',
) {
  const content =
    ruleType === 'proxy'
      ? 'DOMAIN,plug.example,PROXY\n'
      : ruleType === 'replace'
        ? JSON.stringify([{ name: `${PREFIX}净化`, pattern: 'a+', replacement: 'b' }])
        : JSON.stringify([{ name: `${PREFIX}目录`, rule: 'div.chapter' }]);
  const resource = await createResource(api, {
    name: `${PREFIX}${label}规则`,
    slug: slugOf(`${label}-res`),
    kind: 'rules',
    ruleType,
    behavior: 'classical',
    format,
    content,
  });
  createdResources.push(resource);
  const config = ruleType === 'proxy' ? { ruleType, behavior: 'classical', format } : { ruleType };
  const aggregate = await createAggregate(api, {
    name: `${PREFIX}${label}聚合`,
    slug: slugOf(`${label}-agg`),
    kind: 'rules',
    config,
    ruleIds: [resource.id],
  });
  createdAggregates.push(aggregate);
  return { resource, aggregate };
}

async function officialPackage() {
  const response = await api.get('/api/v1/plugins/examples/official');
  expect(response.status()).toBe(200);
  return ((await response.json()) as { data: { manifest: unknown; source: string } }).data;
}

async function installOfficialViaApi() {
  const pkg = await officialPackage();
  const response = await api.post('/api/v1/plugins', {
    data: { ...pkg, acknowledgeRisk: true },
  });
  expect([201, 409]).toContain(response.status());
  createdPluginIds.add(OFFICIAL_ID);
}

async function openPlugins(page: Page, hash = '#/settings?section=plugins') {
  await gotoHash(page, hash);
  await expect(page.getByTestId('page-settings')).toBeVisible();
  await expect(page.locator('.sd-route-progress')).toHaveCount(0);
}

async function installOfficialUi(page: Page) {
  await page.getByTestId('action-install-official-example').click();
  const dialog = page.getByTestId('dialog-plugin-install');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('plugin-install-official-note')).toContainText('纯文本代理规则');
  await expect(dialog.getByTestId('plugin-install-official-note')).toContainText('原样返回');
  const submit = dialog.getByTestId('action-submit-plugin');
  await expect(submit).toBeDisabled();
  await dialog.getByTestId('field-plugin-risk-ack').click();
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page).toHaveURL(new RegExp(`plugin=${OFFICIAL_ID}`));
  await expect(page.getByTestId('section-plugins-detail')).toBeVisible();
  await expect(page.getByTestId('plugin-official-example-note')).toContainText('纯文本代理规则');
}

async function bindAggregateUi(page: Page, aggregate: AggregateFixture) {
  await page.getByTestId('action-edit-bindings').click();
  const dialog = page.getByTestId('dialog-plugin-bindings');
  await expect(dialog).toBeVisible();
  await page.locator('#plugin-binding-search').fill(aggregate.name);
  const checkbox = page.getByTestId(`plugin-binding-checkbox-${aggregate.id}`);
  await expect(checkbox).toBeVisible();
  await checkbox.click();
  await expect(page.getByTestId('plugin-binding-count')).toContainText('1/100');
  await page.getByTestId('action-save-bindings').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('panel-plugin-bindings')).toContainText(aggregate.name);
}

async function confirmEnableUi(page: Page, label = '启用') {
  await page.getByTestId('action-enable-plugin').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole('button', { name: label, exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('checkbox').click();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId(`plugin-status-${OFFICIAL_ID}`)).toHaveText('启用');
}

async function confirmDisableUi(page: Page) {
  await page.getByTestId('action-disable-plugin').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '停用', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId(`plugin-status-${OFFICIAL_ID}`)).toHaveText('停用');
}

async function updatePluginUi(page: Page, mutate: (pkg: Record<string, unknown>) => void) {
  await page.getByTestId('action-update-plugin').click();
  const dialog = page.getByTestId('dialog-plugin-install');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('更新后插件自动停用，保留现有绑定；重新启用后生效。');
  const textarea = dialog.getByTestId('field-plugin-package');
  const pkg = JSON.parse(await textarea.inputValue()) as Record<string, unknown>;
  mutate(pkg);
  await textarea.fill(JSON.stringify(pkg, null, 2));
  await dialog.getByTestId('field-plugin-risk-ack').click();
  await dialog.getByTestId('action-submit-plugin').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId(`plugin-status-${OFFICIAL_ID}`)).toHaveText('停用');
}

async function uninstallUi(page: Page) {
  await page.getByTestId('action-uninstall-plugin').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('1 个聚合绑定');
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
  await dialog.getByRole('button', { name: '卸载插件', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/section=plugins(?!&plugin=)/);
  await expect(page.getByTestId('section-plugins')).toBeVisible();
  await expect(page.getByTestId('plugin-empty-state')).toBeVisible();
  createdPluginIds.delete(OFFICIAL_ID);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  const existing = await api.get(`/api/v1/plugins/${OFFICIAL_ID}`);
  if (existing.status() === 200) {
    await api.delete(`/api/v1/plugins/${OFFICIAL_ID}`);
  }
});

test.afterAll(async () => {
  for (const id of [...createdPluginIds]) {
    await api.delete(`/api/v1/plugins/${id}`).catch(() => undefined);
  }
  for (const aggregate of createdAggregates) {
    await deleteEntity(api, `/api/v1/aggregates/${aggregate.id}`);
  }
  for (const resource of createdResources) {
    await deleteEntity(api, `/api/v1/resources/${resource.id}`);
  }
  await api?.dispose();
});

test('1440 浅色：官方示例安装→绑定→启用→公开输出→试运行→更新→卸载恢复', async ({ page }) => {
  test.setTimeout(90_000);
  const { aggregate } = await createRulesFixture('main', 'proxy');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  const base = await page.request.get(`/rules/proxy/${aggregate.slug}`);
  expect(base.status()).toBe(200);
  const baseText = await base.text();
  const baseEtag = base.headers()['etag'];
  await openPlugins(page);
  await expect(page.getByTestId('plugin-empty-state')).toBeVisible();
  const listText = (await page.getByTestId('section-plugins').innerText()).replace(/\s+/g, '');
  expect(listText).not.toContain('已');
  await expect(page.getByTestId('panel-plugins')).toContainText('纯文本代理规则');
  await expect(page.getByTestId('panel-plugins')).toContainText('原样返回');
  await installOfficialUi(page);
  await bindAggregateUi(page, aggregate);
  await confirmEnableUi(page);
  const changed = await page.request.get(`/rules/proxy/${aggregate.slug}`);
  const changedText = await changed.text();
  expect(changed.status()).toBe(200);
  expect(changedText).toBe(`${baseText}${OFFICIAL_RULES.join('\n')}\n`);
  expect(changed.headers()['etag']).not.toBe(baseEtag);
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/actions/test') && request.method() === 'POST') {
      requests.push(request.postData() ?? '');
    }
  });
  const dryText = 'DOMAIN,e2e.example,PROXY\n';
  await page.getByTestId('field-dryrun-content').fill(dryText);
  await page.getByTestId('action-run-dryrun').click();
  await expect(page.getByTestId('plugin-dryrun-change')).toHaveText('有变化');
  await expect(page.getByTestId('plugin-dryrun-result')).toContainText('ads.example.com');
  await page.getByTestId('field-dryrun-format').click();
  await page.getByRole('option', { name: '代理规则 · AdGuard' }).click();
  await page.getByTestId('action-run-dryrun').click();
  await expect(page.getByTestId('plugin-dryrun-change')).toHaveText('无变化');
  expect(JSON.parse(requests[0] ?? '{}')).toEqual({
    content: dryText,
    contentType: 'text/plain',
    format: 'proxy-list',
  });
  expect(JSON.parse(requests[1] ?? '{}')).toEqual({
    content: dryText,
    contentType: 'text/plain',
    format: 'proxy-adguard',
  });
  await expectNoPageOverflow(page);
  mainAggregate = aggregate;
});

test('1440 浅色：更新自动停用保留绑定、启停恢复与卸载还原', async ({ page }) => {
  test.setTimeout(90_000);
  const aggregate = mainAggregate;
  expect(aggregate).not.toBeNull();
  if (!aggregate) return;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  await openPlugins(page, `#/settings?section=plugins&plugin=${OFFICIAL_ID}`);
  await expect(page.getByTestId('section-plugins-detail')).toBeVisible();
  await updatePluginUi(page, (pkg) => {
    const manifest = pkg.manifest as Record<string, unknown>;
    manifest.version = '2.0.0';
    pkg.source = 'export default (i) => i.content + "\\n# e2e-updated\\n";';
  });
  const original = await page.request.get(`/rules/proxy/${aggregate.slug}`);
  const originalText = await original.text();
  const originalEtag = original.headers()['etag'];
  expect(originalText).not.toContain('ads.example.com');
  await expect(page.getByTestId('panel-plugin-bindings')).toContainText(aggregate.name);
  await confirmEnableUi(page);
  const updatedPublic = await page.request.get(`/rules/proxy/${aggregate.slug}`);
  const updatedText = await updatedPublic.text();
  expect(updatedText).toContain('# e2e-updated');
  expect(updatedText).not.toContain('ads.example.com');
  await confirmDisableUi(page);
  const disabledPublic = await page.request.get(`/rules/proxy/${aggregate.slug}`);
  expect(await disabledPublic.text()).toBe(originalText);
  expect(disabledPublic.headers()['etag']).toBe(originalEtag);
  await confirmEnableUi(page);
  await uninstallUi(page);
  const restored = await page.request.get(`/rules/proxy/${aggregate.slug}`);
  expect(await restored.text()).toBe(originalText);
  expect(restored.headers()['etag']).toBe(originalEtag);
  await expectNoPageOverflow(page);
});

test('安装校验：本地 JSON 错误与 422 fieldErrors 中文标签且保留对话框', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await openPlugins(page);
  await page.getByTestId('action-install-plugin').click();
  const dialog = page.getByTestId('dialog-plugin-install');
  await expect(dialog).toBeVisible();
  const textarea = dialog.getByTestId('field-plugin-package');
  await textarea.fill('{bad');
  await expect(dialog.getByRole('alert').first()).toContainText('包内容不是有效 JSON');
  const pkg = await officialPackage();
  const manifest = pkg.manifest as Record<string, unknown>;
  const bad = { manifest: { ...manifest, hook: 'other.hook' }, source: pkg.source };
  await textarea.fill(JSON.stringify(bad));
  await dialog.getByTestId('field-plugin-risk-ack').click();
  await dialog.getByTestId('action-submit-plugin').click();
  await expect(dialog.getByRole('alert').first()).toContainText('扩展点');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toBeHidden();
});

test('数据透传与恢复：YAML/sing-box/AdGuard/Legado 原样返回，停用后文本恢复', async ({ page }) => {
  const proxyText = await createRulesFixture('txt', 'proxy');
  const proxyYaml = await createRulesFixture('yaml', 'proxy', 'yaml');
  const replace = await createRulesFixture('rep', 'replace');
  const toc = await createRulesFixture('toc', 'toc');
  const paths = [
    `/rules/proxy/${proxyYaml.aggregate.slug}`,
    `/rules/proxy/${proxyText.aggregate.slug}.sing-box.json`,
    `/rules/proxy/${proxyText.aggregate.slug}.adguard.txt?strategy=domain`,
    `/rules/replacerule/${replace.aggregate.slug}`,
    `/rules/tocrule/${toc.aggregate.slug}`,
  ];
  const baselines: Array<{ body: string; etag: string | undefined }> = [];
  for (const path of paths) {
    const response = await api.get(path);
    expect(response.status()).toBe(200);
    baselines.push({ body: await response.text(), etag: response.headers()['etag'] });
  }
  await installOfficialViaApi();
  const ids = [proxyText, proxyYaml, replace, toc].map((item) => item.aggregate.id);
  const bound = await api.put(`/api/v1/plugins/${OFFICIAL_ID}/bindings`, {
    data: { aggregateIds: ids },
  });
  expect(bound.status()).toBe(200);
  const enabled = await api.post(`/api/v1/plugins/${OFFICIAL_ID}/actions/enable`, {
    data: { acknowledgeRisk: true },
  });
  expect(enabled.status()).toBe(200);
  for (let index = 0; index < paths.length; index += 1) {
    const response = await api.get(paths[index]);
    expect(response.status()).toBe(200);
    expect(await response.text()).toBe(baselines[index].body);
    expect(response.headers()['etag']).toBe(baselines[index].etag);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await gotoHash(page, `#/settings?section=plugins&plugin=${OFFICIAL_ID}`);
  await expect(page.getByTestId('section-plugins-detail')).toBeVisible();
  await expectNoPageOverflow(page);
  await cleanupPlugin(OFFICIAL_ID);
});

test('URL 深链/后退/切换分区清理/未知插件提示', async ({ page }) => {
  const id = `r1-t-plug-${SUFFIX}-url`;
  const pkg = await officialPackage();
  const manifest = { ...(pkg.manifest as Record<string, unknown>), id, name: '深链插件' };
  const installed = await api.post('/api/v1/plugins', {
    data: { manifest, source: 'export default (i) => i.content;', acknowledgeRisk: true },
  });
  expect(installed.status()).toBe(201);
  createdPluginIds.add(id);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  await gotoHash(page, `#/settings?section=plugins&plugin=${id}`);
  await expect(page.getByTestId('section-plugins-detail')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('section-plugins-detail')).toBeVisible();
  await page.getByTestId('plugin-back-link').click();
  await expect(page.getByTestId('section-plugins')).toBeVisible();
  await expect(page).not.toHaveURL(/plugin=/);
  await page.getByTestId(`plugin-detail-link-${id}`).click();
  await expect(page).toHaveURL(new RegExp(`plugin=${id}`));
  await page.goBack();
  await expect(page.getByTestId('section-plugins')).toBeVisible();
  await page.goForward();
  await expect(page.getByTestId('section-plugins-detail')).toBeVisible();
  await page.getByRole('button', { name: /^通知$/ }).click();
  await expect(page).toHaveURL(/section=notify/);
  await expect(page).not.toHaveURL(/plugin=/);
  await gotoHash(page, `#/settings?section=notify&plugin=${id}`);
  await expect(page.getByTestId('section-notify')).toBeVisible();
  await expect(page).not.toHaveURL(/plugin=/);
  await gotoHash(page, '#/settings?section=plugins&plugin=zz-missing-plugin');
  await expect(page.getByTestId('plugin-not-found')).toBeVisible();
  await cleanupPlugin(id);
});

test('390 深浅色：列表/安装对话框全屏/详情/卸载确认无横向溢出且无「已」状态词', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  const pkg = await officialPackage();
  const response = await api.post('/api/v1/plugins', {
    data: { ...pkg, acknowledgeRisk: true },
  });
  expect([201, 409]).toContain(response.status());
  createdPluginIds.add(OFFICIAL_ID);
  for (const theme of ['light', 'dark'] as const) {
    await page.goto('/');
    await page.evaluate((value) => localStorage.setItem('subdeck:theme', value), theme);
    await page.reload();
    await openPlugins(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expectNoPageOverflow(page);
    await expect(page.getByTestId(`plugin-status-${OFFICIAL_ID}`)).toHaveText('停用');
    await page.getByTestId('action-install-plugin').click();
    const dialog = page.getByTestId('dialog-plugin-install');
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(389);
    await expectNoPageOverflow(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByTestId(`plugin-detail-link-${OFFICIAL_ID}`).click();
    await expect(page.getByTestId('section-plugins-detail')).toBeVisible();
    await expectNoPageOverflow(page);
    const detailText = (await page.getByTestId('section-plugins-detail').innerText()).replace(
      /\s+/g,
      '',
    );
    expect(detailText).not.toMatch(/已(启用|停用|禁用)/);
    await page.getByTestId('action-uninstall-plugin').click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm.getByRole('button', { name: '取消' })).toBeFocused();
    await expectNoPageOverflow(page);
    await confirm.getByRole('button', { name: '取消' }).click();
    await gotoHash(page, '#/settings?section=plugins');
  }
  await cleanupPlugin(OFFICIAL_ID);
});
