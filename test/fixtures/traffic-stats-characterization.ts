/*
 * getTrafficStats 特征测试的数据集与用例矩阵（S4-1）。
 *
 * 只被 test/traffic-stats-characterization.test.js 引用；期望值在同目录
 * traffic-stats-characterization.json，由 base（b606b1b）实现生成后不再改动。
 * 所有时间都是相对固定 NOW 写死的 ISO 常量，不依赖进程 TZ 与真实时钟；
 * slug/名称都用 s41- 假前缀，不含真实数据。
 */

import type { Database } from 'node:sqlite';

export const NOW = Date.parse('2026-03-01T03:30:00.000Z');

export const RANGES = ['24h', '7d', '30d'];
export const TZS = [0, 480, -300];

const AI_BASE_URL = 'https://api.example.test';

interface Endpoint {
  type: string;
  path: string;
  method: string;
}

const ENDPOINTS: Record<string, Endpoint[]> = {
  chat: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
  tts: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
  asr: [{ type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' }],
};

interface FixtureUnits {
  characters?: number;
  audio_seconds?: number;
  images?: number;
  video_seconds?: number;
}

interface FixtureCache {
  creation_tokens?: number;
  read_tokens?: number;
}

interface FixtureDetail {
  resource_id?: number;
  resource_slug?: string;
  upstream_resource?: string;
  error?: string;
  stream_error?: boolean | number;
  protocol?: string;
  cache?: FixtureCache;
  units?: FixtureUnits;
  usage_estimated?: number;
  cost_unknown?: number;
  modelName?: string;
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
  inputTokens?: number;
  outputTokens?: number;
  isStream?: boolean;
  detail?: FixtureDetail;
}

interface PricingInput {
  enabled?: boolean;
  mode?: string;
  inputPrice?: string;
  outputPrice?: string;
  cacheWritePrice?: string;
  cacheReadPrice?: string;
  requestPrice?: string;
  multiplier?: string;
  unit?: string;
  unitPrice?: string;
  expression?: string;
}

interface CreateAiResourceInput {
  slug: string;
  name: string;
  modelType?: string;
  pricing?: PricingInput;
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
}

interface RichResourceIds {
  usage: ResourceRef;
  perRequest: ResourceRef;
  tts: ResourceRef;
  asr: ResourceRef;
  unpriced: ResourceRef;
  removed: ResourceRef;
}

interface DatasetCase {
  id: string;
  range: string;
  tz: number;
}

interface Dataset {
  name: string;
  seed: (deps: CharacterizationDeps) => unknown;
  cases: DatasetCase[];
}

type RowPair = [createdAt: string, extra: AccessLogInput];

/** 清空日志与资源，并重置自增序列，让资源 id 不受用例执行顺序影响。 */
export function resetData({
  db,
  flushAccessLogs,
}: Pick<CharacterizationDeps, 'db' | 'flushAccessLogs'>): void {
  flushAccessLogs();
  db.exec('DELETE FROM access_logs; DELETE FROM resources;');
  db.exec("DELETE FROM sqlite_sequence WHERE name IN ('access_logs', 'resources');");
}

function createAiResource(
  deps: CharacterizationDeps,
  { slug, name, modelType = 'chat', pricing }: CreateAiResourceInput,
): ResourceRef {
  const normalized = deps.normalizeResourceInput({
    name,
    slug,
    kind: 'ai_model',
    ai: {
      modelType,
      endpoints: ENDPOINTS[modelType],
      baseUrl: AI_BASE_URL,
      model: `${slug}-model`,
      auth: 'none',
      ...(pricing === undefined ? {} : { pricing }),
    },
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
    targetName: 's41-订阅',
    slug: 's41-sub',
    variant: '',
    method: 'GET',
    path: '/s/s41-sub',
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
    targetName: 's41-聚合',
    slug: 's41-agg',
    method: 'POST',
    path: '/cc/s41-agg/v1/messages',
    status: 200,
    bytes: 200,
    durationMs: 300,
    model: 's41-model',
    firstByteMs: 100,
    ...row,
  });
}

function seedRichResources(deps: CharacterizationDeps): RichResourceIds {
  const usage = createAiResource(deps, {
    slug: 's41-usage',
    name: '渠道甲',
    pricing: {
      enabled: true,
      mode: 'usage',
      inputPrice: '3',
      outputPrice: '15',
      cacheWritePrice: '3.75',
      cacheReadPrice: '0.3',
      requestPrice: '0.001',
      multiplier: '1.5',
    },
  });
  const perRequest = createAiResource(deps, {
    slug: 's41-per-request',
    name: '渠道乙',
    pricing: { enabled: true, mode: 'per_request', requestPrice: '0.07', multiplier: '2' },
  });
  const tts = createAiResource(deps, {
    slug: 's41-tts',
    name: '渠道丙',
    modelType: 'tts',
    pricing: { enabled: true, mode: 'per_unit', unit: 'characters', unitPrice: '0.015' },
  });
  const asr = createAiResource(deps, {
    slug: 's41-asr',
    name: '渠道戊',
    modelType: 'asr',
    pricing: { enabled: true, mode: 'per_unit', unit: 'audio_seconds', unitPrice: '0.006' },
  });
  const unpriced = createAiResource(deps, { slug: 's41-unpriced', name: '渠道丁' });
  const removed = createAiResource(deps, { slug: 's41-removed', name: '待删渠道' });
  return { usage, perRequest, tts, asr, unpriced, removed };
}

function seedRichPlain(deps: CharacterizationDeps): void {
  const rows: RowPair[] = [
    ['2026-03-01T03:10:00.000Z', { variant: 'clash', bytes: 1200 }],
    ['2026-03-01T01:20:00.000Z', { variant: 'clash', bytes: 800, status: 404 }],
    ['2026-02-28T22:40:00.000Z', { variant: 'singbox', bytes: 640 }],
    ['2026-02-28T09:15:00.000Z', { kind: 'rules', targetId: 2, slug: 's41-rules', status: 502 }],
    ['2026-02-27T12:00:00.000Z', { kind: 'tvbox', targetId: 3, slug: 's41-tvbox', bytes: 4096 }],
    ['2026-02-25T06:45:00.000Z', { kind: 'rules', targetId: 2, slug: 's41-rules', bytes: 50 }],
    ['2026-02-10T08:00:00.000Z', { kind: 'booksource', targetId: 4, slug: 's41-book' }],
    ['2026-02-03T16:30:00.000Z', { variant: 'clash', bytes: 333 }],
  ];
  for (const [createdAt, extra] of rows) plainRow(deps, { createdAt, ...extra });
}

/* 渠道甲（usage）的对话行：缓存、OpenAI 协议、count_tokens、slug 归属。 */
function richUsageChatRows(id: number): RowPair[] {
  return [
    [
      '2026-03-01T02:50:00.000Z',
      {
        inputTokens: 1000,
        outputTokens: 500,
        firstByteMs: 120,
        detail: { resource_id: id, cache: { creation_tokens: 50, read_tokens: 30 } },
      },
    ],
    [
      '2026-03-01T00:05:00.000Z',
      {
        path: '/cc/s41-agg/v1/chat/completions',
        isStream: true,
        inputTokens: 2000,
        outputTokens: 300,
        firstByteMs: 0,
        detail: { resource_id: id, protocol: 'openai', cache: { read_tokens: 500 } },
      },
    ],
    [
      '2026-02-28T23:30:00.000Z',
      {
        path: '/cc/s41-agg/v1/messages/count_tokens',
        inputTokens: 9999,
        detail: { resource_id: id },
      },
    ],
    [
      '2026-02-28T18:10:00.000Z',
      {
        inputTokens: 100,
        outputTokens: 50,
        firstByteMs: 80,
        detail: { resource_slug: 's41-usage' },
      },
    ],
  ];
}

/* 渠道甲的边缘行：5xx、流式中途错误、GET、429、窗口外的旧记录。 */
function richUsageEdgeRows(id: number): RowPair[] {
  return [
    ['2026-02-28T12:20:00.000Z', { status: 500, detail: { resource_id: id, error: 'upstream' } }],
    [
      '2026-02-28T07:40:00.000Z',
      {
        isStream: true,
        inputTokens: 70,
        outputTokens: 7,
        detail: { resource_id: id, stream_error: 1 },
      },
    ],
    [
      '2026-02-28T06:25:00.000Z',
      { method: 'GET', path: '/cc/s41-agg/v1/models', detail: { resource_id: id } },
    ],
    ['2026-02-26T10:00:00.000Z', { status: 429, detail: { resource_id: id } }],
    [
      '2026-02-09T05:00:00.000Z',
      { inputTokens: 10, outputTokens: 10, detail: { resource_id: id } },
    ],
  ];
}

function seedRichUsageRows(deps: CharacterizationDeps, ids: RichResourceIds): void {
  const rows = [...richUsageChatRows(ids.usage.id), ...richUsageEdgeRows(ids.usage.id)];
  for (const [createdAt, extra] of rows) aiRow(deps, { createdAt, ...extra });
}

function seedRichChannelRows(deps: CharacterizationDeps, ids: RichResourceIds): void {
  const rows: RowPair[] = [
    [
      '2026-03-01T03:05:00.000Z',
      {
        model: 'model-b',
        path: '/cc/s41-agg/v1/chat/completions',
        inputTokens: 40,
        outputTokens: 4,
        detail: { resource_id: ids.perRequest.id },
      },
    ],
    [
      '2026-02-27T03:05:00.000Z',
      {
        model: 'model-b',
        path: '/cc/s41-agg/v1/chat/completions',
        inputTokens: 60,
        outputTokens: 6,
        detail: { resource_id: ids.perRequest.id },
      },
    ],
    [
      '2026-03-01T02:35:00.000Z',
      {
        model: 'model-d',
        inputTokens: 11,
        outputTokens: 1,
        detail: { resource_id: ids.unpriced.id },
      },
    ],
    [
      '2026-02-28T21:35:00.000Z',
      {
        model: 'model-d',
        inputTokens: 22,
        outputTokens: 2,
        detail: { resource_id: ids.unpriced.id },
      },
    ],
    [
      '2026-02-28T15:00:00.000Z',
      {
        model: 'model-x',
        inputTokens: 5,
        outputTokens: 5,
        detail: { resource_id: ids.removed.id, upstream_resource: '已删渠道' },
      },
    ],
    ['2026-02-28T14:00:00.000Z', { model: 'model-u', inputTokens: 3, outputTokens: 3 }],
  ];
  for (const [createdAt, extra] of rows) aiRow(deps, { createdAt, ...extra });
}

function seedRichUnitRows(deps: CharacterizationDeps, ids: RichResourceIds): void {
  const rows: RowPair[] = [
    [
      '2026-03-01T01:45:00.000Z',
      {
        model: 'tts-1',
        path: '/cc/s41-agg/v1/audio/speech',
        detail: { resource_id: ids.tts.id, units: { characters: 1200 } },
      },
    ],
    [
      '2026-02-28T10:45:00.000Z',
      {
        model: 'tts-1',
        path: '/cc/s41-agg/v1/audio/speech',
        detail: { resource_id: ids.tts.id, units: { characters: 300 }, usage_estimated: 1 },
      },
    ],
    [
      '2026-03-01T00:45:00.000Z',
      {
        model: 'asr-1',
        path: '/cc/s41-agg/v1/audio/transcriptions',
        detail: { resource_id: ids.asr.id, units: { audio_seconds: 12.5 } },
      },
    ],
    [
      '2026-02-28T11:15:00.000Z',
      {
        model: 'asr-1',
        path: '/cc/s41-agg/v1/audio/transcriptions',
        detail: { resource_id: ids.asr.id, cost_unknown: 1 },
      },
    ],
    [
      '2026-02-28T16:20:00.000Z',
      {
        model: 'img-1',
        path: '/cc/s41-agg/v1/images/generations',
        detail: { upstream_resource: '历史图片渠道', units: { images: 2 } },
      },
    ],
    [
      '2026-02-28T17:20:00.000Z',
      {
        model: 'video-1',
        path: '/cc/s41-agg/v1/videos',
        detail: { modelName: 's41-video-name', units: { video_seconds: 4.5 } },
      },
    ],
  ];
  for (const [createdAt, extra] of rows) aiRow(deps, { createdAt, ...extra });
}

/*
 * 一条 detail 非 JSON 的历史脏行（默认 'not-json'；传 '{}' 作缺字段对照）。
 * FIX-1 起非法 detail 按缺字段统计，两者输出必须一致。
 */
export function insertDirtyAiRow({ db }: { db: Database }, detail: string = 'not-json'): void {
  db.prepare(
    `INSERT INTO access_logs
      (created_at, kind, target_type, target_id, target_name, slug, variant,
       method, path, status, bytes, duration_ms, ip, user_agent,
       model, upstream_model, input_tokens, output_tokens, is_stream, first_byte_ms,
       detail)
     VALUES (?, 'ai', 'ai', NULL, 's41-聚合', 's41-agg', '', 'POST', ?, 200, 10, 5, '', '',
             'model-dirty', '', 8, 2, 0, 50, ?)`,
  ).run('2026-02-28T13:00:00.000Z', '/cc/s41-agg/v1/messages', detail);
}

function seedRich(deps: CharacterizationDeps): RichResourceIds {
  const ids = seedRichResources(deps);
  deps.db.prepare('DELETE FROM resources WHERE id = ?').run(ids.removed.id);
  seedRichPlain(deps);
  seedRichUsageRows(deps, ids);
  seedRichChannelRows(deps, ids);
  seedRichUnitRows(deps, ids);
  deps.flushAccessLogs();
  return ids;
}

/* 各档 since（见 test-plan §2.3）；每个都放 since-1ms（不计入）与正好 since（计入）。 */
const BOUNDARY_SINCE = [
  '2026-02-28T04:00:00.000Z',
  '2026-02-23T00:00:00.000Z',
  '2026-02-22T16:00:00.000Z',
  '2026-02-22T05:00:00.000Z',
  '2026-01-31T00:00:00.000Z',
  '2026-01-30T16:00:00.000Z',
  '2026-01-30T05:00:00.000Z',
];

const BOUNDARY_EXTRA = [
  '2026-03-01T03:30:00.000Z',
  '2026-03-01T04:30:00.000Z',
  '2026-02-28T20:00:00.000Z',
  '2026-03-01T02:00:00.000Z',
  '2026-03-01T01:59:59.999Z',
];

function seedBoundary(deps: CharacterizationDeps): void {
  const times = [];
  for (const since of BOUNDARY_SINCE) {
    times.push(new Date(Date.parse(since) - 1).toISOString(), since);
  }
  times.push(...BOUNDARY_EXTRA);
  times.forEach((createdAt, index) => {
    plainRow(deps, { createdAt, bytes: 10 + index, variant: `b${index % 3}` });
    aiRow(deps, { createdAt, inputTokens: 1000 + index, outputTokens: index });
  });
  deps.flushAccessLogs();
}

function seedSinglePlain(deps: CharacterizationDeps): void {
  plainRow(deps, { createdAt: '2026-03-01T01:10:00.000Z', bytes: 512, variant: 'clash' });
  deps.flushAccessLogs();
}

function seedSingleAi(deps: CharacterizationDeps): void {
  const ids = seedRichResources(deps);
  aiRow(deps, {
    createdAt: '2026-03-01T01:10:00.000Z',
    inputTokens: 1234,
    outputTokens: 567,
    detail: { resource_id: ids.usage.id, cache: { creation_tokens: 10, read_tokens: 20 } },
  });
  deps.flushAccessLogs();
}

/* 14 组 target/variant/model；相邻两组请求数并列，target/variant 的 bytes 不同。 */
function seedTop12(deps: CharacterizationDeps): void {
  for (let group = 0; group < 14; group += 1) {
    const requests = 14 - Math.floor(group / 2);
    for (let n = 0; n < requests; n += 1) {
      const createdAt = new Date(NOW - (group * 60 + n + 5) * 60_000).toISOString();
      plainRow(deps, {
        createdAt,
        targetId: group + 1,
        targetName: `s41-目标${group}`,
        slug: `s41-t${group}`,
        variant: `v${group}`,
        bytes: 100 + group,
      });
      aiRow(deps, { createdAt, model: `m-${String.fromCharCode(110 - group)}`, inputTokens: 1 });
    }
  }
  deps.flushAccessLogs();
}

function seedExpression(deps: CharacterizationDeps): void {
  const resource = createAiResource(deps, {
    slug: 's41-expr',
    name: '表达式渠道',
    pricing: {
      enabled: true,
      mode: 'expression',
      expression: 'weekday >= 1 && weekday <= 5 && !holiday ? fixed(0.02) : fixed(0.01)',
    },
  });
  const times = [
    '2026-02-27T04:00:00.000Z',
    '2026-02-28T04:00:00.000Z',
    '2026-02-12T04:00:00.000Z',
  ];
  for (const createdAt of times) {
    aiRow(deps, {
      createdAt,
      inputTokens: 100,
      outputTokens: 10,
      detail: { resource_id: resource.id },
    });
  }
  deps.flushAccessLogs();
}

function crossCases(prefix: string): DatasetCase[] {
  return RANGES.flatMap((range) =>
    TZS.map((tz) => ({ id: `${prefix}/${range}/${tz}`, range, tz })),
  );
}

/* 按书写顺序串行执行；资源 id 由 resetData 重置序列后的插入顺序决定。 */
export const DATASETS: Dataset[] = [
  {
    name: 'rich',
    seed: seedRich,
    cases: [
      ...crossCases('rich'),
      { id: 'rich/24h/330', range: '24h', tz: 330 },
      { id: 'rich/24h/-330', range: '24h', tz: -330 },
    ],
  },
  { name: 'empty', seed: () => {}, cases: crossCases('empty') },
  {
    name: 'single-plain',
    seed: seedSinglePlain,
    cases: [
      { id: 'single/plain/24h/0', range: '24h', tz: 0 },
      { id: 'single/plain/7d/480', range: '7d', tz: 480 },
    ],
  },
  {
    name: 'single-ai',
    seed: seedSingleAi,
    cases: [
      { id: 'single/ai/24h/0', range: '24h', tz: 0 },
      { id: 'single/ai/7d/480', range: '7d', tz: 480 },
    ],
  },
  { name: 'boundary', seed: seedBoundary, cases: crossCases('boundary') },
  { name: 'top12', seed: seedTop12, cases: [{ id: 'top12/24h/0', range: '24h', tz: 0 }] },
  {
    name: 'expression',
    seed: seedExpression,
    cases: [
      { id: 'expression/7d/480', range: '7d', tz: 480 },
      { id: 'expression/30d/0', range: '30d', tz: 0 },
    ],
  },
];
