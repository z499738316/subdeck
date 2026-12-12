/*
 * logs 查询过滤域特征测试的数据集与 seed（S4-11）。
 *
 * 只被 test/logs-queries-characterization.test.js 引用；期望值在同目录
 * logs-queries-characterization.json，由 base（49468ae）实现生成后不再改动。
 * 所有时间都是相对固定 NOW 写死的 ISO 常量，不依赖进程 TZ 与真实时钟；
 * slug/名称都用 s411- 假前缀，不含真实数据。
 */

import type { Database } from 'node:sqlite';

export const NOW = Date.parse('2026-06-15T12:00:00.000Z');

const AI_BASE_URL = 'https://api-s411.example.test';
const ENDPOINTS = [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }];

interface FixtureDetail {
  resource_id?: number;
  resource_slug?: string;
  upstream_resource?: string;
  error?: string;
  stream_error?: boolean | number;
  request_id?: string;
}

interface AccessLogInput {
  createdAt?: string;
  kind?: string;
  targetType?: string;
  targetId?: number;
  targetName?: string;
  slug?: string;
  variant?: string;
  method?: string;
  path?: string;
  status?: number;
  bytes?: number;
  durationMs?: number;
  model?: string;
  firstByteMs?: number;
  isStream?: boolean;
  detail?: FixtureDetail;
}

interface AuditLogInput {
  createdAt?: string;
  action?: string;
  targetType?: string;
  targetName?: string;
  detail?: Record<string, unknown>;
  username?: string;
  ip?: string;
  userAgent?: string;
}

interface NormalizedResource {
  errors: string[];
  value: unknown;
}

interface ResourceRef {
  id: number;
}

interface CharacterizationDeps {
  db: Database;
  flushAccessLogs: () => void;
  normalizeResourceInput: (input: unknown) => NormalizedResource;
  insertResource: (value: unknown) => ResourceRef;
  recordAccessLog: (row: AccessLogInput) => void;
  recordAuditLog: (row: AuditLogInput) => void;
}

type RowPair = [createdAt: string, extra: AccessLogInput];

/** 清空日志与资源，并重置自增序列，让资源 id 不受用例执行顺序影响。 */
export function resetData({
  db,
  flushAccessLogs,
}: Pick<CharacterizationDeps, 'db' | 'flushAccessLogs'>): void {
  flushAccessLogs();
  db.exec('DELETE FROM access_logs; DELETE FROM audit_logs; DELETE FROM resources;');
  db.exec("DELETE FROM sqlite_sequence WHERE name IN ('access_logs', 'audit_logs', 'resources');");
}

function createAiResource(
  deps: CharacterizationDeps,
  { slug, name, model }: { slug: string; name: string; model: string },
): ResourceRef {
  const normalized = deps.normalizeResourceInput({
    name,
    slug,
    kind: 'ai_model',
    ai: { modelType: 'chat', endpoints: ENDPOINTS, baseUrl: AI_BASE_URL, model, auth: 'none' },
  });
  if (normalized.errors.length) {
    throw new Error(`资源夹具非法：${normalized.errors.join('；')}`);
  }
  return deps.insertResource(normalized.value);
}

function plainRow(deps: CharacterizationDeps, row: AccessLogInput): void {
  deps.recordAccessLog({
    kind: 'subscription',
    targetType: 'resource',
    targetId: 1,
    targetName: 's411-订阅',
    slug: 's411-sub',
    variant: '',
    method: 'GET',
    path: '/s/s411-sub',
    status: 200,
    bytes: 100,
    durationMs: 10,
    ...row,
  });
}

function aiRow(deps: CharacterizationDeps, row: AccessLogInput): void {
  deps.recordAccessLog({
    kind: 'ai',
    targetType: 'ai',
    targetName: 's411-聚合',
    slug: 's411-agg',
    method: 'POST',
    path: '/cc/s411-agg/v1/messages',
    status: 200,
    bytes: 200,
    durationMs: 300,
    model: 's411-model',
    firstByteMs: 100,
    ...row,
  });
}

/*
 * L1 · getResourceAvailability 的 rich 数据集（目标 = alpha）。
 * 归属优先级：detail.resource_id > detail.resource_slug > upstream_resource+model；
 * ok/fail 口径：2xx 无 stream_error 为 ok；>=500/429/400·422 带 detail.error/
 * stream_error=1 为 fail；其余（本地 4xx、499）不计入分母。
 */
function availabilityRows(alphaId: number, betaId: number): RowPair[] {
  return [
    // current 窗口（NOW-1h 起）与 24h 内。
    [
      '2026-06-15T11:20:00.000Z',
      { detail: { resource_id: alphaId }, firstByteMs: 50, durationMs: 200 },
    ],
    [
      '2026-06-15T10:00:00.000Z',
      { detail: { resource_id: alphaId }, firstByteMs: 120, durationMs: 400 },
    ],
    [
      '2026-06-15T09:30:00.000Z',
      { status: 500, detail: { resource_id: alphaId }, firstByteMs: 60 },
    ],
    [
      '2026-06-15T08:00:00.000Z',
      { status: 429, detail: { resource_id: alphaId }, firstByteMs: 30 },
    ],
    // slug 归属与历史名称归属（要求 model 同时匹配）。
    ['2026-06-15T07:00:00.000Z', { detail: { resource_slug: 's411-alpha' }, firstByteMs: 90 }],
    [
      '2026-06-15T06:00:00.000Z',
      { model: 's411-alpha-model', detail: { upstream_resource: 's411-渠道甲' } },
    ],
    // first_byte_ms=0：计入请求但不算延迟样本。
    [
      '2026-06-15T05:00:00.000Z',
      { detail: { resource_id: alphaId }, firstByteMs: 0, durationMs: 800 },
    ],
    // 状态口径边界。
    [
      '2026-06-14T20:00:00.000Z',
      { status: 400, detail: { resource_id: alphaId, error: 'upstream' } },
    ],
    ['2026-06-14T18:00:00.000Z', { status: 400, detail: { resource_id: alphaId } }],
    ['2026-06-14T16:00:00.000Z', { status: 499, detail: { resource_id: alphaId } }],
    [
      '2026-06-14T14:00:00.000Z',
      { isStream: true, detail: { resource_id: alphaId, stream_error: true } },
    ],
    ['2026-06-14T13:00:00.000Z', { status: 404, detail: { resource_id: alphaId } }],
    // 干扰行：其他资源、id 优先于撞车 slug、同名不同 model、非 ai kind。
    ['2026-06-15T04:00:00.000Z', { detail: { resource_id: betaId } }],
    ['2026-06-15T03:00:00.000Z', { detail: { resource_id: betaId, resource_slug: 's411-alpha' } }],
    [
      '2026-06-15T02:00:00.000Z',
      { model: 's411-other-model', detail: { upstream_resource: 's411-渠道甲' } },
    ],
    [
      '2026-06-15T01:00:00.000Z',
      { kind: 'subscription', targetType: 'resource', detail: { resource_id: alphaId } },
    ],
    // 30d 内、24h/7d 外。
    ['2026-06-02T00:00:00.000Z', { detail: { resource_id: alphaId }, firstByteMs: 70 }],
    ['2026-05-20T00:00:00.000Z', { status: 500, detail: { resource_id: alphaId } }],
    // 30d 窗口外。
    ['2026-05-01T00:00:00.000Z', { detail: { resource_id: alphaId } }],
  ];
}

export function seedAvailability(deps: CharacterizationDeps): {
  alpha: ResourceRef;
  beta: ResourceRef;
} {
  resetData(deps);
  const alpha = createAiResource(deps, {
    slug: 's411-alpha',
    name: 's411-渠道甲',
    model: 's411-alpha-model',
  });
  const beta = createAiResource(deps, {
    slug: 's411-beta',
    name: 's411-渠道乙',
    model: 's411-beta-model',
  });
  for (const [createdAt, extra] of availabilityRows(alpha.id, beta.id)) {
    aiRow(deps, { createdAt, ...extra });
  }
  deps.flushAccessLogs();
  return { alpha, beta };
}

/** L1 的查询目标（与 seedAvailability 建出的 alpha 对应）。 */
export function availabilityTarget({ alpha }: { alpha: ResourceRef }): {
  id: number;
  slug: string;
  name: string;
  ai: { model: string };
} {
  return {
    id: alpha.id,
    slug: 's411-alpha',
    name: 's411-渠道甲',
    ai: { model: 's411-alpha-model' },
  };
}

/*
 * L2 · listAccessLogs 的数据集：窗口边界行（24h/7d/30d/90d 档各放 since-1ms 与
 * since）、同 created_at 多行（锁 ORDER BY created_at DESC, id DESC）、q 命中
 * target_name/slug/path/variant/detail、LIKE 转义素材、channelNameOf 三级归属。
 */
/** 各档窗口边界行：since-1ms 不计入、正好 since 计入。 */
function seedBoundaryRows(deps: CharacterizationDeps): void {
  const boundary: Array<[createdAt: string, label: string]> = [
    ['2026-06-14T11:59:59.999Z', '边界 24h 外'],
    ['2026-06-14T12:00:00.000Z', '边界 24h 内'],
    ['2026-06-08T11:59:59.999Z', '边界 7d 外'],
    ['2026-06-08T12:00:00.000Z', '边界 7d 内'],
    ['2026-05-16T11:59:59.999Z', '边界 30d 外'],
    ['2026-05-16T12:00:00.000Z', '边界 30d 内'],
    ['2026-03-17T11:59:59.999Z', '边界 90d 外'],
    ['2026-03-17T12:00:00.000Z', '边界 90d 内'],
  ];
  for (const [createdAt, label] of boundary) {
    plainRow(deps, { createdAt, targetName: label, slug: 's411-boundary', bytes: 10 });
  }
}

/** q 命中素材 + channelNameOf 三级归属 + stream/status 过滤素材（全部 kind=ai）。 */
function accessAiRows(betaId: number): RowPair[] {
  return [
    ['2026-06-15T08:30:00.000Z', { targetName: 's411-名称命中' }],
    ['2026-06-15T08:20:00.000Z', { slug: 's411-slug-hit' }],
    ['2026-06-15T08:10:00.000Z', { path: '/cc/s411-path-hit/v1/messages' }],
    ['2026-06-15T08:00:00.000Z', { variant: 's411-variant-hit' }],
    [
      '2026-06-15T07:50:00.000Z',
      { model: 's411-beta-model', detail: { request_id: 's411-req-abc123' } },
    ],
    ['2026-06-15T07:40:00.000Z', { targetName: '100% 全角命中' }],
    ['2026-06-15T07:35:00.000Z', { targetName: '100x 干扰' }],
    ['2026-06-15T07:30:00.000Z', { targetName: '50_ 下划线素材' }],
    ['2026-06-15T07:25:00.000Z', { targetName: '50A 干扰' }],
    ['2026-06-15T07:00:00.000Z', { model: 's411-beta-model', detail: { resource_id: betaId } }],
    ['2026-06-15T06:50:00.000Z', { detail: { resource_slug: 's411-gamma' } }],
    ['2026-06-15T06:40:00.000Z', { detail: { upstream_resource: 's411-历史渠道' } }],
    ['2026-06-15T06:30:00.000Z', { detail: {} }],
    ['2026-06-15T06:00:00.000Z', { isStream: true, detail: { resource_id: betaId } }],
    // status 过滤素材：error（>=400）与 success（<400）行集可区分。
    ['2026-06-15T02:40:00.000Z', { status: 502, detail: { resource_id: betaId } }],
    ['2026-06-15T02:20:00.000Z', { status: 404 }],
  ];
}

/** 各 kind 的普通行（tvbox 行状态 502，参与 status 过滤）。 */
function seedKindRows(deps: CharacterizationDeps): void {
  const kinds: Array<[string, string, string, string, string, number]> = [
    ['tvbox', 'TVBox 源', 's411-tv', '/tvbox/s411-tv.json', 'tvbox-multi', 502],
    ['rules', '规则包', 's411-rules', '/r/s411-rules.yaml', '', 200],
    ['family', '家庭状态', 's411-fam', '/status/s411-fam', '', 200],
    ['raw', '裸文件', 's411-raw', '/raw/s411-raw.txt', '', 200],
    ['booksource', '书源', 's411-book', '/booksource/s411-book.json', '', 200],
  ];
  kinds.forEach(([kind, name, slug, path, variant, status], i) => {
    plainRow(deps, {
      createdAt: `2026-06-15T0${5 - i}:00:00.000Z`,
      kind,
      targetName: name,
      slug,
      path,
      variant,
      status,
      targetId: 200 + i,
    });
  });
}

export function seedAccessLogs(deps: CharacterizationDeps): { beta: ResourceRef } {
  resetData(deps);
  const beta = createAiResource(deps, {
    slug: 's411-beta',
    name: 's411-渠道乙',
    model: 's411-beta-model',
  });
  createAiResource(deps, { slug: 's411-gamma', name: 's411-渠道丙', model: 's411-gamma-model' });
  seedBoundaryRows(deps);
  const same = [
    ['同刻一', 's411-same-a'],
    ['同刻二', 's411-same-b'],
    ['同刻三', 's411-same-c'],
  ];
  for (const [name, slug] of same) {
    plainRow(deps, {
      createdAt: '2026-06-15T09:00:00.000Z',
      targetName: name,
      slug,
      targetId: 101,
    });
  }
  for (const [createdAt, extra] of accessAiRows(beta.id)) aiRow(deps, { createdAt, ...extra });
  seedKindRows(deps);
  deps.flushAccessLogs();
  return { beta };
}

/*
 * L3 · listAuditLogs 的数据集：q 命中 action/target_name/username/detail，
 * 时间覆盖 7d/30d/90d 窗口内外与 'all'（无时间条件）。
 */
export function seedAuditLogs(deps: CharacterizationDeps): void {
  resetData(deps);
  const entries: Array<[string, string, string, string, Record<string, unknown>]> = [
    [
      '2026-06-15T10:00:00.000Z',
      'resource.create',
      's411-审计资源',
      'admin',
      { note: 's411-审计详情' },
    ],
    ['2026-06-14T09:00:00.000Z', 'settings.update', '站点设置', 's411-操作员甲', {}],
    ['2026-06-13T09:00:00.000Z', 's411-50%动作', '转义目标', 'admin', {}],
    ['2026-06-10T08:00:00.000Z', 'resource.delete', 's411-旧资源', 'admin', {}],
    ['2026-06-05T12:00:00.000Z', 'aggregate.publish', '聚合发布', 's411-操作员乙', {}],
    ['2026-05-01T06:00:00.000Z', 'token.rotate', 's411-令牌', 'admin', {}],
    ['2026-03-01T05:00:00.000Z', 'legacy.action', '很久以前', 'admin', {}],
  ];
  for (const [createdAt, action, targetName, username, detail] of entries) {
    deps.recordAuditLog({
      createdAt,
      action,
      targetType: 'resource',
      targetName,
      detail,
      username,
      ip: '203.0.113.10',
      userAgent: 's411-ua/1.0',
    });
  }
  deps.flushAccessLogs();
}
