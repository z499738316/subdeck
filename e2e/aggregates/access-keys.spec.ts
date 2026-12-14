import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import {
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
 * 聚合访问密钥面板（4.6.0）：卡片入口、默认密钥、一次性明文、关闭后仅掩码、390 无溢出。
 * 明文只保存在测试内存与剪贴板动作中，不写日志/截图/manifest。
 */

const PREFIX = `R6-AK-${uniqueSuffix()}-`;
const TOKEN = `R6-AK-token-${uniqueSuffix()}`;
const NEW_KEY_TOKEN = `R6-AK-new-key-${uniqueSuffix()}`;

let api: APIRequestContext;
let aggregate: AggregateFixture & { revision?: number };
let resource: ResourceFixture | null = null;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  resource = await createResource(api, {
    name: `${PREFIX}规则资源`,
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,r6-ak.example,PROXY\n',
  });
  aggregate = await createAggregate(api, {
    name: `${PREFIX}规则聚合`,
    kind: 'rules',
    accessToken: TOKEN,
    ruleIds: [resource.id],
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
  });
});

test.afterAll(async () => {
  if (!api) return;
  await deleteEntity(api, `/api/v1/aggregates/${aggregate?.id}`);
  if (resource) await deleteEntity(api, `/api/v1/resources/${resource.id}`);
  await expectNoFixtureResidue(api, PREFIX);
  await api.dispose();
});

test('AK-E2E-01 卡片入口创建密钥：一次性明文、关闭后仅掩码', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/aggregates?kind=rules');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await page.getByTestId(`action-keys-${aggregate.id}`).click();

  const panelDialog = page.getByTestId('dialog-aggregate-keys');
  await expect(panelDialog).toBeVisible();
  await expect(panelDialog).toContainText('默认密钥');
  await expect(panelDialog).not.toContainText(TOKEN);

  await panelDialog.getByTestId('keys-create').click();
  const createDialog = page.getByTestId('dialog-key-create');
  await expect(createDialog).toBeVisible();
  await createDialog.getByLabel('名称').fill(`${PREFIX}客户端`);
  await createDialog.locator('input[type="password"]').first().fill(NEW_KEY_TOKEN);
  await createDialog.getByRole('button', { name: '创建密钥' }).click();

  const resultDialog = page.getByTestId('dialog-key-secret');
  await expect(resultDialog).toBeVisible();
  await expect(resultDialog).toContainText('密钥创建成功');
  await expect(resultDialog).toContainText('仅显示一次');
  // 关闭未复制会二次确认；关闭后明文不留在 DOM。
  await resultDialog.getByRole('button', { name: '完成', exact: true }).click();
  const confirm = page.getByRole('alertdialog').filter({ hasText: '尚未复制密钥' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: '仍然关闭' }).click();
  await expect(resultDialog).toBeHidden();
  await expect(page.locator('body')).not.toContainText(TOKEN);

  const listDialog = page.getByTestId('dialog-aggregate-keys');
  await expect(listDialog).toContainText(`${PREFIX}客户端`);
  await expect(listDialog).toContainText('****');
  await page.keyboard.press('Escape');
});

test('AK-E2E-02 390px 密钥面板无横向溢出、操作可达', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  await gotoHash(page, '#/aggregates?kind=rules');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await page.getByTestId(`action-keys-${aggregate.id}`).click();
  const dialog = page.getByTestId('dialog-aggregate-keys');
  await expect(dialog).toBeVisible();
  await expectNoPageOverflow(page);
  await expect(dialog.getByText('默认密钥').first()).toBeVisible();
  await expect(dialog.getByRole('button', { name: /轮换密钥「默认密钥」/ })).toBeVisible();
  await page.keyboard.press('Escape');
});
