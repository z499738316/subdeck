import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { assertTempDataDir } from './path-safety';

/*
 * R1 E2E：临时 DATA_DIR + 随机端口 + 每次运行唯一的管理员密码，只操作本测试创建的对象。
 * 构建产物必须在 public/；webServer 启动前会重新构建，避免测试旧 bundle。
 */
const root = path.resolve(import.meta.dirname, '..');
// 配置会在 runner 与 worker 进程中各自加载；复用父进程已生成的目录，
// 避免每个进程创建一份无人清理的临时 DATA_DIR。外部覆盖只允许系统临时目录子目录，
// 防止误把测试夹具写进仓库、家目录或生产 DATA_DIR。
const createdDataDir = !process.env.E2E_DATA_DIR;
const dataDir = process.env.E2E_DATA_DIR
  ? assertTempDataDir(process.env.E2E_DATA_DIR)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-r1-e2e-'));
/** 仅清理本配置创建且带所有权标记的 E2E DATA_DIR；不跟随符号链接、失败只告警。 */
function removeOwnedDataDir(): void {
  if (!createdDataDir) return;
  try {
    const resolved = path.resolve(dataDir);
    if (!path.basename(resolved).startsWith('subdeck-r1-e2e-')) return;
    const stat = fs.lstatSync(resolved);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return;
    fs.rmSync(resolved, { recursive: true, force: true });
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'Error';
    if (code !== 'ENOENT') console.warn(`[e2e] 清理临时 DATA_DIR 失败（${code}）`);
  }
}
if (createdDataDir) {
  fs.writeFileSync(
    path.join(dataDir, '.subdeck-e2e-owned'),
    `${JSON.stringify({ version: 1, kind: 'e2e-data', pid: process.pid, createdAt: new Date().toISOString() })}\n`,
  );
  process.once('exit', removeOwnedDataDir);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = () => {
      process.off(signal, handler);
      // 先让 Playwright 自己的信号处理器完成子进程回收；无其他处理器时清理后按默认信号退出。
      if (process.listenerCount(signal) === 0) removeOwnedDataDir();
      process.kill(process.pid, signal);
    };
    process.once(signal, handler);
  }
}
// 3.0 空库不自动生成 secret.key；主机/MCP/通知夹具需要加密写入，启动前补一把临时 key。
// 只写本次临时 DATA_DIR，不触碰仓库 data/ 与生产目录。
if (!fs.existsSync(path.join(dataDir, 'secret.key'))) {
  fs.writeFileSync(path.join(dataDir, 'secret.key'), crypto.randomBytes(32));
}
const port = Number(process.env.E2E_PORT || 18787);
const skipBuild = process.env.E2E_SKIP_BUILD === '1';
const outputDir = process.env.E2E_OUTPUT_DIR
  ? path.resolve(process.env.E2E_OUTPUT_DIR)
  : path.join(root, 'test-results');
// 未显式覆盖时生成本次运行唯一的密码；注入 process.env 后再 fork worker，
// 保证 runner / worker / webServer 使用同一密码。密码不写日志、不进报告。
const password = process.env.E2E_ADMIN_PASSWORD || crypto.randomBytes(24).toString('base64url');
// 限流隔离：e2e 的每个浏览器上下文/APIRequestContext 会带随机 XFF；服务端仅在
// 收到匹配的 X-Subdeck-Proxy-Token 时采信。只对本次测试进程生效，不写日志。
const proxySecret = process.env.E2E_PROXY_SECRET || crypto.randomBytes(16).toString('hex');
const baseURL = `http://127.0.0.1:${port}`;

process.env.E2E_DATA_DIR = dataDir;
process.env.E2E_BASE_URL = baseURL;
process.env.E2E_ADMIN_PASSWORD = password;
process.env.E2E_PROXY_SECRET = proxySecret;

export default defineConfig({
  testDir: import.meta.dirname,
  timeout: 90_000,
  expect: {
    timeout: 15_000,
    // S5-4 像素锚点：入库 baseline 的唯一比较阈值（1% 像素比），不得放宽、不得再叠加
    // maxDiffPixels。任何新的 toHaveScreenshot 用法都按 docs/coding-standards.md §24.3 登记。
    toHaveScreenshot: { maxDiffPixelRatio: 0.01 },
  },
  // 像素锚点基线固定到 e2e/visual/snapshots/（平铺、无子目录）；相对 configDir（e2e/）解析。
  // {arg} 为 toHaveScreenshot 的名称（不含扩展名），{ext} 为 .png。
  snapshotPathTemplate: 'visual/snapshots/{arg}{ext}',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  globalSetup: path.join(import.meta.dirname, 'global-setup.ts'),
  globalTeardown: path.join(import.meta.dirname, 'global-teardown.ts'),
  outputDir,
  use: {
    baseURL,
    // E2E 一定会 fill 本次随机的管理员密码（登录）与测试 token；trace 会记录操作参数，
    // 因此默认不保留 trace（含失败用例），避免测试凭据落入 test-results/。
    // 需要排查失败时用单测/日志/失败截图，不要临时改回 retain-on-failure 后提交。
    trace: 'off',
    screenshot: 'only-on-failure',
    locale: 'zh-CN',
  },
  webServer: {
    // 唯一测试路径：webServer 从 dist 启动；sharded 模式由 scripts/e2e-sharded.mjs
    // 统一构建 backend 后置 E2E_SKIP_BUILD=1，避免每个 shard 重复构建。
    command: `${skipBuild ? '' : 'npm run build:web && npm run build:backend && '}node --no-warnings dist/server.js`,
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
      PROXY_SECRET: proxySecret,
      SUBSTORE_EMBEDDED: 'false',
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
      // 测试返工登记项（T-R-05 双层保险）：e2e 夹具实例不自动触发调度与事件外发。
      SUB_DECK_TRIGGER_SCHEDULER: '0',
      PROXY_SOCKET: '',
      TRUST_PROXY: '',
      // 默认禁用 VM 集成：历史对话框显示未启用态；真实 VM 用例显式覆盖。
      VM_ENABLED: process.env.E2E_VM_ENABLED || '0',
      VM_URL: process.env.E2E_VM_URL || '',
    },
  },
});
