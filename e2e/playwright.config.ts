import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

/*
 * R1 E2E：临时 DATA_DIR + 随机端口 + 每次运行唯一的管理员密码，只操作本测试创建的对象。
 * 构建产物必须在 public/；webServer 启动前会重新构建，避免测试旧 bundle。
 */
const root = path.resolve(import.meta.dirname, '..');
// 配置会在 runner 与 worker 进程中各自加载；复用父进程已生成的目录，
// 避免每个进程创建一份无人清理的临时 DATA_DIR。
const dataDir =
  process.env.E2E_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-r1-e2e-'));
const port = Number(process.env.E2E_PORT || 18787);
// 未显式覆盖时生成本次运行唯一的密码；注入 process.env 后再 fork worker，
// 保证 runner / worker / webServer 使用同一密码。密码不写日志、不进报告。
const password = process.env.E2E_ADMIN_PASSWORD || crypto.randomBytes(24).toString('base64url');
const baseURL = `http://127.0.0.1:${port}`;

process.env.E2E_DATA_DIR = dataDir;
process.env.E2E_BASE_URL = baseURL;
process.env.E2E_ADMIN_PASSWORD = password;

export default defineConfig({
  testDir: import.meta.dirname,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  globalSetup: path.join(import.meta.dirname, 'global-setup.ts'),
  globalTeardown: path.join(import.meta.dirname, 'global-teardown.ts'),
  outputDir: path.join(root, 'test-results'),
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'zh-CN',
  },
  webServer: {
    command: 'npm run build:web && node --no-warnings server.js',
    cwd: root,
    url: `${baseURL}/deck/api/auth/me`,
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
    },
  },
});
