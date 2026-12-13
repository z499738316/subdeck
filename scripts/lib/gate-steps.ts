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
  resolveGateBase,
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

// git diff --check HEAD → docs:check → lint（变更集）→ lint:all（全量 eslint . 0 error）→ format:check
// → contract:check → check:no-new-js（全量 TS 迁移期：新增业务 JS 阻断）→ typecheck:backend
// （批次 4b 起 TS-only：62 个 shared `.ts`（25 顶层 + 18 protocol + 4 holidays + 9 pricing + 6 ai 顶层）
// + 15 个 platform `.ts` + 339 个 modules `.ts`（auth 10 + settings 9 + audit-detail 6 + logs 13
// + profile 14 + holidays 14 + b4 20 + b3b 123：notifications 10 + subscriptions 6 + 顶层 8
// + aggregates 54 + resources 45 + b3c 51 + b5a 10：ai-chat 2 + gateway 8
// + b5b/mcp 递归 47：顶层 23 + gateway 13 + upstream 11 + b6a 递归 22：顶层 15 + public 7）
// + contracts 49（批次 7a/7b：access-token 1 + aggregates 5 + ai-sampling 1 + auth 1 + b3c 8
// + b4 7 + b5a-ai-chat 1 + b5b 8 + backup-auto 1 + common 1 + holiday 1 + index 1 + logs 1
// + notifications 1 + resources 4 + runtime-params 1 + settings 1 + subscriptions 3
// + traffic 1 + two-factor 1）
// + routes 41（批次 7c 前 21：access-token 1 + aggregates 4 + ai-sampling 1 + audit-helper 1
// + b3b-helpers 1 + b3c 3 + b4 8 + b5a-ai-chat 1 + b5b-mcp-aggregations-handlers 1；
// 批次 7d 其余 20：b5b-mcp 6 + backup-auto 1 + holiday 1 + logs 1 + notifications 1
// + pat-cookie-only 1 + resources 5 + route-helpers 1 + settings 1 + subscriptions 1 + two-factor 1）
// + fastify 顶层 22（批次 7e：access-log、auth、auth-routes、csrf、error-details、errors、
// external-framework、health、json-parser、pat-audit、pat-auth、pat-rate-limit、query-parser、
// query-semantics、rate-limit、request-guards、request-id、route-path、security、static、surface、text）
// + infra 11 + composition 8 + entry 1（批次 7f：infra/composition/entry 收口）
// = 548 个受检 TS；
// +4 骨架 = 552 个仓库 TS；include 553；
// --listFiles 736（183 个传递加载 JS：0 infra + 159 modules + 0 http + 0 routes
// + 24 个 composition 新拉入，不检查））
// → typecheck:test（批次 8a：已迁移的 `test/*.test.ts` 由 tsconfig.test.json 检查，
//   未迁移 `.js`/`.mjs` 只载入不检查；测试运行期仍走 Node 26 原生 type stripping）
// → typecheck:scripts（批次 9a：`scripts/**` 44 个 `.ts` 由 tsconfig.scripts.json 检查）
// → build:web（内含 typecheck）
// → build:backend（tsc -> dist）→ check:size → ui:check（仅改了 web/ 时；排在 build:web 之后）。
export const GATE_DEV_STEPS: readonly GateStep[] = Object.freeze([
  step('diff-check', 'git', ['diff', '--check', 'HEAD']),
  step('docs:check', 'npm', ['run', 'docs:check']),
  step('lint', 'npm', ['run', 'lint']),
  step('lint:all', 'npm', ['run', 'lint:all']),
  step('format:check', 'npm', ['run', 'format:check']),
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
// 许可证与公开树检查放在 gate:test：内部流水线以它作为发布前门禁，避免只在 CI 暴露。
// check:no-new-js 在 gate:test 复用 gate:dev 时仍再跑一次（毫秒级），保证冻结规则不因复用跳过。
export const GATE_TEST_STEPS: readonly GateStep[] = Object.freeze([
  step('check:no-new-js', 'npm', ['run', 'check:no-new-js']),
  step('licenses:check', 'npm', ['run', 'licenses:check']),
  step('public:check', 'npm', ['run', 'public:check']),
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
