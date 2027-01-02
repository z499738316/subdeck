/*
 * B6a Fastify 默认入口生命周期：
 * 启动顺序 initDb → 内嵌 Sub-Store → buildApp → ensureAdminPassword/TRUST_PROXY
 *          → PROXY_SOCKET → listen → 后台任务；
 * 关闭顺序 停任务 → 关 SSE（app.close）→ 停内嵌引擎 → flush 通知/VM → 关代理 socket
 *          → 关库 → exit(0)；总预算 5 秒，超时走强制清理（SIGKILL 子进程 + unlink socket）。
 * 启动失败/强制关闭与正常关闭共用同一清理链（B7-L1/L2），不得留下孤儿进程或 socket 文件。
 * 内嵌启动前注册早停钩子：启动等待期间收到 SIGINT/SIGTERM 也走同一清理链并 exit(0)。
 */
import fs from 'node:fs';
import { refreshTrustProxyHosts, TRUST_PROXY_HOST_REFRESH_MS } from '../../infra/client-ip.js';
import { startProxySocket } from '../../infra/proxy-socket.js';
import { stopEmbeddedSubStore, forceStopEmbeddedSubStore } from '../../infra/substore-embedded.js';
import { logBanner, logShutdownBanner, writeStartupLine } from '../../infra/banners.js';
import { internalErrorLogFields, moduleLogger } from '../../infra/logger.js';
import { flushVmMetricsOnShutdown } from '../vm-metrics/service.js';
import type { createBackgroundTasks } from './tasks.js';
import type { PlatformDatabase } from '../../types/db.js';

type BackgroundTasks = ReturnType<typeof createBackgroundTasks>;

const LOG_MODULE = 'b6a-lifecycle';
export const SHUTDOWN_FORCE_MS = 5000;
const NOTIFY_FLUSH_MS = 500;
// 通知关闭预算耗尽后，为同步中止在途任务并写入终态记录留出的固定余量。
const NOTIFY_SETTLE_GRACE_MS = 50;

interface TrustProxyReport {
  hosts: string[];
  unresolved: string[];
}

interface FastifyAppSeam {
  services: {
    authService?: { ensureAdminPassword?: (line: unknown) => unknown };
    settingsService?: { readAiConfig?: () => unknown };
  };
  server: { emit: (event: string, request: unknown, response: unknown) => unknown };
  listen: (options: { port: unknown; host: unknown }) => Promise<unknown>;
  close?: () => Promise<unknown>;
}

interface ProxySocketServerSeam {
  close?: () => unknown;
}

export interface ShutdownServicePort {
  backupAuto?: { shutdown?: (options?: { budgetMs?: number } | number) => unknown } | null;
  b3c?: { dispose?: (options?: { budgetMs?: number } | number) => unknown } | null;
  /** AI 工作台启动收敛（入口在 listen 之前调用；T8-05）。 */
  aiWorkbench?: {
    convergeAtStartup?: () => number;
    buildKnowledgeNow?: () => { ready: boolean };
  } | null;
}

interface ShutdownTasksPort {
  stopAll?: () => unknown;
  drain?: (options?: { budgetMs?: number } | number) => unknown;
}

interface ShutdownContext {
  app?: FastifyAppSeam | null;
  proxySocketServer?: ProxySocketServerSeam | null;
  proxySocket?: string | null;
  db?: PlatformDatabase | null;
  lifecycleLock?: { release(): void } | null;
  tasks?: ShutdownTasksPort | null;
  services?: ShutdownServicePort | null;
  notifier?: {
    flush?: (timeoutMs: number) => unknown;
    close?: (timeoutMs: number) => unknown;
  } | null;
  logger?: unknown;
  stopEmbedded?: (() => unknown) | null;
  flushVm?: (() => unknown) | null;
}

/** 启动/关闭链错误日志统一脱敏结构化字段（M2）：{name, message, code, requestId?}。 */
function logError(
  log: { error: (message: string, fields?: Record<string, unknown>) => void },
  message: string,
  err: unknown,
): void {
  log.error(message, { ...internalErrorLogFields(err) });
}

/** 解析 TRUST_PROXY 中的主机名并每 30 秒刷新；失败只记录，不中断启动。 */
export async function setupTrustProxyHosts(
  logger: unknown,
  {
    refresh = refreshTrustProxyHosts,
    intervalMs = TRUST_PROXY_HOST_REFRESH_MS,
  }: {
    refresh?: () => Promise<TrustProxyReport>;
    intervalMs?: number;
  } = {},
): Promise<NodeJS.Timeout> {
  const log = moduleLogger(LOG_MODULE, logger);
  let lastUnresolved: string | null = null;
  const report = ({ hosts, unresolved }: TrustProxyReport) => {
    const key = unresolved.join(',');
    if (key === lastUnresolved) return;
    lastUnresolved = key;
    if (unresolved.length) {
      log.warn(`TRUST_PROXY 主机名解析失败，暂不信任其地址：${unresolved.join(', ')}`);
    } else if (hosts.length) {
      log.info(`TRUST_PROXY 主机名已解析：${hosts.join(', ')}`);
    }
  };
  const refreshHosts = () =>
    refresh()
      .then(report)
      .catch((err) => logError(log, '刷新 TRUST_PROXY 主机名失败', err));
  await refreshHosts();
  const timer = setInterval(refreshHosts, intervalMs);
  timer.unref?.();
  return timer;
}

export async function startFastifyServer({
  app,
  port,
  host,
  proxySocket = '',
  tasks,
  embeddedUrl = '',
  logger,
  onProxySocketServer,
}: {
  app: FastifyAppSeam;
  port: unknown;
  host: unknown;
  proxySocket?: string;
  tasks: BackgroundTasks;
  embeddedUrl?: string;
  logger?: unknown;
  onProxySocketServer?: (server: unknown) => void;
}) {
  const services = app.services;
  if (!services?.authService) throw new Error('3.0 服务未装配：authService 缺失');
  const ensureAdminPassword = services.authService.ensureAdminPassword;
  // 缺方法时 base 的 services.authService.ensureAdminPassword(...) 同样抛 TypeError 中止启动；
  // 显式抛错保持 fail-closed，不跳过管理员密码初始化。
  if (typeof ensureAdminPassword !== 'function') {
    throw new TypeError('3.0 服务未装配：authService.ensureAdminPassword 缺失');
  }
  await ensureAdminPassword(writeStartupLine);
  const trustTimer = await setupTrustProxyHosts(logger);
  tasks.trackTimer?.('trust-proxy', trustTimer);
  let proxySocketServer = null;
  if (proxySocket) {
    proxySocketServer = await startProxySocket(
      proxySocket,
      (request: unknown, response: unknown) => app.server.emit('request', request, response),
      logger,
    );
    onProxySocketServer?.(proxySocketServer);
  }
  await app.listen({ port, host });
  launchBackgroundTasks(tasks);
  const ai = services.settingsService?.readAiConfig?.() || { apiKey: '', model: '' };
  logBanner(port, ai, () => Boolean(embeddedUrl || process.env.SUBSTORE_API_URL));
  return { proxySocketServer, embeddedUrl };
}

function launchBackgroundTasks(tasks: BackgroundTasks): void {
  tasks.startResourceSync();
  tasks.startVersionRetention();
  tasks.startAggregateVersionRetention();
  tasks.startSubscriptionChecks();
  tasks.startSubscriptionReconcile();
  tasks.startBookSourceChecks();
  tasks.startTvboxChecks();
  tasks.startHostRetention();
  tasks.startHostAlerts();
  tasks.startMonitorScheduler();
  tasks.startMonitorRetention();
  tasks.startStatusEventRetention();
  tasks.startCertNotices();
  tasks.startMcpBackgroundRefresh();
  tasks.startAggregateExpirySweeper();
  tasks.readHolidayRemoteConfig();
  tasks.startHolidayRefreshScheduler();
  tasks.startLogRetention();
  tasks.startBackupAuto();
  tasks.startAiSamplingRetention();
  tasks.startAiWorkbenchRetention();
  tasks.startAiTriggerScheduler();
}

function safeUnlinkSocket(proxySocket: string | null | undefined): void {
  if (!proxySocket || process.platform === 'win32') return;
  try {
    fs.unlinkSync(proxySocket);
  } catch {
    /* ignore */
  }
}

function closeProxySocket(
  proxySocketServer: ProxySocketServerSeam | null | undefined,
  proxySocket: string | null | undefined,
): void {
  try {
    proxySocketServer?.close?.();
  } catch {
    /* ignore */
  }
  safeUnlinkSocket(proxySocket);
}

function closeDb(db: PlatformDatabase | null | undefined): void {
  try {
    db?.close?.();
  } catch {
    /* ignore */
  }
}

/**
 * 在剩余预算内等待一个清理步骤；超时或抛错都不阻塞后续步骤，也不产生未处理 rejection。
 */
async function settleWithin(
  factory: () => unknown,
  deadline: number,
  onError?: (err: unknown) => void,
): Promise<boolean> {
  const remaining = Math.max(0, deadline - Date.now());
  let started: unknown;
  try {
    started = factory();
  } catch (err) {
    onError?.(err);
    return false;
  }
  const work = Promise.resolve(started).then(
    () => true,
    (err) => {
      onError?.(err);
      return false;
    },
  );
  if (remaining <= 0) {
    void work;
    return false;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), remaining);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function callStop(
  fn: (() => unknown) | undefined,
  onError: (err: unknown) => void,
): Promise<unknown> {
  if (typeof fn !== 'function') return Promise.resolve();
  try {
    return Promise.resolve(fn()).catch((err) => onError(err));
  } catch (err) {
    onError(err);
    return Promise.resolve();
  }
}

function stopInFlightServices(
  services: ShutdownServicePort | null | undefined,
  tasks: ShutdownTasksPort | null | undefined,
  deadline: number,
  log: { error: (message: string, fields?: Record<string, unknown>) => void },
): Promise<unknown> {
  const backup = services?.backupAuto;
  const b3c = services?.b3c;
  const tasksDrain = typeof tasks?.drain === 'function' ? tasks.drain : null;
  const hasBackup = typeof backup?.shutdown === 'function';
  const hasB3c = typeof b3c?.dispose === 'function';
  if (!tasksDrain && !hasBackup && !hasB3c) return Promise.resolve();
  const remaining = Math.max(0, deadline - Date.now());
  const onError = (err: unknown) => logError(log, '停止在途任务失败', err);
  return Promise.all([
    tasksDrain
      ? callStop(() => tasksDrain.call(tasks, { budgetMs: remaining }), onError)
      : Promise.resolve(),
    hasBackup
      ? callStop(() => backup?.shutdown?.({ budgetMs: remaining }), onError)
      : Promise.resolve(),
    hasB3c ? callStop(() => b3c?.dispose?.({ budgetMs: remaining }), onError) : Promise.resolve(),
  ]);
}

/** 5 秒兜底：同步尽力清理（SIGKILL 子进程、unlink socket、关库），不再等待异步完成。 */
export function forceCleanupResources({
  proxySocketServer,
  proxySocket,
  db,
  lifecycleLock,
  tasks,
  services,
  stopEmbedded = forceStopEmbeddedSubStore,
}: {
  proxySocketServer?: ProxySocketServerSeam | null;
  proxySocket?: string | null;
  db?: PlatformDatabase | null;
  lifecycleLock?: { release(): void } | null;
  tasks?: ShutdownTasksPort | null;
  services?: ShutdownServicePort | null;
  stopEmbedded?: (() => unknown) | null;
}): void {
  try {
    tasks?.stopAll?.();
  } catch {
    /* ignore */
  }
  try {
    if (typeof services?.backupAuto?.shutdown === 'function') {
      void Promise.resolve(services.backupAuto.shutdown({ budgetMs: 0 })).catch(() => {});
    }
  } catch {
    /* ignore */
  }
  try {
    if (typeof services?.b3c?.dispose === 'function') {
      void Promise.resolve(services.b3c.dispose({ budgetMs: 0 })).catch(() => {});
    }
  } catch {
    /* ignore */
  }
  closeProxySocket(proxySocketServer, proxySocket);
  try {
    stopEmbedded?.();
  } catch {
    /* ignore */
  }
  closeDb(db);
  try {
    lifecycleLock?.release();
  } catch {
    /* ignore */
  }
}

function shutdownNotifier(notifier: ShutdownContext['notifier'], timeoutMs: number): unknown {
  if (!notifier) return undefined;
  if (typeof notifier.close === 'function') return notifier.close(timeoutMs);
  if (typeof notifier.flush === 'function') return notifier.flush(timeoutMs);
  return undefined;
}

/**
 * 统一清理链（正常关闭与启动失败共用）：
 * stopAll → app.close → 停内嵌 → 关闭/等待通知 → flush VM → 关代理 socket/unlink → 关库。
 * 总预算 budgetMs；每步最多等到 deadline，不抛错、不产生未处理 rejection。
 */
export async function cleanupResources(
  {
    app,
    proxySocketServer,
    proxySocket,
    db,
    lifecycleLock,
    tasks,
    services,
    notifier,
    logger,
    stopEmbedded = stopEmbeddedSubStore,
    flushVm = flushVmMetricsOnShutdown,
  }: ShutdownContext,
  { budgetMs = SHUTDOWN_FORCE_MS }: { budgetMs?: number } = {},
): Promise<void> {
  const log = moduleLogger(LOG_MODULE, logger);
  const deadline = Date.now() + budgetMs;
  try {
    tasks?.stopAll?.();
  } catch {
    /* ignore */
  }
  const stopServices = services ?? (app?.services as ShutdownServicePort | undefined);
  await settleWithin(() => stopInFlightServices(stopServices, tasks, deadline, log), deadline);
  await settleWithin(
    () => app?.close?.(),
    deadline,
    (err) => logError(log, '关闭 SSE/服务失败', err),
  );
  await settleWithin(
    () => stopEmbedded?.(),
    deadline,
    (err) => logError(log, '停止内嵌订阅引擎失败', err),
  );
  const notifyBudget = Math.max(0, Math.min(NOTIFY_FLUSH_MS, deadline - Date.now()));
  await settleWithin(
    () => shutdownNotifier(notifier, notifyBudget),
    deadline + NOTIFY_SETTLE_GRACE_MS,
    (err) => logError(log, '通知关闭失败', err),
  );
  await settleWithin(
    () => flushVm?.(),
    deadline,
    (err) => logError(log, 'VM 指标 flush 失败', err),
  );
  closeProxySocket(proxySocketServer, proxySocket);
  closeDb(db);
  try {
    lifecycleLock?.release();
  } catch {
    /* ignore */
  }
}

/** 关闭控制器：cleanupResources + 同一预算的 force 定时器，保证只 exit 一次。 */
function createShutdownController(
  resolveCtx: () => ShutdownContext,
  { forceMs, exit }: { forceMs: number; exit: (code: number) => void },
) {
  let exited = false;
  const finishExit = (code: number) => {
    if (exited) return;
    exited = true;
    exit(code);
  };
  const run = () => {
    logShutdownBanner();
    const force = setTimeout(() => {
      forceCleanupResources(resolveCtx());
      finishExit(0);
    }, forceMs);
    force.unref?.();
    cleanupResources(resolveCtx(), { budgetMs: forceMs })
      .catch(() => {})
      .finally(() => {
        clearTimeout(force);
        finishExit(0);
      });
  };
  return { run, finishExit };
}

export function setupFastifyShutdown({
  app,
  proxySocketServer,
  proxySocket,
  db,
  lifecycleLock = null,
  tasks,
  services,
  notifier = null,
  logger,
  stopEmbedded,
  flushVm,
  forceMs = SHUTDOWN_FORCE_MS,
  exit = (code: number) => process.exit(code),
}: ShutdownContext & {
  forceMs?: number;
  exit?: (code: number) => void;
}) {
  const ctx = {
    app,
    proxySocketServer,
    proxySocket,
    db,
    lifecycleLock,
    tasks,
    services,
    notifier,
    logger,
    stopEmbedded,
    flushVm,
  };
  const controller = createShutdownController(() => ctx, { forceMs, exit });
  let shuttingDown = false;
  const handleShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    controller.run();
  };
  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);
  return handleShutdown;
}

/**
 * 启动阶段早停钩子（B7-L1/M1）：内嵌 Sub-Store 启动前注册，启动等待期间收到
 * SIGINT/SIGTERM 也走统一清理链并 exit(0)。正常进入 setupFastifyShutdown 前
 * 调用 remove() 摘除；state 上写入 shuttingDown，入口在每个 await 后检查。
 */
export function setupEarlyShutdown(
  state: ShutdownContext & { shuttingDown?: unknown },
  {
    budgetMs = SHUTDOWN_FORCE_MS,
    exit = (code: number) => process.exit(code),
  }: { budgetMs?: number; exit?: (code: number) => void } = {},
) {
  const controller = createShutdownController(() => state, { forceMs: budgetMs, exit });
  const handleShutdown = () => {
    if (state.shuttingDown) return;
    state.shuttingDown = true;
    controller.run();
  };
  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);
  return {
    remove() {
      process.off('SIGINT', handleShutdown);
      process.off('SIGTERM', handleShutdown);
    },
    get shuttingDown() {
      return Boolean(state.shuttingDown);
    },
  };
}
