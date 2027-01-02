import type { Locator, Page, Route } from '@playwright/test';
import { expect, test } from '../helpers/playwright';
import { gotoHash, loginApi } from '../helpers/e2e-helpers';
import {
  installConversationRoutes,
  rollbackCompletedFixture903,
  rollbackConflictFixture904,
  rollbackResourceFixture901,
  rollbackTimeoutFixture905,
  rollbackRunFixture7,
  uninstallConversationRoutes,
} from '../helpers/ai-workbench-fixtures';

/*
 * AI 工作台 Phase 4 批 1 回滚提案走查（02-ui §9.3 / AC-20）：
 * - 390/1440 × 深/浅：待审批、执行完成、冲突失败、超时失败（结果未确认/禁用重试）态无横向溢出；两个分批按钮点到全部展开再断言；
 * - 键盘路径：拒绝 → 查看改动与影响 → 批准并执行；Enter 展开焦点不动；主按钮弹窗焦点落取消；
 * Tab 到确认；Esc 回主按钮；
 * - 受控 POST /proposals/:id/approve 返回完成态：要点与警告可见，「查看结果」落 #/r/7；
 * - 冲突夹具：固定文案与「重新生成」，无主按钮。全部受控路由，不写库，无真实外联。
 */

const CONVERSATION = {
  id: 1,
  title: '回滚示例',
  status: 'active',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_050_000,
  lastMessageAt: 1_700_000_050_000,
};

const MESSAGES = [
  {
    id: 1,
    runId: 7,
    role: 'user',
    content: '把示例规则回滚到版本 2',
    meta: null,
    interrupted: false,
    createdAt: 1_700_000_000_000,
  },
];

function timelineProposal(fixture: Record<string, unknown>): Record<string, unknown> {
  return { ...fixture, runId: 7, conversationId: 1 };
}

async function openTimelineWithProposal(
  page: Page,
  proposals: Array<Record<string, unknown>>,
): Promise<void> {
  await page.goto('about:blank');
  await installConversationRoutes(page, {
    conversation: CONVERSATION,
    messages: MESSAGES,
    runs: [rollbackRunFixture7],
    proposals,
  });
  await gotoHash(page, '#/ai?conversation=1');
  await expect(page.getByTestId('proposal-card')).toHaveCount(1, { timeout: 15_000 });
}

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.waitForTimeout(100);
  const overflow = await page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
  expect(overflow, `${label} 横向溢出`).toBeLessThanOrEqual(1);
}

async function clickAllBatches(page: Page): Promise<void> {
  for (const testId of ['proposal-rollback-more', 'proposal-rollback-impact-more']) {
    const button = page.getByTestId(testId);
    for (let guard = 0; guard < 10 && (await button.count()) > 0; guard += 1) {
      await button.click();
    }
    await expect(button).toHaveCount(0);
  }
}

async function checkAwaitingOverflow(page: Page, label: string): Promise<void> {
  await expectNoHorizontalOverflow(page, label);
  const toggle = page.getByTestId('proposal-toggle-content');
  await toggle.click();
  await expect(page.getByTestId('proposal-rollback-more')).toBeVisible();
  await expect(page.getByTestId('proposal-rollback-impact-more')).toBeVisible();
  await clickAllBatches(page);
  await expect(page.getByTestId('proposal-rollback-line')).toHaveCount(12);
  await expect(page.getByTestId('proposal-rollback-impact-item')).toHaveCount(7);
  await expectNoHorizontalOverflow(page, `${label} 全展开`);
}

async function checkStateOverflow(page: Page, label: string): Promise<void> {
  await expectNoHorizontalOverflow(page, label);
  await expect(page.getByTestId('proposal-rollback-badge')).toBeVisible();
}

async function walkKeyboardToDialog(page: Page): Promise<void> {
  const reject = page.getByRole('button', { name: '拒绝' });
  await reject.focus();
  await page.keyboard.press('Tab');
  const toggle = page.getByTestId('proposal-toggle-content');
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Tab');
  const primary = page.getByTestId('proposal-primary');
  await expect(primary).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByTestId('proposal-confirm-dialog');
  await expect(dialog).toBeVisible();
  const cancel = page.getByRole('button', { name: '取消' });
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('proposal-confirm-accept')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(primary).toBeFocused();
}

async function approveAndOpenResult(
  page: Page,
  list: Array<Record<string, unknown>>,
): Promise<void> {
  const completed = timelineProposal({
    ...rollbackCompletedFixture903,
    id: 901,
    number: 'PB-000901',
    targetId: '7',
    targetType: 'resource',
  });
  const approveMatcher = /\/api\/v1\/ai-workbench\/proposals\/901\/approve(?:\?.*)?$/;
  const handler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    list[0] = completed;
    await route.fulfill({ status: 200, json: { data: completed } });
  };
  await page.route(approveMatcher, handler);
  await page.getByTestId('proposal-primary').click();
  await page.getByTestId('proposal-confirm-accept').click();
  await expect(page.getByTestId('proposal-exec-notes')).toContainText('回滚到版本 2', {
    timeout: 15_000,
  });
  const warnings: Locator = page.getByTestId('proposal-exec-warning');
  await expect(warnings).toHaveCount(2);
  const openResult = page.getByRole('button', { name: '查看结果' });
  await expect(openResult).toBeVisible();
  await openResult.click();
  await expect(page).toHaveURL(/#\/r\/7/);
  await page.unroute(approveMatcher, handler);
}

interface Combo {
  width: number;
  height: number;
  scheme: 'light' | 'dark';
  label: string;
}

const COMBOS: Combo[] = [
  { width: 390, height: 844, scheme: 'light', label: '390 浅' },
  { width: 390, height: 844, scheme: 'dark', label: '390 深' },
  { width: 1440, height: 900, scheme: 'light', label: '1440 浅' },
  { width: 1440, height: 900, scheme: 'dark', label: '1440 深' },
];

async function checkAllStates(page: Page, combo: Combo, fixturesRef: null): Promise<void> {
  void fixturesRef;
  await page.setViewportSize({ width: combo.width, height: combo.height });
  await page.emulateMedia({ colorScheme: combo.scheme });
  await openTimelineWithProposal(page, [timelineProposal(rollbackResourceFixture901)]);
  await checkAwaitingOverflow(page, combo.label);
  await uninstallConversationRoutes(page);
  await openTimelineWithProposal(page, [timelineProposal(rollbackCompletedFixture903)]);
  await expect(page.getByTestId('proposal-exec-notes')).toContainText('回滚到版本 2');
  await expect(page.getByTestId('proposal-exec-warning')).toHaveCount(2);
  await checkStateOverflow(page, `${combo.label} 完成`);
  await uninstallConversationRoutes(page);
  await openTimelineWithProposal(page, [timelineProposal(rollbackConflictFixture904)]);
  await expect(page.getByText('对象在此期间有变更，需要重新生成提案')).toBeVisible();
  await expect(page.getByRole('button', { name: '重新生成' })).toBeVisible();
  await expect(page.getByTestId('proposal-primary')).toHaveCount(0);
  await checkStateOverflow(page, `${combo.label} 冲突`);
  await uninstallConversationRoutes(page);
  await openTimelineWithProposal(page, [timelineProposal(rollbackTimeoutFixture905)]);
  await expect(
    page.getByText('执行超时，结果未确认；请先核对对象现状，不要直接重试'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '重新生成' })).toBeVisible();
  await expect(page.getByRole('button', { name: '重试执行' })).toHaveCount(0);
  await expect(page.getByTestId('proposal-primary')).toHaveCount(0);
  await checkStateOverflow(page, `${combo.label} 超时`);
  await uninstallConversationRoutes(page);
}

test('回滚提案四态走查：390/1440 深浅色无横向溢出与分批全展开', async ({ page }) => {
  test.setTimeout(180_000);
  await loginApi(page.request);
  for (const combo of COMBOS) {
    await checkAllStates(page, combo, null);
  }
});

test('回滚提案键盘路径、审批完成要点与查看结果落点', async ({ page }) => {
  test.setTimeout(180_000);
  await loginApi(page.request);
  for (const combo of COMBOS.slice(0, 2)) {
    await page.setViewportSize({ width: combo.width, height: combo.height });
    await page.emulateMedia({ colorScheme: combo.scheme });
    const list = [timelineProposal(rollbackResourceFixture901)];
    await openTimelineWithProposal(page, list);
    await walkKeyboardToDialog(page);
    await approveAndOpenResult(page, list);
    await page.unroute(/\/api\/v1\/ai-workbench\/proposals\/901\/approve(?:\?.*)?$/);
    await uninstallConversationRoutes(page);
  }
});
