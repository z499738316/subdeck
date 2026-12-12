#!/usr/bin/env node
// 后端全量测试唯一入口：先 build:backend，再用 dist loader 跑 node:test。
// - 构建失败：测试不启动、退出非 0，build:backend 已先删 dist，不留旧产物。
// - 测试对 src/** 的运行期 import 由 test/helpers/dist-loader.mjs 映射到 dist/src/**；
//   dist 缺失/映射目标缺失由 loader 失败关闭，不回落源码。
// - 临时 DATA_DIR：未显式提供时使用 mktemp 目录，跑完清理；只写系统临时目录。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTER = path.join(ROOT, 'test', 'helpers', 'dist-register.mjs');

const build = spawnSync(process.execPath, ['--no-warnings', 'scripts/build-backend.mjs'], {
  cwd: ROOT,
  stdio: 'inherit',
});
if (build.error || build.status !== 0) {
  console.error(`npm test 失败：build:backend 未通过（exit ${build.status ?? 1}），测试未启动`);
  process.exit(typeof build.status === 'number' && build.status !== 0 ? build.status : 1);
}

// 批次 8a 起测试源码同时存在 `.test.js`（未迁移）与 `.test.ts`（已迁移，Node 26 原生
// type stripping 直接执行）；两种后缀都发现，排序稳定。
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
  '--test-concurrency=4',
  ...passthrough,
  ...testFiles,
];
const result = spawnSync(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' });
fs.rmSync(tempDir, { recursive: true, force: true });
process.exit(typeof result.status === 'number' ? result.status : 1);
