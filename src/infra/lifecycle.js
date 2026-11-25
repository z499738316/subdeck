import { refreshTrustProxyHosts, TRUST_PROXY_HOST_REFRESH_MS } from './client-ip.js';
import { getSecretKey } from './crypto.js';
import { getEmbeddedSubStoreStatus, startEmbeddedSubStore } from './substore-embedded.js';
import { DATA_DIR } from './paths.js';
import { VERSION } from './config.js';
import { startProxySocket } from './proxy-socket.js';
import { assertBackgroundTasks, startBackgroundTasks } from './background-tasks.js';

const STARTUP_DEPENDENCY_NAMES = Object.freeze([
  'ensureAdminPassword',
  'ensureMcpProfiles',
  'readAiConfig',
  'isSubStoreConfigured',
  'setSubStoreApiUrl',
]);

// 启动依赖由组装根 server.js 注入；缺失或类型不符时在任何副作用前 fail-fast。
function assertStartupDeps(startup) {
  const missing = STARTUP_DEPENDENCY_NAMES.filter((name) => typeof startup?.[name] !== 'function');
  if (missing.length) throw new Error(`启动依赖未注入：${missing.join(', ')}`);
  return startup;
}

async function startEmbeddedEngine(setSubStoreApiUrl) {
  // 启动容器内的订阅转换核心；失败时仍保留工作台的其他功能。
  try {
    const embeddedUrl = await startEmbeddedSubStore();
    if (embeddedUrl) setSubStoreApiUrl(embeddedUrl);
  } catch (err) {
    console.error(`[substore] 内嵌订阅引擎启动失败：${err.message}`);
  }
}

async function setupTrustProxyHosts() {
  // 解析 TRUST_PROXY 中的主机名（如 iStoreOS.lan），并定期刷新以跟随地址变化。
  // 解析失败不会中断启动，只是暂不信任该主机名指向的地址。
  let lastUnresolved = null;
  const reportTrustHosts = ({ hosts, unresolved }) => {
    const key = unresolved.join(',');
    if (key === lastUnresolved) return;
    lastUnresolved = key;
    if (unresolved.length) {
      console.warn(`[server] TRUST_PROXY 主机名解析失败，暂不信任其地址：${unresolved.join(', ')}`);
    } else if (hosts.length) {
      console.log(`[server] TRUST_PROXY 主机名已解析：${hosts.join(', ')}`);
    }
  };
  const refreshTrustHosts = () =>
    refreshTrustProxyHosts()
      .then(reportTrustHosts)
      .catch((err) => console.error('[server] 刷新 TRUST_PROXY 主机名失败:', err.message));
  await refreshTrustHosts();
  setInterval(refreshTrustHosts, TRUST_PROXY_HOST_REFRESH_MS).unref();
}

/*
 * S6-Opt-3 B1：SUB_DECK_STARTUP_TRACE 严格等于 '1' 时逐阶段输出
 * `[startup-trace] <阶段名> <毫秒>ms`。阶段名只来自本文件的代码常量，
 * 不输出路径/env/密钥；未设置时 trace=false，不产生额外 I/O 与任何日志行。
 */
function logStartupPhase(name, startedAt) {
  const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
  console.log(`[startup-trace] ${name} ${ms.toFixed(1)}ms`);
}

function runSyncPhase(name, fn, trace) {
  if (!trace) return fn();
  const startedAt = process.hrtime.bigint();
  try {
    return fn();
  } finally {
    logStartupPhase(name, startedAt);
  }
}

async function runAsyncPhase(name, fn, trace) {
  if (!trace) return fn();
  const startedAt = process.hrtime.bigint();
  try {
    return await fn();
  } finally {
    logStartupPhase(name, startedAt);
  }
}

function logBanner(port, ai, isSubStoreConfigured) {
  console.log('');
  console.log(`  Sub-Deck v${VERSION} 已启动`);
  console.log(`  访问地址: http://localhost:${port}`);
  console.log(`  数据目录: ${DATA_DIR}`);
  console.log(`  AI 助手: ${ai.apiKey ? `已配置（${ai.model || '未设置模型'}）` : '未配置'}`);
  if (isSubStoreConfigured()) {
    console.log(`  订阅引擎: ${getEmbeddedSubStoreStatus().running ? '容器内运行' : '外部连接'}`);
  } else {
    console.log('  订阅引擎: 未启动（缺少 sub-store.bundle.cjs，可设置 SUBSTORE_BUNDLE_PATH）');
  }
  console.log('');
}

function verifySecretKey(trace) {
  // 本地密钥异常（长度非 32 字节）时启动即失败，避免首次加密/视频签名时才报错。
  runSyncPhase(
    'getSecretKey',
    () => {
      try {
        getSecretKey();
      } catch (err) {
        console.error(`[server] 本地密钥校验失败：${err.message}`);
        process.exit(1);
      }
    },
    trace,
  );
}

function onListening({
  port,
  trace,
  listenStartedAt,
  totalStartedAt,
  backgroundTasks,
  readAiConfig,
  isSubStoreConfigured,
}) {
  if (trace) logStartupPhase('listen', listenStartedAt);
  const ai = readAiConfig();
  startBackgroundTasks(backgroundTasks);
  logBanner(port, ai, isSubStoreConfigured);
  if (trace) logStartupPhase('total', totalStartedAt);
}

/**
 * 启动编排：凭据 → MCP Profile → 本地密钥校验 → 可信代理解析 →
 * 内嵌订阅引擎 → 代理 socket → TCP 监听与后台任务。
 * 任一步的失败语义与基线保持一致（退出码 1 或降级继续）。
 * backgroundTasks 与 startup 由组装根 server.js 注入，这里只校验并使用。
 */
export async function startApplication({
  server,
  handleRequest,
  proxySocket,
  port,
  host,
  backgroundTasks,
  startup,
}) {
  assertBackgroundTasks(backgroundTasks);
  const {
    ensureAdminPassword,
    ensureMcpProfiles,
    readAiConfig,
    isSubStoreConfigured,
    setSubStoreApiUrl,
  } = assertStartupDeps(startup);
  const trace = process.env.SUB_DECK_STARTUP_TRACE === '1';
  const totalStartedAt = trace ? process.hrtime.bigint() : 0n;
  await runAsyncPhase(
    'ensureAdminPassword',
    () => ensureAdminPassword((line) => console.log(line)),
    trace,
  );
  // 幂等补齐 MCP Profile 与工具授权（只新增行，不覆盖已有配置）。
  runSyncPhase('ensureMcpProfiles', () => ensureMcpProfiles(), trace);
  verifySecretKey(trace);

  await runAsyncPhase('setupTrustProxyHosts', () => setupTrustProxyHosts(), trace);
  await runAsyncPhase('startEmbeddedEngine', () => startEmbeddedEngine(setSubStoreApiUrl), trace);
  const proxySocketServer = runSyncPhase(
    'startProxySocket',
    () => startProxySocket(proxySocket, handleRequest),
    trace,
  );

  const listenStartedAt = trace ? process.hrtime.bigint() : 0n;
  const listenContext = {
    port,
    trace,
    listenStartedAt,
    totalStartedAt,
    backgroundTasks,
    readAiConfig,
    isSubStoreConfigured,
  };
  server.listen(port, host, () => onListening(listenContext));

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[server] 端口 ${port} 已被占用，请设置 PORT 环境变量或停止占用进程`);
    } else {
      console.error('[server] 启动失败:', err);
    }
    process.exit(1);
  });

  return { server, proxySocketServer, proxySocket };
}
