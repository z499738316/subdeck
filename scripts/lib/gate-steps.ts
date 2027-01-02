// 质量门禁步骤清单与执行器：gate-dev.ts / gate-test.ts 共用。
// 步骤清单是 gate:dev / gate:test 的唯一事实来源；契约测试按本文件导出的数组断言实际步骤。
import type { SpawnSyncReturns } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { ReuseDecision } from './gate-fingerprint.ts';
import { computeGateFingerprint, gateRecordPath, writeGateRecord } from './gate-fingerprint.ts';
import { decideWebStep } from './gate-web-changes.ts';

export {
  computeGateFingerprint,
  DIRTY_WORKTREE_REASON,
  explainGateReuse,
  explainGateTestReuse,
  GATE_RECORD_FILE,
  GATE_TEST_RECORD_FILE,
  gateRecordPath,
  gateTestRecordPath,
  readGateRecord,
  readGateTestRecord,
  worktreeStatus,
  writeGateRecord,
  writeGateTestRecord,
} from './gate-fingerprint.ts';

export { decideWebStep, detectWebChanges } from './gate-web-changes.ts';

export interface GateStep {
  name: string;
  cmd: string;
  args: readonly string[];
  when?: string;
}

export interface RunStepsOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  label?: string;
  log?: (line: string) => void;
  tee?: string;
}

export interface RunGateDevOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  recordPath?: string;
  steps?: readonly GateStep[];
  log?: (line: string) => void;
  tee?: string;
}

// tee 子进程：把步骤输出同时追加到日志并转发 stdout；tee 模式用 bash pipefail 保留原退出码。
const TEE_HELPER = fileURLToPath(new URL('./gate-tee.ts', import.meta.url));

// when: 'web-changed' 表示条件步骤：相对门禁 base 改动了 web/ 才执行，否则跳过并打印原因；
// 判定不了时照常执行。其余步骤无 when，总是执行。
const step = (name: string, cmd: string, args: readonly string[], when?: string): GateStep =>
  Object.freeze({ name, cmd, args: Object.freeze(args), ...(when ? { when } : {}) });

// git diff --check HEAD → docs:check → lint（全图辅助：导入环/分层/禁用注释）→ lint:all（全量 eslint . 0 error）→ format:check
// → baseline:check（结构基线与当前代码一致，秒级）→ contract:check → check:no-new-js（冻结期：新增业务 JS 阻断；固定基线 `79df9c73` 放行既有路径）
// → typecheck:backend（TS-only：src/** 全 .ts，0 传递加载 JS；计数以 backend-typecheck-pilot 为准）
// → typecheck:test（`test/**/*.ts` 全部纳入，`allowJs:false`）
// → typecheck:scripts（`scripts/**` 与 `tools/**` 全部 `.ts`，`allowJs:false`）
// → build:web（内含 typecheck）→ build:backend（tsc -> dist）→ check:size
// → ui:check（仅改了 web/ 时；排在 build:web 之后）。
export const GATE_DEV_STEPS: readonly GateStep[] = Object.freeze([
  step('diff-check', 'git', ['diff', '--check', 'HEAD']),
  step('docs:check', 'npm', ['run', 'docs:check']),
  step('lint', 'npm', ['run', 'lint', '--', '--no-eslint']),
  step('lint:all', 'npm', ['run', 'lint:all']),
  step('format:check', 'npm', ['run', 'format:check']),
  step('baseline:check', 'npm', ['run', 'baseline:check']),
  step('contract:check', 'npm', ['run', 'contract:check']),
  step('check:no-new-js', 'npm', ['run', 'check:no-new-js']),
  step('typecheck:backend', 'npm', ['run', 'typecheck:backend']),
  step('typecheck:test', 'npm', ['run', 'typecheck:test']),
  step('typecheck:scripts', 'npm', ['run', 'typecheck:scripts']),
  step('build:web', 'npm', ['run', 'build:web']),
  step('build:backend', 'npm', ['run', 'build:backend']),
  step('check:size', 'npm', ['run', 'check:size']),
  step('ui:check', 'npm', ['run', 'ui:check'], 'web-changed'),
]);

// 测试步骤任何情况下都不跳过；npm test 不追加参数，保留其临时 DATA_DIR 行为。
// 许可证、公开树与 skip 基线检查放在 gate:test：内部流水线以它作为发布前门禁，避免只在 CI 暴露。
// check:no-new-js 在 gate:test 复用 gate:dev 时仍再跑一次（毫秒级），保证冻结规则不因复用跳过。
export const GATE_TEST_STEPS: readonly GateStep[] = Object.freeze([
  step('check:no-new-js', 'npm', ['run', 'check:no-new-js']),
  step('licenses:check', 'npm', ['run', 'licenses:check']),
  step('public:check', 'npm', ['run', 'public:check']),
  step('check:skip-baseline', 'npm', ['run', 'check:skip-baseline']),
  step('test', 'npm', ['test']),
  step('test:web', 'npm', ['run', 'test:web']),
  step('e2e', 'npm', ['run', 'e2e:sharded']),
]);

// 串行执行；任一步失败立即返回该步退出码（信号/启动失败按 1），后续不跑。
// 条件步骤合法跳过视为成功，不影响后续步骤与记录写入。
// tee（gate:test 全量运行时传入日志路径）：步骤输出经 gate-tee 实时追加到日志，同时保留到 stdout；
// 经 bash pipefail 透传步骤原退出码（依赖 bash + 同主机 node，仅本机门禁用）。
export function runSteps(
  steps: readonly GateStep[],
  { cwd, env = process.env, label = 'gate', log = console.log, tee }: RunStepsOptions,
): number {
  for (const [index, item] of steps.entries()) {
    const tag = `[${label}] ${index + 1}/${steps.length}`;
    if (item.when === 'web-changed') {
      const decision = decideWebStep({ cwd, env, name: item.name });
      log(`${tag} ${decision.message}`);
      if (!decision.run) continue;
    }
    log(`${tag} ${item.name}: ${item.cmd} ${item.args.join(' ')}`);
    const result = spawnStep(item, { cwd, env, tee });
    if (result.error || result.status !== 0) {
      const rc = typeof result.status === 'number' && result.status !== 0 ? result.status : 1;
      log(`[${label}] ${item.name} 失败（exit ${rc}），后续步骤不再执行`);
      return rc;
    }
  }
  return 0;
}

function shellQuote(value: unknown): string {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function spawnStep(
  item: GateStep,
  { cwd, env, tee }: { cwd: string; env: NodeJS.ProcessEnv; tee?: string },
): SpawnSyncReturns<Buffer> {
  if (!tee) return spawnSync(item.cmd, item.args, { cwd, env, stdio: 'inherit' });
  const command = [item.cmd, ...item.args].map(shellQuote).join(' ');
  const script = `${command} 2>&1 | ${shellQuote(process.execPath)} ${shellQuote(TEE_HELPER)} ${shellQuote(tee)}`;
  return spawnSync('bash', ['-o', 'pipefail', '-c', script], { cwd, env, stdio: 'inherit' });
}

// 执行 gate:dev 全部步骤；全部成功且运行前后指纹一致才写记录。返回退出码。
export function runGateDev({
  cwd,
  env = process.env,
  recordPath,
  steps = GATE_DEV_STEPS,
  log = console.log,
  tee,
}: RunGateDevOptions): number {
  const file = recordPath || gateRecordPath(cwd);
  const before = computeGateFingerprint({ cwd, env });
  const rc = runSteps(steps, { cwd, env, label: 'gate:dev', log, tee });
  if (rc !== 0) return rc;
  if (!before.ok) {
    log(`[gate:dev] 通过，但无法计算指纹（${before.error}），不写复用记录`);
    return 0;
  }
  const after = computeGateFingerprint({ cwd, env });
  if (!after.ok || after.fingerprint !== before.fingerprint) {
    log('[gate:dev] 通过，但运行期间工作区发生变化，不写复用记录');
    return 0;
  }
  writeGateRecord(file, after);
  log(`[gate:dev] 通过，已记录指纹（HEAD ${after.head?.slice(0, 7)}）`);
  return 0;
}

export function describeReuse(decision: ReuseDecision): string {
  if (decision.reuse) {
    const head = decision.record.head.slice(0, 7);
    return `[gate:test] 复用 gate:dev 结果（HEAD ${head}，记录时间 ${decision.record.recordedAt}）`;
  }
  return `[gate:test] 不复用 gate:dev 结果：${decision.reason}`;
}
