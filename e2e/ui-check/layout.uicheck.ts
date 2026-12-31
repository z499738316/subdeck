import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { gotoHash, loginApi, themeInitScript } from '../helpers/e2e-helpers';
import {
  FEEDBACK_CONVERSATION_ID,
  feedbackConversationOptions,
  installConversationRoutes,
  installExternalToolsRoutes,
  installFeedbackRoutes,
  installHistoryRoutes,
  uninstallConversationRoutes,
  uninstallExternalToolsRoutes,
  uninstallFeedbackRoutes,
  uninstallHistoryRoutes,
  installOutputRoutes,
  installPlanRoutes,
  installRunViewRoutes,
  monitorWidgetListFixture,
  outputFixture103,
  outputFixture105,
  PLAN_CONVERSATION_ID,
  planPendingOptions,
  planPendingView,
  planStoppedOptions,
  planStoppedView,
  readingsFixture103,
  readingsFixture105,
  installTriggerRoutes,
  outputFixtureList,
  proposalFixture900,
  rollbackResourceFixture901,
  rollbackRunFixture43,
  runFixture42,
  triggerFixtureDetail,
  triggerFixtureList,
  uninstallOutputRoutes,
  uninstallPlanRoutes,
  uninstallRunViewRoutes,
  uninstallTriggerRoutes,
} from '../helpers/ai-workbench-fixtures';
import {
  HEADING_TARGETS,
  OVERFLOW_CONTAINERS,
  OVERLAP_TARGETS,
  TOUCH_TARGETS,
  helperSource,
  scanOverflow,
  scanOverlap,
  scanTouch,
  scanVertical,
  type Exemption,
  type RawHit,
} from './scans';

/*
 * ui:check 布局自检：7 页 × 390/900/1440 × light/dark = 42 组合；
 * 每个组合先测默认状态，再依次进入 STATES 里登记的交互状态（如日志页数据表展开）逐一复测。
 * 用例只在“工具自身失败”（登录失败、页面没渲染、主题没生效）时失败；
 * 布局违规不让用例失败，而是逐组合写 JSON 到 UICHECK_REPORT_DIR，由 scripts/ui-check.mjs 汇总并决定 exit code。
 */

/**
 * 显式豁免清单：只登记“设计意图如此”的元素，真实缺陷不得豁免。
 * 每条 { selector（CSS，element.matches 判定）, type, reason }，会出现在输出摘要里。
 */
export const EXEMPTIONS: Exemption[] = [];

interface ExtraState {
  /** 输出里的状态名，如 logs 的 "数据表展开"。 */
  name: string;
  enter(page: Page): Promise<void>;
  leave(page: Page): Promise<void>;
}

/** 日志页：展开所有趋势图「数据表」（S2-d：展开后表格曾把页面撑出横向溢出）。 */
const LOGS_DATATABLE: ExtraState = {
  name: '数据表展开',
  async enter(page) {
    const toggles = page.locator('[data-testid="chart-data-table"]');
    await expect(toggles.first(), '日志页应渲染「数据表」按钮').toBeVisible();
    for (const toggle of await toggles.all()) {
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    }
    await expect(page.locator('main table').first()).toBeVisible();
  },
  async leave(page) {
    for (const toggle of await page.locator('[data-testid="chart-data-table"]').all()) {
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    }
  },
};

/** 聚合：打开第一张卡的「访问密钥」弹窗（4.6.0 新面板；只看不操作）。 */
const AGGREGATE_KEYS_DIALOG: ExtraState = {
  name: '访问密钥弹窗',
  async enter(page) {
    const trigger = page.locator('[data-testid^="action-keys-"]').first();
    await expect(trigger, '聚合卡应有访问密钥入口').toBeVisible();
    await trigger.click();
    const dialog = page.locator('[data-testid="dialog-aggregate-keys"]');
    await expect(dialog, '访问密钥弹窗应打开').toBeVisible();
    await expect(dialog.locator('[data-testid="aggregate-keys-panel"]')).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="dialog-aggregate-keys"]')).toBeHidden();
  },
};

/** 聚合 · 订阅链接弹窗（015 节点测速分区所在）：经「格式」入口打开，覆盖测速分区布局。 */
const AGGREGATE_SUBSTORE_LINK_DIALOG: ExtraState = {
  name: '订阅链接弹窗（节点测速）',
  async enter(page) {
    // 订阅聚合卡左侧操作：密钥 / 格式 / 测速 / 版本历史；格式入口打开订阅链接弹窗。
    const trigger = page.locator('[data-testid^="action-speed-"]').first();
    await expect(trigger, '订阅聚合卡应有测速入口').toBeVisible();
    await trigger.click();
    const section = page.locator('[data-testid="aggregate-speed-test"]');
    await expect(section, '订阅链接弹窗应包含节点测速分区').toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: '节点测速' })).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="aggregate-speed-test"]')).toBeHidden();
  },
};

/** 聚合 · 订阅链接二维码弹层（2026-12-31）：在订阅链接弹窗内点首个二维码入口，覆盖新弹层布局。 */
const AGGREGATE_LINK_QR_DIALOG: ExtraState = {
  name: '订阅链接二维码弹层',
  async enter(page) {
    const trigger = page.locator('[data-testid^="action-speed-"]').first();
    await expect(trigger, '订阅聚合卡应有测速入口').toBeVisible();
    await trigger.click();
    const qrTrigger = page.locator('[data-testid^="action-qr-"]').first();
    await expect(qrTrigger, '订阅链接弹窗应有二维码入口').toBeVisible();
    await qrTrigger.click();
    const qrDialog = page.locator('[data-testid="dialog-link-qr"]');
    await expect(qrDialog, '订阅链接二维码弹层应打开').toBeVisible();
    await expect(qrDialog.locator('[data-testid="link-qr-code"]')).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="dialog-link-qr"]')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="aggregate-speed-test"]')).toBeHidden();
  },
};

/** 聚合 · 版本历史：打开第一张卡的版本历史弹窗（D 批 3/3；只看不操作）。 */
const AGGREGATE_VERSIONS_DIALOG: ExtraState = {
  name: '版本历史弹窗',
  async enter(page) {
    const trigger = page.locator('[data-testid^="action-versions-"]').first();
    await expect(trigger, '聚合卡应有版本历史入口').toBeVisible();
    await trigger.click();
    const dialog = page.locator('[data-testid="dialog-version-history"]');
    await expect(dialog, '版本历史弹窗应打开').toBeVisible();
    await expect(dialog.getByRole('heading', { level: 2 })).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="dialog-version-history"]')).toBeHidden();
  },
};

/** 设置 · 通知：打开渠道编辑弹窗（夹具渠道为 webhook，「允许内网」可用；只看不存）。 */
const SETTINGS_CHANNEL_DIALOG: ExtraState = {
  name: '渠道编辑弹窗',
  async enter(page) {
    await gotoHash(page, '#/settings?section=notify');
    await page.locator('[data-testid^="action-edit-channel-"]').first().click();
    const dialog = page.locator('[data-testid="dialog-channel"]');
    await expect(dialog, '渠道编辑弹窗应打开').toBeVisible();
    await expect(dialog.locator('[data-testid="field-channel-allow-private"]')).toHaveCount(0);
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="dialog-channel"]')).toBeHidden();
  },
};

async function isSmallViewport(page: Page): Promise<boolean> {
  return page.evaluate(() => window.innerWidth < 1200);
}

function visibleOutputSection(page: Page) {
  return page.locator('[data-testid="output-section"]:visible');
}

async function openRailIfSmall(page: Page): Promise<void> {
  if (!(await isSmallViewport(page))) return;
  await page.getByTestId('open-rail').click();
  await expect(visibleOutputSection(page)).toBeVisible();
}

async function closeRailIfSmall(page: Page): Promise<void> {
  if (!(await isSmallViewport(page))) return;
  await page.keyboard.press('Escape');
  await expect(visibleOutputSection(page)).toHaveCount(0);
}

/** AI 工作台：真实空库默认即产出空态。 */
const OUTPUT_EMPTY: ExtraState = {
  name: '产出空态',
  async enter(page) {
    await openRailIfSmall(page);
    const section = visibleOutputSection(page);
    await expect(section).toBeVisible();
    await expect(section).toContainText('还没有产出');
    await expect(section).toContainText('在对话里描述即可创建');
  },
  async leave(page) {
    await closeRailIfSmall(page);
  },
};

/** AI 工作台：路由注入 1 启用报表 + 1 停用看板，展开完整模式后打开启停说明弹窗。 */
const OUTPUT_LIST_DIALOG: ExtraState = {
  name: '产出段列表与启停说明弹窗',
  async enter(page) {
    await installOutputRoutes(page, { list: outputFixtureList });
    await page.reload();
    await expect(page.getByTestId('page-ai')).toBeVisible();
    await openRailIfSmall(page);
    await expect(page.locator('[data-testid="output-item"]:visible')).toHaveCount(1);
    const viewAll = page.locator('[data-testid="output-view-all"]:visible');
    if ((await viewAll.count()) > 0) await viewAll.click();
    await expect(page.locator('[data-testid="output-item"]:visible')).toHaveCount(2);
    await expect(visibleOutputSection(page)).toContainText('· 停用');
    await page.locator('[data-testid="output-switch"]:visible').first().click();
    const dialog = page.getByTestId('output-toggle-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('启停经提案');
    await expect(dialog).toContainText('停用提案');
    await page.waitForTimeout(250);
  },
  async leave(page) {
    const dialog = page.getByTestId('output-toggle-dialog');
    if (await dialog.isVisible()) {
      await dialog.getByRole('button', { name: '取消' }).click();
      await expect(dialog).toBeHidden();
    }
    await closeRailIfSmall(page);
    await uninstallOutputRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 产出详情抽屉：报表（id=101，全文与渠道名）。 */
const OUTPUT_DETAIL_REPORT: ExtraState = {
  name: '产出详情抽屉（报表）',
  async enter(page) {
    await installOutputRoutes(page);
    await gotoHash(page, '#/ai?output=101');
    await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
    const report = page.getByTestId('output-report');
    await expect(report).toContainText('周度 AI 费用报告（第 52 周）');
    await expect(report.locator('table')).toBeVisible();
    await expect(page.getByTestId('output-detail-fields')).toContainText('渠道甲 · 附深链');
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('output-edit-in-chat')).toBeHidden();
    await expect(page).not.toHaveURL(/output=/);
    await uninstallOutputRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 产出详情抽屉：复盘默认正文（id=102）。 */
const OUTPUT_DETAIL_POSTMORTEM_BODY: ExtraState = {
  name: '产出详情抽屉（复盘·正文）',
  async enter(page) {
    await installOutputRoutes(page);
    await gotoHash(page, '#/ai?output=102');
    await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
    const postmortem = page.getByTestId('output-postmortem');
    await expect(postmortem).toContainText('12·21 网关故障复盘');
    await expect(postmortem).toContainText('上游连接池耗尽');
    await expect(
      page.getByTestId('output-content-tabs').getByRole('tab', { name: '正文' }),
    ).toHaveAttribute('aria-selected', 'true');
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('output-edit-in-chat')).toBeHidden();
    await expect(page).not.toHaveURL(/output=/);
    await uninstallOutputRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 产出详情抽屉：复盘切换到取证草稿，覆盖 sticky 标识条。 */
const OUTPUT_DETAIL_POSTMORTEM_DRAFT: ExtraState = {
  name: '产出详情抽屉（复盘·取证草稿）',
  async enter(page) {
    await installOutputRoutes(page);
    await gotoHash(page, '#/ai?output=102');
    await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
    await page.getByTestId('output-content-tabs').getByRole('tab', { name: '取证草稿' }).click();
    await expect(page.getByTestId('output-draft-banner')).toBeVisible();
    await expect(page.getByTestId('output-draft-banner')).toContainText(
      '草稿由系统按取证记录生成，仅供编辑参考',
    );
    await expect(page.getByTestId('output-postmortem')).toContainText('取证时间线');
    await expect(page.getByTestId('output-adopt-draft')).toBeVisible();
    await expect(page.getByTestId('output-adopt-draft')).toHaveText('采用为正文');
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('output-edit-in-chat')).toBeHidden();
    await expect(page).not.toHaveURL(/output=/);
    await uninstallOutputRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 产出详情抽屉：看板（id=103，两指标 / bar / TB / 缺数据 / coverageNote）。 */
const OUTPUT_DETAIL_WIDGET: ExtraState = {
  name: '产出详情抽屉（看板）',
  async enter(page) {
    await installOutputRoutes(page);
    await gotoHash(page, '#/ai?output=103');
    await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
    const fields = page.getByTestId('output-detail-fields');
    await expect(fields).toContainText('访问请求数、流量字节数');
    await expect(fields).toContainText('近 7 天');
    await expect(fields).toContainText('柱状图');
    await expect(fields).toContainText('TB');
    await expect(page.getByTestId('output-readings-partial')).toContainText('有 4 个时段缺数据');
    const missing = page.getByTestId('output-readings-missing');
    await expect(missing).toBeVisible();
    await expect(missing).toContainText('数据仅覆盖 2026/12/01 00:00 至 2026/12/29 00:00');
    await expect(page.locator('[role="img"][aria-label*="访问请求数"]')).toBeVisible({
      timeout: 10_000,
    });
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('output-edit-in-chat')).toBeHidden();
    await expect(page).not.toHaveURL(/output=/);
    await uninstallOutputRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 产出详情抽屉：看板切到数据表页签（5 列汇总表）。 */
const OUTPUT_DETAIL_WIDGET_TABLE: ExtraState = {
  name: '产出详情抽屉（看板·数据表）',
  async enter(page) {
    await installOutputRoutes(page);
    await gotoHash(page, '#/ai?output=103');
    await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
    await page.getByTestId('output-readings-tabs').getByRole('tab', { name: '数据表' }).click();
    const table = page.getByTestId('output-readings-table');
    await expect(table).toBeVisible();
    await expect(table.locator('thead th')).toHaveCount(5);
    await expect(table).toContainText('缺数据时段数');
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('output-edit-in-chat')).toBeHidden();
    await expect(page).not.toHaveURL(/output=/);
    await uninstallOutputRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 触发器详情抽屉（id=5；受控路由喂列表 / 详情 / 空运行）。 */
const TRIGGER_DETAIL_DRAWER: ExtraState = {
  name: '触发器详情抽屉',
  async enter(page) {
    await installTriggerRoutes(page, {
      list: triggerFixtureList,
      details: { 5: triggerFixtureDetail(5) },
      runs: [],
    });
    await gotoHash(page, '#/ai?trigger=5');
    await expect(page.getByTestId('trigger-edit-in-chat')).toBeVisible();
    await expect(page.getByTestId('trigger-prompt-text')).toContainText('汇总上周流量');
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('trigger-edit-in-chat')).toBeHidden();
    await expect(page).not.toHaveURL(/trigger=/);
    await uninstallTriggerRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 触发器启停说明弹窗（右栏 trigger-switch → 启停经提案）。 */
const TRIGGER_TOGGLE_DIALOG: ExtraState = {
  name: '触发器启停说明弹窗',
  async enter(page) {
    await installTriggerRoutes(page, {
      list: triggerFixtureList,
      details: { 5: triggerFixtureDetail(5) },
    });
    await page.reload();
    await expect(page.getByTestId('page-ai')).toBeVisible();
    if (await isSmallViewport(page)) {
      await page.getByTestId('open-rail').click();
    }
    await expect(page.locator('[data-testid="trigger-item"]:visible')).toHaveCount(1);
    await page.locator('[data-testid="trigger-switch"]:visible').first().click();
    const dialog = page.getByTestId('trigger-toggle-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('启停经提案');
    await expect(dialog).toContainText('停用提案');
    await page.waitForTimeout(250);
  },
  async leave(page) {
    const dialog = page.getByTestId('trigger-toggle-dialog');
    if (await dialog.isVisible()) {
      await dialog.getByRole('button', { name: '取消' }).click();
      await expect(dialog).toBeHidden();
    }
    if (await isSmallViewport(page)) {
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-testid="workbench-rail-content"]:visible')).toHaveCount(0);
    }
    await uninstallTriggerRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 运行视图（id=42 已完成触发器运行 + 待审批 update 提案）。 */
const RUN_VIEW: ExtraState = {
  name: '运行视图',
  async enter(page) {
    await installRunViewRoutes(page, { run: runFixture42, proposals: [proposalFixture900] });
    await gotoHash(page, '#/ai?run=42');
    await expect(page.getByTestId('run-context-bar')).toBeVisible();
    await expect(page.getByTestId('run-context-bar')).toContainText('触发器 #5 · 定时');
    await expect(page.getByTestId('run-result')).toContainText('上周流量平稳');
    await expect(page.getByTestId('run-delivery')).toContainText('推送至 1 个渠道');
    await expect(page.getByTestId('proposal-primary')).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('run-context-bar')).toBeHidden();
    await expect(page).not.toHaveURL(/run=/);
    await uninstallRunViewRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 回滚提案卡（待审批，默认收起；02-ui §9.2 态 1）。 */
const ROLLBACK_CARD: ExtraState = {
  name: '回滚提案卡',
  async enter(page) {
    await installRunViewRoutes(page, {
      run: rollbackRunFixture43,
      proposals: [rollbackResourceFixture901],
    });
    await gotoHash(page, '#/ai?run=43');
    const card = page.getByTestId('proposal-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('回滚');
    await expect(page.getByTestId('proposal-status-label')).toContainText('待审批');
    await expect(page.getByTestId('proposal-primary')).toBeVisible();
    await expect(page.getByTestId('proposal-content')).toContainText('内容已收起');
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('run-context-bar')).toBeHidden();
    await uninstallRunViewRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 回滚提案差异展开（12 行差异 + 7 个引用方：两个分批按钮在场；02-ui §9.2 态 2）。 */
const ROLLBACK_DIFF_EXPANDED: ExtraState = {
  name: '回滚提案差异展开',
  async enter(page) {
    await installRunViewRoutes(page, {
      run: rollbackRunFixture43,
      proposals: [rollbackResourceFixture901],
    });
    await gotoHash(page, '#/ai?run=43');
    const toggle = page.getByTestId('proposal-toggle-content');
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('proposal-rollback-counts')).toBeVisible();
    expect(await page.getByTestId('proposal-rollback-line').count()).toBeGreaterThanOrEqual(1);
    expect(await page.getByTestId('proposal-rollback-impact-item').count()).toBeGreaterThanOrEqual(
      1,
    );
    await expect(page.getByTestId('proposal-rollback-more')).toBeVisible();
    await expect(page.getByTestId('proposal-rollback-impact-more')).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('run-context-bar')).toBeHidden();
    await uninstallRunViewRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 回滚二次确认弹窗（02-ui §9.2 态 3）。 */
const ROLLBACK_CONFIRM_DIALOG: ExtraState = {
  name: '回滚二次确认弹窗',
  async enter(page) {
    await installRunViewRoutes(page, {
      run: rollbackRunFixture43,
      proposals: [rollbackResourceFixture901],
    });
    await gotoHash(page, '#/ai?run=43');
    await page.getByTestId('proposal-primary').click();
    const dialog = page.getByTestId('proposal-confirm-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('回滚到版本 2');
    await expect(page.getByRole('alertdialog')).toHaveAccessibleName('批准并执行「示例规则」？');
    const cancel = page.getByRole('button', { name: '取消' });
    await expect(cancel).toBeFocused();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.getByRole('button', { name: '取消' }).click();
    await expect(page.getByTestId('proposal-confirm-dialog')).toBeHidden();
    await page.keyboard.press('Escape');
    await uninstallRunViewRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** AI 工作台：计划卡（停于第 2 步可重试 + 依赖行 + 无预演差异）。 */
const PLAN_CARD: ExtraState = {
  name: '计划卡',
  async enter(page) {
    await installConversationRoutes(page, planStoppedOptions());
    await installPlanRoutes(page, { plan: planStoppedView });
    await gotoHash(page, `#/ai?conversation=${PLAN_CONVERSATION_ID}`);
    await page.reload();
    await expect(page.getByTestId('page-ai')).toBeVisible();
    await expect(page.getByTestId('plan-card')).toBeVisible();
    await expect(page.getByRole('heading', { name: '计划 · 3 步 · 停于第 2 步' })).toBeVisible();
    expect(await page.getByTestId('plan-step').count()).toBe(3);
    await expect(page.getByTestId('plan-stop-note')).toContainText('计划停于第 2 步：执行失败');
    await expect(page.getByTestId('plan-retry-step')).toBeVisible();
    await expect(page.getByTestId('plan-cancel-remaining')).toBeVisible();
    const step3 = page.locator('[data-testid="plan-step"][data-step-no="3"]');
    await expect(step3).toContainText('依赖第 1 步的结果，无预演差异');
    await expect(step3).toContainText(
      '本步引用第 1 步的结果，执行到本步时才复核最终改动；执行前不展示改动内容',
    );
    await expect(step3.getByTestId('proposal-primary')).toHaveAttribute('aria-disabled', 'true');
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await uninstallPlanRoutes(page);
    await uninstallConversationRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** AI 工作台：整体确认弹窗（3 步逐步清单 + 取消初始焦点）。 */
const PLAN_APPROVE_DIALOG: ExtraState = {
  name: '整体确认弹窗',
  async enter(page) {
    await installConversationRoutes(page, planPendingOptions());
    await installPlanRoutes(page, { plan: planPendingView });
    await gotoHash(page, `#/ai?conversation=${PLAN_CONVERSATION_ID}`);
    // 计划视图 staleTime Infinity：整页重载确保同一对话读到本次桩视图而非上一状态缓存。
    await page.reload();
    await expect(page.getByTestId('plan-card')).toBeVisible();
    await page.getByTestId('plan-approve-all').click();
    const dialog = page.getByTestId('plan-approve-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveAccessibleName('按顺序执行 3 步？');
    const items = dialog.getByTestId('plan-approve-step');
    expect(await items.count()).toBe(3);
    await expect(items.nth(0)).toContainText('新建 · 低风险');
    await expect(items.nth(1)).toContainText('新建 · 高风险');
    await expect(items.nth(1)).toContainText('需二次确认');
    await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.getByTestId('plan-approve-dialog').getByRole('button', { name: '取消' }).click();
    await expect(page.getByTestId('plan-approve-dialog')).toBeHidden();
    await uninstallPlanRoutes(page);
    await uninstallConversationRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** AI 工作台：采用草稿入口（复盘 104 草稿 > 20000 码点，禁用态 + 可见原因）。 */
const ADOPT_ENTRY: ExtraState = {
  name: '采用草稿入口',
  async enter(page) {
    await installOutputRoutes(page);
    await gotoHash(page, '#/ai?output=104');
    await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
    await page.getByTestId('output-content-tabs').getByRole('tab', { name: '取证草稿' }).click();
    const button = page.getByTestId('output-adopt-draft');
    await expect(button).toBeVisible();
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute(
      'title',
      '草稿超过 20000 字，无法直接采用；可导出后手动整理',
    );
    await expect(page.getByTestId('output-adopt-draft-note')).toContainText(
      '草稿超过 20000 字，无法直接采用；可导出后手动整理',
    );
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('output-edit-in-chat')).toBeHidden();
    await expect(page).not.toHaveURL(/output=/);
    await uninstallOutputRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 监控页：看板区（2 个启用 widget：折线柱状 + 单值；停用与 report 不出现）。 */
const MONITOR_WIDGETS: ExtraState = {
  name: '监控看板',
  async enter(page) {
    await gotoHash(page, '#/ai');
    await expect(page.getByTestId('page-ai')).toBeVisible();
    await installOutputRoutes(page, {
      list: monitorWidgetListFixture,
      details: { 103: outputFixture103, 105: outputFixture105 },
      readings: { 103: readingsFixture103, 105: readingsFixture105 },
    });
    await gotoHash(page, '#/monitor');
    // 默认态曾以真实接口缓存空列表（全局 staleTime 15s）；整页重载让看板按桩重新查询。
    await page.reload();
    await expect(page.getByTestId('hosts-tab')).toBeVisible();
    await expect(page.getByTestId('monitor-widgets')).toBeVisible();
    const cards = page.getByTestId('monitor-widget');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toHaveAttribute('data-output-id', '103');
    await expect(cards.nth(1)).toHaveAttribute('data-output-id', '105');
    await expect(page.getByTestId('monitor-widgets-more')).toHaveCount(0);
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await uninstallOutputRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 设置 · AI 工作台：自动运行面板。 */
const SETTINGS_AUTOMATION: ExtraState = {
  name: '自动运行面板',
  async enter(page) {
    await gotoHash(page, '#/settings?section=ai-workbench&panel=automation');
    await expect(page.getByTestId('automation-panel')).toBeVisible();
    await expect(page.getByTestId('automation-skeleton')).toHaveCount(0);
    await expect(page.getByTestId('automation-enabled')).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await gotoHash(page, '#/settings');
  },
};

/** AI 工作台：历史搜索（300ms 防抖后命中 3 条 + 加载更早）。 */
const HISTORY_SEARCH: ExtraState = {
  name: '历史搜索',
  async enter(page) {
    await installHistoryRoutes(page);
    await page.getByTestId('open-history').click();
    const box = page.getByRole('searchbox', { name: '搜索对话' });
    await expect(box).toBeVisible();
    await box.fill('403');
    await expect(page.locator('[data-testid="history-item"]')).toHaveCount(3);
    await expect(page.getByTestId('history-load-more')).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('history-search')).toBeHidden();
    await uninstallHistoryRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** AI 工作台：回答反馈（点踩即时提交并展开原因区）。 */
const ANSWER_FEEDBACK: ExtraState = {
  name: '回答反馈',
  async enter(page) {
    await installConversationRoutes(page, feedbackConversationOptions());
    await installFeedbackRoutes(page);
    await gotoHash(page, `#/ai?conversation=${FEEDBACK_CONVERSATION_ID}`);
    await expect(page.getByTestId('page-ai')).toBeVisible();
    await page.getByTestId('message-feedback-down').click();
    await expect(page.getByTestId('message-feedback-detail')).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await uninstallFeedbackRoutes(page);
    await uninstallConversationRoutes(page);
    await gotoHash(page, '#/ai');
  },
};

/** 设置 · AI 工作台：角色管理面板（真实后端内置六角色、汇总全 0）。 */
const SETTINGS_ROLES: ExtraState = {
  name: '角色管理面板',
  async enter(page) {
    await gotoHash(page, '#/settings?section=ai-workbench&panel=roles');
    await expect(page.getByTestId('roles-panel')).toBeVisible();
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="role-row"]').first()).toBeVisible({ timeout: 10_000 });
    expect(await page.locator('[data-testid="role-row"]').count()).toBeGreaterThanOrEqual(6);
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await gotoHash(page, '#/settings');
  },
};

/** 设置 · AI 工作台：外部 MCP 工具面板（受控夹具：长名/长说明/原因/截断/加载更多）。 */
const SETTINGS_EXTERNAL_MCP: ExtraState = {
  name: '外部 MCP 工具面板',
  async enter(page) {
    await installExternalToolsRoutes(page);
    await gotoHash(page, '#/settings?section=ai-workbench&panel=external-mcp');
    const panel = page.getByTestId('external-mcp-panel');
    await expect(panel).toBeVisible();
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
    expect(await page.locator('[data-testid="external-tool-row"]').count()).toBeGreaterThanOrEqual(
      4,
    );
    await expect(panel.getByText('上游只读')).toBeVisible();
    await expect(
      panel.getByTestId('external-tool-reason').filter({ hasText: '声明可能破坏数据' }),
    ).toBeVisible();
    await expect(page.getByTestId('external-mcp-truncated')).toBeVisible();
    await expect(page.getByTestId('external-mcp-load-more')).toBeVisible();
    await page.waitForTimeout(250);
  },
  async leave(page) {
    await uninstallExternalToolsRoutes(page);
    await gotoHash(page, '#/settings');
  },
};

const PAGES = [
  { name: 'rules', hash: '#/rules', ready: '[data-testid^="card-"]', states: [] },
  {
    name: 'aggregates',
    hash: '#/aggregates',
    ready: '[data-testid^="card-"]',
    states: [
      AGGREGATE_KEYS_DIALOG,
      AGGREGATE_VERSIONS_DIALOG,
      AGGREGATE_SUBSTORE_LINK_DIALOG,
      AGGREGATE_LINK_QR_DIALOG,
    ],
  },
  { name: 'mcp', hash: '#/mcp', ready: '[data-testid^="mcp-server-card-"]', states: [] },
  {
    name: 'ai',
    hash: '#/ai',
    ready: '',
    states: [
      OUTPUT_EMPTY,
      OUTPUT_LIST_DIALOG,
      OUTPUT_DETAIL_REPORT,
      OUTPUT_DETAIL_POSTMORTEM_BODY,
      OUTPUT_DETAIL_POSTMORTEM_DRAFT,
      OUTPUT_DETAIL_WIDGET,
      OUTPUT_DETAIL_WIDGET_TABLE,
      TRIGGER_DETAIL_DRAWER,
      TRIGGER_TOGGLE_DIALOG,
      RUN_VIEW,
      ROLLBACK_CARD,
      ROLLBACK_DIFF_EXPANDED,
      ROLLBACK_CONFIRM_DIALOG,
      HISTORY_SEARCH,
      ANSWER_FEEDBACK,
      PLAN_CARD,
      PLAN_APPROVE_DIALOG,
      ADOPT_ENTRY,
    ],
  },
  { name: 'logs', hash: '#/logs', ready: '', states: [LOGS_DATATABLE] },
  {
    name: 'monitor',
    hash: '#/monitor',
    ready: '[data-testid="hosts-tab"]',
    states: [MONITOR_WIDGETS],
  },
  {
    name: 'settings',
    hash: '#/settings',
    ready: '[data-testid="page-settings"]',
    states: [SETTINGS_CHANNEL_DIALOG, SETTINGS_AUTOMATION, SETTINGS_ROLES, SETTINGS_EXTERNAL_MCP],
  },
] as const satisfies ReadonlyArray<{
  name: string;
  hash: string;
  ready: string;
  states: readonly ExtraState[];
}>;

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 900, height: 900 },
  { width: 1440, height: 900 },
] as const;

const THEMES = ['light', 'dark'] as const;

type PageSpec = (typeof PAGES)[number];
type Viewport = (typeof VIEWPORTS)[number];
type Theme = (typeof THEMES)[number];
type ComboScan = Awaited<ReturnType<typeof scanStates>>;

/** 跨行带重叠的“相邻”水平间距上限（px）：= --tap-min，一个命中区宽度内都算邻居。 */
const ROW_NEIGHBOR = 40;

/** 检测项；touch 与 overlap 只在 390 宽执行。 */
const CHECKS = ['overflow', 'touch', 'overlap', 'vertical'];
const CHECKS_390 = ['touch', 'overlap'];

function reportDir(): string {
  const dir = process.env.UICHECK_REPORT_DIR;
  if (!dir) throw new Error('缺少 UICHECK_REPORT_DIR：请通过 e2e/ui-check.config.ts 运行');
  return dir;
}

async function openCombo(page: Page, spec: PageSpec, viewport: Viewport, theme: Theme) {
  await page.setViewportSize(viewport);
  await page.goto('about:blank');
  await gotoHash(page, spec.hash);
  await expect(page.locator('main').first(), `${spec.hash} 应渲染主区域`).toBeVisible();
  await expect(page, `${spec.hash} 不应跳到登录页`).not.toHaveURL(/#\/login/);
  if (spec.ready) {
    await expect(page.locator(spec.ready).first(), `${spec.hash} 应渲染内容`).toBeVisible();
  }
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(250);
  const applied = await page.evaluate(() => document.documentElement.dataset.theme);
  expect(applied, `主题 ${theme} 应生效`).toBe(theme);
}

async function scanCombo(page: Page, viewport: Viewport, state?: string): Promise<RawHit[]> {
  await page.evaluate(helperSource());
  const exemptions = EXEMPTIONS;
  const hits = await page.evaluate(scanOverflow, { exemptions, containers: OVERFLOW_CONTAINERS });
  if (viewport.width === 390) {
    hits.push(...(await page.evaluate(scanTouch, { exemptions, targets: TOUCH_TARGETS })));
    const overlapArgs = { exemptions, targets: OVERLAP_TARGETS, rowNeighbor: ROW_NEIGHBOR };
    hits.push(...(await page.evaluate(scanOverlap, overlapArgs)));
  }
  hits.push(...(await page.evaluate(scanVertical, { exemptions, targets: HEADING_TARGETS })));
  return state ? hits.map((hit) => ({ ...hit, state })) : hits;
}

/** 默认状态 + 页面登记的交互状态逐一扫描；每个状态扫完即还原，不影响下一视口。 */
async function scanStates(page: Page, spec: PageSpec, viewport: Viewport) {
  const hits = await scanCombo(page, viewport);
  const states = ['默认'];
  for (const extra of spec.states as readonly ExtraState[]) {
    await extra.enter(page);
    hits.push(...(await scanCombo(page, viewport, extra.name)));
    await extra.leave(page);
    states.push(extra.name);
  }
  return { hits, states };
}

function writeCombo(spec: PageSpec, viewport: Viewport, theme: Theme, scan: ComboScan): void {
  const file = path.join(reportDir(), `combo-${spec.name}-${viewport.width}-${theme}.json`);
  const record = {
    page: spec.hash,
    width: viewport.width,
    height: viewport.height,
    theme,
    states: scan.states,
    checks: viewport.width === 390 ? CHECKS : CHECKS.filter((check) => !CHECKS_390.includes(check)),
    hits: scan.hits,
  };
  fs.writeFileSync(file, JSON.stringify(record));
}

async function runTheme(browser: Browser, spec: PageSpec, theme: Theme): Promise<void> {
  const context = await browser.newContext({
    baseURL: process.env.E2E_BASE_URL,
    viewport: VIEWPORTS[0],
    reducedMotion: 'reduce',
    locale: 'zh-CN',
  });
  try {
    await context.addInitScript(themeInitScript(theme));
    await loginApi(context.request);
    const page = await context.newPage();
    for (const viewport of VIEWPORTS) {
      await openCombo(page, spec, viewport, theme);
      writeCombo(spec, viewport, theme, await scanStates(page, spec, viewport));
    }
  } finally {
    await context.close();
  }
}

test.describe.configure({ mode: 'parallel' });

for (const spec of PAGES) {
  test(`ui:check ${spec.hash}`, async ({ browser }) => {
    for (const theme of THEMES) {
      await runTheme(browser, spec, theme);
    }
  });
}
