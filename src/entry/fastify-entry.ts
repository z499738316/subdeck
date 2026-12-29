/*
 * 3.0 默认入口（Fastify）：initDb → 内嵌 Sub-Store → buildApp → ensureAdminPassword/
 * TRUST_PROXY → PROXY_SOCKET → listen → 后台任务 → 优雅关闭。不 import 旧 HTTP/旧 DB/旧装配。
 * 启动失败（DB/装配/内嵌/代理 socket/listen）统一走 cleanupResources：预算感知窗口后
 * 同步 forceStopEmbeddedSubStore 兜底；内嵌启动前注册早停钩子，启动等待期间收到
 * SIGINT/SIGTERM 也走同一清理链并 exit(0)（B7-L1/M1）。
 */
import { bootstrapLegacyTriggers } from '../modules/ai-workbench/triggers/bootstrap.js';
import { bootstrapLegacyOutputs } from '../modules/ai-workbench/outputs/bootstrap.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST, PORT, PROXY_SOCKET } from '../infra/config.js';
import { internalErrorLogFields, moduleLogger } from '../infra/logger.js';
import { initDb } from '../platform/db.js';
import { buildApp } from '../composition/fastify-app.js';
import type { BuiltApp } from '../composition/fastify-app.js';
import { syncCapabilitiesFromApp } from '../composition/ai-workbench-startup.js';
import {
  forceStopEmbeddedSubStore,
  startEmbeddedSubStore,
  stopEmbeddedSubStore,
} from '../infra/substore-embedded.js';
import { enqueueHostReportMetrics } from '../modules/vm-metrics/service.js';
import { createB3bCrypto } from '../modules/b3b/crypto.js';
import { createNotificationDispatcher } from '../modules/b6a/notifications.js';
import { createAccessLogSink } from '../modules/b6a/access-log.js';
import { createBackgroundTasks } from '../modules/b6a/tasks.js';
import {
  cleanupResources,
  setupEarlyShutdown,
  setupFastifyShutdown,
  startFastifyServer,
} from '../modules/b6a/lifecycle.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOG = 'b6a-entry';
const STARTUP_CLEANUP_MS = 2000;
// 清理预算要小于进程 SIGTERM→SIGKILL 的总窗口，并给同步 force 兜底留 250ms。
const STARTUP_CLEANUP_WINDOW_MS = STARTUP_CLEANUP_MS - 250;

type EntryNotificationDispatcher = ReturnType<typeof createNotificationDispatcher>;
type ProxySocketServer = Awaited<ReturnType<typeof startFastifyServer>>['proxySocketServer'];
type EntryConnection = ReturnType<typeof initDb> & {
  notifier?: EntryNotificationDispatcher | null;
};
type EntryServices = NonNullable<Parameters<typeof cleanupResources>[0]>['services'];

interface EntryState {
  app: BuiltApp | null;
  proxySocketServer: ProxySocketServer;
  proxySocket: string;
  db: EntryConnection['db'];
  tasks: ReturnType<typeof createBackgroundTasks> | null;
  services: EntryServices;
  notifier: EntryNotificationDispatcher | null;
  shuttingDown: boolean;
}

/** m10 终审返工：触发器存量处置前移到 listen 之前（T-L-01 幂等，任务内再次调用无害）。 */
function runEarlyTriggerDisposal(
  app: {
    services?: { auditWriter?: { write?: (entry: Record<string, unknown>) => unknown } } | null;
  },
  db: unknown,
): void {
  const audit = app.services?.auditWriter;
  const auditWriter = audit?.write
    ? { write: (entry: Record<string, unknown>) => audit?.write?.(entry) }
    : undefined;
  const warn = (message: string, fields?: Record<string, unknown>) =>
    moduleLogger(LOG).warn(message, fields);
  bootstrapLegacyTriggers(
    db as Parameters<typeof bootstrapLegacyTriggers>[0],
    Date.now,
    auditWriter,
    warn,
  );
  // Phase 3 批 2（R2）：产出存量启用一次性处置（先于 listen 与产出引擎评估/事件入口）。
  bootstrapLegacyOutputs(
    db as Parameters<typeof bootstrapLegacyOutputs>[0],
    Date.now,
    auditWriter,
    warn,
  );
}

function fail(message: string, err?: unknown): never {
  const log = moduleLogger(LOG);
  log.error(message, internalErrorLogFields(err));
  // 管道下 stdout 是异步写，process.exit 可能丢日志；固定错误文案用同步 stderr 兜底。
  try {
    fs.writeSync(2, `${message}\n`);
  } catch {
    /* ignore */
  }
  process.exit(1);
}

function resolvePaths(): { dataDir: string; keyPath: string } {
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
  const keyPath = process.env.SECRET_KEY_PATH
    ? path.resolve(process.env.SECRET_KEY_PATH)
    : path.join(dataDir, 'secret.key');
  return { dataDir, keyPath };
}

async function openConnection(paths: {
  dataDir: string;
  keyPath: string;
}): Promise<EntryConnection | null> {
  try {
    return initDb({ ...paths, allowDataRoot: true });
  } catch (err) {
    // 固定文案：不回显路径/密钥；迁移/密钥失败必须早于监听。
    fail('3.0 数据库初始化失败，进程退出', err);
    return null;
  }
}

interface EmbeddedStartup {
  embeddedUrl: string;
  substoreBaseUrl: string;
}

async function startEmbedded(): Promise<EmbeddedStartup> {
  let embeddedUrl = '';
  try {
    embeddedUrl = (await startEmbeddedSubStore()) || '';
  } catch (err) {
    moduleLogger(LOG).error('内嵌订阅引擎启动失败', internalErrorLogFields(err));
  }
  const substoreBaseUrl = (embeddedUrl || process.env.SUBSTORE_API_URL || '').trim();
  return { embeddedUrl, substoreBaseUrl };
}

async function buildApplication(
  connection: EntryConnection,
  paths: { dataDir: string; keyPath: string },
  substoreBaseUrl: string,
): Promise<BuiltApp> {
  const notifier = createNotificationDispatcher({
    db: connection.db,
    // 边界：通知 seam 以 DB 列类型声明 decryptSecret；运行期同一 B3bCrypto（TEXT 列）。
    crypto: createB3bCrypto(paths.keyPath) as NonNullable<
      Parameters<typeof createNotificationDispatcher>[0]
    >['crypto'],
  });
  connection.notifier = notifier;
  return buildApp({
    db: connection.db,
    dataDir: connection.dataDir,
    keyPath: paths.keyPath,
    substoreBaseUrl,
    // 边界：访问日志 sink 以 unknown 记录类型声明，运行期同一函数。
    accessLogSink: createAccessLogSink(connection.db) as NonNullable<
      Parameters<typeof buildApp>[0]
    >['accessLogSink'],
    b4ReportEnqueue: enqueueHostReportMetrics,
    notificationDelivery: notifier,
    failWithoutDb: true,
  });
}

/** 启动失败清理：预算感知窗口 + 同步 force 兜底；清理失败不覆盖启动错误。 */
async function cleanupStartupFailure(state: EntryState, err: unknown): Promise<void> {
  try {
    await cleanupResources(
      // 边界：入口 state 与生命周期 seam 结构重叠（app.services 可为 null），运行期同一对象。
      {
        ...state,
        stopEmbedded: () => stopEmbeddedSubStore({ sigkillAfterMs: STARTUP_CLEANUP_WINDOW_MS }),
      } as Parameters<typeof cleanupResources>[0],
      { budgetMs: STARTUP_CLEANUP_WINDOW_MS },
    );
  } catch {
    /* 清理失败不覆盖启动错误 */
  }
  try {
    forceStopEmbeddedSubStore();
  } catch {
    /* ignore */
  }
  fail('3.0 入口启动失败，进程退出', err);
}

function createEntryState(db: EntryState['db']): EntryState {
  return {
    app: null,
    proxySocketServer: null,
    proxySocket: PROXY_SOCKET,
    db,
    tasks: null,
    services: null,
    notifier: null,
    shuttingDown: false,
  };
}

export async function runFastifyEntry(): Promise<void> {
  const paths = resolvePaths();
  const connection = await openConnection(paths);
  if (!connection) return;
  const state: EntryState = createEntryState(connection.db);
  // 边界：入口 state 与生命周期 seam 结构重叠，运行期同一对象。
  const early = setupEarlyShutdown(state as Parameters<typeof setupEarlyShutdown>[0]);
  try {
    const { embeddedUrl, substoreBaseUrl } = await startEmbedded();
    if (state.shuttingDown) return;
    const app = await buildApplication(connection, paths, substoreBaseUrl);
    if (state.shuttingDown) return;
    state.app = app;
    state.services = app.services as object as EntryServices;
    state.notifier = connection.notifier || null;
    // AI 能力注册表启动同步：全量校验 config.ai 并落库；违规即启动失败（fail-closed）。
    // MIN-10：先等 Fastify 就绪，确保 onRoute 清单完整（显式锁定前提）。
    await app.ready();
    syncCapabilitiesFromApp({ app, db: connection.db });
    // 工作台启动收敛（listen 前，T8-05）+ listen 后后台知识构建（不阻塞）。
    state.services?.aiWorkbench?.convergeAtStartup?.();
    runEarlyTriggerDisposal(app, connection.db);
    scheduleKnowledgeBuild(state.services);
    const tasks = createBackgroundTasks({
      db: connection.db,
      // 边界：后台任务只读取既有服务集合字段，运行期同一 RuntimeServices 对象。
      services: app.services as object as Parameters<typeof createBackgroundTasks>[0]['services'],
      env: process.env,
    });
    state.tasks = tasks;
    const started = await startFastifyServer({
      // 边界：BuiltApp 与入口 seam 结构重叠（services 可空），运行期同一实例。
      app: app as Parameters<typeof startFastifyServer>[0]['app'],
      port: PORT,
      host: HOST,
      proxySocket: PROXY_SOCKET,
      tasks,
      embeddedUrl,
      onProxySocketServer: (server: unknown) => {
        state.proxySocketServer = server as ProxySocketServer;
      },
    });
    if (state.shuttingDown) return;
    state.proxySocketServer = started.proxySocketServer;
    early.remove();
    // 边界：入口 state 与生命周期 seam 结构重叠，运行期同一对象。
    setupFastifyShutdown(state as Parameters<typeof setupFastifyShutdown>[0]);
  } catch (err) {
    early.remove();
    if (state.shuttingDown) return;
    await cleanupStartupFailure(state, err);
  }
}

const isDirect =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirect) {
  runFastifyEntry().catch((err) => fail('3.0 入口未捕获异常，进程退出', err));
}

/** 知识块构建（T15-02）：listen 之后后台触发，不阻塞启动（未就绪时检索返回「知识库准备中」）。 */
function scheduleKnowledgeBuild(services: EntryServices | null | undefined): void {
  const timer = setTimeout(() => {
    try {
      services?.aiWorkbench?.buildKnowledgeNow?.();
    } catch {
      /* 知识构建失败不阻断服务运行 */
    }
  }, 0);
  timer.unref();
}
