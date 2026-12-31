import type { Page, Route } from '@playwright/test';
import { expect, test } from '../helpers/playwright';
import { gotoHash, loginApi } from '../helpers/e2e-helpers';
import {
  OUTPUT_POSTMORTEM_DRAFT,
  PLAN_CONVERSATION_ID,
  TVBOX_CONVERSATION_ID,
  installConversationRoutes,
  installOutputRoutes,
  installPlanRoutes,
  outputFixture102,
  planPendingOptions,
  planPendingView,
  planStoppedOptions,
  planStoppedView,
  proposalFixture900,
  runFixture42,
  tvboxConversationOptions,
  tvboxMergeProposalFixture,
  tvboxRemoveProposalFixture,
  uninstallConversationRoutes,
  uninstallOutputRoutes,
  uninstallPlanRoutes,
  type ConversationRouteOptions,
} from '../helpers/ai-workbench-fixtures';

/*
 * AI 工作台 Phase 4 批 6 前端受控 e2e（01 AC-09…AC-17 / 02-ui §3.1–§3.4 / §4）：
 * - 计划卡停点/重试/取消剩余/整体确认弹窗/409/无计划懒查询（全部由 page.route 桩响应）；
 * - TVBox 合并与删除提案内容区、确认弹窗完整清单、地址纯文本不可点、12 项折叠；
 * - 采用草稿入口（预填不发送、超长禁用）与 adopt 提案「查看草稿」直达取证草稿页签；
 * - 不写库、不碰生产数据、不自动发送对话消息。
 */

const NOT_FOUND_PLAN = {
  status: 404,
  json: { error: { code: 'not_found', message: '计划不存在' } },
};

interface ProposalCall {
  id: number;
  action: string;
  body: Record<string, unknown>;
}

function parseJsonBody(route: Route): Record<string, unknown> {
  try {
    const parsed = route.request().postDataJSON() as unknown;
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function installProposalActionRoutes(
  page: Page,
  respond: (call: ProposalCall) => { status?: number; json?: unknown },
): Promise<ProposalCall[]> {
  const calls: ProposalCall[] = [];
  const matcher = /\/api\/v1\/ai-workbench\/proposals\/(\d+)\/(approve|reject|cancel)(?:\?.*)?$/;
  await page.route(matcher, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    const match = matcher.exec(route.request().url());
    const call: ProposalCall = {
      id: Number(match?.[1] ?? 0),
      action: match?.[2] ?? '',
      body: parseJsonBody(route),
    };
    calls.push(call);
    const result = respond(call);
    await route.fulfill({
      status: result.status ?? 200,
      contentType: 'application/json',
      body: result.json === undefined ? '' : JSON.stringify(result.json),
    });
  });
  return calls;
}

function watchRequests(page: Page, fragment: string, method = 'GET'): string[] {
  const urls: string[] = [];
  page.on('request', (request) => {
    if (request.method() === method && request.url().includes(fragment)) urls.push(request.url());
  });
  return urls;
}

function watchPostBodies(page: Page, fragment: string): unknown[] {
  const bodies: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !request.url().includes(fragment)) return;
    try {
      bodies.push(request.postDataJSON());
    } catch {
      bodies.push(null);
    }
  });
  return bodies;
}

async function openAi(page: Page, hash: string): Promise<void> {
  await loginApi(page.request);
  await gotoHash(page, hash);
  await expect(page.getByTestId('page-ai')).toBeVisible({ timeout: 15_000 });
}

function step(page: Page, stepNo: number) {
  return page.locator(`[data-testid="plan-step"][data-step-no="${stepNo}"]`);
}

async function openPlanConversation(page: Page): Promise<void> {
  await installConversationRoutes(page, planStoppedOptions());
  await installPlanRoutes(page, { plan: planStoppedView });
  await openAi(page, `#/ai?conversation=${PLAN_CONVERSATION_ID}`);
  await expect(page.getByTestId('plan-card')).toBeVisible();
}

test('停点计划卡：步骤状态、受阻与依赖/无预演差异、计划提案不重复出现在时间线', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const approveCalls = await installProposalActionRoutes(page, () => ({ status: 500, json: {} }));
  await openPlanConversation(page);
  const heading = page.locator(`#plan-title-${PLAN_CONVERSATION_ID}`);
  await expect(heading).toContainText('计划 · 3 步 ·');
  await expect(heading).toContainText('停于第 2 步');
  await expect(page.getByTestId('proposal-card')).toHaveCount(3);
  await expect(
    page.locator('[data-testid="plan-steps"] [data-testid="proposal-card"]'),
  ).toHaveCount(3);
  await expect(step(page, 1).getByTestId('proposal-status-label')).toContainText('执行完成');
  await expect(step(page, 2).getByTestId('proposal-status-label')).toContainText('执行失败');
  await expect(step(page, 2).getByRole('button', { name: '重试执行' })).toBeVisible();
  await expect(step(page, 3).getByTestId('plan-step-dependency')).toContainText(
    '依赖第 1 步的结果，无预演差异',
  );
  await expect(step(page, 3).getByTestId('proposal-dry-run-deferred')).toContainText(
    '本步引用第 1 步的结果，执行到本步时才复核最终改动；执行前不展示改动内容',
  );
  await expect(step(page, 3).getByTestId('plan-step-blocked')).toHaveText(
    '计划停在某个步骤，请先处理该步骤或取消剩余步骤',
  );
  const step3Primary = step(page, 3).getByTestId('proposal-primary');
  await expect(step3Primary).toHaveAttribute('aria-disabled', 'true');
  await step3Primary.click({ force: true });
  await page.waitForTimeout(250);
  expect(approveCalls).toHaveLength(0);
});

test('停点计划卡：区尾停点说明、重试引导、取消剩余与定位聚焦（无整体确认按钮）', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const planGets = watchRequests(page, `/runs/${PLAN_CONVERSATION_ID}/plan`);
  await openPlanConversation(page);
  const footer = page.getByTestId('plan-footer');
  await expect(footer.getByTestId('plan-stop-note')).toContainText('计划停于');
  await expect(footer.getByTestId('plan-stop-note')).toContainText('执行失败');
  await expect(footer.getByTestId('plan-locate-step')).toHaveAttribute(
    'aria-label',
    '定位到第 2 步',
  );
  await expect(footer.getByTestId('plan-retry-guide')).toHaveText(
    '第 2 步可重试，重试成功后可继续按顺序执行',
  );
  await expect(footer.getByTestId('plan-stop-supplement')).toHaveText(
    '之后的步骤保持待处理，可取消剩余步骤',
  );
  await expect(footer.getByTestId('plan-retry-step')).toHaveAttribute(
    'aria-label',
    '重试第 2 步 · 重试执行',
  );
  await expect(footer.getByTestId('plan-cancel-remaining')).toHaveText('取消剩余步骤');
  await expect(footer.getByTestId('plan-approve-all')).toHaveCount(0);
  await footer.getByTestId('plan-locate-step').click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return active?.closest('[data-testid="plan-step"]')?.getAttribute('data-step-no') ?? '';
      }),
    )
    .toBe('2');
  await page.waitForTimeout(350);
  expect(planGets).toHaveLength(1);
});

test('停点重试：缺确认返回 422 后弹确认框，确认按钮才携带 confirm:true 重发且只发一次', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await installProposalActionRoutes(page, (call) => {
    if (call.body.confirm !== true) {
      return {
        status: 422,
        json: {
          error: { code: 'explicit_confirmation_required', message: '需要确认后才能执行' },
        },
      };
    }
    return {
      status: 200,
      json: {
        data: {
          id: 302,
          number: 'PB-000302',
          status: 'completed',
          statusLabel: '执行完成',
          proposalRevision: 3,
        },
      },
    };
  });
  await openPlanConversation(page);
  await page.getByTestId('plan-retry-step').click();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toMatchObject({ id: 302, action: 'approve', body: { proposalRevision: 2 } });
  expect(calls[0].body).not.toHaveProperty('confirm');
  const dialog = page.getByTestId('proposal-confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading')).toContainText('每日巡检');
  await expect(dialog).toContainText('确认后立即执行，执行结果写入审计');
  await page.waitForTimeout(250);
  expect(calls).toHaveLength(1);
  await dialog.getByTestId('proposal-confirm-accept').click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1]).toMatchObject({
    id: 302,
    action: 'approve',
    body: { proposalRevision: 2, confirm: true },
  });
  await expect(page.getByTestId('announce-polite')).toContainText('提案 PB-000302 执行完成');
  await page.waitForTimeout(400);
  expect(calls).toHaveLength(2);
});

test('停点取消剩余：只拒绝待审批步骤、无二次确认、不调用整体确认', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await installProposalActionRoutes(page, (call) => ({
    status: 200,
    json: {
      data: {
        id: call.id,
        number: 'PB-000303',
        status: 'rejected',
        statusLabel: '拒绝',
        proposalRevision: 2,
      },
    },
  }));
  const planApproves = watchRequests(page, `/runs/${PLAN_CONVERSATION_ID}/plan/approve`, 'POST');
  await openPlanConversation(page);
  await page.getByTestId('plan-cancel-remaining').click();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toMatchObject({ id: 303, action: 'reject', body: { proposalRevision: 1 } });
  await expect(page.getByTestId('proposal-confirm-dialog')).toHaveCount(0);
  await expect(page.getByTestId('announce-polite')).toContainText('提案 PB-000303 拒绝');
  await page.waitForTimeout(400);
  expect(calls).toHaveLength(1);
  expect(planApproves).toHaveLength(0);
});

test('整体确认弹窗：逐字文案与清单、取消初始焦点、Esc 回主按钮、确认只发一次 confirm:true', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const approveBodies = watchPostBodies(page, `/runs/${PLAN_CONVERSATION_ID}/plan/approve`);
  let approved = false;
  await installConversationRoutes(page, planPendingOptions());
  await installPlanRoutes(page, {
    plan: () => (approved ? planStoppedView : planPendingView),
    approve: () => {
      approved = true;
      return { status: 200, json: { data: planStoppedView }, delayMs: 1100 };
    },
  });
  await openAi(page, `#/ai?conversation=${PLAN_CONVERSATION_ID}`);
  const trigger = page.getByTestId('plan-approve-all');
  await expect(trigger).toHaveText('按顺序执行剩余 3 步');
  await expect(page.getByTestId('plan-cancel-remaining')).toHaveCount(0);
  await trigger.click();
  const dialog = page.getByTestId('plan-approve-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading')).toHaveText('按顺序执行 3 步？');
  await expect(dialog).toContainText(
    '将依次执行第 1 到第 3 步，任一步失败即停止，执行完成的步骤不会自动撤销；每一步都会单独写审计。',
  );
  const items = dialog.getByTestId('plan-approve-step');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('1. PB-000301 · 新建规则「示例规则」');
  await expect(items.nth(0)).toContainText('新建 · 低风险');
  await expect(items.nth(1)).toContainText('新建 · 高风险');
  await expect(items.nth(1)).toContainText('需二次确认');
  await expect(items.nth(2)).toContainText('新建 · 低风险');
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.textContent?.trim() ?? ''))
    .toBe('取消');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('plan-approve-all');
  expect(approveBodies).toHaveLength(0);

  await trigger.click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('plan-approve-accept').click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => approveBodies.length).toBe(1);
  expect(approveBodies[0]).toEqual({ confirm: true });
  await expect(page.locator(`#plan-title-${PLAN_CONVERSATION_ID}`)).toContainText('停于第 2 步');
  await expect(page.getByTestId('announce-urgent')).toContainText('计划停于第 2 步');
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.id ?? ''))
    .toBe(`plan-title-${PLAN_CONVERSATION_ID}`);
  await page.waitForTimeout(400);
  expect(approveBodies).toHaveLength(1);
});

test('整体确认 409 冲突：显示错误与刷新播报、保留按钮且不自动重发', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const approvePosts = watchRequests(page, `/runs/${PLAN_CONVERSATION_ID}/plan/approve`, 'POST');
  await installConversationRoutes(page, planPendingOptions());
  await installPlanRoutes(page, {
    plan: planPendingView,
    approve: () => ({
      status: 409,
      json: { error: { code: 'proposal_revision_conflict', message: '提案刚被处理过，请刷新' } },
      delayMs: 1100,
    }),
  });
  await openAi(page, `#/ai?conversation=${PLAN_CONVERSATION_ID}`);
  await page.getByTestId('plan-approve-all').click();
  await page.getByTestId('plan-approve-accept').click();
  await expect(page.getByTestId('plan-approve-error')).toHaveText('提案刚被处理过，请刷新');
  await expect(page.getByTestId('announce-urgent')).toContainText('提案刚被处理过，正在刷新');
  await expect(page.getByTestId('plan-approve-all')).toBeVisible();
  await page.waitForTimeout(500);
  expect(approvePosts).toHaveLength(1);
});

test('无计划 404：不渲染计划卡且计划查询只请求一次（缓存 null 不重复）', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const planGets = watchRequests(page, `/runs/${PLAN_CONVERSATION_ID}/plan`);
  await installConversationRoutes(page, planStoppedOptions());
  await installPlanRoutes(page, { plan: NOT_FOUND_PLAN });
  await openAi(page, `#/ai?conversation=${PLAN_CONVERSATION_ID}`);
  await expect(page.getByText('已生成 3 步计划，请按顺序确认。')).toBeVisible();
  await page.waitForTimeout(450);
  await expect(page.getByTestId('plan-card')).toHaveCount(0);
  await expect(page.getByTestId('plan-error')).toHaveCount(0);
  expect(planGets).toHaveLength(1);
});

async function openTvboxProposal(
  page: Page,
  proposal: Record<string, unknown>,
  approveResponse: { status?: number; json?: unknown },
): Promise<ProposalCall[]> {
  await installConversationRoutes(page, tvboxConversationOptions(proposal));
  await installPlanRoutes(page, { plan: NOT_FOUND_PLAN });
  const calls = await installProposalActionRoutes(page, () => approveResponse);
  await openAi(page, `#/ai?conversation=${TVBOX_CONVERSATION_ID}`);
  await expect(page.getByTestId('proposal-card')).toHaveCount(1);
  return calls;
}

test('TVBox 合并提案：内容区纯文本地址与扩展预览、无链接、跳过项', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTvboxProposal(page, tvboxMergeProposalFixture, {
    status: 200,
    json: {
      data: {
        id: 401,
        number: 'PB-000401',
        status: 'completed',
        statusLabel: '执行完成',
        proposalRevision: 2,
      },
    },
  });
  const card = page.getByTestId('proposal-card');
  await expect(card.getByTestId('proposal-content')).toContainText(
    '内容已收起，点「查看改动与影响」展开',
  );
  await card.getByTestId('proposal-toggle-content').click();
  const content = card.getByTestId('proposal-content');
  await expect(content.getByTestId('proposal-tvbox-counts')).toHaveText(
    '站点 3 → 6 · 直播源 1 → 2',
  );
  await expect(content).toContainText('新增站点 3');
  await expect(content).toContainText('新增直播源 1');
  await expect(content).toContainText('跳过重复站点 1 · 跳过重复直播源 1');
  await expect(content.getByTestId('proposal-tvbox-item')).toHaveCount(6);
  await expect(content.getByTestId('proposal-tvbox-more')).toHaveCount(0);
  await expect(content).toContainText('星星影视');
  await expect(content).toContainText('接口地址 https://new.example.invalid/api');
  await expect(content).toContainText('扩展预览 {"a":"b","desc":"示例扩展预览"} · 扩展 860 字');
  await expect(content).toContainText('直播地址 https://live.example.invalid/a.m3u');
  await expect(content.getByTestId('proposal-tvbox-warn')).toHaveCount(0);
  await expect(content.locator('a')).toHaveCount(0);
});

test('TVBox 合并提案：确认弹窗只列新增项、取消初始焦点、Esc 回主按钮并可确认', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await openTvboxProposal(page, tvboxMergeProposalFixture, {
    status: 200,
    json: {
      data: {
        id: 401,
        number: 'PB-000401',
        status: 'completed',
        statusLabel: '执行完成',
        proposalRevision: 2,
      },
    },
  });
  const card = page.getByTestId('proposal-card');
  const primary = card.getByTestId('proposal-primary');
  await expect(primary).toHaveText('批准并执行');
  await primary.click();
  const dialog = page.getByTestId('proposal-confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading')).toHaveText('批准并执行「家庭源」？');
  await expect(dialog).toContainText('合并到「家庭源」：新增站点 3 个、直播源 1 个');
  await expect(dialog).toContainText(
    '执行成功后记录资源版本；若版本记录成功，可在资源页版本历史或对话中回滚；版本保留受资源版本策略限制',
  );
  const list = dialog.getByTestId('proposal-tvbox-confirm-list');
  await expect(list).toHaveAttribute('aria-label', '将合并的站点');
  await expect(list.locator('li')).toHaveCount(4);
  await expect(list).toContainText('星星影视');
  await expect(list).toContainText('央视源');
  await expect(list).not.toContainText('重复站点');
  await expect(list).not.toContainText('重复直播源');
  await expect(dialog.locator('a')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.textContent?.trim() ?? ''))
    .toBe('取消');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('proposal-primary');
  expect(calls).toHaveLength(0);
  await primary.click();
  await dialog.getByTestId('proposal-confirm-accept').click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toMatchObject({ id: 401, action: 'approve', body: { confirm: true } });
  await page.waitForTimeout(350);
  expect(calls).toHaveLength(1);
});

test('TVBox 删除提案：nameOnly 警告、重名行、14 块折叠与纯文本地址', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTvboxProposal(page, tvboxRemoveProposalFixture, {
    status: 200,
    json: {
      data: {
        id: 402,
        number: 'PB-000402',
        status: 'completed',
        statusLabel: '执行完成',
        proposalRevision: 2,
      },
    },
  });
  const card = page.getByTestId('proposal-card');
  await expect(card.getByTestId('proposal-irrecoverable')).toHaveCount(0);
  const toggle = card.getByTestId('proposal-toggle-content');
  await expect(toggle).toHaveText('查看内容');
  await toggle.click();
  const content = card.getByTestId('proposal-content');
  await expect(content.getByTestId('proposal-tvbox-counts')).toHaveText('站点 20 → 8');
  await expect(content.getByTestId('proposal-tvbox-warn')).toContainText(
    '只按名称匹配，重名站点会同时删除',
  );
  await expect(content).toContainText('重名站点（2 行）');
  await expect(content).toContainText('将删除 12 个站点');
  await expect(content.getByTestId('proposal-tvbox-item')).toHaveCount(8);
  const more = content.getByTestId('proposal-tvbox-more');
  await expect(more).toHaveText('显示其余 6 行');
  await more.click();
  await expect(content.getByTestId('proposal-tvbox-item')).toHaveCount(14);
  await expect(more).toHaveCount(0);
  await expect(content).toContainText('接口地址 https://s11.example.invalid/api?token=****');
  await expect(content.locator('a')).toHaveCount(0);
});

test('TVBox 删除提案：确认弹窗只列 12 个将删除站点、重名行与 Esc 回主按钮', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await openTvboxProposal(page, tvboxRemoveProposalFixture, {
    status: 200,
    json: {
      data: {
        id: 402,
        number: 'PB-000402',
        status: 'completed',
        statusLabel: '执行完成',
        proposalRevision: 2,
      },
    },
  });
  const card = page.getByTestId('proposal-card');
  const primary = card.getByTestId('proposal-primary');
  await expect(primary).toHaveText('确认删除');
  await primary.click();
  const dialog = page.getByTestId('proposal-confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading')).toHaveText('确认删除「家庭源」中的 12 个站点？');
  await expect(dialog).toContainText('执行成功后记录资源版本');
  await expect(dialog.getByTestId('proposal-tvbox-confirm-warn')).toContainText(
    '只按名称匹配，重名站点会同时删除',
  );
  const duplicates = dialog.getByTestId('proposal-tvbox-duplicates');
  await expect(duplicates).toContainText('重名站点（2 行）');
  await expect(duplicates).toContainText('采集 · 站点标识 alias_0');
  await expect(duplicates).toContainText('采集 · 站点标识 alias_1');
  const list = dialog.getByTestId('proposal-tvbox-confirm-list');
  await expect(list).toHaveAttribute('aria-label', '将删除的站点');
  await expect(list.locator('li')).toHaveCount(12);
  await expect(list).not.toContainText('重名站点');
  await expect(list).toContainText('接口地址 https://s11.example.invalid/api?token=****');
  await expect(dialog.locator('a')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('proposal-primary');
  await primary.click();
  await dialog.getByTestId('proposal-confirm-accept').click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toMatchObject({ id: 402, action: 'approve', body: { confirm: true } });
});

test('采用草稿入口：抽屉草稿页签点击采用只预填并聚焦输入框，不自动发送', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const messagePosts = watchRequests(page, '/api/v1/ai-workbench/conversations/', 'POST');
  const runPosts = watchRequests(page, '/api/v1/ai-workbench/runs', 'POST');
  await installOutputRoutes(page);
  await openAi(page, '#/ai?output=102');
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('output-content-tabs').getByRole('tab', { name: '取证草稿' }).click();
  const adopt = page.getByTestId('output-adopt-draft');
  await expect(adopt).toHaveAttribute(
    'aria-label',
    '采用产出「12·21 网关故障复盘」的取证草稿为正文 · 采用为正文',
  );
  await expect(adopt).toBeEnabled();
  await expect(page.getByTestId('output-adopt-draft-note')).toHaveCount(0);
  await page.waitForTimeout(1100);
  await adopt.click();
  await expect(page.getByTestId('output-edit-in-chat')).toBeHidden();
  await expect(page.getByTestId('composer-input')).toHaveValue(
    '采用产出「12·21 网关故障复盘」的取证草稿为正文：',
  );
  const chip = page.getByTestId('reference-chip');
  await expect(chip).toContainText('引用：产出「12·21 网关故障复盘」');
  await expect(chip).toContainText('102');
  await expect(page.getByTestId('announce-polite')).toContainText(
    '采用产出「12·21 网关故障复盘」的取证草稿为正文：发送后生成提案',
  );
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('composer-input');
  await page.waitForTimeout(400);
  expect(messagePosts).toHaveLength(0);
  expect(runPosts).toHaveLength(0);
});

test('采用草稿超长：超 20000 字禁用并显示说明', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOutputRoutes(page);
  await openAi(page, '#/ai?output=104');
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('output-content-tabs').getByRole('tab', { name: '取证草稿' }).click();
  const adopt = page.getByTestId('output-adopt-draft');
  await expect(adopt).toBeDisabled();
  const note = page.getByTestId('output-adopt-draft-note');
  await expect(note).toHaveText('草稿超过 20000 字，无法直接采用；可导出后手动整理');
  await expect(adopt).toHaveAttribute('aria-describedby', (await note.getAttribute('id')) ?? '');
  await expect(page.getByTestId('composer-input')).toHaveValue('');
});

const ADOPT_CONVERSATION_ID = 10;
const ADOPT_RUN_ID = 11;
const ADOPT_PROPOSAL: Record<string, unknown> = {
  ...proposalFixture900,
  id: 403,
  number: 'PB-000403',
  runId: ADOPT_RUN_ID,
  conversationId: ADOPT_CONVERSATION_ID,
  toolName: 'update_output',
  kind: 'update',
  targetType: 'output',
  targetId: '102',
  title: '采用产出「12·21 网关故障复盘」的取证草稿为正文',
  summary: '把取证草稿采用为复盘正文',
  diff: { before: { chars: 6, markdown: '旧正文' }, after: { chars: 9, source: 'draft' } },
  origin: [{ tool: 'update_output', seq: 1, objectTypes: ['output'] }],
  status: 'awaiting_approval',
  statusLabel: '待审批',
  requiresConfirm: true,
  proposalRevision: 1,
};

function adoptConversationOptions(): ConversationRouteOptions {
  return {
    conversation: {
      id: ADOPT_CONVERSATION_ID,
      title: '采用草稿示例',
      status: 'active',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_060_000,
      lastMessageAt: 1_700_000_060_000,
    },
    messages: [
      {
        id: 1,
        runId: ADOPT_RUN_ID,
        role: 'user',
        content: '把复盘草稿采用为正文',
        meta: null,
        interrupted: false,
        createdAt: 1_700_000_000_000,
      },
      {
        id: 2,
        runId: ADOPT_RUN_ID,
        role: 'assistant',
        content: '已生成采用草稿提案，请确认。',
        meta: null,
        interrupted: false,
        createdAt: 1_700_000_060_000,
      },
    ],
    runs: [
      {
        ...runFixture42,
        id: ADOPT_RUN_ID,
        conversationId: ADOPT_CONVERSATION_ID,
        source: 'conversation',
        triggerId: null,
        triggerType: null,
        title: '',
      },
    ],
    proposals: [ADOPT_PROPOSAL],
  };
}

test('采用草稿提案卡：计数与脱敏原正文、不出现草稿正文、查看草稿直达草稿页签并可采用', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await installConversationRoutes(page, adoptConversationOptions());
  await installPlanRoutes(page, { plan: NOT_FOUND_PLAN });
  await installOutputRoutes(page, { details: { 102: outputFixture102 } });
  await openAi(page, `#/ai?conversation=${ADOPT_CONVERSATION_ID}`);
  const card = page.getByTestId('proposal-card');
  await expect(card).toHaveCount(1);
  await card.getByTestId('proposal-toggle-content').click();
  await expect(card.getByTestId('proposal-adopt-counts')).toHaveText('原正文 6 字 → 草稿 9 字');
  await expect(card.getByTestId('proposal-adopt-note')).toHaveText(
    '草稿内容请在产出详情的「取证草稿」查看',
  );
  await expect(card.getByTestId('proposal-content')).toContainText('原正文（经脱敏）');
  await expect(card.getByTestId('proposal-content')).toContainText('旧正文');
  await expect(card.getByTestId('proposal-content')).not.toContainText(OUTPUT_POSTMORTEM_DRAFT);
  await expect(card.getByTestId('proposal-content')).not.toContainText('取证时间线');
  const viewDraft = card.getByTestId('proposal-view-draft');
  await expect(viewDraft).toHaveText('查看草稿');
  await viewDraft.click();
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  const tabs = page.getByTestId('output-content-tabs');
  await expect(tabs.getByRole('tab', { name: '取证草稿' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const adopt = page.getByTestId('output-adopt-draft');
  await expect(adopt).toBeVisible();
  await adopt.click();
  await expect(page.getByTestId('output-edit-in-chat')).toBeHidden();
  await expect(page.getByTestId('composer-input')).toHaveValue(
    '采用产出「12·21 网关故障复盘」的取证草稿为正文：',
  );
  await uninstallOutputRoutes(page);
  await uninstallPlanRoutes(page);
  await uninstallConversationRoutes(page);
});

test('TVBox 提案卡与确认弹窗在 390/900/1440 三档视口无横向溢出', async ({ page }) => {
  test.setTimeout(120_000);
  for (const width of [390, 900, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await openTvboxProposal(page, tvboxRemoveProposalFixture, {
      status: 200,
      json: { data: { id: 402, number: 'PB-000402', status: 'completed', proposalRevision: 2 } },
    });
    const card = page.getByTestId('proposal-card');
    const toggle = card.getByTestId('proposal-toggle-content');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(card.getByTestId('proposal-tvbox-counts')).toBeVisible();
    const cardOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(cardOverflow, `${width} 宽卡片横向溢出`).toBeLessThanOrEqual(1);
    await card.getByTestId('proposal-primary').click();
    const dialog = page.getByTestId('proposal-confirm-dialog');
    await expect(dialog).toBeVisible();
    const dialogOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(dialogOverflow, `${width} 宽弹窗横向溢出`).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});
