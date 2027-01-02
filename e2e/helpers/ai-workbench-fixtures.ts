import type { Page, Route } from '@playwright/test';

/*
 * AI 工作台产出受控响应夹具（Phase 3 批 3，02-ui §9.5 / R-29）：
 * - ui:check / axe / flows 三处共用；只输出符合契约的 JSON `{ data: ... }`；
 * - 外链 / 图片 URL 仅使用 RFC 2606 保留域 example.invalid，不含任何凭据；
 * - 路由拦截仅在测试进程内，不直写数据库、不新增种子端点。
 */

/** 固定时间戳（毫秒），避免相对时间断言漂移。 */
export const OUTPUT_FIXTURE_NOW = Date.UTC(2026, 11, 29, 12, 0, 0);
export const OUTPUT_FIXTURE_REPORT_GENERATED_AT = Date.UTC(2026, 11, 28, 9, 30, 0);
export const OUTPUT_FIXTURE_POSTMORTEM_GENERATED_AT = Date.UTC(2026, 11, 27, 16, 0, 0);
export const OUTPUT_FIXTURE_POSTMORTEM_UPDATED_AT = Date.UTC(2026, 11, 28, 4, 15, 0);
export const OUTPUT_FIXTURE_CREATED_AT = Date.UTC(2026, 11, 18, 14, 10, 0);

export interface OutputListItemFixture {
  id: number;
  title: string;
  type: 'widget' | 'report' | 'postmortem';
  schedule: string | null;
  enabled: boolean;
  lastGeneratedAt: number | null;
  createdAt: number;
  updatedAt: number;
  scheduleDescription: string | null;
}

export interface OutputDetailFixture extends OutputListItemFixture {
  definition: Record<string, unknown>;
  delivery: Record<string, unknown>;
  channelNames: string[];
  content: string | null;
  sourceEventLabel: string | null;
}

export interface OutputReadingsFixture {
  outputId: number;
  range: '1h' | '24h' | '7d' | '30d';
  granularityMs: number;
  generatedAt: number;
  windowStart: number;
  windowEnd: number;
  coverageStart: number;
  empty: boolean;
  coverageNote: string | null;
  metrics: Array<{
    key: string;
    points: Array<{ at: number; value: number | null }>;
    summary: { total: number; peak: number; trough: number } | null;
    missing: boolean;
  }>;
}

/** 一行超长文本（触发换行而非溢出；低于 4,000 字符预检阈值）。 */
const LONG_LINE = `超长行：${'甲乙丙丁戊己庚辛壬癸'.repeat(24)}`;

/** 报表 101 全文：标题 / 列表 / 表格 / 一行超长文本 + XSS / 伪协议 / 图片样本。 */
export const OUTPUT_REPORT_CONTENT = [
  '# 周度 AI 费用报告（第 52 周）',
  '',
  '## 摘要',
  '- 总请求数：1,234',
  '- AI 费用（估算）：12.34',
  '',
  '| 指标 | 数值 |',
  '| --- | --- |',
  '| 访问请求数 | 1,200 |',
  '| AI 费用（估算） | 12.34 |',
  '',
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(2)>',
  '[x](javascript:alert(3))',
  '![图](https://example.invalid/a.png)',
  '[ok](https://example.invalid/doc)',
  '',
  LONG_LINE,
].join('\n');

/** 复盘 102 正文（多段）。 */
export const OUTPUT_POSTMORTEM_MARKDOWN = [
  '# 12·21 网关故障复盘',
  '',
  '## 影响',
  '- 09:00 起 502 比例上升',
  '- 09:10 恢复',
  '',
  '## 根因',
  '上游连接池耗尽，重启后恢复。',
].join('\n');

/** 复盘 102 取证草稿。 */
export const OUTPUT_POSTMORTEM_DRAFT = [
  '## 取证时间线',
  '- 08:58 连接数异常升高',
  '- 09:02 网关 502 增多',
  '',
  '## 建议排查',
  '1. 复核连接池上限',
  '2. 增加告警阈值',
].join('\n');

/** 产出列表 fixture：1 条启用报表 + 1 条停用看板。 */
export const outputFixtureList: OutputListItemFixture[] = [
  {
    id: 101,
    title: '周度 AI 费用报告',
    type: 'report',
    schedule: '0 9 * * 1',
    enabled: true,
    lastGeneratedAt: OUTPUT_FIXTURE_REPORT_GENERATED_AT,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_REPORT_GENERATED_AT,
    scheduleDescription: '每周一 09:00',
  },
  {
    id: 103,
    title: '流量 Top 设备',
    type: 'widget',
    schedule: null,
    enabled: false,
    lastGeneratedAt: null,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_CREATED_AT,
    scheduleDescription: null,
  },
];

/** 报表详情 fixture（id=101）。 */
export const outputFixture101: OutputDetailFixture = {
  id: 101,
  title: '周度 AI 费用报告',
  type: 'report',
  schedule: '0 9 * * 1',
  enabled: true,
  lastGeneratedAt: OUTPUT_FIXTURE_REPORT_GENERATED_AT,
  createdAt: OUTPUT_FIXTURE_CREATED_AT,
  updatedAt: OUTPUT_FIXTURE_REPORT_GENERATED_AT,
  scheduleDescription: '每周一 09:00',
  definition: { reportKind: 'ai_cost', period: 'week' },
  delivery: { channelIds: [1], deepLink: true },
  channelNames: ['渠道甲'],
  content: OUTPUT_REPORT_CONTENT,
  sourceEventLabel: null,
};

/** 事故复盘详情 fixture（id=102）。 */
export const outputFixture102: OutputDetailFixture = {
  id: 102,
  title: '12·21 网关故障复盘',
  type: 'postmortem',
  schedule: null,
  enabled: true,
  lastGeneratedAt: OUTPUT_FIXTURE_POSTMORTEM_GENERATED_AT,
  createdAt: OUTPUT_FIXTURE_CREATED_AT,
  updatedAt: OUTPUT_FIXTURE_POSTMORTEM_UPDATED_AT,
  scheduleDescription: null,
  definition: { markdown: OUTPUT_POSTMORTEM_MARKDOWN, sourceEventId: 521 },
  delivery: { channelIds: [], deepLink: false },
  channelNames: [],
  content: OUTPUT_POSTMORTEM_DRAFT,
  sourceEventLabel: '关联事件存在',
};

/** 看板组件详情 fixture（id=103）。 */
export const outputFixture103: OutputDetailFixture = {
  id: 103,
  title: '流量 Top 设备',
  type: 'widget',
  schedule: null,
  enabled: true,
  lastGeneratedAt: null,
  createdAt: OUTPUT_FIXTURE_CREATED_AT,
  updatedAt: OUTPUT_FIXTURE_CREATED_AT,
  scheduleDescription: null,
  definition: {
    metrics: ['traffic.requests', 'traffic.bytes'],
    range: '7d',
    display: { chart: 'bar', unit: 'TB' },
  },
  delivery: { channelIds: [], deepLink: false },
  channelNames: [],
  content: null,
  sourceEventLabel: null,
};

const SEVEN_DAY_GRANULARITY_MS = 6 * 60 * 60 * 1000;
const SEVEN_DAY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function sevenDayPoints(): Array<{ at: number; value: number | null }> {
  const start = OUTPUT_FIXTURE_NOW - SEVEN_DAY_WINDOW_MS;
  const missingAt = new Set([3, 4, 17, 18]);
  const points: Array<{ at: number; value: number | null }> = [];
  for (let index = 0; index < 28; index += 1) {
    points.push({
      at: start + index * SEVEN_DAY_GRANULARITY_MS,
      value: missingAt.has(index) ? null : ((index % 5) + 1) * 100,
    });
  }
  return points;
}

function summaryOf(points: Array<{ at: number; value: number | null }>): {
  total: number;
  peak: number;
  trough: number;
} {
  const values = points
    .map((point) => point.value)
    .filter((value): value is number => typeof value === 'number');
  return {
    total: values.reduce((sum, value) => sum + value, 0),
    peak: Math.max(...values),
    trough: Math.min(...values),
  };
}

const REQUESTS_POINTS = sevenDayPoints();

/** 看板读数 fixture（103）：指标 A 含 null 断点、指标 B 整窗缺数据。 */
export const readingsFixture103: OutputReadingsFixture = {
  outputId: 103,
  range: '7d',
  granularityMs: SEVEN_DAY_GRANULARITY_MS,
  generatedAt: OUTPUT_FIXTURE_NOW,
  windowStart: OUTPUT_FIXTURE_NOW - SEVEN_DAY_WINDOW_MS,
  windowEnd: OUTPUT_FIXTURE_NOW,
  coverageStart: Date.UTC(2026, 11, 1, 0, 0, 0),
  empty: false,
  coverageNote: '数据仅覆盖 2026/12/01 00:00 至 2026/12/29 00:00',
  metrics: [
    {
      key: 'traffic.requests',
      points: REQUESTS_POINTS,
      summary: summaryOf(REQUESTS_POINTS),
      missing: true,
    },
    {
      key: 'traffic.bytes',
      points: [],
      summary: null,
      missing: true,
    },
  ],
};

/** 空白读数 fixture（用于看板空数据态）。 */
export const readingsFixtureEmpty = (outputId: number): OutputReadingsFixture => ({
  outputId,
  range: '24h',
  granularityMs: 60 * 60 * 1000,
  generatedAt: OUTPUT_FIXTURE_NOW,
  windowStart: OUTPUT_FIXTURE_NOW - 24 * 60 * 60 * 1000,
  windowEnd: OUTPUT_FIXTURE_NOW,
  coverageStart: Date.UTC(2026, 11, 1, 0, 0, 0),
  empty: true,
  coverageNote: '数据仅覆盖 2026/12/01 00:00 至 2026/12/29 00:00',
  metrics: [{ key: 'traffic.requests', points: [], summary: null, missing: true }],
});

/** 触发器列表 fixture（1 条启用定时触发器；U2 触发器详情 / 启停说明弹窗用）。 */
export const triggerFixtureList: Array<Record<string, unknown>> = [
  {
    id: 5,
    name: '示例触发器',
    type: 'cron',
    schedule: '0 9 * * 1',
    eventKey: null,
    enabled: true,
    agentName: '通用助手',
    lastFiredAt: null,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_CREATED_AT,
    scheduleDescription: '每周一 09:00',
    nextFireAt: null,
    presetKey: null,
  },
];

/** 运行视图 fixture（id=42，一条已完成触发器运行；U2 / axe 运行视图用）。 */
export const runFixture42: Record<string, unknown> = {
  id: 42,
  conversationId: null,
  source: 'trigger',
  triggerId: 5,
  triggerType: 'cron',
  delivery: { total: 1, failed: 0, skipped: 0 },
  agent: { id: null, name: '通用助手', reason: 'auto' },
  status: 'completed',
  statusLabel: '完成',
  title: '示例触发器',
  model: '示例模型',
  error: null,
  interrupted: false,
  summary: { conclusion: '上周流量平稳，没有异常。' },
  budgetUsage: null,
  usage: {
    model: '示例模型',
    inputTokens: 1200,
    outputTokens: 300,
    cost: 0.01,
    rounds: 2,
    toolCalls: 1,
  },
  eventCursor: 0,
  startedBy: 'system',
  startedAt: OUTPUT_FIXTURE_NOW - 120_000,
  finishedAt: OUTPUT_FIXTURE_NOW - 60_000,
  createdAt: OUTPUT_FIXTURE_NOW - 120_000,
  input: '',
  diagnosis: null,
};

/** 运行视图 fixture（id=900，一张待审批 update 提案，覆盖真实按钮矩阵）。 */
export const proposalFixture900: Record<string, unknown> = {
  id: 900,
  number: 'P-900',
  runId: 42,
  conversationId: null,
  toolName: 'update_trigger',
  kind: 'update',
  targetType: 'trigger',
  targetId: '5',
  title: '修改 触发器「示例触发器」',
  payload: { id: 5, body: { schedule: '0 8 * * 1' }, expectedRevision: 1 },
  diff: null,
  summary: '把触发时间改为每周一 08:00',
  origin: [{ tool: 'update_trigger', seq: 1, objectTypes: ['trigger'] }],
  risk: 'write',
  elevated: true,
  status: 'awaiting_approval',
  statusLabel: '待审批',
  proposalRevision: 1,
  failureKind: null,
  retryable: false,
  attempts: 0,
  requiresConfirm: true,
  snapshotReserved: false,
  snapshotSize: null,
  snapshotTakenAt: null,
  decidedBy: null,
  decidedAt: null,
  executedAt: null,
  execResult: null,
  createdBy: 'system',
  createdAt: OUTPUT_FIXTURE_NOW - 60_000,
  updatedAt: OUTPUT_FIXTURE_NOW - 60_000,
};

/** 回滚提案 diff 夹具（02-ui §4.6 形状；12 行差异 + 7 个引用方，供 ui:check 分批按钮可见）。 */
function rollbackResourceDiffFixture(): Record<string, unknown> {
  const lines = Array.from({ length: 12 }, (_, index) => ({
    type: index % 2 === 0 ? 'del' : 'add',
    text: index === 0 ? 'DOMAIN,••••,PROXY' : `规则行 ${index + 1}（••••）`,
    sensitive: index === 0,
  }));
  const impactAggregates = [
    { id: 12, name: '家庭规则', kind: 'rules', hidden: false, note: '' },
    { id: 15, name: '主订阅', kind: 'profile', hidden: false, note: '' },
    { id: 18, name: '书源包', kind: 'book_source', hidden: true, note: '引用全部书源' },
    { id: 21, name: '电视源', kind: 'tvbox', hidden: false, note: '' },
    { id: 24, name: '文件包', kind: 'file', hidden: false, note: '' },
    { id: 27, name: '模型映射', kind: 'ai', hidden: false, note: '' },
    { id: 30, name: '兜底聚合', kind: 'rules', hidden: false, note: '' },
  ];
  return {
    rollback: {
      objectType: 'resource',
      objectKind: 'rules',
      fromVersionNo: 4,
      toVersionNo: 2,
      targetSavedAt: OUTPUT_FIXTURE_NOW - 3_600_000,
      currentRecorded: true,
    },
    counts: {
      added: 5,
      removed: 7,
      changedFields: 2,
      fromBytes: 4096,
      toBytes: 1229,
      truncated: false,
      redacted: true,
    },
    lines,
    fields: [
      { field: 'behavior', label: '行为', fromBytes: 12, toBytes: 12 },
      { field: 'format', label: '格式', fromBytes: 40, toBytes: 36 },
    ],
    impactCounts: {
      aggregates: 7,
      publicLinks: 2,
      hiddenLinks: 1,
      cacheEntries: 5,
      boundTokens: 1,
      aiMappings: 0,
      subscriptions: 0,
      truncated: false,
    },
    impactAggregates,
    notes: ['MCP 服务器与 MCP 聚合不引用该对象'],
  };
}

function rollbackAggregateDiffFixture(): Record<string, unknown> {
  return {
    rollback: {
      objectType: 'aggregate',
      objectKind: 'profile',
      fromVersionNo: 3,
      toVersionNo: 1,
      targetSavedAt: OUTPUT_FIXTURE_NOW - 7_200_000,
      currentRecorded: true,
    },
    counts: {
      added: 0,
      removed: 0,
      changedFields: 2,
      fromBytes: 4096,
      toBytes: 2048,
      truncated: false,
      redacted: true,
    },
    lines: [],
    fields: [
      { field: 'subscriptions', label: '订阅成员', fromBytes: 2048, toBytes: 1024 },
      { field: 'rules', label: '规则引用', fromBytes: 512, toBytes: 256 },
    ],
    impactCounts: {
      aggregates: 1,
      publicLinks: 1,
      hiddenLinks: 0,
      cacheEntries: 2,
      boundTokens: 0,
      aiMappings: 0,
      subscriptions: 4,
      truncated: false,
    },
    impactAggregates: [{ id: 15, name: '主订阅', kind: 'profile', hidden: false, note: '' }],
    notes: [],
  };
}

/** 回滚提案：资源（待审批，运行视图 / ui:check / axe 用）。 */
export const rollbackResourceFixture901: Record<string, unknown> = {
  ...proposalFixture900,
  id: 901,
  number: 'PB-000901',
  runId: 43,
  toolName: 'restore_resource_version',
  kind: 'config',
  targetType: 'resource',
  targetId: '7',
  title: '提案 PB-000901 · 回滚 资源「示例规则」',
  payload: { resourceId: 7, versionNo: 2, expectedRevision: 4 },
  diff: rollbackResourceDiffFixture(),
  summary: '回滚到版本 2 · 影响 7 个聚合 · 公开链接 2 条 · 缓存 5 条 · 绑定 Token 1 个',
  origin: [{ tool: 'restore_resource_version', seq: 1, objectTypes: ['resource'] }],
  elevated: true,
  status: 'awaiting_approval',
  statusLabel: '待审批',
  requiresConfirm: true,
};

/** 回滚提案：聚合（待审批，运行视图 / ui:check / axe 用）。 */
export const rollbackAggregateFixture902: Record<string, unknown> = {
  ...rollbackResourceFixture901,
  id: 902,
  number: 'PB-000902',
  toolName: 'restore_aggregate_version',
  targetType: 'aggregate',
  targetId: '3',
  title: '提案 PB-000902 · 回滚 聚合「示例聚合」',
  payload: { aggregateId: 3, versionNo: 1, expectedRevision: 2 },
  diff: rollbackAggregateDiffFixture(),
  summary: '回滚到版本 1 · 影响 1 个聚合 · 公开链接 1 条 · 缓存 2 条 · 绑定 Token 0 个',
  origin: [{ tool: 'restore_aggregate_version', seq: 1, objectTypes: ['aggregate'] }],
};

/** 回滚提案：完成（时间线用；execResult 带要点与两条警告）。 */
export const rollbackCompletedFixture903: Record<string, unknown> = {
  ...rollbackResourceFixture901,
  id: 903,
  number: 'PB-000903',
  runId: 7,
  conversationId: 1,
  status: 'completed',
  statusLabel: '执行完成',
  proposalRevision: 2,
  executedAt: OUTPUT_FIXTURE_NOW - 30_000,
  execResult: {
    ok: true,
    message: '回滚到版本 2，生成新版本 5；清理订阅缓存 2 条，涉及引用聚合 1 个',
    warnings: ['引用方缓存清理失败', '订阅对账失败'],
  },
};

/** 回滚提案：冲突失败（时间线用；target_changed → 重新生成，无主按钮）。 */
export const rollbackConflictFixture904: Record<string, unknown> = {
  ...rollbackResourceFixture901,
  id: 904,
  number: 'PB-000904',
  runId: 7,
  conversationId: 1,
  status: 'failed',
  statusLabel: '执行失败',
  proposalRevision: 2,
  failureKind: 'target_changed',
  retryable: false,
  executedAt: OUTPUT_FIXTURE_NOW - 20_000,
  execResult: { ok: false, failureKind: 'target_changed' },
};

/** 回滚提案：执行超时失败（exec_timeout → 结果未确认、重新生成、禁用重试与主按钮）。 */
export const rollbackTimeoutFixture905: Record<string, unknown> = {
  ...rollbackResourceFixture901,
  id: 905,
  number: 'PB-000905',
  runId: 7,
  conversationId: 1,
  status: 'failed',
  statusLabel: '执行失败',
  proposalRevision: 2,
  failureKind: 'exec_timeout',
  retryable: false,
  executedAt: OUTPUT_FIXTURE_NOW - 10_000,
  execResult: { ok: false, failureKind: 'exec_timeout', message: '执行超时，结果未确认' },
};

/** 运行视图回滚夹具运行（id=43；独立于 42 避免 15s 查询缓存复用旧提案）。 */
export const rollbackRunFixture43: Record<string, unknown> = {
  ...runFixture42,
  id: 43,
};

/** 时间线回滚夹具运行（id=7，已完成，归属 conversation 1）。 */
export const rollbackRunFixture7: Record<string, unknown> = {
  ...runFixture42,
  id: 7,
  conversationId: 1,
  source: 'chat',
  triggerId: null,
  triggerType: null,
  delivery: null,
  title: '',
  startedBy: 'admin',
};

/** 触发器详情最小 fixture（id 可覆盖，默认 5）。 */
export function triggerFixtureDetail(id = 5): Record<string, unknown> {
  return {
    id,
    name: '示例触发器',
    type: 'cron',
    schedule: '0 9 * * 1',
    eventKey: null,
    enabled: true,
    agentName: '通用助手',
    lastFiredAt: null,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_CREATED_AT,
    scheduleDescription: '每周一 09:00',
    nextFireAt: null,
    presetKey: null,
    promptTemplate: '汇总上周流量',
    filter: {},
    delivery: { channelIds: [], deepLink: false },
    dedupe: { cooldownSeconds: 0, suppressDuplicate: false },
    channelNames: [],
  };
}

/** 404 错误体（与后端错误信封同口径，不含内部路径）。 */
export const OUTPUT_NOT_FOUND_BODY = {
  error: { code: 'not_found', message: '产出不存在' },
};

export interface StubResponse {
  status?: number;
  json?: unknown;
  delayMs?: number;
  abort?: boolean;
  headers?: Record<string, string>;
}

export type FixtureSource<T> = T | StubResponse | (() => T | StubResponse);

export interface OutputRouteOptions {
  list?: FixtureSource<OutputListItemFixture[]>;
  details?: Record<number, FixtureSource<OutputDetailFixture>>;
  readings?: Record<number, FixtureSource<OutputReadingsFixture>>;
  /** 未登记的详情 / 读数请求是否放行到真实后端（默认 false：返回 404）。 */
  passThroughUnknown?: boolean;
}

export interface TriggerRouteOptions {
  list?: FixtureSource<Array<Record<string, unknown>>>;
  details?: Record<number, FixtureSource<Record<string, unknown>>>;
  /** 运行列表受控（GET /api/v1/ai-workbench/runs?…）；提供时返回 { data, nextCursor: null }。 */
  runs?: FixtureSource<Array<Record<string, unknown>>>;
  passThroughUnknown?: boolean;
}

export interface RunViewRouteOptions {
  run: Record<string, unknown>;
  proposals: Array<Record<string, unknown>>;
}

interface InstalledRoute {
  matcher: RegExp;
  handler: (route: Route) => Promise<void>;
}

const installedOutputRoutes = new WeakMap<Page, InstalledRoute[]>();
const installedTriggerRoutes = new WeakMap<Page, InstalledRoute[]>();
const installedRunViewRoutes = new WeakMap<Page, InstalledRoute[]>();
const installedConversationRoutes = new WeakMap<Page, InstalledRoute[]>();

function isStubResponse(value: unknown): value is StubResponse {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.status === 'number' ||
    'json' in record ||
    typeof record.delayMs === 'number' ||
    record.abort === true
  );
}

function resolveFixtureSource<T>(
  source: FixtureSource<T>,
  wrap: (value: T) => unknown,
): StubResponse {
  const resolved = typeof source === 'function' ? source() : source;
  if (isStubResponse(resolved)) return resolved;
  return { status: 200, json: { data: wrap(resolved) } };
}

async function fulfillStub(route: Route, response: StubResponse): Promise<void> {
  if (response.abort === true) {
    await route.abort();
    return;
  }
  if (response.delayMs !== undefined && response.delayMs > 0) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, response.delayMs);
    });
  }
  const status = response.status ?? 200;
  const body = response.json === undefined ? '' : JSON.stringify(response.json);
  await route.fulfill({
    status,
    contentType: 'application/json',
    body,
    ...(response.headers ? { headers: response.headers } : {}),
  });
}

function sourceOrDefault<T>(source: FixtureSource<T> | undefined, fallback: T): FixtureSource<T> {
  return source === undefined ? fallback : source;
}

async function handleDetailRoute(
  route: Route,
  id: number,
  options: OutputRouteOptions,
): Promise<void> {
  const merge = {
    ...{
      101: outputFixture101,
      102: outputFixture102,
      103: outputFixture103,
      104: outputFixture104,
      105: outputFixture105,
    },
    ...(options.details ?? {}),
  };
  const source = merge[id];
  if (source === undefined) {
    if (options.passThroughUnknown === true) {
      await route.continue();
      return;
    }
    await fulfillStub(route, { status: 404, json: OUTPUT_NOT_FOUND_BODY });
    return;
  }
  await fulfillStub(
    route,
    resolveFixtureSource(source, (value) => value),
  );
}

async function handleReadingsRoute(
  route: Route,
  id: number,
  options: OutputRouteOptions,
): Promise<void> {
  const merge = { ...{ 103: readingsFixture103 }, ...(options.readings ?? {}) };
  const source = merge[id];
  if (source === undefined) {
    if (options.passThroughUnknown === true) {
      await route.continue();
      return;
    }
    await fulfillStub(route, { status: 404, json: OUTPUT_NOT_FOUND_BODY });
    return;
  }
  await fulfillStub(
    route,
    resolveFixtureSource(source, (value) => value),
  );
}

/**
 * 注册产出列表 / 详情 / 读数三条 GET 的受控响应（route 必须在首次请求前注册）。
 * 列表只匹配无尾路径；详情与读数按数字编号精确匹配，默认未登记编号 404。
 */
export async function installOutputRoutes(
  page: Page,
  options: OutputRouteOptions = {},
): Promise<void> {
  await uninstallOutputRoutes(page);
  const listMatcher = /\/api\/v1\/ai-workbench\/outputs(?:\?.*)?$/;
  const detailMatcher = /\/api\/v1\/ai-workbench\/outputs\/(\d+)(?:\?.*)?$/;
  const readingsMatcher = /\/api\/v1\/ai-workbench\/outputs\/(\d+)\/readings(?:\?.*)?$/;
  const listSource = sourceOrDefault(options.list, outputFixtureList);
  const entries: InstalledRoute[] = [];
  const listHandler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await fulfillStub(
      route,
      resolveFixtureSource(listSource, (value) => value),
    );
  };
  const detailHandler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const match = detailMatcher.exec(route.request().url());
    await handleDetailRoute(route, Number(match?.[1] ?? '0'), options);
  };
  const readingsHandler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const match = readingsMatcher.exec(route.request().url());
    await handleReadingsRoute(route, Number(match?.[1] ?? '0'), options);
  };
  entries.push({ matcher: readingsMatcher, handler: readingsHandler });
  entries.push({ matcher: detailMatcher, handler: detailHandler });
  entries.push({ matcher: listMatcher, handler: listHandler });
  for (const entry of entries) await page.route(entry.matcher, entry.handler);
  installedOutputRoutes.set(page, entries);
}

/** 撤销本 helper 注册的产出路由（逐个 unroute；不使用通配清理）。 */
export async function uninstallOutputRoutes(page: Page): Promise<void> {
  const entries = installedOutputRoutes.get(page) ?? [];
  installedOutputRoutes.delete(page);
  for (const entry of entries) {
    if (typeof page.unroute === 'function') await page.unroute(entry.matcher, entry.handler);
  }
}

/** 运行列表受控响应（GET /api/v1/ai-workbench/runs?… → { data, nextCursor: null }）。 */
function runsRouteHandler(
  source: FixtureSource<Array<Record<string, unknown>>>,
): (route: Route) => Promise<void> {
  return async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const resolved = typeof source === 'function' ? source() : source;
    if (isStubResponse(resolved)) {
      await fulfillStub(route, resolved);
      return;
    }
    await fulfillStub(route, { status: 200, json: { data: resolved, nextCursor: null } });
  };
}

/** 注册触发器列表 / 详情最小受控响应（失败态隔离与深链组合用例使用）。 */
export async function installTriggerRoutes(
  page: Page,
  options: TriggerRouteOptions = {},
): Promise<void> {
  await uninstallTriggerRoutes(page);
  const listMatcher = /\/api\/v1\/ai-workbench\/triggers(?:\?.*)?$/;
  const detailMatcher = /\/api\/v1\/ai-workbench\/triggers\/(\d+)(?:\?.*)?$/;
  const listSource = sourceOrDefault(options.list, []);
  const entries: InstalledRoute[] = [];
  if (options.runs !== undefined) {
    const runsMatcher = /\/api\/v1\/ai-workbench\/runs(?:\?.*)?$/;
    entries.push({ matcher: runsMatcher, handler: runsRouteHandler(options.runs) });
  }
  const listHandler = async (route: Route): Promise<void> => {
    const url = route.request().url();
    if (route.request().method() !== 'GET' || /\/triggers\/\d+/.test(url)) {
      await route.continue();
      return;
    }
    await fulfillStub(
      route,
      resolveFixtureSource(listSource, (value) => value),
    );
  };
  const detailHandler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const match = detailMatcher.exec(route.request().url());
    const id = Number(match?.[1] ?? '0');
    const source = options.details?.[id];
    if (source === undefined) {
      if (options.passThroughUnknown === true) {
        await route.continue();
        return;
      }
      await fulfillStub(route, {
        status: 404,
        json: { error: { code: 'not_found', message: '触发器不存在' } },
      });
      return;
    }
    await fulfillStub(
      route,
      resolveFixtureSource(source, (value) => value),
    );
  };
  entries.push({ matcher: detailMatcher, handler: detailHandler });
  entries.push({ matcher: listMatcher, handler: listHandler });
  for (const entry of entries) await page.route(entry.matcher, entry.handler);
  installedTriggerRoutes.set(page, entries);
}

/** 撤销触发器路由。 */
export async function uninstallTriggerRoutes(page: Page): Promise<void> {
  const entries = installedTriggerRoutes.get(page) ?? [];
  installedTriggerRoutes.delete(page);
  for (const entry of entries) {
    if (typeof page.unroute === 'function') await page.unroute(entry.matcher, entry.handler);
  }
}

/**
 * 注册运行视图受控响应（U2 / axe）：
 * - GET /runs/<id> 精确匹配运行详情（未登记编号 404；不匹配 /runs?query）；
 * - GET /proposals 只拦截 runId=<run.id> 的查询，其余列表查询放行。
 * route 必须在首次请求前注册；uninstall 逐条 unroute。
 */
export async function installRunViewRoutes(
  page: Page,
  options: RunViewRouteOptions,
): Promise<void> {
  await uninstallRunViewRoutes(page);
  const runDetailMatcher = /\/api\/v1\/ai-workbench\/runs\/(\d+)(?:\?.*)?$/;
  const proposalsMatcher = /\/api\/v1\/ai-workbench\/proposals(?:\?.*)?$/;
  const entries: InstalledRoute[] = [];
  const runDetailHandler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const match = runDetailMatcher.exec(route.request().url());
    const id = Number(match?.[1] ?? '0');
    if (id === Number(options.run.id)) {
      await fulfillStub(route, { status: 200, json: { data: options.run } });
      return;
    }
    await fulfillStub(route, {
      status: 404,
      json: { error: { code: 'not_found', message: '运行不存在' } },
    });
  };
  const proposalsHandler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const url = new URL(route.request().url());
    if (url.searchParams.get('runId') !== String(options.run.id)) {
      await route.continue();
      return;
    }
    await fulfillStub(route, {
      status: 200,
      json: { data: options.proposals, nextCursor: null },
    });
  };
  entries.push({ matcher: proposalsMatcher, handler: proposalsHandler });
  entries.push({ matcher: runDetailMatcher, handler: runDetailHandler });
  for (const entry of entries) await page.route(entry.matcher, entry.handler);
  installedRunViewRoutes.set(page, entries);
}

/** 撤销运行视图受控路由（逐条 unroute）。 */
export async function uninstallRunViewRoutes(page: Page): Promise<void> {
  const entries = installedRunViewRoutes.get(page) ?? [];
  installedRunViewRoutes.delete(page);
  for (const entry of entries) {
    if (typeof page.unroute === 'function') await page.unroute(entry.matcher, entry.handler);
  }
}

export interface ConversationRouteOptions {
  conversation: Record<string, unknown>;
  messages: Array<Record<string, unknown>>;
  runs?: Array<Record<string, unknown>>;
  proposals?: Array<Record<string, unknown>>;
  proposalDetails?: Record<number, FixtureSource<Record<string, unknown>>>;
}

/**
 * 会话时间线受控响应（02-ui §9.1 / ace 时间线回滚态）：
 * - GET /conversations/:id → { data: { conversation, messages } }
 * - GET /runs?conversationId=… → { data: runs, nextCursor: null }
 * - GET /proposals?conversationId=… → { data: proposals, nextCursor: null }
 * - GET /proposals/:id → 登记了 proposalDetails 的编号返回详情，未登记放行；
 *   其余列表/写请求放行；uninstall 逐条 unroute。
 */
function conversationDetailHandler(
  expectedId: number,
  options: ConversationRouteOptions,
): (route: Route) => Promise<void> {
  const matcher = /\/api\/v1\/ai-workbench\/conversations\/(\d+)(?:\?.*)?$/;
  return async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const match = matcher.exec(route.request().url());
    if (Number(match?.[1] ?? '0') !== expectedId) {
      await route.continue();
      return;
    }
    await fulfillStub(route, {
      status: 200,
      json: { data: { conversation: options.conversation, messages: options.messages } },
    });
  };
}

function conversationListHandler(
  expectedId: number,
  list: Array<Record<string, unknown>>,
): (route: Route) => Promise<void> {
  return async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const url = new URL(route.request().url());
    if (url.searchParams.get('conversationId') !== String(expectedId)) {
      await route.continue();
      return;
    }
    await fulfillStub(route, { status: 200, json: { data: list, nextCursor: null } });
  };
}

function conversationProposalDetailHandler(
  options: ConversationRouteOptions,
): (route: Route) => Promise<void> {
  const matcher = /\/api\/v1\/ai-workbench\/proposals\/(\d+)(?:\?.*)?$/;
  return async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const match = matcher.exec(route.request().url());
    const id = Number(match?.[1] ?? '0');
    const source = options.proposalDetails?.[id];
    if (source === undefined) {
      await route.continue();
      return;
    }
    await fulfillStub(
      route,
      resolveFixtureSource(source, (value) => value),
    );
  };
}

export async function installConversationRoutes(
  page: Page,
  options: ConversationRouteOptions,
): Promise<void> {
  await uninstallConversationRoutes(page);
  const conversationId = Number(options.conversation.id);
  const entries: InstalledRoute[] = [
    {
      matcher: /\/api\/v1\/ai-workbench\/proposals\/(\d+)(?:\?.*)?$/,
      handler: conversationProposalDetailHandler(options),
    },
    {
      matcher: /\/api\/v1\/ai-workbench\/proposals(?:\?.*)?$/,
      handler: conversationListHandler(conversationId, options.proposals ?? []),
    },
    {
      matcher: /\/api\/v1\/ai-workbench\/runs(?:\?.*)?$/,
      handler: conversationListHandler(conversationId, options.runs ?? []),
    },
    {
      matcher: /\/api\/v1\/ai-workbench\/conversations\/(\d+)(?:\?.*)?$/,
      handler: conversationDetailHandler(conversationId, options),
    },
  ];
  for (const entry of entries) await page.route(entry.matcher, entry.handler);
  installedConversationRoutes.set(page, entries);
}

/** 撤销会话时间线受控路由。 */
export async function uninstallConversationRoutes(page: Page): Promise<void> {
  const entries = installedConversationRoutes.get(page) ?? [];
  installedConversationRoutes.delete(page);
  for (const entry of entries) {
    if (typeof page.unroute === 'function') await page.unroute(entry.matcher, entry.handler);
  }
}

/* ------------------- Phase 4 批 5：历史搜索 / 回答反馈受控夹具 ------------------- */

const installedHistoryRoutes = new WeakMap<Page, InstalledRoute[]>();
const installedFeedbackRoutes = new WeakMap<Page, InstalledRoute[]>();

export interface HistoryRouteOptions {
  rows?: Array<Record<string, unknown>>;
  nextCursor?: number | null;
}

/** 历史搜索 fixture：q=403 返回 3 行 + nextCursor；其余查询返回空列表。 */
export function historyFixtureRows(): Array<Record<string, unknown>> {
  const now = Date.now();
  return [
    {
      id: 303,
      title: '订阅 403 排查',
      status: 'active',
      createdAt: now - 3000,
      updatedAt: now - 1000,
      lastMessageAt: now - 1000,
    },
    {
      id: 302,
      title: '403 错误汇总',
      status: 'active',
      createdAt: now - 4000,
      updatedAt: now - 2000,
      lastMessageAt: now - 2000,
    },
    {
      id: 301,
      title: '助手命中 403',
      status: 'active',
      createdAt: now - 5000,
      updatedAt: now - 3000,
      lastMessageAt: now - 3000,
    },
  ];
}

export async function installHistoryRoutes(
  page: Page,
  options: HistoryRouteOptions = {},
): Promise<void> {
  await uninstallHistoryRoutes(page);
  const handler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const url = new URL(route.request().url());
    if (url.pathname !== '/api/v1/ai-workbench/conversations') {
      await route.continue();
      return;
    }
    const q = url.searchParams.get('q') ?? '';
    if (q === '403') {
      await fulfillStub(route, {
        status: 200,
        json: {
          data: options.rows ?? historyFixtureRows(),
          nextCursor: options.nextCursor === undefined ? 90 : options.nextCursor,
        },
      });
      return;
    }
    await fulfillStub(route, { status: 200, json: { data: [], nextCursor: null } });
  };
  await page.route(/\/api\/v1\/ai-workbench\/conversations(?:\?.*)?$/, handler);
  installedHistoryRoutes.set(page, [
    { matcher: /\/api\/v1\/ai-workbench\/conversations(?:\?.*)?$/, handler },
  ]);
}

export async function uninstallHistoryRoutes(page: Page): Promise<void> {
  const entries = installedHistoryRoutes.get(page) ?? [];
  installedHistoryRoutes.delete(page);
  for (const entry of entries) {
    if (typeof page.unroute === 'function') await page.unroute(entry.matcher, entry.handler);
  }
}

export const FEEDBACK_CONVERSATION_ID = 77;
export const FEEDBACK_RUN_ID = 501;

/** 回答反馈态的时间线夹具（1 用户 + 1 助手消息，运行 completed，无提案）。 */
function feedbackRunFixture(): Record<string, unknown> {
  return {
    id: FEEDBACK_RUN_ID,
    conversationId: FEEDBACK_CONVERSATION_ID,
    source: 'conversation',
    triggerId: null,
    triggerType: null,
    delivery: null,
    agent: { id: null, name: '通用助手', reason: 'auto' },
    status: 'completed',
    statusLabel: '完成',
    title: '',
    model: 'stub-model',
    error: null,
    interrupted: false,
    summary: null,
    budgetUsage: null,
    usage: {
      model: 'stub-model',
      inputTokens: 0,
      outputTokens: 0,
      cost: 0,
      rounds: 1,
      toolCalls: 0,
    },
    eventCursor: 0,
    startedBy: 'admin',
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_060_000,
    createdAt: 1_700_000_000_000,
  };
}

export function feedbackConversationOptions(): ConversationRouteOptions {
  return {
    conversation: {
      id: FEEDBACK_CONVERSATION_ID,
      title: '回答反馈示例',
      status: 'active',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_060_000,
      lastMessageAt: 1_700_000_060_000,
    },
    messages: [
      {
        id: 1,
        runId: FEEDBACK_RUN_ID,
        role: 'user',
        content: '订阅返回 403，帮我查原因',
        meta: null,
        interrupted: false,
        createdAt: 1_700_000_000_000,
      },
      {
        id: 2,
        runId: FEEDBACK_RUN_ID,
        role: 'assistant',
        content: '结论：来源返回 403，请检查订阅地址。',
        meta: null,
        interrupted: false,
        createdAt: 1_700_000_060_000,
      },
    ],
    runs: [feedbackRunFixture()],
    proposals: [],
  };
}

export interface FeedbackRouteOptions {
  conversationId?: number;
  messageId?: number;
  failStatus?: number;
}

function feedbackErrorMessage(status: number): string {
  if (status === 404) return '消息不存在';
  return '备注包含不支持的字符';
}

function feedbackErrorPayload(status: number) {
  return {
    status,
    json: {
      error: {
        code: status === 404 ? 'not_found' : 'validation_failed',
        message: feedbackErrorMessage(status),
        fieldErrors: [],
        requestId: 'req-fixture',
      },
    },
  };
}

function feedbackResponseBody(
  messageId: number,
  options: FeedbackRouteOptions,
  body: Record<string, unknown>,
) {
  return {
    data: {
      messageId,
      conversationId: options.conversationId ?? FEEDBACK_CONVERSATION_ID,
      conversationTitle: '回答反馈示例',
      runId: FEEDBACK_RUN_ID,
      rating: body.rating === 'up' ? 'up' : 'down',
      reasons: Array.isArray(body.reasons) ? body.reasons : [],
      note: typeof body.note === 'string' ? body.note : '',
      createdAt: Date.now(),
      questionExcerpt: '订阅返回 403，帮我查原因',
      answerExcerpt: '结论：来源返回 403，请检查订阅地址。',
      agent: { id: null, name: '通用助手' },
      model: 'stub-model',
    },
  };
}

function parseFeedbackBody(text: string | null): Record<string, unknown> {
  try {
    return JSON.parse(text || '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
}

function feedbackMessageHandler(options: FeedbackRouteOptions) {
  const messageMatcher = /\/api\/v1\/ai-workbench\/messages\/(\d+)\/feedback(?:\?.*)?$/;
  return async (route: Route): Promise<void> => {
    const method = route.request().method();
    const match = messageMatcher.exec(route.request().url());
    const messageId = Number(match?.[1] ?? options.messageId ?? 2);
    if (options.failStatus !== undefined) {
      await fulfillStub(route, feedbackErrorPayload(options.failStatus));
      return;
    }
    if (method === 'DELETE') {
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    const body = parseFeedbackBody(route.request().postData());
    await fulfillStub(route, { status: 200, json: feedbackResponseBody(messageId, options, body) });
  };
}

/** 反馈写 / 读受控响应：PUT → 200 FeedbackItem；DELETE → 204；GET /feedback → 空列表与零汇总。 */
export async function installFeedbackRoutes(
  page: Page,
  options: FeedbackRouteOptions = {},
): Promise<void> {
  await uninstallFeedbackRoutes(page);
  const messageMatcher = /\/api\/v1\/ai-workbench\/messages\/(\d+)\/feedback(?:\?.*)?$/;
  const listMatcher = /\/api\/v1\/ai-workbench\/feedback(?:\?.*)?$/;
  const listHandler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await fulfillStub(route, {
      status: 200,
      json: {
        data: [],
        nextCursor: null,
        summary: { totals: { up: 0, down: 0 }, byRole: [], byModel: [] },
      },
    });
  };
  const entries: InstalledRoute[] = [
    { matcher: messageMatcher, handler: feedbackMessageHandler(options) },
    { matcher: listMatcher, handler: listHandler },
  ];
  for (const entry of entries) await page.route(entry.matcher, entry.handler);
  installedFeedbackRoutes.set(page, entries);
}

export async function uninstallFeedbackRoutes(page: Page): Promise<void> {
  const entries = installedFeedbackRoutes.get(page) ?? [];
  installedFeedbackRoutes.delete(page);
  for (const entry of entries) {
    if (typeof page.unroute === 'function') await page.unroute(entry.matcher, entry.handler);
  }
}

/* ------------------- Phase 4 批 6：采用草稿 / 看板 / 计划夹具 ------------------- */

/** 复盘 104：草稿 > 20000 码点（程序生成，避免巨量字面量），用于超限禁用态。 */
export const OUTPUT_POSTMORTEM_OVERLONG_DRAFT = '取证草稿'.repeat(5001);
export const outputFixture104: OutputDetailFixture = {
  id: 104,
  title: '超长草稿复盘',
  type: 'postmortem',
  schedule: null,
  enabled: true,
  lastGeneratedAt: OUTPUT_FIXTURE_POSTMORTEM_GENERATED_AT,
  createdAt: OUTPUT_FIXTURE_CREATED_AT,
  updatedAt: OUTPUT_FIXTURE_POSTMORTEM_UPDATED_AT,
  scheduleDescription: null,
  definition: { markdown: OUTPUT_POSTMORTEM_MARKDOWN, sourceEventId: 521 },
  delivery: { channelIds: [], deepLink: false },
  channelNames: [],
  content: OUTPUT_POSTMORTEM_OVERLONG_DRAFT,
  sourceEventLabel: '关联事件存在',
};

/** 看板组件详情 fixture（id=105，单值 stat / 24h）。 */
export const outputFixture105: OutputDetailFixture = {
  id: 105,
  title: '访问请求单值',
  type: 'widget',
  schedule: null,
  enabled: true,
  lastGeneratedAt: null,
  createdAt: OUTPUT_FIXTURE_CREATED_AT,
  updatedAt: OUTPUT_FIXTURE_CREATED_AT,
  scheduleDescription: null,
  definition: {
    metrics: ['traffic.requests'],
    range: '24h',
    display: { chart: 'stat', unit: '' },
  },
  delivery: { channelIds: [], deepLink: false },
  channelNames: [],
  content: null,
  sourceEventLabel: null,
};

/** 看板 105 读数：单指标 2 点，非空。 */
export const readingsFixture105: OutputReadingsFixture = {
  outputId: 105,
  range: '24h',
  granularityMs: 24 * 60 * 60 * 1000,
  generatedAt: OUTPUT_FIXTURE_NOW,
  windowStart: OUTPUT_FIXTURE_NOW - 24 * 60 * 60 * 1000,
  windowEnd: OUTPUT_FIXTURE_NOW,
  coverageStart: OUTPUT_FIXTURE_NOW - 24 * 60 * 60 * 1000,
  coverageNote: null,
  empty: false,
  metrics: [
    {
      key: 'traffic.requests',
      points: [
        { at: OUTPUT_FIXTURE_NOW - 12 * 60 * 60 * 1000, value: 12 },
        { at: OUTPUT_FIXTURE_NOW, value: 18 },
      ],
      summary: { total: 30, peak: 18, trough: 12 },
      missing: false,
    },
  ],
};

/** 监控看板列表夹具：2 启用 widget（103 折线柱状 / 105 单值）+ 1 停用 widget + 1 report，乱序验证排序。 */
export const monitorWidgetListFixture: OutputListItemFixture[] = [
  {
    id: 105,
    title: '访问请求单值',
    type: 'widget',
    schedule: null,
    enabled: true,
    lastGeneratedAt: null,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_CREATED_AT,
    scheduleDescription: null,
  },
  {
    id: 106,
    title: '停用看板',
    type: 'widget',
    schedule: null,
    enabled: false,
    lastGeneratedAt: null,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_CREATED_AT,
    scheduleDescription: null,
  },
  {
    id: 103,
    title: '流量 Top 设备',
    type: 'widget',
    schedule: null,
    enabled: true,
    lastGeneratedAt: null,
    createdAt: OUTPUT_FIXTURE_CREATED_AT,
    updatedAt: OUTPUT_FIXTURE_CREATED_AT,
    scheduleDescription: null,
  },
  outputFixtureList[0],
];

export const PLAN_CONVERSATION_ID = 8;
export const PLAN_RUN_ID = 8;
const PLAN_PROPOSAL_IDS = [301, 302, 303] as const;

function planProposal(index: number, overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    ...proposalFixture900,
    id: PLAN_PROPOSAL_IDS[index],
    number: `PB-00030${index + 1}`,
    runId: PLAN_RUN_ID,
    conversationId: PLAN_CONVERSATION_ID,
    origin: [{ tool: 'propose_plan', seq: 1, objectTypes: [] }],
    targetType: 'trigger',
    targetId: String(20 + index),
    ...overrides,
  };
}

/** 计划卡（停于第 2 步，可重试）+ 步骤提案夹具。 */
export const planStoppedView: Record<string, unknown> = {
  runId: PLAN_RUN_ID,
  seq: 1,
  status: 'stopped',
  statusLabel: '停于第 2 步',
  stepCount: 3,
  executedCount: 1,
  canApproveAll: false,
  blockedReason: 'stopped_at_step',
  retryableStep: 2,
  steps: [
    {
      stepNo: 1,
      proposalId: PLAN_PROPOSAL_IDS[0],
      number: 'PB-000301',
      toolName: 'create_status_event',
      title: '新建状态页事件「演示事件」',
      status: 'completed',
      statusLabel: '执行完成',
      kind: 'create',
      risk: 'write',
      elevated: true,
      requiresConfirm: true,
      hasRefs: false,
      dependsOnStep: null,
      dryRunDeferred: false,
      retryable: false,
      summary: '创建状态页事件（创建后对外公开）',
    },
    {
      stepNo: 2,
      proposalId: PLAN_PROPOSAL_IDS[1],
      number: 'PB-000302',
      toolName: 'create_trigger',
      title: '新建触发器「每日巡检」',
      status: 'failed',
      statusLabel: '执行失败',
      kind: 'create',
      risk: 'write',
      elevated: true,
      requiresConfirm: true,
      hasRefs: false,
      dependsOnStep: null,
      dryRunDeferred: false,
      retryable: true,
      summary: '创建每天 08:00 执行的巡检触发器',
    },
    {
      stepNo: 3,
      proposalId: PLAN_PROPOSAL_IDS[2],
      number: 'PB-000303',
      toolName: 'create_output',
      title: '新建产出「复盘」',
      status: 'awaiting_approval',
      statusLabel: '待审批',
      kind: 'create',
      risk: 'write',
      elevated: false,
      requiresConfirm: false,
      hasRefs: true,
      dependsOnStep: 1,
      dryRunDeferred: true,
      retryable: false,
      summary: '引用第 1 步结果创建复盘产出',
    },
  ],
};

function planStoppedStep1(): Record<string, unknown> {
  return planProposal(0, {
    toolName: 'create_status_event',
    kind: 'create',
    title: '新建状态页事件「演示事件」',
    summary: '创建状态页事件（创建后对外公开）',
    status: 'completed',
    statusLabel: '执行完成',
    elevated: true,
    requiresConfirm: true,
    proposalRevision: 2,
    payload: { body: { title: '演示事件', scopeType: 'all' } },
  });
}

function planStoppedStep2(): Record<string, unknown> {
  return planProposal(1, {
    toolName: 'create_trigger',
    kind: 'create',
    title: '新建触发器「每日巡检」',
    summary: '创建每天 08:00 执行的巡检触发器',
    status: 'failed',
    statusLabel: '执行失败',
    failureKind: 'engine_unavailable',
    retryable: true,
    elevated: true,
    requiresConfirm: true,
    proposalRevision: 2,
    payload: {
      body: {
        name: '每日巡检',
        type: 'cron',
        schedule: '0 8 * * *',
        promptTemplate: '巡检\n汇总',
      },
    },
    execResult: {
      ok: false,
      failureKind: 'engine_unavailable',
      message: '服务或引擎暂时不可用',
    },
  });
}

function planStoppedStep3(): Record<string, unknown> {
  return planProposal(2, {
    toolName: 'create_output',
    kind: 'create',
    targetType: 'output',
    targetId: '20',
    title: '新建产出「复盘」',
    summary: '引用第 1 步结果创建复盘产出',
    status: 'awaiting_approval',
    statusLabel: '待审批',
    elevated: false,
    requiresConfirm: false,
    proposalRevision: 1,
    payload: {
      body: {
        title: '复盘',
        type: 'postmortem',
        definition: { markdown: 'x', sourceEventId: { $step: 1 } },
      },
    },
  });
}

function planStoppedProposals(): Array<Record<string, unknown>> {
  return [planStoppedStep1(), planStoppedStep2(), planStoppedStep3()];
}

export function planStoppedOptions(): ConversationRouteOptions {
  return {
    conversation: {
      id: PLAN_CONVERSATION_ID,
      title: '计划编排示例',
      status: 'active',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_060_000,
      lastMessageAt: 1_700_000_060_000,
    },
    messages: [
      {
        id: 1,
        runId: PLAN_RUN_ID,
        role: 'user',
        content: '先创建事件，再建触发器并生成复盘产出',
        meta: null,
        interrupted: false,
        createdAt: 1_700_000_000_000,
      },
      {
        id: 2,
        runId: PLAN_RUN_ID,
        role: 'assistant',
        content: '已生成 3 步计划，请按顺序确认。',
        meta: null,
        interrupted: false,
        createdAt: 1_700_000_060_000,
      },
    ],
    runs: [
      { ...feedbackRunFixture(), id: PLAN_RUN_ID, conversationId: PLAN_CONVERSATION_ID, title: '' },
    ],
    proposals: planStoppedProposals(),
  };
}

/** 待确认计划（3 步：create_resource pending / create_trigger awaiting elevated / create_output pending）。 */
export const planPendingView: Record<string, unknown> = {
  runId: PLAN_RUN_ID,
  seq: 1,
  status: 'pending',
  statusLabel: '待确认',
  stepCount: 3,
  executedCount: 0,
  canApproveAll: true,
  steps: [
    {
      stepNo: 1,
      proposalId: PLAN_PROPOSAL_IDS[0],
      number: 'PB-000301',
      toolName: 'create_resource',
      title: '新建规则「示例规则」',
      status: 'pending',
      statusLabel: '待确认',
      kind: 'create',
      risk: 'write',
      elevated: false,
      requiresConfirm: false,
      hasRefs: false,
      dependsOnStep: null,
      dryRunDeferred: false,
      retryable: false,
      summary: '新建规则资源',
    },
    {
      stepNo: 2,
      proposalId: PLAN_PROPOSAL_IDS[1],
      number: 'PB-000302',
      toolName: 'create_trigger',
      title: '新建触发器「每日巡检」',
      status: 'awaiting_approval',
      statusLabel: '待审批',
      kind: 'create',
      risk: 'write',
      elevated: true,
      requiresConfirm: true,
      hasRefs: false,
      dependsOnStep: null,
      dryRunDeferred: false,
      retryable: false,
      summary: '创建每天 08:00 执行的巡检触发器',
    },
    {
      stepNo: 3,
      proposalId: PLAN_PROPOSAL_IDS[2],
      number: 'PB-000303',
      toolName: 'create_output',
      title: '新建产出「复盘」',
      status: 'pending',
      statusLabel: '待确认',
      kind: 'create',
      risk: 'write',
      elevated: false,
      requiresConfirm: false,
      hasRefs: false,
      dependsOnStep: null,
      dryRunDeferred: false,
      retryable: false,
      summary: '新建复盘产出',
    },
  ],
};

export function planPendingOptions(): ConversationRouteOptions {
  const base = planStoppedOptions();
  return {
    ...base,
    proposals: [
      planProposal(0, {
        toolName: 'create_resource',
        kind: 'create',
        targetType: 'resource',
        targetId: '7',
        title: '新建规则「示例规则」',
        summary: '新建规则资源',
        status: 'pending',
        statusLabel: '待确认',
        elevated: false,
        requiresConfirm: false,
        proposalRevision: 1,
        payload: {
          body: { name: '示例规则', kind: 'rules', content: 'DOMAIN,example.invalid,DIRECT' },
        },
      }),
      planProposal(1, {
        toolName: 'create_trigger',
        kind: 'create',
        title: '新建触发器「每日巡检」',
        summary: '创建每天 08:00 执行的巡检触发器',
        status: 'awaiting_approval',
        statusLabel: '待审批',
        elevated: true,
        requiresConfirm: true,
        failureKind: null,
        retryable: false,
        proposalRevision: 1,
        payload: {
          body: {
            name: '每日巡检',
            type: 'cron',
            schedule: '0 8 * * *',
            promptTemplate: '巡检\n汇总',
          },
        },
        execResult: null,
      }),
      planProposal(2, {
        toolName: 'create_output',
        kind: 'create',
        targetType: 'output',
        targetId: '20',
        title: '新建产出「复盘」',
        summary: '新建复盘产出',
        status: 'pending',
        statusLabel: '待确认',
        elevated: false,
        requiresConfirm: false,
        proposalRevision: 1,
        payload: { body: { title: '复盘', type: 'postmortem', definition: { markdown: 'x' } } },
      }),
    ],
  };
}

const installedPlanRoutes = new WeakMap<Page, InstalledRoute[]>();

export interface PlanRouteOptions {
  plan: FixtureSource<Record<string, unknown>>;
  approve?: FixtureSource<Record<string, unknown>>;
}

/** 计划视图与整体确认受控响应（GET /runs/:id/plan、POST /runs/:id/plan/approve）。 */
export async function installPlanRoutes(page: Page, options: PlanRouteOptions): Promise<void> {
  await uninstallPlanRoutes(page);
  const entries: InstalledRoute[] = [];
  const approveMatcher = /\/api\/v1\/ai-workbench\/runs\/(\d+)\/plan\/approve(?:\?.*)?$/;
  const planMatcher = /\/api\/v1\/ai-workbench\/runs\/(\d+)\/plan(?:\?.*)?$/;
  const approveHandler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    const source = options.approve ?? options.plan;
    const resolved = typeof source === 'function' ? source() : source;
    if (isStubResponse(resolved)) await fulfillStub(route, resolved);
    else await fulfillStub(route, { status: 200, json: { data: resolved } });
  };
  const planHandler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const source = options.plan;
    const resolved = typeof source === 'function' ? source() : source;
    if (isStubResponse(resolved)) await fulfillStub(route, resolved);
    else await fulfillStub(route, { status: 200, json: { data: resolved } });
  };
  entries.push({ matcher: approveMatcher, handler: approveHandler });
  entries.push({ matcher: planMatcher, handler: planHandler });
  for (const entry of entries) await page.route(entry.matcher, entry.handler);
  installedPlanRoutes.set(page, entries);
}

export async function uninstallPlanRoutes(page: Page): Promise<void> {
  const entries = installedPlanRoutes.get(page) ?? [];
  installedPlanRoutes.delete(page);
  for (const entry of entries) {
    if (typeof page.unroute === 'function') await page.unroute(entry.matcher, entry.handler);
  }
}

/* ------------------- Phase 4 批 6：TVBox 提案时间线夹具 ------------------- */

export const TVBOX_CONVERSATION_ID = 9;
export const TVBOX_RUN_ID = 9;

/** TVBox 合并提案 fixture（3 新增站点含扩展预览 + 1 直播源 + 2 跳过项）。 */
export const tvboxMergeProposalFixture: Record<string, unknown> = {
  ...proposalFixture900,
  id: 401,
  number: 'PB-000401',
  runId: TVBOX_RUN_ID,
  conversationId: TVBOX_CONVERSATION_ID,
  toolName: 'merge_tvbox_sites',
  kind: 'merge',
  targetType: 'resource',
  targetId: '2',
  title: '合并站点到「家庭源」',
  summary:
    '合并到「家庭源」：新增站点 3 个、直播源 1 个；跳过重复站点 1 个、直播源 1 个；合并后站点 6 个、直播源 2 个',
  payload: {
    id: 2,
    expectedRevision: 3,
    body: { sites: [{ name: '星星影视', api: 'https://new.example.invalid/api' }] },
  },
  diff: {
    before: { sites: 3, lives: 1 },
    after: { sites: 6, lives: 2 },
    addedSites: [
      {
        alias: 'csp_XYQ',
        name: '星星影视',
        siteType: 3,
        api: 'https://new.example.invalid/api',
        extChars: 860,
        extPreview: '{"a":"b","desc":"示例扩展预览"}',
      },
      {
        alias: 'csp_two',
        name: '第二站点',
        siteType: 1,
        api: 'https://two.example.invalid/api',
        extChars: 0,
        extPreview: '',
      },
      {
        alias: 'csp_three',
        name: '第三站点',
        siteType: 1,
        api: 'https://three.example.invalid/api',
        extChars: 12,
        extPreview: '{"x":1}',
      },
    ],
    addedLives: [{ name: '央视源', link: 'https://live.example.invalid/a.m3u' }],
    skippedSites: 1,
    skippedLives: 1,
    skippedItems: [
      { kind: 'site', name: '重复站点', reason: '与现有重复' },
      { kind: 'live', name: '重复直播源', reason: '与本次重复' },
    ],
  },
  origin: [{ tool: 'merge_tvbox_sites', seq: 1, objectTypes: ['resource'] }],
  risk: 'write',
  elevated: true,
  status: 'awaiting_approval',
  statusLabel: '待审批',
  requiresConfirm: true,
};

/** TVBox 删除提案 fixture（12 个 removedSites + nameOnly + 2 行 duplicateNames）。 */
export const tvboxRemoveProposalFixture: Record<string, unknown> = {
  ...proposalFixture900,
  id: 402,
  number: 'PB-000402',
  runId: TVBOX_RUN_ID,
  conversationId: TVBOX_CONVERSATION_ID,
  toolName: 'remove_tvbox_sites',
  kind: 'batch',
  targetType: 'resource',
  targetId: '2',
  title: '删除「家庭源」的 12 个站点',
  summary:
    '从「家庭源」删除站点 12 个（原 20 个，剩余 8 个）；本次只按站点名称匹配；若存在重名站点，会同时删除，请核对清单',
  payload: { id: 2, expectedRevision: 3, body: { names: ['采集'] } },
  diff: {
    before: { sites: 20 },
    after: { sites: 8 },
    removedSites: Array.from({ length: 12 }, (_, index) => ({
      alias: `alias_${index}`,
      name: index < 2 ? '采集' : `站点${index}`,
      siteType: index % 2 === 0 ? 1 : 3,
      api: `https://s${index}.example.invalid/api?token=****`,
    })),
    nameOnly: true,
    duplicateNames: [
      { name: '采集', count: 2, alias: 'alias_0' },
      { name: '采集', count: 2, alias: 'alias_1' },
    ],
  },
  origin: [{ tool: 'remove_tvbox_sites', seq: 1, objectTypes: ['resource'] }],
  risk: 'delete',
  elevated: false,
  status: 'awaiting_approval',
  statusLabel: '待审批',
  requiresConfirm: true,
};

/** TVBox 提案时间线夹具（1 用户 + 1 助手消息 + 1 运行 + 给定提案）。 */
export function tvboxConversationOptions(
  proposal: Record<string, unknown>,
): ConversationRouteOptions {
  return {
    conversation: {
      id: TVBOX_CONVERSATION_ID,
      title: 'TVBox 批量示例',
      status: 'active',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_060_000,
      lastMessageAt: 1_700_000_060_000,
    },
    messages: [
      {
        id: 1,
        runId: TVBOX_RUN_ID,
        role: 'user',
        content: '把新站点合并进家庭源',
        meta: null,
        interrupted: false,
        createdAt: 1_700_000_000_000,
      },
      {
        id: 2,
        runId: TVBOX_RUN_ID,
        role: 'assistant',
        content: '已生成 TVBox 提案，请审阅后确认。',
        meta: null,
        interrupted: false,
        createdAt: 1_700_000_060_000,
      },
    ],
    runs: [
      {
        ...feedbackRunFixture(),
        id: TVBOX_RUN_ID,
        conversationId: TVBOX_CONVERSATION_ID,
        title: '',
      },
    ],
    proposals: [proposal],
  };
}

/* ------------------- Phase 4 批 7：外部 MCP 工具授权 / 时间线受控夹具 ------------------- */

export interface ExternalRoleFixture {
  id: number;
  name: string;
  builtin: boolean;
  enabled: boolean;
  modelOverride: string | null;
  systemPrompt: string;
  toolPolicy: string[];
  budgetPolicy: Record<string, unknown>;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export function externalRoleFixture(id: number, name: string, enabled = true): ExternalRoleFixture {
  return {
    id,
    name,
    builtin: true,
    enabled,
    modelOverride: null,
    systemPrompt: `${name}提示词`,
    toolPolicy: [],
    budgetPolicy: {},
    revision: 1,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

/** 面板默认角色：id=1 启用（值班诊断员）、id=2 停用（停用诊断员）。 */
export function externalRolesFixture(): ExternalRoleFixture[] {
  return [externalRoleFixture(1, '值班诊断员', true), externalRoleFixture(2, '停用诊断员', false)];
}

export interface ExternalServerFixture {
  serverId: number;
  name: string;
  transport: string;
  enabled: boolean;
  cacheState: 'ready' | 'missing' | 'empty';
}

export interface ExternalToolItemFixture {
  serverId: number;
  toolName: string;
  workbenchName: string | null;
  title: string;
  description: string;
  granted: boolean;
  available: boolean;
  unavailableReason: string | null;
}

export interface ExternalToolsDataFixture {
  agent: { id: number; name: string; enabled: boolean };
  servers: ExternalServerFixture[];
  items: ExternalToolItemFixture[];
  nextCursor: string | null;
  truncatedServers: boolean;
}

/** 超过 60 码点、≤300 字的长描述（用于折叠/展开布局）。 */
export const EXTERNAL_TOOLS_LONG_DESCRIPTION =
  '读取聚合服务状态与最近一次巡检摘要，并返回条目计数与检查结论；这串说明文字故意写得较长，用于验证窄屏折叠展开、换行以及触控目标布局是否稳定。';

function defaultExternalServers(): ExternalServerFixture[] {
  return [
    {
      serverId: 101,
      name: '示例只读服务器（用于换行测试）',
      transport: 'http',
      enabled: true,
      cacheState: 'ready',
    },
    {
      serverId: 102,
      name: '停用 stdio 服务器',
      transport: 'stdio',
      enabled: false,
      cacheState: 'missing',
    },
  ];
}

function defaultExternalItems(): ExternalToolItemFixture[] {
  const base = { serverId: 101, granted: false, available: false };
  return [
    {
      ...base,
      toolName: 'get_status',
      workbenchName: 'ext_101_get_status',
      title: '读取聚合服务状态与巡检摘要（用于长标题换行测试）',
      description: EXTERNAL_TOOLS_LONG_DESCRIPTION,
      granted: true,
      available: true,
      unavailableReason: null,
    },
    {
      ...base,
      toolName: 'delete_all',
      workbenchName: null,
      title: '批量删除资源',
      description: '工具声明可能破坏数据',
      unavailableReason: 'destructive',
    },
    {
      ...base,
      toolName: 'write_note',
      workbenchName: null,
      title: '写入备注',
      description: '工具未声明只读',
      unavailableReason: 'readonly_missing',
    },
    {
      ...base,
      toolName: 'hidden_tool',
      workbenchName: null,
      title: '隐藏工具',
      description: '工具未启用说明',
      unavailableReason: 'tool_disabled',
    },
  ];
}

/** 外部 MCP 面板默认数据（02-ui §8.3）：长标题/长描述 + destructive/readonly_missing/tool_disabled。 */
export function externalToolsFixture(
  overrides: Partial<ExternalToolsDataFixture> = {},
): ExternalToolsDataFixture {
  return {
    agent: overrides.agent ?? { id: 1, name: '值班诊断员', enabled: true },
    servers: overrides.servers ?? defaultExternalServers(),
    items: overrides.items ?? defaultExternalItems(),
    nextCursor: overrides.nextCursor === undefined ? 'cursor-2' : overrides.nextCursor,
    truncatedServers: overrides.truncatedServers ?? true,
  };
}

export interface ExternalRouteRequest {
  method: string;
  url: URL;
  body: unknown;
}

/** 返回值：`StubResponse` 按状态/头返回；其它对象作为 200 JSON 完整响应体。 */
export type ExternalRouteResult = StubResponse | unknown;
export type ExternalRouteHandler = (
  request: ExternalRouteRequest,
) => ExternalRouteResult | Promise<ExternalRouteResult>;

export interface ExternalToolsRouteOptions {
  roles?: ExternalRouteHandler;
  list?: ExternalRouteHandler;
  grantsUpdate?: ExternalRouteHandler;
}

export interface ExternalToolsRouteHandle {
  requests: ExternalRouteRequest[];
  listRequests(): ExternalRouteRequest[];
  grantRequests(): ExternalRouteRequest[];
  setRoles(handler: ExternalRouteHandler): void;
  setList(handler: ExternalRouteHandler): void;
  setGrantsUpdate(handler: ExternalRouteHandler): void;
}

const installedExternalToolsRoutes = new WeakMap<Page, InstalledRoute[]>();

function readRouteBody(route: Route): unknown {
  try {
    return route.request().postDataJSON() as unknown;
  } catch {
    return null;
  }
}

function defaultExternalListHandler(): ExternalRouteHandler {
  return (request) => {
    const agentId = Number(request.url.searchParams.get('agentId') ?? '1');
    const cursor = request.url.searchParams.get('cursor');
    const enabled = agentId !== 2;
    const data = externalToolsFixture({
      agent: {
        id: agentId,
        name: enabled ? '值班诊断员' : '停用诊断员',
        enabled,
      },
      nextCursor: cursor === null ? 'cursor-2' : null,
    });
    return { data };
  };
}

function defaultExternalRolesHandler(): ExternalRouteHandler {
  return () => ({ data: { roles: externalRolesFixture() } });
}

function defaultExternalGrantsHandler(): ExternalRouteHandler {
  return (request) => {
    const body =
      request.body && typeof request.body === 'object'
        ? (request.body as Record<string, unknown>)
        : {};
    const grants = Array.isArray(body.grants) ? body.grants : [];
    return {
      data: {
        agentId: Number(body.agentId ?? 1),
        count: grants.length,
        added: 0,
        removed: 0,
      },
    };
  };
}

interface ExternalRouteHandlers {
  roles: ExternalRouteHandler;
  list: ExternalRouteHandler;
  grantsUpdate: ExternalRouteHandler;
}

function externalRouteEntry(
  matcher: RegExp,
  method: string,
  getter: () => ExternalRouteHandler,
  requests: ExternalRouteRequest[],
): InstalledRoute {
  const handler = async (route: Route): Promise<void> => {
    if (route.request().method() !== method) {
      await route.continue();
      return;
    }
    const request: ExternalRouteRequest = {
      method,
      url: new URL(route.request().url()),
      body: readRouteBody(route),
    };
    requests.push(request);
    const result = await getter()(request);
    if (isStubResponse(result)) await fulfillStub(route, result);
    else await fulfillStub(route, { status: 200, json: result });
  };
  return { matcher, handler };
}

function externalToolsHandleOf(
  requests: ExternalRouteRequest[],
  handlers: ExternalRouteHandlers,
  listMatcher: RegExp,
  grantsMatcher: RegExp,
): ExternalToolsRouteHandle {
  return {
    requests,
    listRequests: () =>
      requests.filter((item) => item.method === 'GET' && listMatcher.test(item.url.pathname)),
    grantRequests: () =>
      requests.filter((item) => item.method === 'PUT' && grantsMatcher.test(item.url.pathname)),
    setRoles: (handler) => {
      handlers.roles = handler;
    },
    setList: (handler) => {
      handlers.list = handler;
    },
    setGrantsUpdate: (handler) => {
      handlers.grantsUpdate = handler;
    },
  };
}

/**
 * 外部 MCP 授权面板受控路由（Phase 4 批 7）：
 * - GET /api/v1/ai-workbench/roles（共享角色查询，默认启用 id=1 + 停用 id=2）；
 * - GET /api/v1/ai-workbench/external-tools?…（默认 externalToolsFixture，第 2 页 nextCursor=null）；
 * - PUT /api/v1/ai-workbench/external-tools/grants（默认回显数量，记录请求体）。
 * 处理函数可运行中替换（setList 等），返回句柄供断言请求次数与 PUT body。
 */
export async function installExternalToolsRoutes(
  page: Page,
  options: ExternalToolsRouteOptions = {},
): Promise<ExternalToolsRouteHandle> {
  await uninstallExternalToolsRoutes(page);
  const handlers: ExternalRouteHandlers = {
    roles: options.roles ?? defaultExternalRolesHandler(),
    list: options.list ?? defaultExternalListHandler(),
    grantsUpdate: options.grantsUpdate ?? defaultExternalGrantsHandler(),
  };
  const requests: ExternalRouteRequest[] = [];
  const rolesMatcher = /\/api\/v1\/ai-workbench\/roles(?:\?.*)?$/;
  const listMatcher = /\/api\/v1\/ai-workbench\/external-tools(?:\?.*)?$/;
  const grantsMatcher = /\/api\/v1\/ai-workbench\/external-tools\/grants(?:\?.*)?$/;
  const entries: InstalledRoute[] = [
    externalRouteEntry(rolesMatcher, 'GET', () => handlers.roles, requests),
    externalRouteEntry(listMatcher, 'GET', () => handlers.list, requests),
    externalRouteEntry(grantsMatcher, 'PUT', () => handlers.grantsUpdate, requests),
  ];
  for (const entry of entries) await page.route(entry.matcher, entry.handler);
  installedExternalToolsRoutes.set(page, entries);
  return externalToolsHandleOf(requests, handlers, listMatcher, grantsMatcher);
}

/** 撤销外部 MCP 面板受控路由（逐条 unroute）。 */
export async function uninstallExternalToolsRoutes(page: Page): Promise<void> {
  const entries = installedExternalToolsRoutes.get(page) ?? [];
  installedExternalToolsRoutes.delete(page);
  for (const entry of entries) {
    if (typeof page.unroute === 'function') await page.unroute(entry.matcher, entry.handler);
  }
}

/* ------------------- Phase 4 批 7：运行时间线外部工具调用受控夹具 ------------------- */

export const EXTERNAL_TIMELINE_CONVERSATION_ID = 88;
export const EXTERNAL_TIMELINE_RUN_ID = 508;

function callRow(seq: number, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    seq,
    at: 1_700_000_010_000 + (seq - 1) * 1000,
    call: seq,
    tool: 'ext_101_get_status',
    ok: true,
    failure: null,
    hint: null,
    summary: null,
    durationMs: 0,
    source: 'external-mcp',
    ...fields,
  };
}

/** 运行时间线夹具行：外部成功（含恶意键）+ 3 新失败码 + 内置行 + source='' 过渡行。 */
export function externalToolCallsFixture(): Array<Record<string, unknown>> {
  return [
    callRow(1, {
      summary: {
        shape: 'object',
        fields: [
          'status',
          'items',
          'https://evil.example.test/path',
          '198.51.100.7',
          'sk-fixture-token',
          '__proto__',
          'token',
          'extra',
          'x'.repeat(40),
        ],
        items: 2,
      },
      durationMs: 42,
    }),
    callRow(2, { ok: false, failure: 'external_unavailable', hint: '', durationMs: 18 }),
    callRow(3, {
      tool: 'ext_101_write_note',
      ok: false,
      failure: 'external_not_readonly',
      hint: '',
      durationMs: 9,
    }),
    callRow(4, { ok: false, failure: 'rate_limited', hint: '', durationMs: 3 }),
    callRow(5, {
      tool: 'list_resources',
      hint: '共 3 个资源',
      summary: { summary: '共 3 个资源' },
      durationMs: 15,
      source: 'internal-data',
    }),
    callRow(6, {
      hint: '过渡期摘要不应上屏',
      summary: { shape: 'object', fields: ['legacy'], items: 1 },
      durationMs: 20,
      source: '',
    }),
  ];
}

function externalTimelineRunFixture(): Record<string, unknown> {
  const base = feedbackRunFixture();
  const usage = base.usage as Record<string, unknown>;
  return {
    ...base,
    id: EXTERNAL_TIMELINE_RUN_ID,
    conversationId: EXTERNAL_TIMELINE_CONVERSATION_ID,
    usage: { ...usage, rounds: 2, toolCalls: 6 },
  };
}

/** 外部工具调用时间线会话夹具（1 用户 + 1 助手 + 1 完成运行，6 条工具调用）。 */
export function externalTimelineConversationOptions(): ConversationRouteOptions {
  return {
    conversation: {
      id: EXTERNAL_TIMELINE_CONVERSATION_ID,
      title: '外部工具调用示例',
      status: 'active',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_060_000,
      lastMessageAt: 1_700_000_060_000,
    },
    messages: [
      {
        id: 1,
        runId: EXTERNAL_TIMELINE_RUN_ID,
        role: 'user',
        content: '查询聚合服务状态与巡检摘要',
        meta: null,
        interrupted: false,
        createdAt: 1_700_000_000_000,
      },
      {
        id: 2,
        runId: EXTERNAL_TIMELINE_RUN_ID,
        role: 'assistant',
        content: '已完成外部 MCP 工具调用，请展开详情查看。',
        meta: null,
        interrupted: false,
        createdAt: 1_700_000_060_000,
      },
    ],
    runs: [externalTimelineRunFixture()],
    proposals: [],
  };
}

export interface ToolCallsRouteOptions {
  runId?: number;
  rows?: Array<Record<string, unknown>> | ExternalRouteHandler;
}

export interface ToolCallsRouteHandle {
  requests: ExternalRouteRequest[];
  setRows(rows: Array<Record<string, unknown>> | ExternalRouteHandler): void;
}

const installedToolCallsRoutes = new WeakMap<Page, InstalledRoute[]>();

function toolCallsHandlerOf(
  entries: ExternalRouteRequest[],
  runId: number | undefined,
  readRows: () => Array<Record<string, unknown>> | ExternalRouteHandler,
): (route: Route) => Promise<void> {
  const matcher = /\/api\/v1\/ai-workbench\/runs\/(\d+)\/tool-calls(?:\?.*)?$/;
  return async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const match = matcher.exec(route.request().url());
    const currentId = Number(match?.[1] ?? '0');
    if (runId !== undefined && currentId !== runId) {
      await route.continue();
      return;
    }
    const request: ExternalRouteRequest = {
      method: 'GET',
      url: new URL(route.request().url()),
      body: null,
    };
    entries.push(request);
    const rows = readRows();
    if (typeof rows === 'function') {
      const result = await rows(request);
      if (isStubResponse(result)) await fulfillStub(route, result);
      else await fulfillStub(route, { status: 200, json: result });
      return;
    }
    await fulfillStub(route, { status: 200, json: { data: rows, nextCursor: null } });
  };
}

/** 运行工具调用列表受控响应（GET /runs/:id/tool-calls）；默认返回 externalToolCallsFixture()。 */
export async function installToolCallsRoutes(
  page: Page,
  options: ToolCallsRouteOptions = {},
): Promise<ToolCallsRouteHandle> {
  await uninstallToolCallsRoutes(page);
  const requests: ExternalRouteRequest[] = [];
  let rows: Array<Record<string, unknown>> | ExternalRouteHandler =
    options.rows ?? externalToolCallsFixture();
  const matcher = /\/api\/v1\/ai-workbench\/runs\/(\d+)\/tool-calls(?:\?.*)?$/;
  const handler = toolCallsHandlerOf(requests, options.runId, () => rows);
  await page.route(matcher, handler);
  installedToolCallsRoutes.set(page, [{ matcher, handler }]);
  return {
    requests,
    setRows: (next) => {
      rows = next;
    },
  };
}

/** 撤销运行工具调用受控路由。 */
export async function uninstallToolCallsRoutes(page: Page): Promise<void> {
  const entries = installedToolCallsRoutes.get(page) ?? [];
  installedToolCallsRoutes.delete(page);
  for (const entry of entries) {
    if (typeof page.unroute === 'function') await page.unroute(entry.matcher, entry.handler);
  }
}
