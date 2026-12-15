/*
 * AI 请求采样服务（4.11.0）：配置单例 + 采样决策 + 仓储/清理编排。
 * - 默认关闭；关闭时不查询也不写入样本表，决策只读内存配置。
 * - 决策在鉴权后、真正发往上游前做；比例随机源与写入 sink 均可注入。
 * - 写入失败/超限由 collector 吞掉，只丢样本。
 */
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger } from '../../../infra/logger.js';
import type { PlatformDatabase } from '../../../types/db.js';
import {
  SAMPLING_DEFAULTS,
  SAMPLING_TOTAL_LIMIT,
  createSamplingConfig,
  validateSamplingUpdate,
} from './config.js';
import { createSampleCollector } from './collector.js';
import { endpointTypeOf, protocolOf } from './record.js';
import { runSamplingRetention } from './retention.js';
import { createSampleStore } from './store.js';

const logger = moduleLogger('ai-sampling');

interface SamplingConfigValues {
  enabled: boolean;
  ratioPercent: number;
  maxPerHour: number;
  retentionHours: number;
}

interface SamplingConfigView extends SamplingConfigValues {
  maxTotal: number;
}

interface ConfigStore {
  read(): SamplingConfigView;
  save(value: SamplingConfigValues): SamplingConfigView;
}

interface SamplingLimits {
  maxPerHour: number;
  maxTotal: number;
  now?: number;
}

interface SamplingListOptions {
  now?: number;
  retentionHours?: number;
  maxTotal?: number;
}

interface SamplingRecordRow {
  createdAt: string;
  [column: string]: string | number;
}

type SamplingSink = (record: SamplingRecordRow, limits: SamplingLimits) => unknown;

interface SampleListResult {
  items: unknown[];
  pagination: unknown;
  meta: unknown;
}

/** 仓储注入 seam：只调用服务编排需要的方法。 */
interface SamplingStoreApi {
  insert(record: SamplingRecordRow, limits: SamplingLimits): unknown;
  list(query: unknown, options?: SamplingListOptions): SampleListResult;
  get(id: unknown, options?: SamplingListOptions): unknown;
  clear(): unknown;
  deleteExpired(options: SamplingListOptions): unknown;
  dispose?(): unknown;
}

/** collector 注入 seam（与 dispatcher 的 SamplingCollector 契约一致）。 */
interface SamplingCollectorApi {
  attach(res: unknown): void;
  setRequestBody(body: unknown): void;
  setSampleFields(fields: unknown): void;
  setUsage(usage: unknown): void;
  finalize(res: unknown, aborted: boolean): void;
}

/**
 * 对外服务契约：begin 在关闭采样时运行期返回 null，但 dispatcher seam 声明非空，
 * 由组合根按既有契约使用（该对象在采样开启时才 attach）。
 */
interface SamplingServiceApi {
  readConfig(): SamplingConfigView;
  updateConfig(input: unknown): SamplingConfigView;
  begin(context: Record<string, unknown>): SamplingCollectorApi;
  list(query: unknown): SampleListResult;
  get(id: unknown): unknown;
  clear(): unknown;
  runRetention(): number;
  dispose(): unknown;
}

interface SamplingServiceOptions {
  db?: PlatformDatabase;
  dataDir?: string;
  now?: () => number;
  random?: (() => number) | null;
  sink?: unknown;
  sampleStore?: unknown;
}

interface ConfigDeps {
  configStore: ConfigStore;
}

interface BeginDeps extends ConfigDeps {
  insert: SamplingSink;
  rollRandom: () => number;
  now: () => number;
}

interface ListDeps extends ConfigDeps {
  store: SamplingStoreApi;
  now: () => number;
}

interface ApiDeps extends BeginDeps, ListDeps {
  store: SamplingStoreApi;
}

function updateConfig(configStore: ConfigStore, input: unknown) {
  const checked = validateSamplingUpdate(input);
  // `=== false` 与 `!checked.ok` 运行期等价；两种 tsconfig（strict/非 strictNullChecks）都能收窄。
  if (checked.ok === false) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: checked.fieldErrors,
    });
  }
  return configStore.save(checked.value);
}

function beginSample(
  { configStore, insert, rollRandom, now }: BeginDeps,
  context: Record<string, unknown>,
): SamplingCollectorApi | null {
  const config = configStore.read();
  if (!config.enabled) return null;
  const endpointType = endpointTypeOf(context.rest, String(context.method || '').toUpperCase());
  if (!endpointType) return null;
  if (rollRandom() * 100 >= config.ratioPercent) return null;
  const collector = createSampleCollector({
    requestId: context.requestId,
    aggregateId: context.aggregateId,
    aggregateName: context.aggregateName,
    endpointType,
    protocol: protocolOf(endpointType),
    tracker: context.tracker,
    sink: insert,
    limits: {
      maxPerHour: config.maxPerHour,
      maxTotal: config.maxTotal || SAMPLING_TOTAL_LIMIT,
      now: now(),
    },
    clock: now,
  });
  collector.attach(context.res);
  return collector;
}

function listSamples({ configStore, store, now }: ListDeps, query: unknown) {
  const config = configStore.read();
  return store.list(query, {
    now: now(),
    retentionHours: config.retentionHours,
    maxTotal: config.maxTotal || SAMPLING_TOTAL_LIMIT,
  });
}

function getSample({ configStore, store, now }: ListDeps, id: unknown) {
  const config = configStore.read();
  return store.get(id, { now: now(), retentionHours: config.retentionHours });
}

function runRetention({ configStore, store, now }: ListDeps) {
  const config = configStore.read();
  return runSamplingRetention({
    store,
    now: now(),
    retentionHours: config.retentionHours,
    maxTotal: config.maxTotal || SAMPLING_TOTAL_LIMIT,
    log: logger,
  });
}

function createSamplingApi(deps: ApiDeps) {
  const { configStore, store } = deps;
  return {
    readConfig: () => configStore.read(),
    updateConfig: (input: unknown) => updateConfig(configStore, input),
    begin: (context: Record<string, unknown>) => beginSample(deps, context),
    list: (query: unknown) => listSamples(deps, query),
    get: (id: unknown) => getSample(deps, id),
    clear: () => store.clear(),
    runRetention: () => runRetention(deps),
    dispose: () => store.dispose?.(),
  };
}

export function createSamplingService({
  db,
  dataDir = '',
  now = Date.now,
  random = Math.random,
  sink = null,
  sampleStore = null,
}: SamplingServiceOptions = {}) {
  if (!db) throw new Error('采样服务需要数据库连接');
  const configStore = createSamplingConfig({ db });
  // 边界：sampleStore 为注入 seam（未注入时用真实仓储），运行期同一对象。
  const store = (sampleStore || createSampleStore({ db, dataDir, logger })) as SamplingStoreApi;
  const rollRandom = typeof random === 'function' ? random : Math.random;
  // 边界：sink 为注入 seam；仅接受函数，非函数时回落到真实仓储写入。
  const insert: SamplingSink =
    typeof sink === 'function'
      ? (sink as SamplingSink)
      : (record, limits) => store.insert(record, limits);
  // 组合根把未注入的 seam 归一为 null；rollRandom 已兜底为 Math.random。
  // 返回对象契约见 SamplingServiceApi（begin 的 null 由 dispatcher seam 既有约定承载）。
  return createSamplingApi({
    configStore,
    store,
    insert,
    rollRandom,
    now: () => now(),
  }) as SamplingServiceApi;
}

export { SAMPLING_DEFAULTS, SAMPLING_TOTAL_LIMIT };
