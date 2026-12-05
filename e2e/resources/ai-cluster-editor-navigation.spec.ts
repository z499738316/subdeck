import { expect, test, type Page } from '../helpers/playwright';
import {
  BASE_PATH,
  createResource,
  deleteEntity,
  gotoHash,
  loginApi,
} from '../helpers/e2e-helpers';

/*
 * AC-24-2：AI 模型编辑器有未保存修改时删除/创建副本后的导航。
 * 真实后端 + 临时 DATA_DIR；数据使用 R1-T-AIEDIT- 唯一前缀并在用例结束删除。
 */

const PREFIX = 'R1-T-AIEDIT';

function resourceBody(suffix: string) {
  return {
    name: `${PREFIX}-${suffix}`,
    slug: `${PREFIX.toLowerCase()}-${suffix}`,
    kind: 'ai_model',
    ai: {
      modelType: 'chat',
      model: 'r1-t-aiedit-model',
      baseUrl: 'https://api.example.test/v1',
      auth: 'none',
      allowPrivate: true,
    },
    enabled: true,
  };
}

async function makeDirty(page: Page): Promise<void> {
  await page.getByTestId('cluster-enabled').click();
  await expect(page.getByTestId('editor-dirty')).toHaveText('dirty');
}

async function deleteResource(page: Page, id: number | string): Promise<void> {
  await deleteEntity(page.request, `${BASE_PATH}/api/v1/resources/${id}`).catch(() => undefined);
}

test('有未保存修改时删除：落到「AI 模型」页且不弹未保存确认', async ({ page }) => {
  await loginApi(page.request);
  const resource = await createResource(page.request, resourceBody('delete'));
  try {
    await gotoHash(page, `#/ai-models?q=${PREFIX.toLowerCase()}`);
    await page.getByTestId(`action-manage-cluster-${resource.id}`).click();
    await expect(page).toHaveURL(new RegExp(`#/r/${resource.id}$`));
    await makeDirty(page);

    await page.getByTestId('action-cluster-more').click();
    await page.getByRole('menuitem', { name: '删除模型' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('删除该 AI 模型？');
    await dialog.getByRole('checkbox').check();
    await dialog.getByRole('button', { name: '删除 AI 模型' }).click();

    await expect(page).toHaveURL(/#\/ai-models$/);
    await expect(page.getByText('有未保存的修改')).toHaveCount(0);
  } finally {
    await deleteResource(page, resource.id);
  }
});

test('有未保存修改时创建副本：打开副本编辑器，返回能回到来时的列表', async ({ page }) => {
  await loginApi(page.request);
  const resource = await createResource(page.request, resourceBody('copy'));
  let copiedId: string | null = null;
  try {
    await gotoHash(page, `#/ai-models?q=${PREFIX.toLowerCase()}`);
    await page.getByTestId(`action-manage-cluster-${resource.id}`).click();
    await expect(page).toHaveURL(new RegExp(`#/r/${resource.id}$`));
    await makeDirty(page);

    await page.getByTestId('action-cluster-more').click();
    await page.getByRole('menuitem', { name: '创建模型副本' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('创建 AI 模型副本？');
    await dialog.getByRole('button', { name: '创建副本' }).click();

    await expect(page).toHaveURL(/#\/r\/\d+$/);
    const match = page.url().match(/#\/r\/(\d+)$/);
    copiedId = match ? match[1] : null;
    await expect(page.getByTestId('editor-dirty')).toHaveText('clean');

    await page.getByTestId('action-back').click();
    await expect(page).toHaveURL(/#\/ai-models\?q=r1-t-aiedit$/);
    await expect(page.getByText('有未保存的修改')).toHaveCount(0);
  } finally {
    if (copiedId) await deleteResource(page, copiedId);
    await deleteResource(page, resource.id);
  }
});
