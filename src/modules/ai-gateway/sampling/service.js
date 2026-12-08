/*
 * AI 请求采样服务（4.11.0）：配置单例 + 采样决策 + 仓储/清理编排。
 * - 默认关闭；关闭时不查询也不写入样本表，决策只读内存配置。
 * - 决策在鉴权后、真正发往上游前做；比例随机源与写入 sink 均可注入。
 * - 写入失败/超限由 collector 吞掉，只丢样本。
 */
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger } from '../../../infra/logger.js';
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

function updateConfig(configStore, input) {
  const checked = validateSamplingUpdate(input);
  if (!checked.ok) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: checked.fieldErrors,
    });
  }
  return configStore.save(checked.value);
}

function beginSample({ configStore, insert, rollRandom, now }, context) {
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

function listSamples({ configStore, store, now }, query) {
  const config = configStore.read();
  return store.list(query, {
    now: now(),
    retentionHours: config.retentionHours,
    maxTotal: config.maxTotal || SAMPLING_TOTAL_LIMIT,
  });
}

function runRetention({ configStore, store, now }) {
  const config = configStore.read();
  return runSamplingRetention({
    store,
    now: now(),
    retentionHours: config.retentionHours,
    maxTotal: config.maxTotal || SAMPLING_TOTAL_LIMIT,
    log: logger,
  });
}

function createSamplingApi(deps) {
  const { configStore, store } = deps;
  return {
    readConfig: () => configStore.read(),
    updateConfig: (input) => updateConfig(configStore, input),
    begin: (context) => beginSample(deps, context),
    list: (query) => listSamples(deps, query),
    get: (id) => store.get(id),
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
} = {}) {
  if (!db) throw new Error('采样服务需要数据库连接');
  const configStore = createSamplingConfig({ db });
  const store = sampleStore || createSampleStore({ db, dataDir, logger });
  const rollRandom = typeof random === 'function' ? random : Math.random;
  const insert =
    typeof sink === 'function' ? sink : (record, limits) => store.insert(record, limits);
  // 组合根把未注入的 seam 归一为 null；rollRandom 已兜底为 Math.random。
  return createSamplingApi({ configStore, store, insert, rollRandom, now: () => now() });
}

export { SAMPLING_DEFAULTS, SAMPLING_TOTAL_LIMIT };
