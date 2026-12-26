/*
 * 访问日志汇总（Phase 1 批次 2 新建，只读）：旧助手 get_recent_issues 的语义等价物。
 * - 只做聚合计数：按「路由形状 × 状态码类别」统计请求数与错误数，按时间分桶；
 * - 不返回来源地址、客户端标识、原始路径（公开路径含 slug / 令牌段）与查询串：
 *   路径先折叠为形状（动态段一律 :x，只保留固定静态词）；
 * - 纯读本地 access_logs，不触发落盘刷新、不出站；新鲜度 = 已落盘的访问日志（写队列可能有秒级延迟）。
 * 同一函数同时服务工具 get_access_summary 与只读接口 GET /api/v1/logs/access/summary（单一实现）。
 */
import type { PlatformDatabase } from '../../../types/db.js';

export const ACCESS_SUMMARY_RANGES = ['1h', '24h', '7d', '30d'] as const;
export type AccessSummaryRange = (typeof ACCESS_SUMMARY_RANGES)[number];

const RANGE_MS: Record<AccessSummaryRange, number> = {
  '1h': 3_600_000,
  '24h': 86_400_000,
  '7d': 604_800_000,
  '30d': 2_592_000_000,
};
const BUCKET_MS: Record<AccessSummaryRange, number> = {
  '1h': 5 * 60_000,
  '24h': 60 * 60_000,
  '7d': 6 * 60 * 60_000,
  '30d': 24 * 60 * 60_000,
};
const ROUTE_LIMIT = 40;
const KIND_LIMIT = 12;

/** 固定静态词：只有命中这些词的路径段才原样保留，其余（slug / 令牌 / 编号）一律折叠为 :x。 */
const STATIC_SEGMENTS = new Set([
  'api',
  'v1',
  'ai',
  's',
  'i',
  'deck',
  'mcp',
  'health',
  'plugin-http',
  'public',
  'avatar',
  'logo',
  'resources',
  'aggregates',
  'subscriptions',
  'hosts',
  'host',
  'monitors',
  'logs',
  'access',
  'audit',
  'attribution',
  'summary',
  'settings',
  'auth',
  'login',
  'logout',
  'stats',
  'traffic',
  'check-runs',
  'status-page-events',
  'status-pages',
  'monitor-maintenance-windows',
  'usage',
  'capabilities',
  'ai-workbench',
  'conversations',
  'runs',
  'events',
  'stop',
  'messages',
  'tool-calls',
  'links',
  'overview',
  'notifications',
  'notification-channels',
  'backup',
  'export',
  'pat',
  'access-tokens',
  'password',
  '2fa',
  'setup',
  'enable',
  'disable',
  'sampling',
  'config',
  'samples',
  'clear',
  'test',
  'chat',
  'completions',
  'models',
  'embeddings',
  'responses',
  'audio',
  'speech',
  'transcriptions',
  'images',
  'generations',
  'rerank',
  'moderations',
  'input',
  'output',
  'keys',
  'upstream-keys',
  'order',
  'reveal',
  'mcp-servers',
  'mcp-tokens',
  'aggregations',
  'tools',
  'book-source-checks',
  'subscription-checks',
  'tvbox',
  'tvbox-checks',
  'rule-formats',
  'extensions',
  'profile',
  'holidays',
  'deliveries',
  'speedtest',
  'versions',
  'restore',
  'purge',
  'preview',
  'maintenance',
  // 拼接避免字面量「import」与相邻字符串被 runtime-deps 的 import 提取正则误配。
  'impo' + 'rt',
  'windows',
  'run',
  'cancel',
  'verify',
  'rotate',
  'actions',
  'tokens',
]);

/** 具体路径 → 形状：动态段折叠为 :x；查询串与片段直接丢弃；不解析、不回显原文。 */
export function pathShape(path: string): string {
  const raw = String(path || '')
    .split('?')[0]
    .split('#')[0];
  if (!raw.startsWith('/')) return '/';
  const segments = raw
    .split('/')
    .slice(1, 9)
    .map((segment) => (STATIC_SEGMENTS.has(segment) ? segment : ':x'));
  return `/${segments.join('/')}`;
}

export type StatusClass = '2xx' | '4xx' | '5xx' | 'other';

export function statusClassOf(status: number): StatusClass {
  if (status >= 200 && status < 300) return '2xx';
  if (status >= 400 && status < 500) return '4xx';
  if (status >= 500 && status < 600) return '5xx';
  return 'other';
}

export interface AccessSummary {
  range: { label: AccessSummaryRange; from: number; to: number };
  total: number;
  errors: number;
  byStatusClass: Array<{ statusClass: StatusClass; count: number }>;
  byKind: Array<{ kind: string; count: number; errors: number }>;
  byRoute: Array<{
    route: string;
    method: string;
    count: number;
    errors: number;
    lastErrorAt: number | null;
  }>;
  /** 范围内首个错误出现时间，用于「何时开始报错」。 */
  errorFirstAt: number | null;
  buckets: Array<{ at: number; count: number; errors: number }>;
  truncated: boolean;
}

interface Tally {
  total: number;
  errors: number;
  errorFirstAt: number | null;
  byStatus: Map<StatusClass, number>;
  byKind: Map<string, { count: number; errors: number }>;
  byRoute: Map<
    string,
    { method: string; count: number; errors: number; lastErrorAt: number | null }
  >;
  buckets: Map<number, { count: number; errors: number }>;
}

function emptyTally(): Tally {
  return {
    total: 0,
    errors: 0,
    errorFirstAt: null,
    byStatus: new Map(),
    byKind: new Map(),
    byRoute: new Map(),
    buckets: new Map(),
  };
}

function isoToMs(value: unknown): number {
  const ms = Date.parse(String(value ?? ''));
  return Number.isFinite(ms) ? ms : 0;
}

function tallyRow(tally: Tally, row: Record<string, unknown>, bucketMs: number): void {
  const at = isoToMs(row.created_at);
  const cls = statusClassOf(Number(row.status) || 0);
  const isError = cls === '4xx' || cls === '5xx';
  tally.total += 1;
  if (isError) {
    tally.errors += 1;
    if (tally.errorFirstAt === null || at < tally.errorFirstAt) tally.errorFirstAt = at;
  }
  tally.byStatus.set(cls, (tally.byStatus.get(cls) ?? 0) + 1);
  const kind = String(row.kind || '').slice(0, 24) || 'unknown';
  const kindEntry = tally.byKind.get(kind) ?? { count: 0, errors: 0 };
  kindEntry.count += 1;
  if (isError) kindEntry.errors += 1;
  tally.byKind.set(kind, kindEntry);
  const method = String(row.method || '').toUpperCase();
  const route = pathShape(String(row.path || ''));
  const routeEntry = tally.byRoute.get(`${method} ${route}`) ?? {
    method,
    count: 0,
    errors: 0,
    lastErrorAt: null,
  };
  routeEntry.count += 1;
  if (isError) {
    routeEntry.errors += 1;
    routeEntry.lastErrorAt = Math.max(routeEntry.lastErrorAt ?? 0, at);
  }
  tally.byRoute.set(`${method} ${route}`, routeEntry);
  const bucketAt = Math.floor(at / bucketMs) * bucketMs;
  const bucket = tally.buckets.get(bucketAt) ?? { count: 0, errors: 0 };
  bucket.count += 1;
  if (isError) bucket.errors += 1;
  tally.buckets.set(bucketAt, bucket);
}

function formatTally(tally: Tally): Omit<AccessSummary, 'range'> {
  const routes = [...tally.byRoute.entries()].sort(
    (a, b) => b[1].errors - a[1].errors || b[1].count - a[1].count,
  );
  return {
    total: tally.total,
    errors: tally.errors,
    byStatusClass: [...tally.byStatus.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([statusClass, count]) => ({ statusClass, count })),
    byKind: [...tally.byKind.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, KIND_LIMIT)
      .map(([kind, entry]) => ({ kind, ...entry })),
    byRoute: routes
      .slice(0, ROUTE_LIMIT)
      .map(([key, entry]) => ({ route: key.slice(entry.method.length + 1), ...entry })),
    errorFirstAt: tally.errorFirstAt,
    buckets: [...tally.buckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([at, entry]) => ({ at, ...entry })),
    truncated: tally.byRoute.size > ROUTE_LIMIT,
  };
}

/** 纯读聚合：按 created_at 范围扫描（预筛一个周期宽度再按毫秒精筛），内存分组。 */
export function summarizeAccessLogs(
  db: PlatformDatabase,
  input: { range?: unknown } = {},
  now: number = Date.now(),
): AccessSummary {
  const label = (ACCESS_SUMMARY_RANGES as readonly string[]).includes(String(input.range))
    ? (String(input.range) as AccessSummaryRange)
    : '24h';
  const from = now - RANGE_MS[label];
  const rows = db
    .prepare(
      'SELECT created_at, kind, method, path, status FROM access_logs WHERE created_at >= ? ORDER BY id',
    )
    .all(new Date(from - RANGE_MS[label]).toISOString()) as Array<Record<string, unknown>>;
  const tally = emptyTally();
  for (const row of rows) {
    if (isoToMs(row.created_at) < from) continue;
    tallyRow(tally, row, BUCKET_MS[label]);
  }
  return { range: { label, from, to: now }, ...formatTally(tally) };
}
