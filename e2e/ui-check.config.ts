import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { assertTempDataDir, markUiCheckOwnedDir, removeOwnedUiCheckDir } from './path-safety';

/*
 * 布局自检 ui:check 的独立 Playwright 配置（入口：scripts/ui-check.mjs）。
 * 与 e2e/playwright.config.ts 同一套隔离机制：临时 DATA_DIR + 每次随机管理员密码 + 构建后启动服务；
 * 端口默认 18797，与 e2e 默认 18787 错开；视觉目录强制改到系统临时目录，
 * 避免复用的 global-setup 清空仓库 .quality/visual（e2e 截图证据）。
 * 检测文件用 *.uicheck.ts 命名，不会被 e2e 默认 testMatch 收进 e2e 用例。
 */
const root = path.resolve(import.meta.dirname, '..');
// 配置在 runner 与 worker 进程各加载一次：首次加载写入 process.env，worker 继承后复用同一目录。
function createUiCheckTempDir(prefix: string, role: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    markUiCheckOwnedDir(dir, role);
    return dir;
  } catch (err) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理失败不掩盖原始错误 */
    }
    throw err;
  }
}
const dataDirCreated = !process.env.E2E_DATA_DIR;
const dataDir = process.env.E2E_DATA_DIR
  ? assertTempDataDir(process.env.E2E_DATA_DIR)
  : createUiCheckTempDir('subdeck-uicheck-data-', 'data');
// 3.0 空库不自动生成 secret.key；MCP/通知夹具需要加密写入，启动前补一把临时 key。
if (!fs.existsSync(path.join(dataDir, 'secret.key'))) {
  fs.writeFileSync(path.join(dataDir, 'secret.key'), crypto.randomBytes(32));
}
// 外部的 E2E_VISUAL_DIR 一律不沿用（可能指向 e2e 正在使用的目录），只认本工具自己的临时目录。
const visualDirCreated = !process.env.UICHECK_VISUAL_DIR;
const visualDir = process.env.UICHECK_VISUAL_DIR
  ? assertTempDataDir(process.env.UICHECK_VISUAL_DIR)
  : createUiCheckTempDir('subdeck-uicheck-visual-', 'visual');
const reportDirCreated = !process.env.UICHECK_REPORT_DIR;
const reportDir = process.env.UICHECK_REPORT_DIR
  ? assertTempDataDir(process.env.UICHECK_REPORT_DIR)
  : createUiCheckTempDir('subdeck-uicheck-report-', 'report');

function removeCreatedUiCheckDirs(): void {
  const owned: Array<[boolean, string]> = [
    [dataDirCreated, dataDir],
    [visualDirCreated, visualDir],
    [reportDirCreated, reportDir],
  ];
  for (const [created, dir] of owned) {
    if (!created) continue;
    if (removeOwnedUiCheckDir(dir)) continue;
    try {
      fs.lstatSync(path.resolve(dir));
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'Error';
      if (code !== 'ENOENT') console.warn(`[ui-check] 清理临时目录失败（${code}）`);
    }
  }
}
if (dataDirCreated || visualDirCreated || reportDirCreated) {
  process.once('exit', removeCreatedUiCheckDirs);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = () => {
      process.off(signal, handler);
      if (process.listenerCount(signal) === 0) removeCreatedUiCheckDirs();
      process.kill(process.pid, signal);
    };
    process.once(signal, handler);
  }
}
const port = Number(process.env.E2E_PORT || 18797);
// 密码不写日志、不进报告；显式 E2E_ADMIN_PASSWORD 仅用于覆盖。
const password = process.env.E2E_ADMIN_PASSWORD || crypto.randomBytes(24).toString('base64url');
const baseURL = `http://127.0.0.1:${port}`;

process.env.E2E_DATA_DIR = dataDir;
process.env.UICHECK_VISUAL_DIR = visualDir;
process.env.E2E_VISUAL_DIR = visualDir;
process.env.UICHECK_REPORT_DIR = reportDir;
process.env.E2E_BASE_URL = baseURL;
process.env.E2E_ADMIN_PASSWORD = password;

export default defineConfig({
  testDir: path.join(import.meta.dirname, 'ui-check'),
  testMatch: '**/*.uicheck.ts',
  // #/ai 含 18 个交互状态（含批 6 计划卡 / 整体确认弹窗 / 采用草稿入口），跨 3 视口 × 2 主题且对话页含长连接需更长超时。
  timeout: 300_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  workers: 2,
  retries: 0,
  reporter: [['line']],
  globalSetup: path.join(import.meta.dirname, 'ui-check', 'setup.ts'),
  globalTeardown: path.join(import.meta.dirname, 'ui-check', 'teardown.ts'),
  outputDir: path.join(reportDir, 'test-results'),
  use: {
    baseURL,
    // 会 fill/POST 管理员密码：不保留 trace / 截图 / 视频，避免凭据落盘。
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    locale: 'zh-CN',
  },
  webServer: {
    // 唯一测试路径：布局自检从构建产物 dist 启动，不跑源码入口。
    command: 'npm run build:web && npm run build:backend && node --no-warnings dist/server.js',
    cwd: root,
    url: `${baseURL}/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      ADMIN_PASSWORD: password,
      SUBSTORE_EMBEDDED: 'false',
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
      PROXY_SECRET: '',
      PROXY_SOCKET: '',
      TRUST_PROXY: '',
      VM_ENABLED: '0',
      VM_URL: '',
    },
  },
});
