/*
 * 启动/退出横幅与固定提示的唯一落点（面向操作者终端输出，允许 console）。
 * 运行期错误一律走 src/infra/logger.js 的注入式 logger；eslint 的 no-console
 * 允许清单只登记本文件，不得扩大到其他 infra 文件。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getEmbeddedSubStoreStatus } from './substore-embedded.js';
import { VERSION } from './config.js';

// 默认数据目录与 infra/paths 同口径，但不 import paths（避免默认入口的 import 副作用）。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));

interface AiStatus {
  apiKey?: unknown;
  model?: unknown;
}

export function logBanner(port: unknown, ai: AiStatus, isSubStoreConfigured: () => unknown): void {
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

export function logStartupPhase(name: string, startedAt: bigint): void {
  const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
  console.log(`[startup-trace] ${name} ${ms.toFixed(1)}ms`);
}

export function logShutdownBanner(): void {
  console.log('\n[server] 正在关闭…');
}

export function logProxySocket(proxySocket: string): void {
  console.log(`  代理 socket: ${proxySocket}`);
}

/** ensureAdminPassword 的逐行启动提示（新增管理员账号等），由组装根经 lifecycle 传入。 */
export function writeStartupLine(line: string): void {
  console.log(line);
}
