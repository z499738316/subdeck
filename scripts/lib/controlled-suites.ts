// 受控测试运行公共件：node:test TAP 输出解析 + 零跳过断言 + 子进程运行。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface TapSummary {
  tests: number;
  pass: number;
  fail: number;
  skipped: number;
  cancelled: number;
  todo: number;
}

export interface SuiteRunResult {
  code: number;
  signal: NodeJS.Signals | null;
  output: string;
  summary: TapSummary | null;
}

function lastNumber(output: string, key: string): number | null {
  const matches = [...output.matchAll(new RegExp(`^# ${key} (\\d+)\\s*$`, 'gm'))];
  if (!matches.length) return null;
  return Number(matches[matches.length - 1][1]);
}

export function parseTapSummary(output: string): TapSummary | null {
  const tests = lastNumber(output, 'tests');
  if (tests === null) return null;
  return {
    tests,
    pass: lastNumber(output, 'pass') ?? 0,
    fail: lastNumber(output, 'fail') ?? 0,
    skipped: lastNumber(output, 'skipped') ?? 0,
    cancelled: lastNumber(output, 'cancelled') ?? 0,
    todo: lastNumber(output, 'todo') ?? 0,
  };
}

/** 返回失败原因；0 跳过/0 失败/0 取消且实际执行用例时返回 null。 */
export function zeroSkipFailure(summary: TapSummary | null): string | null {
  if (!summary) return '无法解析 TAP 汇总（未执行或输出异常）';
  if (summary.skipped > 0) return `存在 ${summary.skipped} 个跳过用例（受控套件要求 0 skip）`;
  if (summary.fail > 0) return `存在 ${summary.fail} 个失败用例`;
  if (summary.cancelled > 0) return `存在 ${summary.cancelled} 个取消用例`;
  if (summary.tests === 0 || summary.pass === 0) return '未执行任何用例';
  if (summary.pass !== summary.tests) {
    return `通过数 ${summary.pass} 与总用例数 ${summary.tests} 不一致`;
  }
  return null;
}

function distRegisterUrl(cwd: string): string {
  return pathToFileURL(path.join(cwd, 'test', 'helpers', 'dist-register.ts')).href;
}

function forwardSignals(child: ReturnType<typeof spawn>): () => void {
  const forward = (signal: NodeJS.Signals) => {
    try {
      child.kill(signal);
    } catch {
      /* 已退出 */
    }
  };
  const onInt = () => forward('SIGINT');
  const onTerm = () => forward('SIGTERM');
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);
  return () => {
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
  };
}

/** 运行 node:test 套件并解析 TAP 汇总；输出实时转发并累积，信号转发给子进程。 */
export function runNodeTestFiles({
  cwd,
  files,
  env = process.env,
  concurrency = 1,
}: {
  cwd: string;
  files: readonly string[];
  env?: NodeJS.ProcessEnv;
  concurrency?: number;
}): Promise<SuiteRunResult> {
  const args = [
    '--no-warnings',
    '--import',
    distRegisterUrl(cwd),
    '--test',
    `--test-concurrency=${concurrency}`,
    '--test-reporter=tap',
    ...files,
  ];
  const childEnv = { ...env };
  // 外层 node:test 运行时可能注入 NODE_TEST_CONTEXT；子 runner 必须独立输出 TAP 汇总。
  delete childEnv.NODE_TEST_CONTEXT;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const removeSignals = forwardSignals(child);
    let output = '';
    const append = (chunk: Buffer, target: NodeJS.WriteStream) => {
      const text = chunk.toString('utf8');
      output += text;
      target.write(text);
    };
    child.stdout.on('data', (chunk: Buffer) => append(chunk, process.stdout));
    child.stderr.on('data', (chunk: Buffer) => append(chunk, process.stderr));
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      removeSignals();
      resolve({
        code: typeof code === 'number' ? code : 1,
        signal,
        output,
        summary: parseTapSummary(output),
      });
    };
    child.on('error', () => finish(1, null));
    child.on('close', (code, signal) => finish(code, signal));
  });
}
