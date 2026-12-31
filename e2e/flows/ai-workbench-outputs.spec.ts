import http from 'node:http';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Download, Locator, Page, Request } from '@playwright/test';
import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import { gotoHash, loginApi, loginViaUi, uniqueSuffix } from '../helpers/e2e-helpers';
import {
  OUTPUT_FIXTURE_CREATED_AT,
  OUTPUT_FIXTURE_POSTMORTEM_GENERATED_AT,
  OUTPUT_FIXTURE_POSTMORTEM_UPDATED_AT,
  OUTPUT_FIXTURE_REPORT_GENERATED_AT,
  OUTPUT_POSTMORTEM_DRAFT,
  OUTPUT_POSTMORTEM_MARKDOWN,
  OUTPUT_REPORT_CONTENT,
  installOutputRoutes,
  installTriggerRoutes,
  outputFixture101,
  outputFixture103,
  outputFixtureList,
  readingsFixture103,
  readingsFixtureEmpty,
  triggerFixtureDetail,
  uninstallOutputRoutes,
  uninstallTriggerRoutes,
  type OutputListItemFixture,
  type OutputDetailFixture,
  type OutputRouteOptions,
  type StubResponse,
} from '../helpers/ai-workbench-fixtures';
import {
  countOutputsByTitlePrefix,
  deleteAccessLogsByPathPrefix,
  deleteAuditRowsByTargetNamePrefix,
  deleteOutputRow,
  deleteOutputsByTitlePrefix,
  deleteProposalAuditByNumbers,
  getOutputRow,
  insertAccessLogRow,
  insertAuditRow,
  insertOutputRow,
  listAuditRowsByAction,
  listAuditRowsByTargetNamePrefix,
  listProposalNumbersByTitleFragment,
  readAgentToolPolicy,
  writeAgentToolPolicy,
} from '../helpers/ai-workbench-db';

/*
 * AI 工作台 Phase 3 批 3 产出与深链受控 e2e（01 §4.9 / AC-01…AC-15）：
 * - 真实提案链：直写 e2e 临时库角色 tool_policy → 能力覆盖启用 → 桩上游返回
 *   create_output / toggle_output → 提案 → 二次确认审批 → 落库 / 刷新 / 查看结果；
 * - 直写派生数据：临时 DATA_DIR 的 ai_workbench_outputs / access_logs / audit_logs；
 * - 受控响应：列表三态 / 紧凑与完整 / 详情 / 读数 / 导出 / 深链 / 失败态；
 * - 不新增种子端点、不碰仓库 data/；唯一前缀 R1-T-OUT-；afterAll 还原与清理。
 */

const RUN = uniqueSuffix();
const TITLE_PREFIX = `R1-T-OUT-${RUN}-`;
const ACCESS_PATH_PREFIX = `/__e2e_output__/${RUN}`;
const STUB_KEY = `sk-e2e-stub-${RUN}`;
const STUB_MODEL = 'stub-model';
const ROLE = '通用助手';
const OUTPUT_TOOLS = ['create_output', 'update_output', 'toggle_output'];

interface SeededData {
  reportXssId: number;
  postmortemId: number;
  widgetDataId: number;
  widgetDisabledId: number;
  toggleTargetId: number;
  refTargetId: number;
  emptyReportId: number;
  emptyDraftId: number;
  auditIds: number[];
}

let server: http.Server | null = null;
let stubPort = 0;
let api: APIRequestContext | null = null;
let seeded: SeededData | null = null;
let stubCreateArgs: Record<string, unknown> = {};
let stubPostmortemArgs: Record<string, unknown> = {};
let stubToggleArgs: Record<string, unknown> = {};
let prevBaseUrl = '';
let prevModel = '';
let toolPolicyOriginal: string | null = null;
const capabilitySnapshots = new Map<string, { enabled: boolean; roleVisibility: string[] }>();

function respondJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function toolCall(id: string, name: string, args: Record<string, unknown>): unknown {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

interface StubRequestInfo {
  userText: string;
  wantsTools: boolean;
  lastRole: string;
  authorized: boolean;
  path: string;
}

function parseStubRequest(req: http.IncomingMessage, body: string): StubRequestInfo {
  const info: StubRequestInfo = {
    userText: '',
    wantsTools: false,
    lastRole: '',
    authorized: String(req.headers.authorization || '') === `Bearer ${STUB_KEY}`,
    path: String(req.url || ''),
  };
  try {
    const parsed = JSON.parse(body) as {
      messages?: Array<{ role?: string; content?: unknown }>;
      tools?: unknown;
    };
    info.wantsTools = Array.isArray(parsed.tools) && parsed.tools.length > 0;
    const msgs = parsed.messages || [];
    info.lastRole = String(msgs[msgs.length - 1]?.role ?? '');
    const users = msgs.filter((message) => message.role === 'user');
    const last = users[users.length - 1];
    info.userText = typeof last?.content === 'string' ? last.content : '';
  } catch {
    /* 解析失败按空输入处理 */
  }
  return info;
}

function stubPayloadFor(info: StubRequestInfo): unknown {
  const base = {
    id: 'chatcmpl-e2e-output',
    object: 'chat.completion',
    model: STUB_MODEL,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: '桩响应：已收到你的消息。',
        } as Record<string, unknown>,
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 4, completion_tokens: 4, total_tokens: 8 },
  };
  if (!info.wantsTools || info.lastRole !== 'user') return base;
  let call: unknown = null;
  if (info.userText.includes('E2E_TOOL_OUTPUT_CREATE')) {
    call = toolCall('call_out_create', 'create_output', stubCreateArgs);
  } else if (info.userText.includes('E2E_TOOL_OUTPUT_POSTMORTEM')) {
    call = toolCall('call_out_pm', 'create_output', stubPostmortemArgs);
  } else if (info.userText.includes('E2E_TOOL_OUTPUT_TOGGLE')) {
    call = toolCall('call_out_toggle', 'toggle_output', stubToggleArgs);
  }
  if (call !== null) {
    const choice = base.choices[0];
    choice.message.content = null;
    choice.message.tool_calls = [call];
    choice.finish_reason = 'tool_calls';
  }
  return base;
}

function handleStub(req: http.IncomingMessage, res: http.ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    const info = parseStubRequest(req, Buffer.concat(chunks).toString('utf8'));
    if (!info.path.includes('/chat/completions')) {
      respondJson(res, 404, { error: { message: 'stub not found' } });
      return;
    }
    if (!info.authorized) {
      respondJson(res, 401, { error: { message: 'stub auth' } });
      return;
    }
    respondJson(res, 200, stubPayloadFor(info));
  });
}

async function startStub(): Promise<void> {
  server = http.createServer(handleStub);
  await new Promise<void>((resolve) => {
    server?.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo | null;
  if (!address || typeof address.port !== 'number') throw new Error('桩端口不可用');
  stubPort = address.port;
}

async function stopStub(): Promise<void> {
  if (!server) return;
  const current = server;
  server = null;
  current.closeAllConnections();
  await new Promise<void>((resolve) => current.close(() => resolve()));
}

async function configureStub(ctx: APIRequestContext): Promise<void> {
  const response = await ctx.get('/api/v1/ai-workbench/config');
  expect(response.status()).toBe(200);
  const config = (await response.json()).data as { aiBaseUrl?: string; aiModel?: string };
  prevBaseUrl = config.aiBaseUrl || '';
  prevModel = config.aiModel || '';
  const put = await ctx.put('/api/v1/ai-workbench/config', {
    data: {
      aiBaseUrl: `http://127.0.0.1:${stubPort}/v1`,
      aiModel: STUB_MODEL,
      apiKey: STUB_KEY,
    },
  });
  expect(put.status(), await put.text()).toBe(200);
}

async function snapshotAndEnableCapabilities(ctx: APIRequestContext): Promise<void> {
  const list = await ctx.get('/api/v1/ai-workbench/capabilities');
  expect(list.status(), await list.text()).toBe(200);
  const rows = (await list.json()).data as Array<{
    toolName: string;
    enabled: boolean;
    roleVisibility: string[];
  }>;
  for (const tool of OUTPUT_TOOLS) {
    const row = rows.find((item) => item.toolName === tool);
    if (!row) throw new Error(`缺少能力行 ${tool}`);
    capabilitySnapshots.set(tool, {
      enabled: row.enabled,
      roleVisibility: row.roleVisibility,
    });
    const patch = await ctx.patch(`/api/v1/ai-workbench/capabilities/${tool}`, {
      data: { enabled: true, roleVisibility: [ROLE] },
    });
    expect(patch.status(), await patch.text()).toBe(200);
  }
}

function ensureAgentToolPolicy(): void {
  const original = readAgentToolPolicy(ROLE);
  if (original === null) throw new Error(`缺少内置角色 ${ROLE}`);
  toolPolicyOriginal = original;
  let parsed: unknown;
  try {
    parsed = JSON.parse(original) as unknown;
  } catch {
    parsed = null;
  }
  const current = Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : [];
  const next = [...current];
  for (const tool of OUTPUT_TOOLS) if (!next.includes(tool)) next.push(tool);
  if (next.length !== current.length) writeAgentToolPolicy(ROLE, JSON.stringify(next));
}

function midBucketIso(hoursAgo: number): string {
  const date = new Date();
  date.setMinutes(25, 0, 0);
  date.setHours(date.getHours() - hoursAgo);
  return date.toISOString();
}

function seedXssRows(): { reportId: number; postmortemId: number } {
  const reportId = insertOutputRow({
    title: `${TITLE_PREFIX}XSS<script>`,
    type: 'report',
    definition: { reportKind: 'ai_cost', period: 'week' },
    schedule: '0 9 * * 1',
    delivery: { channelIds: [], deepLink: false },
    enabled: true,
    lastGeneratedAt: OUTPUT_FIXTURE_REPORT_GENERATED_AT,
    content: OUTPUT_REPORT_CONTENT,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_REPORT_GENERATED_AT,
  });
  const postmortemId = insertOutputRow({
    title: `${TITLE_PREFIX}复盘<script>`,
    type: 'postmortem',
    definition: {
      markdown: [
        '# 复盘正文',
        '',
        '<script>alert("pm")</script>',
        '',
        '[危险](javascript:alert(1))',
        '',
        '![图](https://example.invalid/m.png)',
      ].join('\n'),
      sourceEventId: 999_999_999,
    },
    delivery: { channelIds: [], deepLink: false },
    enabled: true,
    lastGeneratedAt: OUTPUT_FIXTURE_POSTMORTEM_GENERATED_AT,
    content: [
      '## 取证草稿',
      '',
      '<img src=x onerror=alert(1)>',
      '',
      '[ok](https://example.invalid/draft)',
    ].join('\n'),
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_POSTMORTEM_UPDATED_AT,
  });
  return { reportId, postmortemId };
}

function seedWidgetRows(): { widgetDataId: number; widgetDisabledId: number } {
  const widgetDataId = insertOutputRow({
    title: `${TITLE_PREFIX}看板有数据`,
    type: 'widget',
    definition: {
      metrics: ['traffic.requests', 'traffic.bytes'],
      range: '24h',
      display: { chart: 'line' },
    },
    enabled: true,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_CREATED_AT,
  });
  const widgetDisabledId = insertOutputRow({
    title: `${TITLE_PREFIX}看板停用`,
    type: 'widget',
    definition: { metrics: ['traffic.requests'], range: '24h', display: { chart: 'line' } },
    enabled: false,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_CREATED_AT,
  });
  return { widgetDataId, widgetDisabledId };
}

/** 直写 24h 窗口内的看板访问日志种子（3 条 / 1000+2000+3000 字节），由读数用例插入以隔离基线。 */
function insertWidgetAccessLogs(): void {
  const samples = [
    { hoursAgo: 3, bytes: 1000 },
    { hoursAgo: 2, bytes: 2000 },
    { hoursAgo: 1, bytes: 3000 },
  ];
  samples.forEach((sample, index) => {
    insertAccessLogRow({
      createdAt: midBucketIso(sample.hoursAgo),
      path: `${ACCESS_PATH_PREFIX}/req-${index + 1}`,
      bytes: sample.bytes,
    });
  });
}

function seedLifecycleRows(): {
  toggleTargetId: number;
  refTargetId: number;
  emptyReportId: number;
  emptyDraftId: number;
} {
  const toggleTargetId = insertOutputRow({
    title: `${TITLE_PREFIX}启停报表`,
    type: 'report',
    definition: { reportKind: 'ai_cost', period: 'week' },
    schedule: '0 9 * * 1',
    delivery: { channelIds: [], deepLink: false },
    enabled: true,
    lastGeneratedAt: OUTPUT_FIXTURE_REPORT_GENERATED_AT,
    content: '# 启停目标\n\n内容示例',
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_REPORT_GENERATED_AT,
  });
  const refTargetId = insertOutputRow({
    title: `${TITLE_PREFIX}引用目标`,
    type: 'report',
    definition: { reportKind: 'ai_cost', period: 'week' },
    schedule: '0 9 * * 1',
    delivery: { channelIds: [], deepLink: false },
    enabled: true,
    lastGeneratedAt: OUTPUT_FIXTURE_REPORT_GENERATED_AT,
    content: '# 引用目标\n\n内容示例',
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_REPORT_GENERATED_AT,
  });
  const emptyReportId = insertOutputRow({
    title: `${TITLE_PREFIX}未生成报表`,
    type: 'report',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: '0 9 * * 1',
    delivery: { channelIds: [], deepLink: false },
    enabled: true,
    lastGeneratedAt: null,
    content: null,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_CREATED_AT,
  });
  const emptyDraftId = insertOutputRow({
    title: `${TITLE_PREFIX}未生成草稿`,
    type: 'postmortem',
    definition: { markdown: '# 无草稿复盘\n\n正文段落' },
    delivery: { channelIds: [], deepLink: false },
    enabled: true,
    lastGeneratedAt: null,
    content: null,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_CREATED_AT,
  });
  return { toggleTargetId, refTargetId, emptyReportId, emptyDraftId };
}

const AUDIT_OUTPUT_ACTIONS = [
  'created',
  'updated',
  'deleted',
  'enabled',
  'disabled',
  'generated',
  'generate_failed',
  'delivered',
  'deliver_failed',
  'bootstrap_disabled',
] as const;

const AUDIT_WORKBENCH_ACTIONS = [
  'ai.trigger.created',
  'ai.trigger.updated',
  'ai.trigger.deleted',
  'ai.trigger.enabled',
  'ai.trigger.disabled',
  'ai.trigger.fired',
  'ai.trigger.limit_notice',
  'ai.trigger.bootstrap_disabled',
  'ai.run.started',
  'ai.run.completed',
  'ai.run.failed',
  'ai.run.budget_exceeded',
  'ai.run.aborted',
  'ai.proposal.created',
  'ai.proposal.approved',
  'ai.proposal.executed',
  'ai.proposal.exec_failed',
  'ai.proposal.rejected',
  'ai.proposal.cancelled',
  'ai.capability.updated',
  'ai.retention.cleaned',
  'ai.config.updated',
  'ai.conversation.deleted',
] as const;

function workbenchAuditDetail(action: string): Record<string, unknown> {
  if (action === 'ai.run.budget_exceeded') {
    return {
      reason: 'budget_exceeded',
      agentId: 3,
      model: '示例模型',
      exceeded: ['rounds', 'toolCalls'],
      budget: { exceeded: ['rounds', 'toolCalls'], rounds: 12, toolCalls: 30 },
    };
  }
  if (action.startsWith('ai.run.')) {
    return { agentId: 3, agentReason: 'auto', model: '示例模型' };
  }
  if (action.startsWith('ai.proposal.')) {
    return { proposal: 'PB-000001', kind: 'update', risk: 'write', elevated: false };
  }
  if (action === 'ai.capability.updated') return { via: 'ai_proposal', reason: 'override' };
  if (action === 'ai.retention.cleaned') {
    return { cancelled: 1, proposals: 2, events: 3, runs: 4, messages: 5, conversations: 6 };
  }
  if (action === 'ai.config.updated') {
    return {
      v: 1,
      changes: [
        {
          field: 'aiTriggerDailyRunLimit',
          label: '单触发器 / 单产出日上限',
          type: 'number',
          from: 10,
          to: 25,
        },
      ],
    };
  }
  if (action === 'ai.conversation.deleted') return { affectedRuns: 2 };
  return { triggerId: 5, name: '示例触发器', type: 'cron' };
}

function seedAuditRows(): number[] {
  const now = Date.now();
  const outputIds = AUDIT_OUTPUT_ACTIONS.map((action, index) => {
    const detail: Record<string, unknown> = {
      outputId: 9000 + index,
      title: `${TITLE_PREFIX}审计-${action}`,
      type: 'report',
    };
    if (action === 'disabled') detail.targetEnabled = false;
    return insertAuditRow({
      createdAt: new Date(now - index * 60_000).toISOString(),
      action: `ai.output.${action}`,
      targetType: 'output',
      targetId: 9000 + index,
      targetName: `${TITLE_PREFIX}审计-${action}`,
      detail,
    });
  });
  const workbenchIds = AUDIT_WORKBENCH_ACTIONS.map((action, index) =>
    insertAuditRow({
      createdAt: new Date(now - (index + 20) * 60_000).toISOString(),
      action,
      targetType: action.startsWith('ai.trigger.')
        ? 'ai_workbench_trigger'
        : action.startsWith('ai.run.')
          ? 'ai_run'
          : action.startsWith('ai.proposal.')
            ? 'ai_proposal'
            : 'ai_workbench',
      targetId: 9100 + index,
      targetName: `${TITLE_PREFIX}审计-${action.slice(3)}`,
      detail: workbenchAuditDetail(action),
    }),
  );
  return [...outputIds, ...workbenchIds];
}

function seedDirectData(): SeededData {
  const xss = seedXssRows();
  const widgets = seedWidgetRows();
  const lifecycle = seedLifecycleRows();
  const auditIds = seedAuditRows();
  return {
    reportXssId: xss.reportId,
    postmortemId: xss.postmortemId,
    ...widgets,
    ...lifecycle,
    auditIds,
  };
}

function cleanupDirectData(): void {
  deleteOutputsByTitlePrefix(TITLE_PREFIX);
  deleteAccessLogsByPathPrefix(ACCESS_PATH_PREFIX);
  deleteAuditRowsByTargetNamePrefix(TITLE_PREFIX);
  const numbers = listProposalNumbersByTitleFragment(TITLE_PREFIX);
  deleteProposalAuditByNumbers(numbers);
}

function visibleOutputSection(page: Page) {
  return page.locator('[data-testid="output-section"]:visible');
}

function visibleOutputItems(page: Page) {
  return page.locator('[data-testid="output-item"]:visible');
}

function visibleOutputSwitches(page: Page) {
  return page.locator('[data-testid="output-switch"]:visible');
}

async function openRailIfSmall(page: Page): Promise<void> {
  const rail = page.getByTestId('open-rail');
  if (await rail.isVisible()) {
    await rail.click();
    await expect(visibleOutputSection(page)).toBeVisible();
  }
}

async function openWorkbench(page: Page, hash = '#/ai'): Promise<void> {
  await loginApi(page.request);
  await gotoHash(page, hash);
  await expect(page.getByTestId('page-ai')).toBeVisible({ timeout: 15_000 });
}

interface ReadingsMetricSnapshot {
  key: string;
  points: Array<{ at: number; value: number | null }>;
  summary: { total: number; peak: number; trough: number } | null;
  missing: boolean;
}

interface ReadingsSnapshot {
  requests: ReadingsMetricSnapshot;
  bytes: ReadingsMetricSnapshot;
}

function pickMetric(metrics: ReadingsMetricSnapshot[], key: string): ReadingsMetricSnapshot {
  const metric = metrics.find((item) => item.key === key);
  if (!metric) throw new Error(`读数响应缺少指标：${key}`);
  return metric;
}

/** 用读数接口本身取基线/期望（与后端同一统计口径，含同 shard 其它用例产生的访问日志）。 */
async function fetchReadingsSnapshot(page: Page, outputId: number): Promise<ReadingsSnapshot> {
  const response = await page.request.get(`/api/v1/ai-workbench/outputs/${outputId}/readings`);
  expect(response.status(), await response.text()).toBe(200);
  const body = (await response.json()) as { data: { metrics: ReadingsMetricSnapshot[] } };
  return {
    requests: pickMetric(body.data.metrics, 'traffic.requests'),
    bytes: pickMetric(body.data.metrics, 'traffic.bytes'),
  };
}

function metricTotal(metric: ReadingsMetricSnapshot): number {
  return metric.summary?.total ?? 0;
}

function missingPointsOf(metric: ReadingsMetricSnapshot): number {
  return metric.points.filter((point) => point.value === null).length;
}

/** 数据表按动态期望断言：合计 / 峰值 / 谷值 / 缺数据时段数（标签与 data-testid 保持不变）。 */
async function expectReadingsTableRows(
  table: Locator,
  rows: Array<{ label: string; metric: ReadingsMetricSnapshot }>,
): Promise<void> {
  const formatter = new Intl.NumberFormat('zh-CN');
  for (const { label, metric } of rows) {
    const row = table.locator('tbody tr').filter({ hasText: label });
    await expect(row).toHaveCount(1);
    const cells = row.locator('td');
    await expect(cells).toHaveCount(4);
    if (metric.summary === null) {
      await expect(cells.nth(0)).toHaveText('—');
      await expect(cells.nth(1)).toHaveText('—');
      await expect(cells.nth(2)).toHaveText('—');
    } else {
      await expect(cells.nth(0)).toHaveText(formatter.format(metric.summary.total));
      await expect(cells.nth(1)).toHaveText(formatter.format(metric.summary.peak));
      await expect(cells.nth(2)).toHaveText(formatter.format(metric.summary.trough));
    }
    await expect(cells.nth(3)).toHaveText(String(missingPointsOf(metric)));
  }
}

async function loadWithOutputRoutes(page: Page, options: OutputRouteOptions = {}): Promise<void> {
  await installOutputRoutes(page, options);
  await page.reload();
  await expect(page.getByTestId('page-ai')).toBeVisible({ timeout: 15_000 });
}

async function sendMessage(page: Page, text: string): Promise<void> {
  const input = page.getByTestId('composer-input');
  await input.fill(text);
  await input.press('Enter');
}

function proposalCard(page: Page) {
  return page.getByTestId('proposal-card').first();
}

async function waitPendingProposal(page: Page): Promise<Locator> {
  const card = proposalCard(page);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByTestId('proposal-status-label')).toContainText('待审批', {
    timeout: 20_000,
  });
  return card;
}

async function approvePendingProposal(page: Page, expectedLabel?: string): Promise<void> {
  const card = proposalCard(page);
  const primary = card.getByTestId('proposal-primary');
  await expect(primary).toBeVisible();
  if (expectedLabel !== undefined) await expect(primary).toContainText(expectedLabel);
  await primary.click();
  const dialog = page.getByTestId('proposal-confirm-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('proposal-confirm-accept').click();
  await expect(card.getByTestId('proposal-status-label')).toContainText('执行完成', {
    timeout: 20_000,
  });
}

async function blockExternalRequests(page: Page): Promise<string[]> {
  const external: string[] = [];
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)(?!localhost)/, (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  return external;
}

async function dumpStorage(page: Page): Promise<string> {
  return page.evaluate(() => {
    const entries: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index) ?? '';
      entries.push(`${key}=${localStorage.getItem(key) ?? ''}`);
    }
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index) ?? '';
      entries.push(`${key}=${sessionStorage.getItem(key) ?? ''}`);
    }
    return entries.join('\n');
  });
}

function localStamp(ms: number): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const date = new Date(ms);
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}`;
}

async function clickDownload(page: Page, button: Locator): Promise<Download> {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  return download;
}

async function readDownload(download: Download): Promise<{ name: string; text: string }> {
  const filePath = await download.path();
  if (!filePath) throw new Error('下载路径为空');
  return {
    name: download.suggestedFilename(),
    text: fs.readFileSync(filePath, 'utf8'),
  };
}

async function readAutomationEnabled(ctx: APIRequestContext): Promise<boolean> {
  const response = await ctx.get('/api/v1/settings');
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    data: { settings: { aiTriggerSchedulerEnabled?: unknown } };
  };
  return body.data.settings.aiTriggerSchedulerEnabled === true;
}

async function writeAutomationEnabled(ctx: APIRequestContext, enabled: boolean): Promise<void> {
  const response = await ctx.put('/api/v1/settings/automation', {
    data: { aiTriggerSchedulerEnabled: enabled },
  });
  expect(response.status(), await response.text()).toBe(200);
}

function automationCopy(enabled: boolean): string {
  return enabled
    ? '开启：下一评估周期（30 秒内）生效；在途运行跑完后照常投递；报表与复盘草稿按各自条件生成。看板读数不受此开关影响'
    : '关闭：启用中的触发器不会到点运行，事件也不会触发；报表不会生成和投递，复盘草稿也不会生成';
}

function buildFiveItemList(): OutputListItemFixture[] {
  const stamp = OUTPUT_FIXTURE_CREATED_AT;
  return [
    {
      id: 5,
      title: `${TITLE_PREFIX}报表`,
      type: 'report',
      schedule: '0 9 * * 1',
      enabled: true,
      lastGeneratedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
      scheduleDescription: '每周一 09:00',
    },
    {
      id: 4,
      title: `${TITLE_PREFIX}复盘`,
      type: 'postmortem',
      schedule: null,
      enabled: true,
      lastGeneratedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
      scheduleDescription: null,
    },
    {
      id: 3,
      title: `${TITLE_PREFIX}看板`,
      type: 'widget',
      schedule: null,
      enabled: true,
      lastGeneratedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
      scheduleDescription: null,
    },
    {
      id: 2,
      title: `${TITLE_PREFIX}停用报表`,
      type: 'report',
      schedule: '0 9 * * 1',
      enabled: false,
      lastGeneratedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
      scheduleDescription: '每周一 09:00',
    },
    {
      id: 1,
      title: `${TITLE_PREFIX}停用看板`,
      type: 'widget',
      schedule: null,
      enabled: false,
      lastGeneratedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
      scheduleDescription: null,
    },
  ];
}

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.waitForTimeout(120);
  const overflow = await page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    const rootOverflow = root.scrollWidth - root.clientWidth;
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter((node) => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    const dialogOverflow = dialogs.reduce(
      (max, node) => Math.max(max, node.scrollWidth - node.clientWidth),
      0,
    );
    return Math.max(rootOverflow, dialogOverflow);
  });
  expect(overflow, `${label} 横向溢出`).toBeLessThanOrEqual(1);
}

async function checkOverflowBothSchemes(page: Page, label: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expectNoHorizontalOverflow(page, `${label} ${scheme}`);
  }
}

async function checkLayoutViewport(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await gotoHash(page, '#/ai');
  await page.reload();
  await expect(page.getByTestId('page-ai')).toBeVisible({ timeout: 15_000 });
  await checkOverflowBothSchemes(page, `#/ai ${width}`);
  await gotoHash(page, '#/ai?output=101');
  await page.reload();
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await checkOverflowBothSchemes(page, `#/ai?output=101 ${width}`);
  await gotoHash(page, '#/ai?output=103');
  await page.reload();
  await expect(page.locator('[role="img"][aria-label*="访问请求数"]')).toBeVisible({
    timeout: 15_000,
  });
  await checkOverflowBothSchemes(page, `#/ai?output=103 ${width}`);
  await gotoHash(page, '#/settings?section=ai-workbench&panel=automation');
  await page.reload();
  await expect(page.getByTestId('automation-enabled')).toBeVisible({ timeout: 15_000 });
  await checkOverflowBothSchemes(page, `#/settings automation ${width}`);
}

async function checkHitAreas390(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light' });
  await gotoHash(page, '#/ai');
  await page.reload();
  await expect(page.getByTestId('page-ai')).toBeVisible({ timeout: 15_000 });
  await openRailIfSmall(page);
  const switchBox = await visibleOutputSwitches(page).first().boundingBox();
  expect(switchBox, '390 产出开关命中区').not.toBeNull();
  expect(Math.round(switchBox?.width ?? 0)).toBeGreaterThanOrEqual(40);
  expect(Math.round(switchBox?.height ?? 0)).toBeGreaterThanOrEqual(40);
  await gotoHash(page, '#/ai?output=101');
  await page.reload();
  const editBox = await page.getByTestId('output-edit-in-chat').boundingBox();
  expect(editBox, '390 在对话中修改按钮').not.toBeNull();
  expect(Math.round(editBox?.height ?? 0)).toBeGreaterThanOrEqual(44);
  const exportBox = await page.getByTestId('output-export').boundingBox();
  expect(exportBox, '390 导出按钮').not.toBeNull();
  expect(Math.round(exportBox?.height ?? 0)).toBeGreaterThanOrEqual(40);
}

test.beforeAll(async ({ playwright, baseURL }) => {
  await startStub();
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  await configureStub(api);
  await snapshotAndEnableCapabilities(api);
  ensureAgentToolPolicy();
  seeded = seedDirectData();
});

test.afterAll(async () => {
  if (api) {
    for (const tool of OUTPUT_TOOLS) {
      const snapshot = capabilitySnapshots.get(tool);
      if (!snapshot) continue;
      try {
        const patch = await api.patch(`/api/v1/ai-workbench/capabilities/${tool}`, {
          data: { enabled: snapshot.enabled, roleVisibility: snapshot.roleVisibility },
        });
        if (patch.status() !== 200) console.warn(`[outputs-e2e] 恢复能力覆盖 ${tool} 失败`);
      } catch {
        console.warn(`[outputs-e2e] 恢复能力覆盖 ${tool} 异常`);
      }
    }
    if (toolPolicyOriginal !== null) {
      try {
        writeAgentToolPolicy(ROLE, toolPolicyOriginal);
      } catch {
        console.warn('[outputs-e2e] 恢复角色工具策略失败');
      }
    }
    try {
      cleanupDirectData();
      const leftovers = countOutputsByTitlePrefix(TITLE_PREFIX);
      if (leftovers !== 0) console.warn(`[outputs-e2e] 产出清理残留 ${leftovers}`);
      if (listAuditRowsByTargetNamePrefix(TITLE_PREFIX).length !== 0) {
        console.warn('[outputs-e2e] 审计清理残留');
      }
    } catch {
      console.warn('[outputs-e2e] 清理直写数据异常');
    }
    try {
      await api.put('/api/v1/ai-workbench/config', {
        data: { aiBaseUrl: prevBaseUrl, aiModel: prevModel, clearKey: true, confirmClear: true },
      });
    } catch {
      console.warn('[outputs-e2e] 恢复 AI 设置失败');
    }
  }
  await stopStub();
  await api?.dispose();
  api = null;
});

// ---------------------------------------------------------------------------
// 1. 产出段三态与段间隔离
// ---------------------------------------------------------------------------

test('产出段三态：空态、骨架、失败重试且触发器失败不影响产出段', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/ai');
  await expect(page.getByTestId('page-ai')).toBeVisible();

  await loadWithOutputRoutes(page, { list: [] });
  const section = visibleOutputSection(page);
  await expect(section).toContainText('还没有产出');
  await expect(section).toContainText('在对话里描述即可创建');
  await expect(section.getByTestId('output-new')).toBeVisible();

  const twoEnabled: OutputListItemFixture[] = [
    outputFixtureList[0],
    { ...outputFixtureList[1], enabled: true },
  ];
  await loadWithOutputRoutes(page, {
    list: { delayMs: 2500, json: { data: twoEnabled } },
  });
  const skeleton = page.getByTestId('output-skeleton');
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveAttribute('role', 'status');
  await expect(visibleOutputItems(page)).toHaveCount(2);

  let listSource: StubResponse | OutputListItemFixture[] = {
    status: 500,
    json: { error: { code: 'internal_error', message: 'stub list failure' } },
  };
  await loadWithOutputRoutes(page, { list: () => listSource });
  const error = page.getByTestId('output-error');
  await expect(error).toContainText('产出读取失败');
  listSource = twoEnabled;
  await error.getByRole('button', { name: '重试' }).click();
  await expect(visibleOutputItems(page)).toHaveCount(2);

  await installOutputRoutes(page, { list: twoEnabled });
  await installTriggerRoutes(page, {
    list: { status: 500, json: { error: { code: 'internal_error', message: 'stub' } } },
  });
  await page.reload();
  await expect(page.getByTestId('trigger-section')).toContainText('触发器读取失败');
  await expect(visibleOutputItems(page)).toHaveCount(2);
  await expect(page.getByTestId('composer-input')).toBeVisible();
  await uninstallTriggerRoutes(page);
  await uninstallOutputRoutes(page);
});

// ---------------------------------------------------------------------------
// 2. 紧凑 / 完整 / 均停用
// ---------------------------------------------------------------------------

test('产出段紧凑 ≤3、查看全部完整模式与条目徽标/第二行', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWorkbench(page);
  const five = buildFiveItemList();
  await loadWithOutputRoutes(page, { list: five });
  const section = visibleOutputSection(page);
  await expect(section.locator('h2')).toContainText('产出 · 3 个启用');
  await expect(visibleOutputItems(page)).toHaveCount(3);
  await expect(section).toContainText('每周一 09:00 · 尚未生成');
  await expect(section).toContainText('尚未生成取证草稿');
  await expect(section).toContainText('按需读数');
  await expect(section).toContainText('报表');
  await expect(section).toContainText('复盘');
  await expect(section).toContainText('看板');
  await expect(section).toContainText('自动运行未开启，报表与复盘不会生成；看板读数不受影响');
  await expect(section.getByText('去开启')).toHaveCount(0);
  const viewAll = section.getByTestId('output-view-all');
  await expect(viewAll).toContainText('另有 2 个');
  await expect(viewAll).toContainText('查看全部 5 个 →');
  await expect(viewAll).toHaveAttribute('aria-label', '查看全部 5 个产出');
  await viewAll.click();
  const items = visibleOutputItems(page);
  await expect(items).toHaveCount(5);
  await expect(items.nth(0)).toContainText(`${TITLE_PREFIX}报表`);
  await expect(items.nth(1)).toContainText(`${TITLE_PREFIX}复盘`);
  await expect(items.nth(2)).toContainText(`${TITLE_PREFIX}看板`);
  await expect(items.nth(3)).toContainText('· 停用');
  await expect(items.nth(4)).toContainText('· 停用');

  const disabled = five.filter((item) => !item.enabled);
  await loadWithOutputRoutes(page, { list: disabled });
  const allDisabled = visibleOutputSection(page);
  await expect(allDisabled.locator('h2')).toContainText('产出 · 0 个启用');
  await expect(allDisabled.getByTestId('output-all-disabled')).toContainText('2 个产出均停用');
  await expect(allDisabled.getByTestId('output-view-all')).toContainText('查看全部 2 个');
  await allDisabled.getByTestId('output-view-all').click();
  await expect(visibleOutputItems(page)).toHaveCount(2);
  await expect(visibleOutputItems(page).first()).toContainText('· 停用');
});

test('触发器「＋ 新建」<1200 先关工作台抽屉再预填并聚焦（S1 同址修复）', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkbench(page);
  await installTriggerRoutes(page);
  await page.reload();
  await expect(page.getByTestId('page-ai')).toBeVisible();
  await openRailIfSmall(page);
  await page.locator('[data-testid="trigger-new"]:visible').click();
  await expect(page.locator('[data-testid="workbench-rail-content"]:visible')).toHaveCount(0);
  const input = page.getByTestId('composer-input');
  await expect(input).toHaveValue('新建触发器：');
  await expect(page.getByTestId('message-user')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('composer-input');
  await uninstallTriggerRoutes(page);
});

test('「＋ 新建」只预填并聚焦，<1200 先关工作台抽屉', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkbench(page);
  await loadWithOutputRoutes(page, { list: [outputFixtureList[0]] });
  await openRailIfSmall(page);
  await visibleOutputSection(page).getByTestId('output-new').click();
  await expect(page.locator('[data-testid="output-section"]:visible')).toHaveCount(0);
  const input = page.getByTestId('composer-input');
  await expect(input).toHaveValue('新建产出：每周一 9 点生成上周 AI 费用周报，发到飞书');
  await expect(page.getByTestId('reference-chip')).toHaveCount(0);
  await expect(page.getByTestId('message-user')).toHaveCount(0);
  await expect(page.getByTestId('announce-polite')).toContainText('新建产出：');
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('composer-input');
});

test('开关不翻转：说明弹窗、取消无预填、去对话预填引用与焦点', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkbench(page);
  await loadWithOutputRoutes(page, { list: outputFixtureList });
  await openRailIfSmall(page);
  const switchEl = visibleOutputSwitches(page).first();
  await expect(switchEl).toHaveAttribute('aria-checked', 'true');
  await switchEl.click();
  const dialog = page.getByTestId('output-toggle-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('启停经提案');
  await expect(dialog).toContainText('停用提案');
  await expect(dialog).toContainText('周度 AI 费用报告');
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
  await expect(switchEl).toHaveAttribute('aria-checked', 'true');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('composer-input')).toHaveValue('');
  await expect(page.getByTestId('reference-chip')).toHaveCount(0);
  await expect(switchEl).toHaveAttribute('aria-checked', 'true');
  await switchEl.click();
  await dialog.getByRole('button', { name: '去对话' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-testid="output-section"]:visible')).toHaveCount(0);
  await expect(page.getByTestId('composer-input')).toHaveValue('停用产出「周度 AI 费用报告」：');
  const chip = page.getByTestId('reference-chip');
  await expect(chip).toContainText('引用：产出「周度 AI 费用报告」');
  await expect(chip).toContainText('101');
  await expect(page.getByTestId('announce-polite')).toContainText(
    '停用产出「周度 AI 费用报告」：发送后生成提案',
  );
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('composer-input');
  await uninstallOutputRoutes(page);
});

test('开关启用提案文案与预填（完整模式停用条目）', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWorkbench(page);
  await loadWithOutputRoutes(page, { list: outputFixtureList });
  await visibleOutputSection(page).getByTestId('output-view-all').click();
  await expect(visibleOutputSwitches(page)).toHaveCount(2);
  await visibleOutputSwitches(page).nth(1).click();
  const dialog = page.getByTestId('output-toggle-dialog');
  await expect(dialog).toContainText('启用提案');
  await expect(dialog).toContainText('流量 Top 设备');
  await dialog.getByRole('button', { name: '去对话' }).click();
  await expect(page.getByTestId('composer-input')).toHaveValue('启用产出「流量 Top 设备」：');
  const chip = page.getByTestId('reference-chip');
  await expect(chip).toContainText('引用：产出「流量 Top 设备」');
  await expect(chip).toContainText('103');
  await uninstallOutputRoutes(page);
});

async function assertEditInChat(page: Page, title: string): Promise<void> {
  await expect(page.getByTestId('output-edit-in-chat')).toBeHidden();
  await expect(page).not.toHaveURL(/output=/);
  const input = page.getByTestId('composer-input');
  await expect(input).toHaveValue(`修改产出「${title}」：`);
  const chip = page.getByTestId('reference-chip');
  await expect(chip).toContainText(`引用：产出「${title}」`);
  await expect(page.getByTestId('announce-polite')).toContainText(
    `修改产出「${title}」：发送后生成提案`,
  );
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('composer-input');
}

async function assertReportView(page: Page): Promise<void> {
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('报表订阅「周度 AI 费用报告」');
  await expect(dialog).toContainText('启用');
  const fields = page.getByTestId('output-detail-fields');
  for (const text of [
    '报表种类',
    'AI 费用',
    '周期',
    '周报',
    '生成计划',
    '每周一 09:00',
    '0 9 * * 1',
    '投递',
    '渠道甲 · 附深链',
    '创建时间',
  ]) {
    await expect(fields).toContainText(text);
  }
  await expect(dialog.locator('input, textarea, select')).toHaveCount(0);
  await expect(dialog).toContainText('详情只读；修改请在对话中描述');
  const report = page.getByTestId('output-report');
  await expect(report).toContainText('最近报告 · ');
  await expect(report).toContainText('周度 AI 费用报告（第 52 周）');
  await expect(report).toContainText('总请求数：1,234');
  await expect(report.locator('table')).toBeVisible();
  await expect(report).toContainText('超长行：');
  await expect(page.getByTestId('output-export')).toHaveAttribute(
    'aria-label',
    '导出报表「周度 AI 费用报告」',
  );
  await page.waitForTimeout(1100);
  await page.getByTestId('output-edit-in-chat').click();
  await assertEditInChat(page, '周度 AI 费用报告');
}

async function assertPostmortemView(page: Page): Promise<void> {
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('事故复盘「12·21 网关故障复盘」');
  const fields = page.getByTestId('output-detail-fields');
  for (const text of ['关联事件', '事件 #521', '关联事件存在', '创建时间']) {
    await expect(fields).toContainText(text);
  }
  await expect(page.getByTestId('output-event-link')).toHaveAttribute(
    'href',
    '#/monitor/services?event=521',
  );
  await expect(page.getByTestId('output-event-link')).toHaveAttribute(
    'aria-label',
    '查看状态页事件 #521',
  );
  const postmortem = page.getByTestId('output-postmortem');
  const tabs = page.getByTestId('output-content-tabs');
  await expect(tabs.getByRole('tab', { name: '正文' })).toHaveAttribute('aria-selected', 'true');
  await expect(postmortem).toContainText('上游连接池耗尽，重启后恢复。');
  await expect(page.getByTestId('output-export')).toHaveAttribute(
    'aria-label',
    '导出复盘正文「12·21 网关故障复盘」',
  );
  await tabs.getByRole('tab', { name: '取证草稿' }).click();
  const banner = page.getByTestId('output-draft-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('草稿由系统按取证记录生成，仅供编辑参考 · 生成于');
  await expect(postmortem).toContainText('取证时间线');
  await expect(postmortem).toContainText('建议排查');
  await expect(page.getByTestId('output-export')).toHaveAttribute(
    'aria-label',
    '导出复盘取证草稿「12·21 网关故障复盘」',
  );
  await tabs.getByRole('tab', { name: '正文' }).click();
  await expect(dialog.getByText('取证时间线')).toBeHidden();
  await expect(page.getByTestId('output-export')).toHaveAttribute(
    'aria-label',
    '导出复盘正文「12·21 网关故障复盘」',
  );
}

async function assertWidgetView(page: Page): Promise<void> {
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('看板组件「流量 Top 设备」');
  const fields = page.getByTestId('output-detail-fields');
  for (const text of [
    '指标',
    '访问请求数、流量字节数',
    '时间窗口',
    '近 7 天',
    '展示方式',
    '柱状图',
    '单位',
    'TB',
    '创建时间',
  ]) {
    await expect(fields).toContainText(text);
  }
  const readings = page.getByTestId('output-readings');
  await expect(readings.locator('input, textarea, select')).toHaveCount(0);
  await expect(page.getByTestId('output-readings-partial')).toContainText('有 4 个时段缺数据');
  const missing = page.getByTestId('output-readings-missing');
  await expect(missing).toBeVisible();
  await expect(missing).toContainText('数据仅覆盖 2026/12/01 00:00 至 2026/12/29 00:00');
  const chart = page.locator('[role="img"][aria-label*="访问请求数 近 7 天，合计"]');
  await expect(chart).toBeVisible({ timeout: 15_000 });
  await expect(chart).toHaveAttribute('aria-label', /4 个时段缺数据/);
  const tabs = page.getByTestId('output-readings-tabs');
  await tabs.getByRole('tab', { name: '数据表' }).click();
  const table = page.getByTestId('output-readings-table');
  await expect(table).toBeVisible();
  await expect(table.locator('thead th')).toHaveCount(5);
  await expect(table).toContainText('缺数据时段数');
  await expect(table).toContainText('单位：TB');
  await expect(table).toContainText('流量字节数');
  await expect(table.locator('tbody tr').nth(1)).toContainText('—');
  const detail = page.getByTestId('output-readings-detail');
  await expect(detail).toBeVisible();
  await expect(detail.getByTestId('output-readings-detail-table')).toHaveCount(1);
  const detailTable = detail.getByTestId('output-readings-detail-table');
  await expect(detailTable).toHaveAttribute('data-metric', 'traffic.requests');
  await expect(detailTable.locator('tbody tr')).toHaveCount(28);
  await expect(detailTable).toContainText('— · 缺数据');
  await expect(detail).toContainText('流量字节数');
  await tabs.getByRole('tab', { name: '图表' }).click();
  await expect(chart).toBeVisible();
}

test('产出详情抽屉：三类定义、内容查看、读数与在对话中修改', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await installOutputRoutes(page);
  await gotoHash(page, '#/ai?output=101');
  await assertReportView(page);
  await gotoHash(page, '#/ai?output=102');
  await assertPostmortemView(page);
  await gotoHash(page, '#/ai?output=103');
  await assertWidgetView(page);
  await uninstallOutputRoutes(page);
});

test('产出详情失败重试与不存在降级', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  let detail888: StubResponse | OutputDetailFixture = {
    status: 500,
    json: { error: { code: 'internal_error', message: 'stub detail failure' } },
  };
  await installOutputRoutes(page, { details: { 888: () => detail888 } });
  await gotoHash(page, '#/ai?output=888');
  const error = page.getByTestId('output-detail-error');
  await expect(error).toContainText('产出读取失败', { timeout: 15_000 });
  await expect(error).not.toContainText('/api/');
  await expect(page.getByTestId('output-edit-in-chat')).toHaveCount(0);
  detail888 = { ...outputFixture101, id: 888, title: `${TITLE_PREFIX}恢复报表` };
  await error.getByRole('button', { name: '重试' }).click();
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('output-report')).toContainText('周度 AI 费用报告（第 52 周）');
  await uninstallOutputRoutes(page);
});

test('未生成空态：报表与复盘草稿无导出按钮', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWorkbench(page, `#/ai?output=${seeded!.emptyReportId}`);
  const reportEmpty = page.getByTestId('output-report-empty');
  await expect(reportEmpty).toContainText('尚未生成报告', { timeout: 15_000 });
  await expect(reportEmpty).toContainText(/产出停用中|自动运行未开启|到达计划时间后自动生成/);
  await expect(page.getByTestId('output-export')).toHaveCount(0);
  await gotoHash(page, `#/ai?output=${seeded!.emptyDraftId}`);
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('output-content-tabs').getByRole('tab', { name: '取证草稿' }).click();
  const draftEmpty = page.getByTestId('output-draft-empty');
  await expect(draftEmpty).toContainText('草稿尚未生成');
  await expect(draftEmpty).toContainText(
    /产出停用中|自动运行未开启|未关联状态页事件|关联事件恢复后自动生成/,
  );
  await expect(page.getByTestId('output-export')).toHaveCount(0);
});

test('不可信内容渲染安全：XSS 零执行、图片零请求、无持久存储', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  let dialogs = 0;
  page.on('dialog', () => {
    dialogs += 1;
  });
  const external = await blockExternalRequests(page);
  await openWorkbench(page, `#/ai?output=${seeded!.reportXssId}`);
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('XSS<script>');
  await expect(dialog.locator('script, img, iframe, object, embed')).toHaveCount(0);
  const report = page.getByTestId('output-report');
  await expect(report).toContainText('<script>alert(1)</script>');
  await expect(report).toContainText('<img src=x onerror=alert(2)>');
  await expect(report).toContainText('![图](https://example.invalid/a.png)');
  await expect(report).toContainText('javascript:alert(3');
  await expect(report).not.toContainText('[x](javascript:alert(3))');
  const okLink = dialog.locator('a[href="https://example.invalid/doc"]');
  await expect(okLink).toHaveCount(1);
  await expect(okLink).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  await expect(okLink).toHaveAttribute('target', '_blank');
  await expect(dialog.locator('a[href^="javascript:"]')).toHaveCount(0);
  await expect(dialog.locator('a[href*="example.invalid/a.png"]')).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(dialogs).toBe(0);
  expect(external).toEqual([]);
  const storage = await dumpStorage(page);
  expect(storage).not.toContain('alert(1)');
  expect(storage).not.toContain('example.invalid');
  expect(storage).not.toContain('周度 AI 费用报告');
});

test('不可信内容：复盘正文与草稿 XSS 零执行与悬空事件提示', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  let dialogs = 0;
  page.on('dialog', () => {
    dialogs += 1;
  });
  const external = await blockExternalRequests(page);
  await openWorkbench(page, `#/ai?output=${seeded!.postmortemId}`);
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  const dialog = page.getByRole('dialog');
  const fields = page.getByTestId('output-detail-fields');
  await expect(fields).toContainText('事件 #999999999');
  await expect(fields).toContainText('关联事件不存在');
  await expect(fields).toContainText('可能超出保留期或被清理');
  await expect(dialog.locator('script, img, iframe, object, embed')).toHaveCount(0);
  const postmortem = page.getByTestId('output-postmortem');
  await expect(postmortem).toContainText('<script>alert("pm")</script>');
  await expect(postmortem).toContainText('![图](https://example.invalid/m.png)');
  await expect(dialog.locator('a[href^="javascript:"]')).toHaveCount(0);
  await page.getByTestId('output-content-tabs').getByRole('tab', { name: '取证草稿' }).click();
  await expect(page.getByTestId('output-draft-banner')).toBeVisible();
  await expect(postmortem).toContainText('<img src=x onerror=alert(1)>');
  await expect(dialog.locator('script, img, iframe, object, embed')).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(dialogs).toBe(0);
  expect(external).toEqual([]);
  const storage = await dumpStorage(page);
  expect(storage).not.toContain('alert');
  expect(storage).not.toContain('example.invalid');
});

test('看板读数：直写访问日志后有数据并切数据表', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  // 读数接口汇总全库 24h 访问日志（同 shard 其它用例可能已有日志）：先取基线，再插入种子断言增量。
  const baseline = await fetchReadingsSnapshot(page, seeded!.widgetDataId);
  insertWidgetAccessLogs();
  const expected = await fetchReadingsSnapshot(page, seeded!.widgetDataId);
  expect(metricTotal(expected.requests)).toBe(metricTotal(baseline.requests) + 3);
  expect(metricTotal(expected.bytes)).toBe(metricTotal(baseline.bytes) + 6000);
  const reqTotal = metricTotal(expected.requests);
  const bytesTotal = metricTotal(expected.bytes);
  await openWorkbench(page, `#/ai?output=${seeded!.widgetDataId}`);
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await expect(
    page.locator(`[role="img"][aria-label="访问请求数 近 24 小时，合计 ${reqTotal}"]`),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    page.locator(`[role="img"][aria-label="流量字节数 近 24 小时，合计 ${bytesTotal}"]`),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('output-readings-empty')).toHaveCount(0);
  await expect(page.getByTestId('output-readings-missing')).toHaveCount(0);
  await page.getByTestId('output-readings-tabs').getByRole('tab', { name: '数据表' }).click();
  const table = page.getByTestId('output-readings-table');
  await expect(table).toBeVisible();
  await expect(table).toContainText('流量字节数');
  await expectReadingsTableRows(table, [
    { label: '访问请求数', metric: expected.requests },
    { label: '流量字节数', metric: expected.bytes },
  ]);
  const detail = page.getByTestId('output-readings-detail');
  await expect(detail).toBeVisible();
  await expect(detail.getByTestId('output-readings-detail-table')).toHaveCount(2);
  const requestDetail = detail.locator(
    '[data-testid="output-readings-detail-table"][data-metric="traffic.requests"]',
  );
  await expect(requestDetail.locator('tbody tr')).toHaveCount(24);
  await expect(requestDetail.locator('caption')).toHaveText('访问请求数 逐桶明细');
});

test('看板读数：空窗、422、失败重试与 404 降级', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  let readings106: StubResponse | typeof readingsFixture103 = {
    status: 500,
    json: { error: { code: 'internal_error', message: 'stub readings failure' } },
  };
  const widgetBase = outputFixture103;
  const options: OutputRouteOptions = {
    details: {
      104: {
        ...widgetBase,
        id: 104,
        definition: { metrics: ['traffic.requests'], range: '24h', display: { chart: 'bar' } },
      },
      105: { ...widgetBase, id: 105 },
      106: { ...widgetBase, id: 106 },
      107: { ...widgetBase, id: 107 },
    },
    readings: {
      104: readingsFixtureEmpty(104),
      105: {
        status: 422,
        json: { error: { code: 'validation_failed', message: '该产出不是看板组件' } },
      },
      106: () => readings106,
      107: { status: 404, json: { error: { code: 'not_found', message: '产出不存在' } } },
    },
  };
  await installOutputRoutes(page, options);
  await gotoHash(page, '#/ai?output=104');
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('output-readings-empty')).toContainText('该时间窗口内没有数据');
  await expect(page.getByTestId('output-readings-empty')).toContainText('数据仅覆盖');
  await expect(page.getByTestId('output-readings-tabs')).toHaveCount(0);
  await gotoHash(page, '#/ai?output=105');
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
  await expect(page.getByTestId('output-readings')).toContainText('该产出不是看板组件');
  await expect(page.getByTestId('output-readings-error')).toHaveCount(0);
  await gotoHash(page, '#/ai?output=106');
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
  const error = page.getByTestId('output-readings-error');
  await expect(error).toContainText('读数读取失败');
  readings106 = { ...readingsFixture103, outputId: 106 };
  await error.getByRole('button', { name: '重试' }).click();
  await expect(page.locator('[role="img"][aria-label*="访问请求数 近 7 天，合计"]')).toBeVisible({
    timeout: 15_000,
  });
  await gotoHash(page, '#/ai?output=107');
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible();
  await expect(page.getByTestId('output-readings')).toContainText('产出不存在');
  await uninstallOutputRoutes(page);
});

test('看板停用：不请求读数并显示停用说明', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = seeded!.widgetDisabledId;
  const readingsRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes(`/outputs/${id}/readings`)) readingsRequests.push(request.url());
  });
  await openWorkbench(page, `#/ai?output=${id}`);
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  const disabled = page.getByTestId('output-readings-disabled');
  await expect(disabled).toBeVisible();
  await expect(disabled).toContainText('停用中 · 启用后展示读数');
  await page.waitForTimeout(400);
  expect(readingsRequests).toEqual([]);
});

async function installExportRoutes(page: Page): Promise<void> {
  const overContent = 'a'.repeat(131_073);
  const dirtyTitle = '..报告/\\:*?"<>|名'.repeat(5);
  await installOutputRoutes(page, {
    details: {
      104: {
        ...outputFixture101,
        id: 104,
        title: '空白报表',
        content: null,
        lastGeneratedAt: null,
      },
      105: { ...outputFixture101, id: 105, title: '超大报告', content: overContent },
      106: {
        ...outputFixture101,
        id: 106,
        title: dirtyTitle,
        content: '导出标题清洗正文\n第二行',
      },
    },
  });
}

async function verifyReportExport(page: Page): Promise<void> {
  await expect(page.getByTestId('output-export')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('output-export')).toHaveAttribute(
    'aria-label',
    '导出报表「周度 AI 费用报告」',
  );
  const recorded: string[] = [];
  const listener = (request: Request): void => {
    recorded.push(request.url());
  };
  page.on('request', listener);
  const download = await readDownload(await clickDownload(page, page.getByTestId('output-export')));
  await page.waitForTimeout(150);
  page.off('request', listener);
  expect(recorded).toEqual([]);
  const expectedName = `周度 AI 费用报告-${localStamp(OUTPUT_FIXTURE_REPORT_GENERATED_AT)}.md`;
  expect(download.name).toMatch(/^[^/\\]*-\d{8}-\d{4}\.md$/);
  expect(download.name).toBe(expectedName);
  expect(download.text).toBe(OUTPUT_REPORT_CONTENT);
  await expect(page.getByText(`开始下载 ${expectedName}`)).toBeVisible({ timeout: 5000 });
}

async function verifyPostmortemExports(page: Page): Promise<void> {
  await expect(page.getByTestId('output-export')).toBeVisible({ timeout: 15_000 });
  const tabs = page.getByTestId('output-content-tabs');
  await expect(tabs.getByRole('tab', { name: '正文' })).toHaveAttribute('aria-selected', 'true');
  const body = await readDownload(await clickDownload(page, page.getByTestId('output-export')));
  expect(body.name).toBe(
    `12·21 网关故障复盘-正文-${localStamp(OUTPUT_FIXTURE_POSTMORTEM_UPDATED_AT)}.md`,
  );
  expect(body.text).toBe(OUTPUT_POSTMORTEM_MARKDOWN);
  await tabs.getByRole('tab', { name: '取证草稿' }).click();
  await expect(page.getByTestId('output-draft-banner')).toBeVisible();
  const draft = await readDownload(await clickDownload(page, page.getByTestId('output-export')));
  expect(draft.name).toBe(
    `12·21 网关故障复盘-取证草稿-${localStamp(OUTPUT_FIXTURE_POSTMORTEM_GENERATED_AT)}.md`,
  );
  expect(draft.text).toBe(OUTPUT_POSTMORTEM_DRAFT);
}

async function verifyEmptyExport(page: Page): Promise<void> {
  const empty = page.getByTestId('output-report-empty');
  await expect(empty).toContainText('尚未生成报告', { timeout: 15_000 });
  await expect(empty).toContainText(/产出停用中|自动运行未开启|到达计划时间后自动生成/);
  await expect(page.getByTestId('output-export')).toHaveCount(0);
}

async function verifyOversizeExport(page: Page): Promise<void> {
  await expect(page.getByTestId('output-export')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('output-text-degraded')).toContainText('内容较长，以纯文本显示');
  await expect(page.getByTestId('output-text-plain')).toContainText('aaaa');
  let downloaded = false;
  const listener = (): void => {
    downloaded = true;
  };
  page.on('download', listener);
  await page.getByTestId('output-export').click();
  const error = page.getByTestId('output-export-error');
  await expect(error).toHaveText('内容超过 128 KiB，无法导出');
  await expect(error).toHaveAttribute('role', 'alert');
  await page.waitForTimeout(200);
  page.off('download', listener);
  expect(downloaded).toBe(false);
}

async function verifyDirtyTitleExport(page: Page): Promise<void> {
  await expect(page.getByTestId('output-export')).toBeVisible({ timeout: 15_000 });
  const download = await readDownload(await clickDownload(page, page.getByTestId('output-export')));
  expect(download.name).toMatch(/\.md$/);
  expect(download.name).not.toMatch(/[\\/:*?"<>|]/);
  expect(download.name.startsWith('.')).toBe(false);
  expect(download.name).toMatch(/-\d{8}-\d{4}\.md$/);
  const stem = download.name.replace(/-\d{8}-\d{4}\.md$/, '');
  expect(Array.from(stem).length).toBeLessThanOrEqual(64);
  expect(stem).toContain('报告_');
  expect(download.text).toBe('导出标题清洗正文\n第二行');
}

test('导出：报表 / 复盘正文 / 取证草稿、空内容与超限', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await installExportRoutes(page);
  await gotoHash(page, '#/ai?output=101');
  await verifyReportExport(page);
  await gotoHash(page, '#/ai?output=102');
  await verifyPostmortemExports(page);
  await gotoHash(page, '#/ai?output=104');
  await verifyEmptyExport(page);
  await gotoHash(page, '#/ai?output=105');
  await verifyOversizeExport(page);
  await gotoHash(page, '#/ai?output=106');
  await verifyDirtyTitleExport(page);
  await uninstallOutputRoutes(page);
});

async function verifyDeepLinkLanding(page: Page): Promise<void> {
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  const heading = page.getByRole('heading', { name: '报表订阅「周度 AI 费用报告」' });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  await expect(page.getByTestId('announce-polite')).toContainText(
    '打开报表订阅「周度 AI 费用报告」',
  );
  const historyBefore = await page.evaluate(() => history.length);
  await page.reload();
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: '报表订阅「周度 AI 费用报告」' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('output-edit-in-chat')).toBeHidden();
  await expect(page).not.toHaveURL(/output=/);
  expect(await page.evaluate(() => history.length)).toBe(historyBefore);
}

test('深链 #/ai?output=101：焦点、播报、刷新恢复与关闭清参不增历史', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await installOutputRoutes(page);
  await gotoHash(page, '#/ai?output=101');
  await verifyDeepLinkLanding(page);
  await uninstallOutputRoutes(page);
});

test('深链不存在与非法值：不存在降级、非法值静默剔除', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await installOutputRoutes(page);
  await gotoHash(page, '#/ai?output=999999');
  const missing = page.getByTestId('output-not-found');
  await expect(missing).toBeVisible({ timeout: 15_000 });
  await expect(missing).toContainText('产出不存在');
  await expect(missing).toContainText('可能已被删除');
  await expect(page.getByTestId('output-edit-in-chat')).toHaveCount(0);
  await expect(page).toHaveURL(/output=999999/);
  await expect(page.getByTestId('announce-urgent')).toContainText('产出不存在');
  await page.keyboard.press('Escape');
  await expect(page).not.toHaveURL(/output=/);
  for (const value of ['abc', '0', '1e3', '007', '01', '00']) {
    await gotoHash(page, `#/ai?output=${value}`);
    await expect(page.getByTestId('page-ai')).toBeVisible();
    await page.waitForTimeout(200);
    await expect(page.getByTestId('output-edit-in-chat')).toHaveCount(0);
    await expect(page.getByTestId('output-not-found')).toHaveCount(0);
  }
  await uninstallOutputRoutes(page);
});

test('未登录往返：output 五键保留、其余 query 与 fragment 剥离', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOutputRoutes(page);
  await page.goto('/#/ai?output=101&foo=bar#frag');
  await expect(page).toHaveURL(/#\/login/, { timeout: 15_000 });
  await loginViaUi(page);
  await expect.poll(() => page.url()).toContain('#/ai?output=101');
  expect(page.url()).not.toContain('foo=');
  expect(page.url()).not.toContain('#frag');
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: '报表订阅「周度 AI 费用报告」' })).toBeVisible();
  await uninstallOutputRoutes(page);
});

test('未登录往返：前导零 output=007 不保留（m7）', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await installOutputRoutes(page);
  await page.goto('/#/ai?output=007&foo=bar');
  await expect(page).toHaveURL(/#\/login/, { timeout: 15_000 });
  await loginViaUi(page);
  await expect.poll(() => page.url()).toMatch(/#\/ai$/);
  expect(page.url()).not.toContain('output=');
  expect(page.url()).not.toContain('foo=');
  await expect(page.getByTestId('output-edit-in-chat')).toHaveCount(0);
  await uninstallOutputRoutes(page);
});

test('复盘关联事件链接：跳转监控状态页事件、定位槽与关闭清参（U3）', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await installOutputRoutes(page);
  await gotoHash(page, '#/ai?output=102');
  const link = page.getByTestId('output-event-link');
  await expect(link).toBeVisible({ timeout: 15_000 });
  await expect(link).toHaveAttribute('href', '#/monitor/services?event=521');
  await expect(link).toHaveAttribute('aria-label', '查看状态页事件 #521');
  await link.click();
  await expect(page).toHaveURL(/#\/monitor\/services\?event=521/);
  await expect(page.getByTestId('dialog-status-events')).toBeVisible({ timeout: 15_000 });
  // 临时库没有事件 521 → 404 提示不报错；列表照常。
  await expect(page.getByTestId('status-event-locate-missing')).toHaveText(
    '事件不存在或超出保留期',
  );
  await page
    .getByTestId('dialog-status-events')
    .getByRole('button', { name: '关闭' })
    .first()
    .click();
  await expect(page).not.toHaveURL(/event=/);
  await uninstallOutputRoutes(page);
});

test('output+trigger 组合：只开产出抽屉、保留 trigger、关闭不弹触发器', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await installOutputRoutes(page);
  await installTriggerRoutes(page, { details: { 5: triggerFixtureDetail(5) } });
  const detailRequests: string[] = [];
  page.on('request', (request) => {
    if (/\/api\/v1\/ai-workbench\/triggers\/5(?:\?|$)/.test(request.url())) {
      detailRequests.push(request.url());
    }
  });
  await gotoHash(page, '#/ai?output=103&trigger=5');
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('trigger-edit-in-chat')).toHaveCount(0);
  await expect(page).toHaveURL(/trigger=5/);
  await expect(page).toHaveURL(/output=103/);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('output-edit-in-chat')).toBeHidden();
  await expect(page).not.toHaveURL(/output=/);
  await expect(page).toHaveURL(/trigger=5/);
  await page.waitForTimeout(300);
  await expect(page.getByTestId('trigger-edit-in-chat')).toHaveCount(0);
  expect(detailRequests).toEqual([]);
  await uninstallTriggerRoutes(page);
  await uninstallOutputRoutes(page);
});

test('真实提案链：口述创建报表、审批、产出段刷新与查看结果', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const title = `${TITLE_PREFIX}提案报表`;
  stubCreateArgs = {
    body: {
      title,
      type: 'report',
      definition: { reportKind: 'ai_cost', period: 'week' },
      schedule: '0 9 * * 1',
    },
  };
  await openWorkbench(page);
  await sendMessage(page, 'E2E_TOOL_OUTPUT_CREATE 新建一个周报');
  const card = await waitPendingProposal(page);
  await expect(card).toContainText(`新建 产出「${title}」`);
  const content = card.getByTestId('proposal-content');
  await expect(content).toBeVisible();
  await expect(content).toContainText(title);
  await approvePendingProposal(page, '创建并启用');
  const item = visibleOutputItems(page).filter({ hasText: title }).first();
  await expect(item).toBeVisible({ timeout: 20_000 });
  const resultButton = card.getByRole('button', { name: '查看结果' });
  await expect(resultButton).toBeVisible();
  const pagesBefore = page.context().pages().length;
  const historyBefore = await page.evaluate(() => history.length);
  await resultButton.click();
  // Phase 3 批 3 + S3：创建成功回写 targetId →「查看结果」同页 replace 直达 #/ai?...&output=<编号>；
  // 保留 conversation，清 run / proposal / 另一对象键；不新增历史条目。
  await expect(page).toHaveURL(/#\/ai\?[^#]*output=\d+/);
  const hash = new URL(page.url()).hash;
  expect(hash).toContain('conversation=');
  expect(hash).not.toContain('run=');
  expect(hash).not.toContain('proposal=');
  expect(hash).not.toContain('trigger=');
  expect(page.context().pages().length).toBe(pagesBefore);
  expect(await page.evaluate(() => history.length)).toBe(historyBefore);
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('dialog')).toContainText(`报表订阅「${title}」`);
  // 关闭抽屉 replace 清目标键，返回键一次离开。
  await page.keyboard.press('Escape');
  await expect(page).not.toHaveURL(/output=/);
  expect(await page.evaluate(() => history.length)).toBe(historyBefore);
});

test('真实提案链：口述创建复盘与批准', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const title = `${TITLE_PREFIX}提案复盘`;
  const longLead = '复盘正文说明'.repeat(45);
  const markdown = `${longLead}\n\n<script>alert('pm')</script>\n\n- 发现 502\n- 恢复`;
  stubPostmortemArgs = { body: { title, type: 'postmortem', definition: { markdown } } };
  await openWorkbench(page);
  await sendMessage(page, 'E2E_TOOL_OUTPUT_POSTMORTEM 新建一条产出');
  const card = await waitPendingProposal(page);
  await expect(card).toContainText(`新建 产出「${title}」`);
  const content = card.getByTestId('proposal-content');
  await expect(content).toBeVisible();
  // 待审批 create 卡片默认展开（S4）；多行复盘正文以可折叠纯文本块呈现（不解析 Markdown）。
  await expect(content).toContainText('definition.markdown:');
  const foldText = card.getByTestId('proposal-fold-text');
  await expect(foldText).toBeVisible();
  await expect(foldText).toContainText('复盘正文说明');
  await expect(foldText).not.toContainText('恢复');
  await card.getByTestId('proposal-fold-toggle').click();
  await expect(card.getByTestId('proposal-fold-toggle')).toHaveText('收起全文');
  await expect(card.getByTestId('proposal-fold-text')).toContainText('恢复');
  await expect(card.locator('script, img')).toHaveCount(0);
  await approvePendingProposal(page, '创建并启用');
  const item = visibleOutputItems(page).filter({ hasText: title }).first();
  await expect(item).toBeVisible({ timeout: 20_000 });
  await expect(item).toContainText('尚未生成取证草稿');
  await item.click();
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  const postmortem = page.getByTestId('output-postmortem');
  await expect(postmortem).toContainText('发现 502');
  await expect(postmortem).toContainText('恢复');
  await expect(postmortem).toContainText("<script>alert('pm')</script>");
  await expect(page.getByRole('dialog').locator('script, img, iframe, object, embed')).toHaveCount(
    0,
  );
});

async function createControlledConversation(
  page: Page,
): Promise<{ conversationId: number; runId: number }> {
  const created = await page.request.post('/api/v1/ai-workbench/conversations', { data: {} });
  expect(created.status(), await created.text()).toBe(201);
  const conversationId = ((await created.json()) as { data: { id: number } }).data.id;
  const message = await page.request.post(
    `/api/v1/ai-workbench/conversations/${conversationId}/messages`,
    { data: { content: 'E2E_PLAIN_CONTROL 控制提案展示' } },
  );
  expect(message.status(), await message.text()).toBe(202);
  let runId: number | null = null;
  await expect
    .poll(
      async () => {
        const runs = await page.request.get(
          `/api/v1/ai-workbench/runs?conversationId=${conversationId}&limit=10`,
        );
        const rows = (
          (await runs.json()) as {
            data: Array<{ id: number; status: string }>;
          }
        ).data;
        const completed = rows.find((row) => row.status === 'completed');
        runId = completed?.id ?? null;
        return runId !== null;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  return { conversationId, runId: runId as number };
}

async function installControlledProposalRoute(
  page: Page,
  conversationId: number,
  runId: number,
  markdown: string,
): Promise<void> {
  const customProposal = {
    id: 990_001,
    runId,
    conversationId,
    number: 'PB-990001',
    toolName: 'create_output',
    kind: 'create',
    targetType: 'output',
    targetId: null,
    title: '提案 PB-990001 · 新建 产出「控制复盘」',
    payload: { body: { title: '控制复盘', type: 'postmortem', definition: { markdown } } },
    diff: null,
    summary: '将创建产出并启用：关联状态页事件恢复时生成取证草稿',
    risk: 'write',
    elevated: true,
    status: 'awaiting_approval',
    statusLabel: '待审批',
    proposalRevision: 1,
    failureKind: null,
    retryable: false,
    requiresConfirm: true,
    snapshotReserved: false,
    decidedBy: null,
    updatedAt: Date.now(),
  };
  const handler = async (route: import('@playwright/test').Route): Promise<void> => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [customProposal], nextCursor: null }),
    });
  };
  await page.route(
    (url) =>
      url.pathname === '/api/v1/ai-workbench/proposals' &&
      url.searchParams.get('conversationId') === String(conversationId),
    handler,
  );
}

test('提案内容区多行正文折叠：纯文本、展开全文/收起全文、无 HTML 节点', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  const { conversationId, runId } = await createControlledConversation(page);
  const longLead = '复盘正文说明'.repeat(45);
  const markdown = `${longLead}\n\n<script>alert('pm')</script>\n\n- 发现 502\n- 恢复`;
  await installControlledProposalRoute(page, conversationId, runId, markdown);
  try {
    await gotoHash(page, `#/ai?conversation=${conversationId}`);
    const card = await waitPendingProposal(page);
    await expect(card.getByTestId('proposal-content')).toBeVisible();
    const fold = card.getByTestId('proposal-fold-text');
    await expect(fold).toBeVisible();
    await expect(fold).not.toContainText('<script>');
    await expect(fold).toContainText('…');
    const toggle = card.getByTestId('proposal-fold-toggle');
    await expect(toggle).toHaveText('展开全文');
    await toggle.click();
    await expect(toggle).toHaveText('收起全文');
    await expect(fold).toContainText('<script>alert');
    await expect(card.locator('script, img, iframe, object, embed')).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveText('展开全文');
    await expect(fold).not.toContainText('<script>');
  } finally {
    await page.request.delete(`/api/v1/ai-workbench/conversations/${conversationId}`);
  }
});

async function sendToggleFromRail(
  page: Page,
  title: string,
  id: number,
): Promise<Record<string, unknown>> {
  await openWorkbench(page);
  await expect(visibleOutputItems(page).first()).toBeVisible({ timeout: 15_000 });
  const viewAll = page.locator('[data-testid="output-view-all"]:visible');
  if ((await viewAll.count()) > 0) await viewAll.click();
  const switchEl = page.getByRole('switch', { name: `停用产出「${title}」` });
  await expect(switchEl).toBeVisible({ timeout: 15_000 });
  await switchEl.click();
  const dialog = page.getByTestId('output-toggle-dialog');
  await expect(dialog).toContainText('停用提案');
  await dialog.getByRole('button', { name: '去对话' }).click();
  const input = page.getByTestId('composer-input');
  await expect(input).toHaveValue(`停用产出「${title}」：`);
  const chip = page.getByTestId('reference-chip');
  await expect(chip).toContainText(`引用：产出「${title}」`);
  await expect(chip).toContainText(String(id));
  const messageRequest = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      /\/api\/v1\/ai-workbench\/conversations\/\d+\/messages$/.test(request.url()),
  );
  await input.fill(`停用产出「${title}」： E2E_TOOL_OUTPUT_TOGGLE`);
  await input.press('Enter');
  const request = await messageRequest;
  return request.postDataJSON() as Record<string, unknown>;
}

test('真实提案链：右栏开关经提案停用、审计、开关刷新与查看结果打开抽屉', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = seeded!.toggleTargetId;
  const target = getOutputRow(id);
  expect(target, '种子启停目标存在').toBeTruthy();
  const title = target!.title;
  stubToggleArgs = { id, enabled: false };
  const body = await sendToggleFromRail(page, title, id);
  expect(body.references).toEqual([{ type: 'output', id: String(id) }]);
  expect(String(body.content)).toContain(`停用产出「${title}」：`);
  const card = await waitPendingProposal(page);
  await expect(card).toContainText(`启停 产出「${title}」`);
  await approvePendingProposal(page, '批准并执行');
  expect(getOutputRow(id)?.enabled).toBe(0);
  const audits = listAuditRowsByAction('ai.output.disabled').filter(
    (row) => row.target_name === title,
  );
  expect(audits).toHaveLength(1);
  expect(JSON.parse(audits[0]!.detail)).toMatchObject({ outputId: id, targetEnabled: false });
  await expect(page.getByRole('switch', { name: `启用产出「${title}」` })).toHaveAttribute(
    'aria-checked',
    'false',
    { timeout: 15_000 },
  );
  const resultButton = card.getByRole('button', { name: '查看结果' });
  await expect(resultButton).toBeVisible();
  const pagesBefore = page.context().pages().length;
  const historyBefore = await page.evaluate(() => history.length);
  await resultButton.click();
  await expect(page).toHaveURL(new RegExp(`#/ai\\?[^#]*output=${id}(?:&|$)`));
  const hash = new URL(page.url()).hash;
  expect(hash).toContain('conversation=');
  expect(hash).not.toContain('run=');
  expect(hash).not.toContain('proposal=');
  expect(hash).not.toContain('trigger=');
  expect(page.context().pages().length).toBe(pagesBefore);
  expect(await page.evaluate(() => history.length)).toBe(historyBefore);
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`报表订阅「${title}」`);
  await expect(dialog).toContainText('停用');
});

test('引用的产出在发送前被删：invalid_reference 固定文案并清除引用', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = seeded!.refTargetId;
  const row = getOutputRow(id);
  expect(row, '种子引用目标存在').toBeTruthy();
  const title = row!.title;
  await openWorkbench(page, `#/ai?output=${id}`);
  await expect(page.getByTestId('output-edit-in-chat')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('output-edit-in-chat').click();
  const input = page.getByTestId('composer-input');
  await expect(input).toHaveValue(`修改产出「${title}」：`);
  await expect(page.getByTestId('reference-chip')).toContainText(`引用：产出「${title}」`);
  deleteOutputRow(id);
  const responsePromise = page.waitForResponse(
    (response) => response.request().method() === 'POST' && /\/messages$/.test(response.url()),
  );
  await input.press('Enter');
  const response = await responsePromise;
  expect(response.status()).toBe(422);
  expect(await response.text()).toContain('invalid_reference');
  await expect(page.getByTestId('composer-error')).toContainText('引用的对象不存在，请重新选择');
  await expect(page.getByTestId('reference-chip')).toHaveCount(0);
  await expect(page.getByTestId('message-user')).toHaveCount(0);
});

const AUDIT_LABEL_EXPECTATIONS: Array<[string, string]> = [
  ['ai.output.created', '新建产出'],
  ['ai.output.updated', '更新产出'],
  ['ai.output.deleted', '删除产出'],
  ['ai.output.enabled', '启用产出'],
  ['ai.output.disabled', '停用产出'],
  ['ai.output.generated', '生成产出'],
  ['ai.output.generate_failed', '产出生成失败'],
  ['ai.output.delivered', '投递产出'],
  ['ai.output.deliver_failed', '产出投递失败'],
  ['ai.output.bootstrap_disabled', '停用存量产出'],
  ['ai.trigger.created', '新建触发器'],
  ['ai.trigger.deleted', '删除触发器'],
  ['ai.trigger.limit_notice', '触发器限额提醒'],
  ['ai.trigger.bootstrap_disabled', '停用存量触发器'],
  ['ai.run.started', '运行开始'],
  ['ai.run.completed', '运行完成'],
  ['ai.run.failed', '运行失败'],
  ['ai.run.budget_exceeded', '运行超预算'],
  ['ai.run.aborted', '运行中止'],
  ['ai.proposal.created', '新建提案'],
  ['ai.proposal.approved', '批准提案'],
  ['ai.proposal.executed', '执行提案'],
  ['ai.proposal.exec_failed', '提案执行失败'],
  ['ai.proposal.rejected', '拒绝提案'],
  ['ai.proposal.cancelled', '取消提案'],
  ['ai.capability.updated', '更新能力设置'],
  ['ai.retention.cleaned', '清理工作台过期数据'],
  ['ai.config.updated', '更新工作台配置'],
  ['ai.conversation.deleted', '删除对话'],
];

async function assertAuditLabelsAndTones(table: Locator): Promise<void> {
  for (const [, label] of AUDIT_LABEL_EXPECTATIONS) {
    await expect(table).toContainText(label);
  }
  await expect(table.locator('tbody tr')).toHaveCount(33);
  const tones: Array<[string, RegExp]> = [
    ['停用产出', /text-warn/],
    ['删除产出', /text-warn/],
    ['产出生成失败', /text-danger/],
    ['停用存量产出', /text-warn/],
    ['删除触发器', /text-warn/],
    ['运行失败', /text-danger/],
    ['运行超预算', /text-warn/],
    ['拒绝提案', /text-warn/],
    ['删除对话', /text-warn/],
  ];
  for (const [label, tone] of tones) {
    await expect(table.getByText(label, { exact: true }).first()).toHaveClass(tone);
  }
}

async function assertAuditDetails(page: Page, table: Locator): Promise<void> {
  const firstId = seeded!.auditIds[0];
  await table.getByRole('button', { name: `查看操作日志 #${firstId}` }).click();
  const sheet = page.getByTestId('sheet-audit-log');
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('新建产出');
  await expect(sheet.locator('code', { hasText: 'ai.output.created' })).toBeVisible();
  const detail = page.getByTestId('audit-output-detail');
  await expect(detail).toBeVisible();
  for (const text of ['产出编号', '标题', '类型', '9000']) {
    await expect(detail).toContainText(text);
  }
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  const runRow = table.locator('tbody tr').filter({ hasText: '运行超预算' });
  await runRow.getByRole('button').click();
  const aiDetail = page.getByTestId('sheet-audit-log').getByTestId('audit-ai-detail');
  await expect(aiDetail).toBeVisible();
  for (const text of [
    '原因',
    '超出项',
    'rounds、toolCalls',
    '预算',
    '{"exceeded":["rounds","toolCalls"],"rounds":12,"toolCalls":30}',
  ]) {
    await expect(aiDetail).toContainText(text);
  }
}

test('审计日志：产出十动作与既有工作台二十三动作中文标签、tone 与键值明细', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  const search = encodeURIComponent(`${TITLE_PREFIX}审计-`);
  await gotoHash(page, `#/logs?tab=audit&auditQ=${search}`);
  await expect(page.getByTestId('page-logs')).toBeVisible({ timeout: 15_000 });
  const table = page.getByTestId('audit-logs-table');
  await expect(table).toBeVisible({ timeout: 15_000 });
  await assertAuditLabelsAndTones(table);
  await assertAuditDetails(page, table);
});

test('设置页：自动运行面板四段新文案与开关两态', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  const original = await readAutomationEnabled(api!);
  try {
    await gotoHash(page, '#/settings?section=ai-workbench&panel=automation');
    const panel = page.getByTestId('automation-panel');
    await expect(panel).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('automation-skeleton')).toHaveCount(0);
    await expect(page.getByTestId('automation-enabled')).toBeVisible();
    await expect(panel).toContainText(
      '触发器到点或事件发生时自动发起运行；报表按计划生成并投递，关联事件恢复后自动生成复盘草稿',
    );
    await expect(panel).toContainText(
      '1–200 的整数，默认 10；达到后当天不再触发并提醒一次。同一个数值也是单个产出每日生成次数的上限',
    );
    await expect(panel.getByRole('status')).toContainText(automationCopy(original));
    const switchEl = page.getByTestId('automation-enabled');
    await switchEl.click();
    await expect.poll(() => readAutomationEnabled(api!)).toBe(!original);
    await expect(panel.getByRole('status')).toContainText(automationCopy(!original));
    await switchEl.click();
    await expect.poll(() => readAutomationEnabled(api!)).toBe(original);
    await expect(panel.getByRole('status')).toContainText(automationCopy(original));
  } finally {
    if ((await readAutomationEnabled(api!)) !== original) {
      await writeAutomationEnabled(api!, original);
    }
  }
});

test('三档布局：390/900/1440 × 深浅无横向溢出与 390 命中区', async ({ page }) => {
  test.setTimeout(240_000);
  await loginApi(page.request);
  await installOutputRoutes(page);
  for (const [width, height] of [
    [1440, 900],
    [900, 900],
    [390, 844],
  ] as const) {
    await checkLayoutViewport(page, width, height);
  }
  await checkHitAreas390(page);
  await uninstallOutputRoutes(page);
});

test('列表响应字段白名单不含定义/正文/渠道名', async ({ page }) => {
  test.setTimeout(60_000);
  await loginApi(page.request);
  const response = await page.request.get('/api/v1/ai-workbench/outputs');
  expect(response.status()).toBe(200);
  const items = (await response.json()).data as Array<Record<string, unknown>>;
  expect(items.length).toBeGreaterThanOrEqual(3);
  const allowed = [
    'createdAt',
    'enabled',
    'id',
    'lastGeneratedAt',
    'schedule',
    'scheduleDescription',
    'title',
    'type',
    'updatedAt',
  ];
  for (const item of items) {
    expect(Object.keys(item).sort()).toEqual(allowed);
    expect(item).not.toHaveProperty('definition');
    expect(item).not.toHaveProperty('delivery');
    expect(item).not.toHaveProperty('content');
    expect(item).not.toHaveProperty('channelNames');
  }
});
