/*
 * B5a 服务装配（组合根专用）：3.0 网关 runtime + 访问日志 writer + `/ai` 分发器。
 * 只使用 initDb 连接、平台 crypto、注入 fetch/clock/通知 seam；不生成 secret.key。
 */
import path from 'node:path';
import { inspectSecretKeyFile } from '../platform/crypto.js';
import { createB5aGatewayRuntime } from '../modules/b5a/gateway/runtime.js';
import type { B5aTimeoutOverrides } from '../modules/b5a/gateway/runtime.js';
import { createCcAccessLogWriter } from '../modules/b5a/gateway/access-log.js';
import { createCcDispatcher } from '../modules/b5a/gateway/dispatch.js';
import { createB5aAiChatService } from '../modules/b5a/ai-chat/service.js';
import { createSamplingService } from '../modules/ai-gateway/sampling/service.js';
import { outboundFetch } from '../infra/outbound-http.js';
import type { PlatformDatabase } from '../types/db.js';

type B5aCryptoPort = NonNullable<Parameters<typeof createB5aGatewayRuntime>[0]>['crypto'];
type RuntimeFetchImpl = typeof outboundFetch;
type SettingGetterPort = NonNullable<Parameters<typeof createB5aGatewayRuntime>[0]>['getSetting'];
type LoadHolidayCalendarPort = NonNullable<
  Parameters<typeof createB5aGatewayRuntime>[0]
>['loadHolidayCalendar'];
type QuotaStatePort = NonNullable<Parameters<typeof createCcDispatcher>[0]>['quotaState'];
type SettingsServicePort = NonNullable<
  Parameters<typeof createB5aAiChatService>[0]
>['settingsService'];
type SubscriptionsPort = NonNullable<Parameters<typeof createB5aAiChatService>[0]>['subscriptions'];
type NotifyFailureFn = NonNullable<Parameters<typeof createB5aGatewayRuntime>[0]>['notifyFailure'];
type NotificationDeliveryPort = NotifyFailureFn | { handle?: NotifyFailureFn } | null;

function resolveKeyPath(keyPath: string, dataDir: string): string {
  if (keyPath) return keyPath;
  return dataDir ? path.join(dataDir, 'secret.key') : '';
}

function loadSecretKey(keyPath: string): Buffer | null {
  if (!keyPath) return null;
  const state = inspectSecretKeyFile(keyPath);
  return state.present && state.valid ? state.key : null;
}

/** 组合根传递的 B5a 选项（runtime-services 组装后原样读取）。 */
export interface B5aAppOptions {
  dataDir?: string;
  keyPath?: string;
  fetchImpl?: RuntimeFetchImpl;
  b5aClock?: (() => number) | null;
  b3cClock?: (() => number) | null;
  b5aGetSetting?: SettingGetterPort;
  notificationDelivery?: NotificationDeliveryPort;
  b5aSecretKey?: string | Buffer | null;
  b5aSamplingRandom?: (() => number) | null;
  b5aSamplingSink?: unknown;
  b5aSamplingStore?: unknown;
  b5aTimeouts?: B5aTimeoutOverrides | null;
}

interface CreateB5aFromAppOptions {
  db?: PlatformDatabase;
  options?: B5aAppOptions;
  crypto?: B5aCryptoPort;
  settingsService?: SettingsServicePort;
  subscriptions?: SubscriptionsPort;
  loadHolidayCalendar?: LoadHolidayCalendarPort;
  quotaState?: QuotaStatePort;
}

export function createB5aServicesFromApp({
  db,
  options = {},
  crypto,
  settingsService,
  subscriptions,
  loadHolidayCalendar,
  quotaState = null,
}: CreateB5aFromAppOptions) {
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
    timeouts: options.b5aTimeouts ?? null,
  });
}

interface GatewaySamplingOptions {
  db: PlatformDatabase;
  dataDir: string;
  clock: () => number;
  samplingRandom?: (() => number) | null;
  samplingSink?: unknown;
  samplingStore?: unknown;
}

function createGatewaySampling({
  db,
  dataDir,
  clock,
  samplingRandom,
  samplingSink,
  samplingStore,
}: GatewaySamplingOptions) {
  return createSamplingService({
    db,
    dataDir,
    now: clock,
    random: samplingRandom,
    sink: samplingSink,
    sampleStore: samplingStore,
  } as Parameters<typeof createSamplingService>[0]);
}

interface CreateB5aOptions {
  db?: PlatformDatabase;
  dataDir?: string;
  keyPath?: string;
  crypto?: B5aCryptoPort | null;
  fetchImpl?: RuntimeFetchImpl;
  clock?: () => number;
  getSetting?: SettingGetterPort;
  notificationDelivery?: NotificationDeliveryPort;
  secretKey?: string | Buffer | null;
  settingsService?: SettingsServicePort;
  subscriptions?: SubscriptionsPort;
  loadHolidayCalendar?: LoadHolidayCalendarPort;
  quotaState?: QuotaStatePort;
  samplingRandom?: (() => number) | null;
  samplingSink?: unknown;
  samplingStore?: unknown;
  timeouts?: B5aTimeoutOverrides | null;
}

export function createB5aServices(options: CreateB5aOptions = {}) {
  const { db } = options;
  if (!db) throw new Error('createB5aServices 需要 db');
  const bundle = buildB5aBundle({ ...options, db });
  return {
    ...bundle,
    // 关停先 flush 访问日志队列（dispose 内含 flush + 终态直写），再停采样；flush 失败不阻塞。
    dispose: () => {
      try {
        bundle.accessLogWriter.dispose();
      } catch {
        /* flush 失败不阻塞采样停止 */
      }
      bundle.sampling.dispose();
    },
  };
}

/** 组合根已确认 db 非空后的装配选项（运行期字段与 CreateB5aOptions 相同）。 */
interface ConnectedB5aOptions extends CreateB5aOptions {
  db: PlatformDatabase;
}

type SamplingHooksPort = NonNullable<Parameters<typeof createCcDispatcher>[0]>['sampling'];
type DispatcherRuntimePort = Parameters<typeof createCcDispatcher>[0]['runtime'];
type DispatcherAccessLogPort = Parameters<typeof createCcDispatcher>[0]['accessLogWriter'];
type AiChatRuntimePort = NonNullable<Parameters<typeof createB5aAiChatService>[0]>['runtime'];

/** 边界：采样服务 begin 在关闭采样时返回 null，dispatcher seam 声明非空；运行期同一对象。 */
function createGatewayDispatcher(
  runtime: DispatcherRuntimePort,
  accessLogWriter: DispatcherAccessLogPort,
  quotaState: QuotaStatePort,
  sampling: ReturnType<typeof createGatewaySampling>,
) {
  return createCcDispatcher({
    runtime,
    accessLogWriter,
    quotaState,
    sampling: sampling as SamplingHooksPort,
  });
}

/** 边界：AI 助手 toolData seam 以 unknown 形参声明，运行期同一网关 runtime。 */
function asAiChatRuntime(runtime: ReturnType<typeof createBundleRuntime>): AiChatRuntimePort {
  return runtime as AiChatRuntimePort;
}

interface BundleRuntimeOptions {
  db: PlatformDatabase;
  crypto: B5aCryptoPort | null;
  fetchImpl: RuntimeFetchImpl;
  clock: () => number;
  getSetting: SettingGetterPort;
  notificationDelivery: NotificationDeliveryPort;
  secretKey: string | null;
  loadHolidayCalendar: LoadHolidayCalendarPort;
  timeouts: B5aTimeoutOverrides | null;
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
  timeouts,
}: BundleRuntimeOptions) {
  return createB5aGatewayRuntime({
    db,
    // 网关 runtime 的 crypto seam 为可选（缺失时自身 fail-closed 抛错）；
    // null/undefined 在 `if (!crypto ...)` 处同为 falsy，语义不变。
    crypto: crypto ?? undefined,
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
    timeouts,
  });
}

function resolveRuntimeSecret(
  secretKey: string | Buffer | null | undefined,
  keyPath: string,
  dataDir: string,
) {
  return secretKey !== undefined ? secretKey : loadSecretKey(resolveKeyPath(keyPath, dataDir));
}

function buildB5aBundle(options: ConnectedB5aOptions) {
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
    timeouts = null,
  } = options;
  const runtime = createBundleRuntime({
    db,
    crypto,
    fetchImpl,
    clock,
    getSetting,
    notificationDelivery,
    secretKey: resolveRuntimeSecret(secretKey, keyPath, dataDir) as string | null,
    loadHolidayCalendar,
    timeouts: timeouts ?? null,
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
  const dispatcher = createGatewayDispatcher(runtime, accessLogWriter, quotaState, sampling);
  const aiChat = createB5aAiChatService({
    db,
    runtime: asAiChatRuntime(runtime),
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
