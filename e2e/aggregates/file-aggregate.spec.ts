import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from '../helpers/playwright';
import {
  BASE_PATH,
  createAggregate,
  createResource,
  deleteEntity,
  expectNoFixtureResidue,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  uniqueSuffix,
  type AggregateFixture,
  type ResourceFixture,
} from '../helpers/e2e-helpers';

/*
 * 文件聚合（kind=file）：OPML / raw 的唯一发布出口。
 * 覆盖：单资源→多资源（OPML 按 xmlUrl 去重合并、raw 逐字节/顺序拼接）、token/404/502、
 * 部分可用 X-SubDeck-Partial、格式锁定、资源选择器只列同格式且不显示资源公开地址、
 * 卡片/筛选/计数/删除文案、390 无横向溢出与键盘可达。
 * 全部对象使用 R3-T- 前缀；每个用例 finally 清理，afterAll 核对零残留。
 */

const PREFIX = `R3-T-${uniqueSuffix()}-`;
const CARD_SELECTOR = '[data-testid="page-aggregates"] article[data-testid^="card-"]';

interface FileAggregate extends AggregateFixture {
  revision?: number;
  config: { format: 'opml' | 'raw'; resourceIds: number[] };
}

let api: APIRequestContext;
const trackedAggregates: number[] = [];
const trackedResources: number[] = [];

function makeToken(label: string): string {
  return `R3-T-token-${label}-${uniqueSuffix()}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function label(value: string): string {
  return `${PREFIX}${value}`;
}

function trackResource(resource: ResourceFixture): ResourceFixture {
  trackedResources.push(resource.id);
  return resource;
}

async function cleanupTracked(): Promise<void> {
  for (const id of trackedAggregates.splice(0).reverse()) {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${id}`);
    expect([200, 204, 404], `清理文件聚合 #${id}`).toContain(response.status);
  }
  for (const id of trackedResources.splice(0)) {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${id}`);
    expect([200, 204, 404], `清理文件聚合资源 #${id}`).toContain(response.status);
  }
}

interface OpmlFeed {
  title: string;
  xmlUrl: string;
  htmlUrl?: string;
  category?: string;
}

async function createOpmlResource(name: string, feeds: OpmlFeed[]): Promise<ResourceFixture> {
  const resource = await createResource(api, {
    name: label(name),
    slug: `${PREFIX.toLowerCase()}${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    kind: 'opml',
    content: JSON.stringify({ version: 1, title: label(name), feeds }),
    enabled: true,
  });
  return trackResource(resource);
}

async function createRawResource(name: string, content: string): Promise<ResourceFixture> {
  const resource = await createResource(api, {
    name: label(name),
    slug: `${PREFIX.toLowerCase()}${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    kind: 'raw',
    content,
    enabled: true,
  });
  return trackResource(resource);
}

async function createFileAggregate(
  name: string,
  format: 'opml' | 'raw',
  resourceIds: number[],
  accessToken?: string,
): Promise<FileAggregate> {
  const fixture = await createAggregate(api, {
    name: label(name),
    kind: 'file',
    config: { format, resourceIds },
    ...(accessToken ? { accessToken } : {}),
    enabled: true,
  });
  const aggregate = fixture as unknown as FileAggregate;
  trackedAggregates.push(aggregate.id);
  return aggregate;
}

async function aggregateDetail(id: number): Promise<FileAggregate> {
  const response = await api.get(`${BASE_PATH}/api/v1/aggregates/${id}`);
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { data: FileAggregate }).data;
}

async function rotateFileAggregateKey(id: number): Promise<string> {
  const list = await api.get(`${BASE_PATH}/api/v1/aggregates/${id}/keys`);
  expect(list.status(), await list.text()).toBe(200);
  const keys = (await list.json()) as { data: Array<{ id: number; name: string }> };
  const fallback = keys.data.find((item) => item.name === '默认密钥');
  expect(fallback, '默认密钥应存在').toBeTruthy();
  const rotated = await api.post(
    `${BASE_PATH}/api/v1/aggregates/${id}/keys/${fallback?.id}/rotate`,
    { data: {} },
  );
  expect(rotated.status(), await rotated.text()).toBe(200);
  const body = (await rotated.json()) as { data: { secret: string } };
  return body.data.secret;
}

async function updateAggregate(
  id: number,
  patch: Record<string, unknown>,
  config?: FileAggregate['config'],
): Promise<APIResponse> {
  const current = await aggregateDetail(id);
  return api.put(`${BASE_PATH}/api/v1/aggregates/${id}`, {
    headers: { 'If-Match': `"rev-${current.revision}"` },
    data: {
      name: current.name,
      ...patch,
      ...(config ? { config } : { config: current.config }),
    },
  });
}

async function setResourceEnabled(id: number, enabled: boolean): Promise<void> {
  const current = await api.get(`${BASE_PATH}/api/v1/resources/${id}`);
  expect(current.status(), await current.text()).toBe(200);
  const payload = (await current.json()) as { data: { revision: number; name: string } };
  const response = await api.put(`${BASE_PATH}/api/v1/resources/${id}`, {
    headers: { 'If-Match': `"rev-${payload.data.revision}"` },
    data: { name: payload.data.name, enabled },
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function listFileAggregates(): Promise<FileAggregate[]> {
  const response = await api.get(`${BASE_PATH}/api/v1/aggregates?kind=file`);
  expect(response.status(), await response.text()).toBe(200);
  const payload = (await response.json()) as { data: FileAggregate[] };
  return payload.data.filter((item) => item.kind === 'file');
}

async function getPublicText(path: string): Promise<string> {
  const response = await api.get(path);
  expect(response.status(), await response.text()).toBe(200);
  return response.text();
}

async function expectNotFound(path: string, where: string): Promise<void> {
  // maxRedirects: 0 让 3xx 原样返回，避免“重定向到 404”被误判为直接 404。
  const response = await api.get(path, { maxRedirects: 0 });
  expect(response.status(), `${where} 应 404`).toBe(404);
  expect(response.headers()['cache-control'], `${where} 应 no-store`).toBe('no-store');
  // 4.1 起公开作用域的 4xx 在 onSend 移除 ETag，404 不提供内容指纹。
  expect(response.headers().etag, `${where} 不应带 ETag`).toBeUndefined();
  expect(response.headers()['last-modified'], `${where} 不应带 Last-Modified`).toBeUndefined();
  expect((await response.text()).trim(), `${where} 404 文案`).toBe('Not Found');
}

async function openFileList(
  page: Page,
  viewport: { width: number; height: number } = { width: 1440, height: 900 },
): Promise<void> {
  await page.setViewportSize(viewport);
  await loginApi(page.request);
  await gotoHash(page, '#/aggregates?kind=file');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
}

async function openFileEditor(page: Page, id: number) {
  const card = page.getByTestId(`card-file-${id}`);
  await expect(card).toBeVisible();
  await card.getByTestId(`action-edit-${id}`).click();
  const dialog = page.getByTestId('dialog-aggregate');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function dismissDiscard(page: Page): Promise<void> {
  const confirm = page.getByRole('alertdialog').filter({ hasText: '放弃未保存的修改？' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: '放弃修改' }).click();
  await expect(confirm).toBeHidden();
}

async function closeCreateDialog(page: Page): Promise<void> {
  await page.getByTestId('dialog-aggregate').getByRole('button', { name: '取消' }).click();
  await dismissDiscard(page);
  await expect(page.getByTestId('dialog-aggregate')).toBeHidden();
}

async function findFileAggregate(name: string): Promise<FileAggregate> {
  const found = (await listFileAggregates()).find((item) => item.name === name);
  expect(found, '新建文件聚合应出现在列表').toBeTruthy();
  if (!found) throw new Error('新建文件聚合未出现在列表');
  return found;
}

async function createOpmlThroughUi(
  page: Page,
  opml: ResourceFixture,
  name: string,
): Promise<FileAggregate> {
  // 3.0 不再回显访问密钥：从 UI 创建请求体捕获本次提交的 token（仅测试内存）。
  let submittedToken = '';
  const record = (request: import('@playwright/test').Request) => {
    if (request.method() !== 'POST' || !request.url().endsWith('/api/v1/aggregates')) return;
    const body = request.postDataJSON() as { accessToken?: string } | null;
    if (body?.accessToken) submittedToken = body.accessToken;
  };
  page.on('request', record);
  try {
    await openFileList(page);
    await expect(page.getByTestId('filter-file')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('action-new-aggregate').click();
    const dialog = page.getByTestId('dialog-aggregate');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('新建文件聚合');
    await expect(dialog.getByRole('radiogroup', { name: '聚合类型' })).toHaveCount(0);
    await dialog.locator('#aggregate-name').fill(name);
    const formatGroup = dialog.getByRole('radiogroup', { name: '文件格式' });
    await expect(formatGroup.getByRole('radio', { name: /^OPML/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await dialog.getByRole('checkbox', { name: new RegExp(escapeRegExp(opml.name)) }).click();
    await expect(
      dialog.getByRole('list', { name: '已选资源顺序' }).getByRole('listitem'),
    ).toHaveCount(1);
    await dialog.getByRole('button', { name: '创建聚合' }).click();
    await expect(dialog).toBeHidden();
  } finally {
    page.off('request', record);
  }
  const created = await findFileAggregate(name);
  trackedAggregates.push(created.id);
  expect(created.kind).toBe('file');
  expect(created.slug, 'file 聚合 slug 以 file 开头').toMatch(/^file-/);
  expect(created.config.format).toBe('opml');
  expect(created.config.resourceIds).toEqual([opml.id]);
  expect(created.publicPath).toBe(`/opml/${created.slug}`);
  // 2.6.0 新建聚合默认启用访问密钥（用户要求）：UI 创建后公开地址必须受 token 保护。
  // 统一令牌格式：sk- + 48 位 base62；3.0 响应不回显，token 取自提交请求体。
  expect(submittedToken, '新建聚合默认带 sk- 访问密钥').toMatch(/^sk-[A-Za-z0-9]{48}$/);
  return { ...created, accessToken: submittedToken };
}

async function expectFileCardBasics(
  page: Page,
  aggregate: FileAggregate,
  format: 'OPML' | 'RAW',
  resourceCount: number,
): Promise<void> {
  const card = page.getByTestId(`card-file-${aggregate.id}`);
  await expect(card).toBeVisible();
  await expect(card.getByTestId(`card-format-${aggregate.id}`)).toHaveText(format);
  await expect(card).toContainText(aggregate.publicPath);
  await expect(card).toContainText(`${resourceCount} 个资源`);
  await expect(card.getByTestId(`action-connect-${aggregate.id}`)).toHaveCount(0);
}

async function expectSingleOpmlOutput(aggregate: FileAggregate, token: string): Promise<void> {
  // 新建默认带访问密钥：匿名 404，带 token 200（旧“默认无 token”断言已由新需求替代）。
  const anonymous = await api.get(aggregate.publicPath);
  expect(anonymous.status(), '默认保护的文件聚合匿名访问').toBe(404);
  expect(anonymous.headers()['cache-control']).toBe('no-store');
  const response = await api.get(`${aggregate.publicPath}?token=${encodeURIComponent(token)}`);
  expect(response.status(), '带默认访问密钥访问').toBe(200);
  const body = await response.text();
  expect(body).toContain(`<title>${aggregate.name}</title>`);
  expect(body).toContain('https://example.com/r3-a1.xml');
  expect(body).toContain('R3-T &amp; &lt;A1&gt;');
}

async function copyProtectedLink(page: Page, aggregate: FileAggregate): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByTestId(`action-copy-${aggregate.id}`).click();
  const confirm = page.getByRole('alertdialog').filter({ hasText: '复制受保护的链接？' });
  await expect(confirm).toContainText('链接包含访问密钥');
  await confirm.getByRole('button', { name: '复制链接', exact: true }).click();
  await expect(page.getByText('已复制', { exact: true })).toBeVisible();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard.includes(aggregate.publicPath), '剪贴板包含公开路径').toBe(true);
  expect(clipboard.includes('token='), '剪贴板包含访问密钥参数').toBe(true);
}

async function appendOpmlAndVerify(
  page: Page,
  aggregate: FileAggregate,
  first: ResourceFixture,
  second: ResourceFixture,
  token: string,
): Promise<void> {
  const editor = await openFileEditor(page, aggregate.id);
  await expect(editor).toContainText(aggregate.publicPath);
  await expect(editor).toContainText('创建后固定，不可修改；重命名和成员调整不会改变。');
  await editor.getByRole('checkbox', { name: new RegExp(escapeRegExp(second.name)) }).click();
  await editor.getByRole('button', { name: '保存并发布' }).click();
  await expect(editor).toBeHidden();
  const updated = await aggregateDetail(aggregate.id);
  expect(updated.publicPath).toBe(aggregate.publicPath);
  expect(updated.config.resourceIds).toEqual([first.id, second.id]);
  const body = await getPublicText(`${aggregate.publicPath}?token=${encodeURIComponent(token)}`);
  expect(countOccurrences(body, 'xmlUrl="https://example.com/r3-a1.xml"')).toBe(1);
  expect(countOccurrences(body, 'xmlUrl="https://example.com/r3-a2.xml"')).toBe(1);
  expect(countOccurrences(body, 'xmlUrl="https://example.com/r3-b2.xml"')).toBe(1);
  expect(body, '重复 xmlUrl 保留首次出现的标题').not.toContain('A2 重复');
  expect(body.indexOf('r3-a1.xml')).toBeLessThan(body.indexOf('r3-a2.xml'));
  expect(body.indexOf('r3-a2.xml')).toBeLessThan(body.indexOf('r3-b2.xml'));
  expect(body).toContain('R3-T-分类');
  expect(body).toContain(`<title>${aggregate.name}</title>`);
}

async function expectFileTokenHttp(aggregate: FileAggregate, token: string): Promise<void> {
  await expectNotFound(aggregate.publicPath, '缺少 token');
  await expectNotFound(
    `${aggregate.publicPath}?token=${encodeURIComponent('R3-T-wrong-token')}`,
    '错误 token',
  );
  const ok = await api.get(`${aggregate.publicPath}?token=${encodeURIComponent(token)}`);
  expect(ok.status()).toBe(200);
  const headers = ok.headers();
  expect(headers['content-type']).toContain('application/xml; charset=utf-8');
  expect(headers['cache-control']).toBe('no-cache');
  expect(headers['access-control-allow-origin']).toBe('*');
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers.etag).toBeTruthy();
  const etag = headers.etag;

  // query / X-Access-Token / X-Token 三种 token 入口等价。
  const headerAccess = await api.get(aggregate.publicPath, {
    headers: { 'X-Access-Token': token },
  });
  expect(headerAccess.status()).toBe(200);
  const headerToken = await api.get(aggregate.publicPath, { headers: { 'X-Token': token } });
  expect(headerToken.status()).toBe(200);

  const head = await api.head(`${aggregate.publicPath}?token=${encodeURIComponent(token)}`);
  expect(head.status()).toBe(200);
  expect(head.headers()['content-length']).toBe(headers['content-length']);

  const notModified = await api.get(`${aggregate.publicPath}?token=${encodeURIComponent(token)}`, {
    headers: { 'If-None-Match': etag },
  });
  expect(notModified.status()).toBe(304);
  expect(await notModified.text()).toBe('');
  expect(notModified.headers().etag).toBe(etag);
}

async function expectFileNotFoundMatrix(
  aggregate: FileAggregate,
  opml: ResourceFixture,
  token: string,
): Promise<void> {
  await expectNotFound(
    `/raw/${aggregate.slug}.txt?token=${encodeURIComponent(token)}`,
    '文件聚合错误格式路径',
  );
  await expectNotFound(
    `/opml/file-${uniqueSuffix().replaceAll('-', '').slice(0, 8)}.xml`,
    '未知文件聚合 slug',
  );
  await expectNotFound(
    `/opml/${opml.slug}.xml?token=${encodeURIComponent(token)}`,
    '旧 OPML 资源直链',
  );
}

async function expectOpmlMergeAndRotation(
  aggregate: FileAggregate,
  first: ResourceFixture,
  second: ResourceFixture,
  token: string,
): Promise<void> {
  const update = await updateAggregate(
    aggregate.id,
    {},
    { format: 'opml', resourceIds: [first.id, second.id] },
  );
  expect(update.status(), await update.text()).toBe(200);
  const mergedBody = await getPublicText(
    `${aggregate.publicPath}?token=${encodeURIComponent(token)}`,
  );
  expect(countOccurrences(mergedBody, 'xmlUrl="https://example.com/r3-http-a2.xml"')).toBe(1);
  expect(countOccurrences(mergedBody, 'xmlUrl="https://example.com/r3-http-b2.xml"')).toBe(1);
  expect(mergedBody, '重复 xmlUrl 保留首次出现的标题').not.toContain('A2 重复');
  expect(mergedBody.indexOf('r3-http-a1.xml')).toBeLessThan(mergedBody.indexOf('r3-http-a2.xml'));
  expect(mergedBody.indexOf('r3-http-a2.xml')).toBeLessThan(mergedBody.indexOf('r3-http-b2.xml'));

  // 轮换 token（密钥面板 API）：旧 token 立即 404，新 token 200。
  const rotated = await rotateFileAggregateKey(aggregate.id);
  await expectNotFound(
    `${aggregate.publicPath}?token=${encodeURIComponent(token)}`,
    '轮换后的旧 token',
  );
  const rotatedAccess = await api.get(
    `${aggregate.publicPath}?token=${encodeURIComponent(rotated)}`,
  );
  expect(rotatedAccess.status()).toBe(200);
}

async function expectShortFileTokenRejected(opml: ResourceFixture): Promise<void> {
  const shortToken = await api.post(`${BASE_PATH}/api/v1/aggregates`, {
    data: {
      name: label('短 token 文件聚合'),
      kind: 'file',
      config: { format: 'opml', resourceIds: [opml.id] },
      accessToken: '12345',
      enabled: true,
    },
  });
  expect(shortToken.status(), await shortToken.text()).toBe(422);
}

async function expectRawBody(path: string, expected: string): Promise<void> {
  const response = await api.get(path);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('text/plain; charset=utf-8');
  expect(response.headers()['access-control-allow-origin']).toBe('*');
  expect(Buffer.compare(await response.body(), Buffer.from(expected, 'utf8'))).toBe(0);
}

async function reorderRawThroughUi(
  page: Page,
  aggregate: FileAggregate,
  first: ResourceFixture,
  second: ResourceFixture,
): Promise<void> {
  await openFileList(page);
  const editor = await openFileEditor(page, aggregate.id);
  const selected = editor.getByRole('list', { name: '已选资源顺序' });
  await expect(selected.getByRole('listitem')).toHaveCount(2);
  await expect(
    selected.getByRole('button', { name: `上移「${first.name}」` }),
    '第一行不能上移',
  ).toBeDisabled();
  await expect(
    selected.getByRole('button', { name: `下移「${second.name}」` }),
    '最后一行不能下移',
  ).toBeDisabled();
  await selected.getByRole('button', { name: `上移「${second.name}」` }).click();
  await expect(
    editor.getByRole('status').filter({ hasText: `${second.name} 已移到第 1 位` }),
  ).toHaveCount(1);
  await editor.getByRole('button', { name: '保存并发布' }).click();
  await expect(editor).toBeHidden();
  expect((await aggregateDetail(aggregate.id)).config.resourceIds).toEqual([second.id, first.id]);
}

async function removeRawThroughUi(
  page: Page,
  aggregate: FileAggregate,
  removed: ResourceFixture,
): Promise<void> {
  const editor = await openFileEditor(page, aggregate.id);
  await editor.getByRole('button', { name: `移除「${removed.name}」` }).click();
  await editor.getByRole('button', { name: '保存并发布' }).click();
  await expect(editor).toBeHidden();
  const detail = await aggregateDetail(aggregate.id);
  expect(detail.config.resourceIds).toHaveLength(1);
  expect(detail.config.resourceIds).not.toContain(removed.id);
}

interface ListScenario {
  opmlA: ResourceFixture;
  opmlB: ResourceFixture;
  rawA: ResourceFixture;
  rawB: ResourceFixture;
  token: string;
  opmlAggregate: FileAggregate;
  rawAggregate: FileAggregate;
  fileCount: number;
}

async function seedListScenario(): Promise<ListScenario> {
  const opmlA = await createOpmlResource('list-opml-a', [
    { title: 'LA', xmlUrl: 'https://example.com/r3-list-a.xml' },
  ]);
  const opmlB = await createOpmlResource('list-opml-b', [
    { title: 'LB', xmlUrl: 'https://example.com/r3-list-b.xml' },
  ]);
  const rawA = await createRawResource('list-raw-a', 'R3-T list raw A\n');
  const rawB = await createRawResource('list-raw-b', 'R3-T list raw B\n');
  const token = makeToken('list');
  const opmlAggregate = await createFileAggregate('列表 OPML', 'opml', [opmlA.id, opmlB.id], token);
  const rawAggregate = await createFileAggregate('列表 raw', 'raw', [rawA.id, rawB.id]);
  const otherAggregate = await createAggregate(api, {
    name: label('非文件聚合'),
    kind: 'book_source',
    config: { mode: 'all' },
    enabled: true,
  });
  trackedAggregates.push(otherAggregate.id);

  const filteredResponse = await api.get(`${BASE_PATH}/api/v1/aggregates?kind=file`);
  expect(filteredResponse.status(), await filteredResponse.text()).toBe(200);
  const filteredItems = ((await filteredResponse.json()) as { data: FileAggregate[] }).data;
  expect(
    filteredItems.every((item) => item.kind === 'file'),
    'kind=file 只返回文件聚合',
  ).toBe(true);
  expect(filteredItems.map((item) => item.id)).not.toContain(otherAggregate.id);
  return {
    opmlA,
    opmlB,
    rawA,
    rawB,
    token,
    opmlAggregate,
    rawAggregate,
    fileCount: filteredItems.length,
  };
}

async function expectFileListCards(page: Page, scenario: ListScenario): Promise<void> {
  const chip = page.getByTestId('filter-file');
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(chip.locator('span.num')).toHaveText(String(scenario.fileCount));
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(scenario.fileCount);
  await expectFileCardBasics(page, scenario.opmlAggregate, 'OPML', 2);
  await expectFileCardBasics(page, scenario.rawAggregate, 'RAW', 2);
  await expect(page.getByTestId(`card-file-${scenario.opmlAggregate.id}`)).toContainText('受保护');

  // 受保护链接复制必须二次确认，完整 token 只写入剪贴板。
  await page.getByTestId(`action-copy-${scenario.opmlAggregate.id}`).click();
  const copyConfirm = page.getByRole('alertdialog').filter({ hasText: '复制受保护的链接？' });
  await expect(copyConfirm).toContainText('完整值只写入剪贴板');
  await copyConfirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(copyConfirm).toBeHidden();
}

async function expectFileDeleteCopy(page: Page, aggregate: FileAggregate): Promise<void> {
  await page
    .getByTestId(`card-file-${aggregate.id}`)
    .getByTestId(`action-delete-${aggregate.id}`)
    .click();
  const confirm = page.getByRole('alertdialog').filter({
    hasText: `删除聚合「${aggregate.name}」？`,
  });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('公开链接会立即失效');
  await expect(confirm).toContainText('配置与缓存会被删除');
  await expect(confirm).not.toContainText('隐藏订阅链接');
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(confirm).toBeHidden();
  expect((await api.get(`${BASE_PATH}/api/v1/aggregates/${aggregate.id}`)).status()).toBe(200);
}

async function expectScopedFileSelector(page: Page, scenario: ListScenario): Promise<void> {
  const dialog = await openFileEditor(page, scenario.opmlAggregate.id);
  await expect(dialog).toContainText(scenario.opmlA.name);
  await expect(dialog).toContainText(scenario.opmlB.name);
  await expect(dialog).not.toContainText(scenario.rawA.name);
  await expect(dialog).not.toContainText(scenario.rawB.name);
  const html = await dialog.evaluate((element) => element.outerHTML);
  expect(html).not.toContain(`/opml/${scenario.opmlA.slug}.xml`);
  expect(html).not.toContain(`/raw/${scenario.rawA.slug}.txt`);
  expect(html).not.toContain(scenario.token);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

async function expectFileSearchAndFilter(page: Page, scenario: ListScenario): Promise<void> {
  await gotoHash(page, `#/aggregates?q=${encodeURIComponent('/opml/')}`);
  await expect(page.getByTestId(`card-file-${scenario.opmlAggregate.id}`)).toBeVisible();
  await expect(page.getByTestId(`card-file-${scenario.rawAggregate.id}`)).toHaveCount(0);
  await gotoHash(page, '#/aggregates');
  await page.getByTestId('filter-file').click();
  await expect(page).toHaveURL(/kind=file/);
  await expect(page.getByTestId('filter-file')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(scenario.fileCount);
}

async function expectFile390Layout(page: Page, aggregate: FileAggregate): Promise<void> {
  await openFileList(page, { width: 390, height: 844 });
  await expectNoPageOverflow(page);
  await expectFileCardBasics(page, aggregate, 'RAW', 2);
  const dialog = await openFileEditor(page, aggregate.id);
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.y).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(391);
    expect(box.y + box.height).toBeLessThanOrEqual(845);
  }
  const dialogOverflow = await dialog.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
  expect(dialogOverflow, '390 编辑器不横向溢出').toBeLessThanOrEqual(1);
  const selected = dialog.getByRole('list', { name: '已选资源顺序' });
  await expect(selected.getByRole('listitem')).toHaveCount(2);
  for (const item of await selected.getByRole('listitem').all()) {
    for (const control of await item.locator('button').all()) {
      const controlBox = await control.boundingBox();
      expect(controlBox, '选中行控件应有布局盒').not.toBeNull();
      if (controlBox) {
        expect(controlBox.width, '390 上移/下移/移除命中区宽').toBeGreaterThanOrEqual(39.5);
        expect(controlBox.height, '390 上移/下移/移除命中区高').toBeGreaterThanOrEqual(39.5);
      }
    }
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

async function expectReorderKeyboard(
  page: Page,
  aggregate: FileAggregate,
  first: ResourceFixture,
  second: ResourceFixture,
): Promise<void> {
  const dialog = await openFileEditor(page, aggregate.id);
  const selected = dialog.getByRole('list', { name: '已选资源顺序' });
  const moveDown = selected.getByRole('button', { name: `下移「${first.name}」` });
  await moveDown.focus();
  await expect(moveDown).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(
    dialog.getByRole('status').filter({ hasText: `${first.name} 已移到第 2 位` }),
  ).toHaveCount(1);
  const rows = selected.getByRole('listitem');
  await expect(rows.nth(0)).toContainText(second.name);
  await expect(rows.nth(1)).toContainText(first.name);
  const remove = selected.getByRole('button', { name: `移除「${first.name}」` });
  await remove.focus();
  await expect(remove).toBeFocused();
  await page.keyboard.press('Escape');
  await dismissDiscard(page);
  await expect(dialog).toBeHidden();
}

async function expectFileCreateKeyboard(page: Page, opml: ResourceFixture): Promise<void> {
  await gotoHash(page, '#/aggregates');
  await page.getByTestId('action-new-aggregate').click();
  const picker = page.getByTestId('dialog-type-picker');
  await expect(picker).toBeVisible();
  const fileOption = picker.getByTestId('type-option-file');
  await fileOption.focus();
  await page.keyboard.press('Enter');
  const create = page.getByTestId('dialog-aggregate');
  await expect(create).toBeVisible();
  await expect(create).toContainText('新建文件聚合');
  const formatGroup = create.getByRole('radiogroup', { name: '文件格式' });
  await expect(formatGroup).toBeVisible();

  const rawRadio = formatGroup.getByRole('radio', { name: /^raw/ });
  await rawRadio.focus();
  await page.keyboard.press('Space');
  await expect(rawRadio).toHaveAttribute('aria-checked', 'true');
  const opmlRadio = formatGroup.getByRole('radio', { name: /^OPML/ });
  await opmlRadio.focus();
  await page.keyboard.press('Enter');
  await expect(opmlRadio).toHaveAttribute('aria-checked', 'true');
  const resourceCheckbox = create.getByRole('checkbox', {
    name: new RegExp(escapeRegExp(opml.name)),
  });
  await resourceCheckbox.focus();
  await page.keyboard.press('Space');
  await expect(resourceCheckbox).toHaveAttribute('aria-checked', 'true');
  await expect(create.getByRole('list', { name: '已选资源顺序' })).toBeVisible();
  await closeCreateDialog(page);
  await expectNoPageOverflow(page);
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
});

test.afterAll(async () => {
  if (!api) return;
  await cleanupTracked();
  await expectNoFixtureResidue(api, PREFIX);
  await api.dispose();
});

test('文件聚合：UI 新建 OPML 单资源、复制链接、编辑追加第二个资源并去重合并', async ({ page }) => {
  try {
    const opmlA = await createOpmlResource('opml-a', [
      { title: 'R3-T & <A1>', xmlUrl: 'https://example.com/r3-a1.xml' },
      { title: 'A2', xmlUrl: 'https://example.com/r3-a2.xml' },
    ]);
    const opmlB = await createOpmlResource('opml-b', [
      { title: 'A2 重复', xmlUrl: 'https://example.com/r3-a2.xml' },
      { title: 'B2', xmlUrl: 'https://example.com/r3-b2.xml', category: 'R3-T-分类' },
    ]);
    const created = await createOpmlThroughUi(page, opmlA, label('UI OPML 单资源'));
    await expectFileCardBasics(page, created, 'OPML', 1);
    await expectSingleOpmlOutput(created, created.accessToken);
    await copyProtectedLink(page, created);
    await appendOpmlAndVerify(page, created, opmlA, opmlB, created.accessToken);
  } finally {
    await cleanupTracked();
  }
});

test('文件聚合 OPML：token、HEAD/ETag/304/CORS 与 404 语义，多资源按顺序合并', async () => {
  try {
    const opmlA = await createOpmlResource('opml-http-a', [
      { title: 'A1', xmlUrl: 'https://example.com/r3-http-a1.xml' },
      { title: 'A2', xmlUrl: 'https://example.com/r3-http-a2.xml' },
    ]);
    const opmlB = await createOpmlResource('opml-http-b', [
      { title: 'A2 重复', xmlUrl: 'https://example.com/r3-http-a2.xml' },
      { title: 'B2', xmlUrl: 'https://example.com/r3-http-b2.xml' },
    ]);
    const token = makeToken('opml');
    const aggregate = await createFileAggregate('OPML 受保护', 'opml', [opmlA.id], token);
    expect(aggregate.publicPath).toBe(`/opml/${aggregate.slug}`);

    await expectFileTokenHttp(aggregate, token);
    await expectFileNotFoundMatrix(aggregate, opmlA, token);
    await expectOpmlMergeAndRotation(aggregate, opmlA, opmlB, token);
    await expectShortFileTokenRejected(opmlA);
  } finally {
    await cleanupTracked();
  }
});

test('文件聚合 raw：单资源逐字节、多资源顺序拼接，UI 上移/移除后重新抓取', async ({ page }) => {
  try {
    const rawA = await createRawResource('raw-a', 'R3-T-RAW-A-无末尾换行');
    const rawB = await createRawResource('raw-b', 'R3-T-RAW-B-有末尾换行\n');

    const singleA = await createFileAggregate('raw 单 A', 'raw', [rawA.id]);
    expect(singleA.publicPath).toBe(`/raw/${singleA.slug}`);
    await expectRawBody(singleA.publicPath, 'R3-T-RAW-A-无末尾换行');

    const singleB = await createFileAggregate('raw 单 B', 'raw', [rawB.id]);
    await expectRawBody(singleB.publicPath, 'R3-T-RAW-B-有末尾换行\n');

    const multi = await createFileAggregate('raw 多资源', 'raw', [rawA.id, rawB.id]);
    await expectRawBody(multi.publicPath, 'R3-T-RAW-A-无末尾换行\nR3-T-RAW-B-有末尾换行\n');

    // UI 上移：顺序改为 B、A；B 已带末尾换行，直接拼接。移除 A 后只剩 B。
    await reorderRawThroughUi(page, multi, rawA, rawB);
    await expectRawBody(multi.publicPath, 'R3-T-RAW-B-有末尾换行\nR3-T-RAW-A-无末尾换行');
    await removeRawThroughUi(page, multi, rawA);
    await expectRawBody(multi.publicPath, 'R3-T-RAW-B-有末尾换行\n');
  } finally {
    await cleanupTracked();
  }
});

test('文件聚合校验：空选择被拒、格式切换清空已选、错 kind/混选被拒', async ({ page }) => {
  try {
    const opmlA = await createOpmlResource('validate-opml', [
      { title: 'V1', xmlUrl: 'https://example.com/r3-validate-1.xml' },
    ]);
    const rawA = await createRawResource('validate-raw', 'R3-T validate raw\n');

    await openFileList(page);
    await page.getByTestId('action-new-aggregate').click();
    const dialog = page.getByTestId('dialog-aggregate');
    await expect(dialog).toBeVisible();
    await dialog.locator('#aggregate-name').fill(label('空选择文件聚合'));

    await dialog.getByRole('button', { name: '创建聚合' }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('请至少选择一个 OPML 资源').first()).toBeVisible();

    // 已选 OPML 后切换 raw：清空已选并给出不能混选提示。
    await dialog.getByRole('checkbox', { name: new RegExp(escapeRegExp(opmlA.name)) }).click();
    await expect(dialog.getByRole('list', { name: '已选资源顺序' })).toBeVisible();
    const formatGroup = dialog.getByRole('radiogroup', { name: '文件格式' });
    await formatGroup.getByRole('radio', { name: /^raw/ }).click();
    await expect(dialog.getByText('已清空所选资源：OPML 与 raw 不能混选。')).toBeVisible();
    await expect(dialog.getByRole('list', { name: '已选资源顺序' })).toHaveCount(0);
    await expect(formatGroup.getByRole('radio', { name: /^raw/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(dialog.getByText(/已选 0 \//)).toBeVisible();
    await closeCreateDialog(page);

    // API：空选择、错 kind、混选均 400，不写库。
    const invalidBodies: Record<string, unknown>[] = [
      { name: label('API 空选择'), kind: 'file', config: { format: 'opml', resourceIds: [] } },
      {
        name: label('API 错 kind'),
        kind: 'file',
        config: { format: 'opml', resourceIds: [rawA.id] },
      },
      {
        name: label('API 混选'),
        kind: 'file',
        config: { format: 'opml', resourceIds: [opmlA.id, rawA.id] },
      },
    ];
    for (const body of invalidBodies) {
      const response = await api.post(`${BASE_PATH}/api/v1/aggregates`, { data: body });
      expect(response.status(), await response.text()).toBe(422);
    }
    const names = (await listFileAggregates()).map((item) => item.name);
    expect(names).not.toContain(label('API 空选择'));
    expect(names).not.toContain(label('API 错 kind'));
    expect(names).not.toContain(label('API 混选'));
  } finally {
    await cleanupTracked();
  }
});

test('文件聚合编辑器：编辑态格式锁定、只列同格式资源、不显示资源公开地址', async ({ page }) => {
  try {
    const opmlA = await createOpmlResource('lock-opml', [
      { title: 'L1', xmlUrl: 'https://example.com/r3-lock-1.xml' },
    ]);
    const rawA = await createRawResource('lock-raw', 'R3-T lock raw\n');
    const opmlAggregate = await createFileAggregate('锁定 OPML', 'opml', [opmlA.id]);
    const rawAggregate = await createFileAggregate('锁定 raw', 'raw', [rawA.id]);

    await openFileList(page);
    const dialog = await openFileEditor(page, opmlAggregate.id);
    const formatGroup = dialog.getByRole('radiogroup', { name: '文件格式' });
    await expect(formatGroup.getByRole('radio', { name: /^OPML/ })).toBeChecked();
    await expect(formatGroup.getByRole('radio', { name: /^OPML/ })).toBeDisabled();
    await expect(formatGroup.getByRole('radio', { name: /^raw/ })).toBeDisabled();
    await expect(dialog.getByText('格式创建后不可更改；如需另一种格式请新建聚合。')).toBeVisible();
    await expect(dialog).toContainText(opmlA.name);
    await expect(dialog).not.toContainText(rawA.name);
    const html = await dialog.evaluate((element) => element.outerHTML);
    for (const forbidden of [
      `/opml/${opmlA.slug}.xml`,
      `/raw/${rawA.slug}.txt`,
      opmlA.accessToken ?? '',
      rawA.accessToken ?? '',
    ]) {
      if (forbidden) expect(html, '编辑器不应出现资源公开地址或密钥').not.toContain(forbidden);
    }

    // API 改 format 被拒，原值不变。
    const before = await aggregateDetail(opmlAggregate.id);
    const change = await updateAggregate(
      opmlAggregate.id,
      {},
      {
        format: 'raw',
        resourceIds: [opmlA.id],
      },
    );
    expect(change.status(), await change.text()).toBe(422);
    const after = await aggregateDetail(opmlAggregate.id);
    expect(after.config.format).toBe('opml');
    expect(after.config.resourceIds).toEqual([opmlA.id]);
    expect(after.publicPath).toBe(before.publicPath);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    const rawDialog = await openFileEditor(page, rawAggregate.id);
    await expect(
      rawDialog.getByRole('radiogroup', { name: '文件格式' }).getByRole('radio', { name: /^raw/ }),
    ).toBeChecked();
    await expect(rawDialog).toContainText(rawA.name);
    await expect(rawDialog).not.toContainText(opmlA.name);
  } finally {
    await cleanupTracked();
  }
});

test('文件聚合：停用后公开链接 404，启用恢复', async ({ page }) => {
  try {
    const rawA = await createRawResource('toggle-raw', 'R3-T toggle raw\n');
    const token = makeToken('toggle');
    const opmlAggregate = await createFileAggregate('停用切换', 'raw', [rawA.id], token);

    await openFileList(page);
    const card = page.getByTestId(`card-file-${opmlAggregate.id}`);
    await expect(card).toBeVisible();
    await card.getByRole('switch', { name: `停用聚合 ${opmlAggregate.name}` }).click();
    await expect(card).toContainText('停用');
    await expectNotFound(
      `${opmlAggregate.publicPath}?token=${encodeURIComponent(token)}`,
      '停用聚合',
    );

    await card.getByRole('switch', { name: `启用聚合 ${opmlAggregate.name}` }).click();
    await expect(card).toContainText('已发布');
    const resumed = await api.get(`${opmlAggregate.publicPath}?token=${encodeURIComponent(token)}`);
    expect(resumed.status()).toBe(200);
  } finally {
    await cleanupTracked();
  }
});

test('文件聚合：停用成员被跳过（partial），全部不可用返回 502', async () => {
  try {
    const rawA = await createRawResource('partial-a', 'R3-T partial A\n');
    const rawB = await createRawResource('partial-b', 'R3-T partial B\n');
    const aggregate = await createFileAggregate('部分可用', 'raw', [rawA.id, rawB.id]);

    const baseline = await api.get(aggregate.publicPath);
    expect(baseline.status()).toBe(200);
    expect(await baseline.text()).toBe('R3-T partial A\nR3-T partial B\n');

    await setResourceEnabled(rawA.id, false);
    const partial = await api.get(aggregate.publicPath);
    expect(partial.status()).toBe(200);
    expect(partial.headers()['x-subdeck-partial']).toBe('1');
    expect(await partial.text()).toBe('R3-T partial B\n');

    await setResourceEnabled(rawB.id, false);
    const unavailable = await api.get(aggregate.publicPath);
    expect(unavailable.status(), '全部成员停用应 502').toBe(502);
    expect(unavailable.headers()['cache-control']).toBe('no-store');
    const unavailableBody = await unavailable.text();
    expect(unavailableBody).not.toContain('R3-T partial A');
    expect(unavailableBody).not.toContain('R3-T partial B');
  } finally {
    await cleanupTracked();
  }
});

test('文件聚合列表：筛选/计数/卡片/删除文案/无接入，资源选择器不渲染公开地址', async ({ page }) => {
  try {
    const scenario = await seedListScenario();
    await openFileList(page);
    await expectFileListCards(page, scenario);
    await expectFileDeleteCopy(page, scenario.opmlAggregate);
    await expectScopedFileSelector(page, scenario);
    await expectFileSearchAndFilter(page, scenario);
  } finally {
    await cleanupTracked();
  }
});

test('文件聚合 390：无横向溢出、选中行控件 40×40，类型/格式/资源/排序键盘可达', async ({
  page,
}) => {
  try {
    const opmlA = await createOpmlResource('kbd-opml', [
      { title: 'K1', xmlUrl: 'https://example.com/r3-kbd-1.xml' },
    ]);
    const rawA = await createRawResource('kbd-raw-a', 'R3-T kbd A\n');
    const rawB = await createRawResource('kbd-raw-b', 'R3-T kbd B\n');
    const aggregate = await createFileAggregate('键盘文件聚合', 'raw', [rawA.id, rawB.id]);

    await expectFile390Layout(page, aggregate);
    await expectReorderKeyboard(page, aggregate, rawA, rawB);
    await expectFileCreateKeyboard(page, opmlA);
  } finally {
    await cleanupTracked();
  }
});
