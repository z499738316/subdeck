/*
 * 3.0 默认入口（Fastify）：initDb → 内嵌 Sub-Store → buildApp → ensureAdminPassword/
 * TRUST_PROXY → PROXY_SOCKET → listen → 后台任务 → 优雅关闭。不 import 旧 HTTP/旧 DB/旧装配。
 * 启动失败（DB/装配/内嵌/代理 socket/listen）统一走 cleanupResources：预算感知窗口后
 * 同步 forceStopEmbeddedSubStore 兜底；内嵌启动前注册早停钩子，启动等待期间收到
 * SIGINT/SIGTERM 也走同一清理链并 exit(0)（B7-L1/M1）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST, PORT, PROXY_SOCKET } from '../infra/config.js';
import { moduleLogger } from '../infra/logger.js';
import { initDb } from '../platform/db.js';
import { buildApp } from '../composition/fastify-app.js';
import type { BuiltApp } from '../composition/fastify-app.js';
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

interface EntryState {
  app: BuiltApp | null;
  proxySocketServer: ProxySocketServer;
  proxySocket: string;
  db: EntryConnection['db'];
  tasks: ReturnType<typeof createBackgroundTasks> | null;
  notifier: EntryNotificationDispatcher | null;
  shuttingDown: boolean;
}

function fail(message: string, err?: { name?: unknown; code?: unknown } | null): never {
  const log = moduleLogger(LOG);
  log.error(message, { name: err?.name, code: err?.code });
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
    moduleLogger(LOG).error('内嵌订阅引擎启动失败', { name: err?.name });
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
    crypto: createB3bCrypto(paths.keyPath),
  });
  connection.notifier = notifier;
  return buildApp({
    db: connection.db,
    dataDir: connection.dataDir,
    keyPath: paths.keyPath,
    substoreBaseUrl,
    accessLogSink: createAccessLogSink(connection.db),
    b4ReportEnqueue: enqueueHostReportMetrics,
    notificationDelivery: notifier,
    failWithoutDb: true,
  });
}

/** 启动失败清理：预算感知窗口 + 同步 force 兜底；清理失败不覆盖启动错误。 */
async function cleanupStartupFailure(state: EntryState, err: unknown): Promise<void> {
  try {
    await cleanupResources(
      {
        ...state,
        stopEmbedded: () => stopEmbeddedSubStore({ sigkillAfterMs: STARTUP_CLEANUP_WINDOW_MS }),
      },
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

export async function runFastifyEntry(): Promise<void> {
  const paths = resolvePaths();
  const connection = await openConnection(paths);
  if (!connection) return;
  const state: EntryState = {
    app: null,
    proxySocketServer: null,
    proxySocket: PROXY_SOCKET,
    db: connection.db,
    tasks: null,
    notifier: null,
    shuttingDown: false,
  };
  const early = setupEarlyShutdown(state);
  try {
    const { embeddedUrl, substoreBaseUrl } = await startEmbedded();
    if (state.shuttingDown) return;
    const app = await buildApplication(connection, paths, substoreBaseUrl);
    if (state.shuttingDown) return;
    state.app = app;
    state.notifier = connection.notifier || null;
    const tasks = createBackgroundTasks({
      db: connection.db,
      // 边界：后台任务只读取既有服务集合字段，运行期同一 RuntimeServices 对象。
      services: app.services as object as Parameters<typeof createBackgroundTasks>[0]['services'],
      env: process.env,
    });
    state.tasks = tasks;
    const started = await startFastifyServer({
      app,
      port: PORT,
      host: HOST,
      proxySocket: PROXY_SOCKET,
      tasks,
      embeddedUrl,
      onProxySocketServer: (server: ProxySocketServer) => {
        state.proxySocketServer = server;
      },
    });
    if (state.shuttingDown) return;
    state.proxySocketServer = started.proxySocketServer;
    early.remove();
    setupFastifyShutdown(state);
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
