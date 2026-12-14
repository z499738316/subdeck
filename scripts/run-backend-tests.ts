#!/usr/bin/env node
// 后端全量测试唯一入口：先 build:backend，再用 dist loader 跑 node:test。
// - 构建失败：测试不启动、退出非 0，build:backend 已先删 dist，不留旧产物。
// - 测试对 src/** 的运行期 import 由 test/helpers/dist-loader.ts 映射到 dist/src/**；
//   dist 缺失/映射目标缺失由 loader 失败关闭，不回落源码。
// - 临时 DATA_DIR：未显式提供时使用 mktemp 目录，跑完清理；只写系统临时目录。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTER = path.join(ROOT, 'test', 'helpers', 'dist-register.ts');
// 默认 4；CI 在 2 核 runner 上可显式降到 2，避免 SQLite/VM 用例过度并发。
const testConcurrency = (() => {
  const raw = String(process.env.SUB_DECK_TEST_CONCURRENCY || '4').trim();
  if (!/^[1-9]\d*$/.test(raw)) {
    console.error('SUB_DECK_TEST_CONCURRENCY 必须是正整数');
    process.exit(1);
  }
  return raw;
})();

const build = spawnSync(process.execPath, ['--no-warnings', 'scripts/build-backend.ts'], {
  cwd: ROOT,
  stdio: 'inherit',
});
if (build.error || build.status !== 0) {
  console.error(`npm test 失败：build:backend 未通过（exit ${build.status ?? 1}），测试未启动`);
  process.exit(typeof build.status === 'number' && build.status !== 0 ? build.status : 1);
}

// 全量 TS 完成后测试源码均为 `.test.ts`（当前 `.test.js` 为 0）；两种后缀都发现，
// 仅为防止旧分支合并时 `.test.js` 被静默漏跑；冻结期规则禁止新增 `.test.js`。
const testFiles = fs
  .readdirSync(path.join(ROOT, 'test'))
  .filter((name) => name.endsWith('.test.js') || name.endsWith('.test.ts'))
  .sort()
  .map((name) => path.join('test', name));
const passthrough = process.argv.slice(2);
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-test-'));
const env = {
  ...process.env,
  DATA_DIR: process.env.DATA_DIR || tempDir,
  SUB_DECK_HOLIDAY_SCHEDULER: '0',
};

const args = [
  '--no-warnings',
  '--import',
  pathToFileURL(REGISTER).href,
  '--test',
  `--test-concurrency=${testConcurrency}`,
  ...passthrough,
  ...testFiles,
];
const result = spawnSync(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' });
fs.rmSync(tempDir, { recursive: true, force: true });
process.exit(typeof result.status === 'number' ? result.status : 1);
