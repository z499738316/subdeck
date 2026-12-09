/*
 * B5a 服务装配（组合根专用）：3.0 网关 runtime + 访问日志 writer + `/ai` 分发器。
 * 只使用 initDb 连接、平台 crypto、注入 fetch/clock/通知 seam；不生成 secret.key。
 */
import path from 'node:path';
import { inspectSecretKeyFile } from '../platform/crypto.js';
import { createB5aGatewayRuntime } from '../modules/b5a/gateway/runtime.js';
import { createCcAccessLogWriter } from '../modules/b5a/gateway/access-log.js';
import { createCcDispatcher } from '../modules/b5a/gateway/dispatch.js';
import { createB5aAiChatService } from '../modules/b5a/ai-chat/service.js';
import { createSamplingService } from '../modules/ai-gateway/sampling/service.js';
import { outboundFetch } from '../infra/outbound-http.js';

function resolveKeyPath(keyPath, dataDir) {
  if (keyPath) return keyPath;
  return dataDir ? path.join(dataDir, 'secret.key') : '';
}

function loadSecretKey(keyPath) {
  if (!keyPath) return null;
  const state = inspectSecretKeyFile(keyPath);
  return state.present && state.valid ? state.key : null;
}

export function createB5aServicesFromApp({
  db,
  options = {},
  crypto,
  settingsService,
  subscriptions,
  loadHolidayCalendar,
  quotaState = null,
}) {
  return createB5aServices({
    db,
    dataDir: options.dataDir,
    keyPath: options.keyPath,
    crypto,
    fetchImpl: options.fetchImpl,
    clock: options.b5aClock ?? options.b3cClock ?? Date.now,
    getSetting: options.b5aGetSetting ?? null,
    notificationDelivery: options.notificationDelivery,
    secretKey: options.b5aSecretKey,
    settingsService,
    subscriptions,
    loadHolidayCalendar,
    quotaState,
    samplingRandom: options.b5aSamplingRandom,
    samplingSink: options.b5aSamplingSink,
    samplingStore: options.b5aSamplingStore,
  });
}

function createGatewaySampling({
  db,
  dataDir,
  clock,
  samplingRandom,
  samplingSink,
  samplingStore,
}) {
  return createSamplingService({
    db,
    dataDir,
    now: clock,
    random: samplingRandom,
    sink: samplingSink,
    sampleStore: samplingStore,
  });
}

export function createB5aServices(options = {}) {
  if (!options.db) throw new Error('createB5aServices 需要 db');
  const bundle = buildB5aBundle(options);
  return { ...bundle, dispose: () => bundle.sampling.dispose() };
}

function createBundleRuntime({
  db,
  crypto,
  fetchImpl,
  clock,
  getSetting,
  notificationDelivery,
  secretKey,
  loadHolidayCalendar,
}) {
  return createB5aGatewayRuntime({
    db,
    crypto,
    fetchImpl,
    now: clock,
    getSetting,
    notifyFailure:
      typeof notificationDelivery === 'function'
        ? notificationDelivery
        : typeof notificationDelivery?.handle === 'function'
          ? notificationDelivery.handle
          : null,
    secretKey,
    loadHolidayCalendar,
  });
}

function buildB5aBundle(options) {
  const {
    db,
    dataDir = '',
    keyPath = '',
    crypto = null,
    fetchImpl = outboundFetch,
    clock = Date.now,
    getSetting = null,
    notificationDelivery = null,
    secretKey = undefined,
    settingsService = null,
    subscriptions = null,
    loadHolidayCalendar = null,
    quotaState = null,
    samplingRandom = undefined,
    samplingSink = undefined,
    samplingStore = undefined,
  } = options;
  const secret =
    secretKey !== undefined ? secretKey : loadSecretKey(resolveKeyPath(keyPath, dataDir));
  const runtime = createBundleRuntime({
    db,
    crypto,
    fetchImpl,
    clock,
    getSetting,
    notificationDelivery,
    secretKey: secret,
    loadHolidayCalendar,
  });
  const accessLogWriter = createCcAccessLogWriter({ db, now: clock });
  const sampling = createGatewaySampling({
    db,
    dataDir,
    clock,
    samplingRandom,
    samplingSink,
    samplingStore,
  });
  const dispatcher = createCcDispatcher({ runtime, accessLogWriter, quotaState, sampling });
  const aiChat = createB5aAiChatService({
    db,
    runtime,
    settingsService,
    fetchImpl,
    clock,
    getSetting,
    subscriptions,
  });
  return {
    runtime,
    accessLogWriter,
    dispatcher,
    // 与 dispatcher 共用同一配额实例；管理端删除密钥/关闭配额时直接清理。
    quotaState: dispatcher.quotaState,
    sampling,
    aiChat,
  };
}
