import { refreshTrustProxyHosts, TRUST_PROXY_HOST_REFRESH_MS } from '../client-ip.js';
import { ensureAdminPassword } from '../auth.js';
import { ensureMcpProfiles } from '../mcp-server.js';
import { getSecretKey } from '../crypto.js';
import { getEmbeddedSubStoreStatus, startEmbeddedSubStore } from '../substore-embedded.js';
import { isSubStoreConfigured, setSubStoreApiUrl } from '../substore.js';
import { readAiConfig } from '../settings.js';
import { DATA_DIR } from '../paths.js';
import { VERSION } from './config.js';
import { startProxySocket } from './proxy-socket.js';
import { assertBackgroundTasks, startBackgroundTasks } from './background-tasks.js';

async function startEmbeddedEngine() {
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

function logBanner(port, ai) {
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

/**
 * 启动编排：凭据 → MCP Profile → 本地密钥校验 → 可信代理解析 →
 * 内嵌订阅引擎 → 代理 socket → TCP 监听与后台任务。
 * 任一步的失败语义与基线保持一致（退出码 1 或降级继续）。
 * backgroundTasks 由组装根 server.js 注入，这里只校验并透传给 startBackgroundTasks。
 */
export async function startApplication({
  server,
  handleRequest,
  proxySocket,
  port,
  host,
  backgroundTasks,
}) {
  assertBackgroundTasks(backgroundTasks);
  await ensureAdminPassword((line) => console.log(line));
  // 幂等补齐 MCP Profile 与工具授权（只新增行，不覆盖已有配置）。
  ensureMcpProfiles();

  // 本地密钥异常（长度非 32 字节）时启动即失败，避免首次加密/视频签名时才报错。
  try {
    getSecretKey();
  } catch (err) {
    console.error(`[server] 本地密钥校验失败：${err.message}`);
    process.exit(1);
  }

  await setupTrustProxyHosts();
  await startEmbeddedEngine();
  const proxySocketServer = startProxySocket(proxySocket, handleRequest);

  server.listen(port, host, () => {
    const ai = readAiConfig();
    startBackgroundTasks(backgroundTasks);
    logBanner(port, ai);
  });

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
