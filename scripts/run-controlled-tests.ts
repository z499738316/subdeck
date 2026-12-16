#!/usr/bin/env node
// 受控 nightly/manual 套件运行器（W3-5 AC-08）：
// - realdata：仅当 SUBDECK_REALTEST_DIR 非空时运行 4 套 realdata，必须 0 skip/失败；
// - perf：仅当 FIXTURE_PERF=1 / W1_BENCH=1 时运行对应基准，必须 0 skip/失败；
// - 环境/凭据未配置时输出 ::notice 与 step summary 的 skipped/unavailable 原因（不静默成功）；
// - 不访问生产、不打印敏感环境值；配置后目标套件跳过或失败即非零退出。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNodeTestFiles, zeroSkipFailure, type TapSummary } from './lib/controlled-suites.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODES = new Set(['all', 'realdata', 'perf']);
const REALDATA_FILES = [
  'test/ai-gateway-p5-realdata.test.ts',
  'test/handler-modules-p2cd-realdata.test.ts',
  'test/mcp-p4-realdata.test.ts',
  'test/subscriptions-realdata.test.ts',
];
const PERF_SUITES = [
  { flag: 'FIXTURE_PERF', file: 'test/fixture-perf.test.ts', label: 'fixture-perf' },
  { flag: 'W1_BENCH', file: 'test/w1-1-bench.test.ts', label: 'w1-1-bench' },
];

class ControlledConfigError extends Error {}

interface FamilyResult {
  family: string;
  status: 'passed' | 'failed' | 'skipped/unavailable';
  detail: string;
}

function parseMode(argv: string[]): string {
  let mode = String(process.env.CONTROLLED_MODE || 'all').trim();
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--mode') {
      if (!argv[i + 1]) throw new ControlledConfigError('--mode 缺少参数');
      mode = argv[i + 1];
      i += 1;
    } else {
      throw new ControlledConfigError(`未知参数：${argv[i]}`);
    }
  }
  if (!MODES.has(mode)) throw new ControlledConfigError('mode 不在允许范围（all/realdata/perf）');
  return mode;
}

function requireDist(): void {
  for (const rel of ['dist/server.js', 'dist/src/platform/db.js']) {
    if (!fs.existsSync(path.join(ROOT, rel))) {
      throw new ControlledConfigError('缺少 dist 构建产物，请先运行 npm run build:backend');
    }
  }
}

function summaryLine(summary: TapSummary | null): string {
  if (!summary) return 'tests=0 pass=0 fail=0 skipped=0';
  return (
    `tests=${summary.tests} pass=${summary.pass} fail=${summary.fail} ` +
    `skipped=${summary.skipped} cancelled=${summary.cancelled}`
  );
}

async function runSuiteFamily(
  family: string,
  files: readonly string[],
  label: string,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<FamilyResult> {
  requireDist();
  const result = await runNodeTestFiles({
    cwd: ROOT,
    files,
    env: { ...process.env, ...extraEnv },
    concurrency: 1,
  });
  const failure = zeroSkipFailure(result.summary);
  const counts = summaryLine(result.summary);
  if (result.code !== 0 || failure) {
    const reason = failure || `退出码 ${result.code}`;
    return { family, status: 'failed', detail: `${label}：${reason}（${counts}）` };
  }
  return { family, status: 'passed', detail: `${label}：${counts}，0 skip` };
}

function resolveRealdataDir(): string {
  const raw = String(process.env.SUBDECK_REALTEST_DIR || '').trim();
  if (!raw) return '';
  if (raw.length > 512 || /[\r\n]/.test(raw) || !path.isAbsolute(raw)) {
    throw new ControlledConfigError('SUBDECK_REALTEST_DIR 必须是合法绝对路径');
  }
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(raw);
  } catch {
    throw new ControlledConfigError('SUBDECK_REALTEST_DIR 指向的目录不可读');
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new ControlledConfigError('SUBDECK_REALTEST_DIR 必须是非符号链接目录');
  }
  return raw;
}

async function runRealdata(): Promise<FamilyResult> {
  const dir = resolveRealdataDir();
  if (!dir) {
    return {
      family: 'realdata',
      status: 'skipped/unavailable',
      detail: 'SUBDECK_REALTEST_DIR 未设置，realdata 套件 skipped/unavailable',
    };
  }
  return runSuiteFamily('realdata', REALDATA_FILES, 'realdata', { SUBDECK_REALTEST_DIR: dir });
}

async function runPerf(): Promise<FamilyResult> {
  const selected = PERF_SUITES.filter((suite) => process.env[suite.flag] === '1');
  if (!selected.length) {
    return {
      family: 'perf',
      status: 'skipped/unavailable',
      detail: 'FIXTURE_PERF/W1_BENCH 未启用，perf 套件 skipped/unavailable',
    };
  }
  const env: NodeJS.ProcessEnv = {};
  for (const suite of selected) env[suite.flag] = '1';
  return runSuiteFamily(
    'perf',
    selected.map((suite) => suite.file),
    selected.map((suite) => suite.label).join(','),
    env,
  );
}

function writeSummary(lines: string[]): void {
  for (const line of lines) {
    if (line.includes('skipped/unavailable')) {
      console.log(`::notice title=Controlled tests skipped::${line}`);
    } else if (line.startsWith('FAIL ')) {
      console.log(`::error title=Controlled tests failed::${line.slice(5)}`);
    } else {
      console.log(`[controlled] ${line}`);
    }
  }
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryFile) return;
  try {
    fs.appendFileSync(
      summaryFile,
      `\n## Controlled test suites\n\n${lines.map((line) => `- ${line}`).join('\n')}\n`,
    );
  } catch {
    console.log('[controlled] 无法写入 GITHUB_STEP_SUMMARY');
  }
}

async function main(): Promise<number> {
  try {
    const mode = parseMode(process.argv.slice(2));
    const results: FamilyResult[] = [];
    if (mode === 'all' || mode === 'realdata') results.push(await runRealdata());
    if (mode === 'all' || mode === 'perf') results.push(await runPerf());
    const lines = results.map((item) =>
      item.status === 'failed'
        ? `FAIL ${item.family}：${item.detail}`
        : `${item.family}：${item.detail}`,
    );
    writeSummary(lines);
    return results.some((item) => item.status === 'failed') ? 1 : 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof ControlledConfigError) {
      console.error(`[controlled] 配置错误：${message}`);
      return 2;
    }
    console.error(`[controlled] 执行异常：${message}`);
    return 1;
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  process.exitCode = await main();
}
