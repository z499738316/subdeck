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
  passThroughUnknown?: boolean;
}

interface InstalledRoute {
  matcher: RegExp;
  handler: (route: Route) => Promise<void>;
}

const installedOutputRoutes = new WeakMap<Page, InstalledRoute[]>();
const installedTriggerRoutes = new WeakMap<Page, InstalledRoute[]>();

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
  await route.fulfill({ status, contentType: 'application/json', body });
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
    ...{ 101: outputFixture101, 102: outputFixture102, 103: outputFixture103 },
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
