#!/usr/bin/env node
// 后端全量测试唯一入口：先 build:backend，再用 dist loader 跑 node:test。
// - 构建失败：测试不启动、退出非 0，build:backend 已先删 dist，不留旧产物。
// - 测试对 src/** 的运行期 import 由 test/helpers/dist-loader.ts 映射到 dist/src/**；
//   dist 缺失/映射目标缺失由 loader 失败关闭，不回落源码。
// - 临时 DATA_DIR：未显式提供时位于系统临时目录，跑完清理；只写系统临时目录。
// - 子测试进程使用专属 TMPDIR 沙箱（带所有权标记），结束/信号/异常时只删除自有沙箱，
//   覆盖测试内直接 mkdtempSync/os.tmpdir() 的残留；终检对本次运行新增/所有权残留阻断。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { OWNED_MARKER_FILE, createOwnedTempDir, removeOwnedTempDir } from './lib/secure-tmp.ts';
import { formatResidueReport, scanResidue } from './lib/tmp-residue.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTER = path.join(ROOT, 'test', 'helpers', 'dist-register.ts');
const RESIDUE_PREFIXES = ['subdeck-test-sandbox-', 'subdeck-test-'];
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
const runId = `${Date.now()}-${process.pid}`;
const externalDataDir = Boolean(process.env.DATA_DIR);
const tempDir = externalDataDir
  ? String(process.env.DATA_DIR)
  : fs.mkdtempSync(path.join(os.tmpdir(), `subdeck-test-${runId}-`));
let sandboxDir = '';
try {
  sandboxDir = createOwnedTempDir(`subdeck-test-sandbox-${runId}-`, {
    content: JSON.stringify({ runId, pid: process.pid, active: true, kind: 'backend-tests' }),
    // 降权用例（setpriv nobody）需穿过沙箱访问自建目录；仅开放目录穿越，不开放列目录。
    mode: 0o711,
  });
} catch (err) {
  cleanupDataDir();
  const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'Error';
  console.error(`npm test 失败：无法创建测试临时沙箱（${code}）`);
  process.exit(1);
}
const env = {
  ...process.env,
  DATA_DIR: tempDir,
  TMPDIR: sandboxDir,
  TMP: sandboxDir,
  TEMP: sandboxDir,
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

function cleanupDataDir(): void {
  if (externalDataDir) return;
  try {
    const stat = fs.lstatSync(tempDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return;
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'Error';
    if (code !== 'ENOENT') console.warn(`[test-cleanup] 清理临时 DATA_DIR 失败（${code}）`);
  }
}

function cleanupTempDirs(): void {
  cleanupDataDir();
  removeOwnedTempDir(sandboxDir, {
    prefix: `subdeck-test-sandbox-${runId}-`,
    requireMarker: OWNED_MARKER_FILE,
  });
}

function checkResidue(): boolean {
  // 本次运行只认自身 runId/所有权标记的残留；既有目录与其他并发运行目录不误报。
  const report = scanResidue({
    tmpRoot: os.tmpdir(),
    prefixes: RESIDUE_PREFIXES,
    runId,
  });
  if (!report.residue.length) return true;
  for (const line of formatResidueReport(report)) console.error(line);
  console.error('[test-cleanup] 本次测试运行存在临时目录残留，门禁阻断');
  return false;
}

function signalExitCode(signal: NodeJS.Signals | null): number {
  if (signal === 'SIGINT') return 130;
  if (signal === 'SIGTERM') return 143;
  if (signal === 'SIGHUP') return 129;
  return 1;
}

function runTestChild(): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' });
    let parentSignal: NodeJS.Signals | null = null;
    const onSignal = (signal: NodeJS.Signals) => {
      if (parentSignal) return;
      parentSignal = signal;
      try {
        child.kill(signal);
      } catch {
        /* 子进程可能已退出 */
      }
      const force = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* 已退出 */
        }
      }, 2000);
      force.unref();
    };
    const onInt = () => onSignal('SIGINT');
    const onTerm = () => onSignal('SIGTERM');
    process.once('SIGINT', onInt);
    process.once('SIGTERM', onTerm);
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      process.off('SIGINT', onInt);
      process.off('SIGTERM', onTerm);
      resolve({ code, signal: parentSignal || signal });
    };
    child.on('error', () => finish(1, null));
    child.on('close', (code, signal) => finish(code, signal));
  });
}

async function main(): Promise<number> {
  try {
    const result = await runTestChild();
    cleanupTempDirs();
    const residueClean = checkResidue();
    const childCode = result.signal
      ? signalExitCode(result.signal)
      : typeof result.code === 'number'
        ? result.code
        : 1;
    if (childCode !== 0) return childCode;
    return residueClean ? 0 : 1;
  } finally {
    cleanupTempDirs();
  }
}

process.exitCode = await main();
