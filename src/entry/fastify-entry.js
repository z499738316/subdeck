/*
 * B6a 默认入口（Fastify）：initDb → buildApp → listen → 后台任务 → 优雅关闭。
 * 不静态 import 旧 db/旧 HTTP/旧装配；旧入口只在 SUB_DECK_LEGACY_HTTP === '1' 时由
 * server.js 动态加载。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST, PORT, PROXY_SOCKET } from '../infra/config.js';
import { moduleLogger } from '../infra/logger.js';
import { initDb } from '../platform/db.js';
import { buildApp } from '../composition/fastify-app.js';
import { startEmbeddedSubStore } from '../infra/substore-embedded.js';
import { enqueueHostReportMetrics } from '../modules/vm-metrics/service.js';
import { createB3bCrypto } from '../modules/b3b/crypto.js';
import { createNotificationDispatcher } from '../modules/b6a/notifications.js';
import { createAccessLogSink } from '../modules/b6a/access-log.js';
import { createBackgroundTasks } from '../modules/b6a/tasks.js';
import { setupFastifyShutdown, startFastifyServer } from '../modules/b6a/lifecycle.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOG = 'b6a-entry';

function fail(message, err) {
  const log = moduleLogger(LOG);
  log.error(message, { name: err?.name, code: err?.code });
  process.exit(1);
}

function resolvePaths() {
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
  const keyPath = process.env.SECRET_KEY_PATH
    ? path.resolve(process.env.SECRET_KEY_PATH)
    : path.join(dataDir, 'secret.key');
  return { dataDir, keyPath };
}

async function openConnection(paths) {
  try {
    return initDb({ ...paths, allowDataRoot: true });
  } catch (err) {
    // 固定文案：不回显路径/密钥；迁移/密钥失败必须早于监听。
    fail('3.0 数据库初始化失败，进程退出', err);
    return null;
  }
}

async function startEmbedded() {
  let embeddedUrl = '';
  try {
    embeddedUrl = (await startEmbeddedSubStore()) || '';
  } catch (err) {
    moduleLogger(LOG).error('内嵌订阅引擎启动失败', { name: err?.name });
  }
  const substoreBaseUrl = (embeddedUrl || process.env.SUBSTORE_API_URL || '').trim();
  return { embeddedUrl, substoreBaseUrl };
}

async function buildAppOrFail(connection, paths, substoreBaseUrl) {
  try {
    const notifier = createNotificationDispatcher({
      db: connection.db,
      crypto: createB3bCrypto(paths.keyPath),
    });
    connection.notifier = notifier;
    return await buildApp({
      db: connection.db,
      dataDir: connection.dataDir,
      keyPath: paths.keyPath,
      substoreBaseUrl,
      accessLogSink: createAccessLogSink(connection.db),
      b4ReportEnqueue: enqueueHostReportMetrics,
      notificationDelivery: notifier,
      failWithoutDb: true,
    });
  } catch (err) {
    closeQuietly(connection.db);
    fail('3.0 服务装配失败，进程退出', err);
    return null;
  }
}

function closeQuietly(db) {
  try {
    db.close();
  } catch {
    /* ignore */
  }
}

export async function runFastifyEntry() {
  const paths = resolvePaths();
  const connection = await openConnection(paths);
  if (!connection) return;
  const { embeddedUrl, substoreBaseUrl } = await startEmbedded();
  const app = await buildAppOrFail(connection, paths, substoreBaseUrl);
  if (!app) return;
  const tasks = createBackgroundTasks({
    db: connection.db,
    services: app.services,
    env: process.env,
  });
  let started;
  try {
    started = await startFastifyServer({
      app,
      port: PORT,
      host: HOST,
      proxySocket: PROXY_SOCKET,
      tasks,
      embeddedUrl,
    });
  } catch (err) {
    try {
      tasks.stopAll();
      await app.close();
      connection.db.close();
    } catch {
      /* ignore */
    }
    fail('3.0 入口启动失败，进程退出', err);
    return;
  }
  setupFastifyShutdown({
    app,
    proxySocketServer: started.proxySocketServer,
    proxySocket: PROXY_SOCKET,
    db: connection.db,
    tasks,
    notifier: connection.notifier || null,
  });
}

const isDirect =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirect) {
  runFastifyEntry().catch((err) => fail('3.0 入口未捕获异常，进程退出', err));
}
