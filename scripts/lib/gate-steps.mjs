// 质量门禁步骤清单与执行器：gate-dev.mjs / gate-test.mjs 共用。
// 步骤清单是 gate:dev / gate:test 的唯一事实来源；契约测试按本文件导出的数组断言实际步骤。
import { spawnSync } from 'node:child_process';
import { computeGateFingerprint, gateRecordPath, writeGateRecord } from './gate-fingerprint.mjs';
import { decideWebStep } from './gate-web-changes.mjs';

export {
  computeGateFingerprint,
  explainGateReuse,
  gateRecordPath,
  readGateRecord,
  resolveGateBase,
  writeGateRecord,
  GATE_RECORD_FILE,
} from './gate-fingerprint.mjs';

export { decideWebStep, detectWebChanges } from './gate-web-changes.mjs';

// when: 'web-changed' 表示条件步骤：相对门禁 base 改动了 web/ 才执行，否则跳过并打印原因；
// 判定不了时照常执行。其余步骤无 when，总是执行。
const step = (name, cmd, args, when) =>
  Object.freeze({ name, cmd, args: Object.freeze(args), ...(when ? { when } : {}) });

// git diff --check HEAD → docs:check → lint（变更集）→ lint:all（全量 eslint . 0 error）→ format:check → typecheck → build:web
// → check:size → ui:check（仅改了 web/ 时；排在 build:web 之后，检查本次源码的构建结果）。
export const GATE_DEV_STEPS = Object.freeze([
  step('diff-check', 'git', ['diff', '--check', 'HEAD']),
  step('docs:check', 'npm', ['run', 'docs:check']),
  step('lint', 'npm', ['run', 'lint']),
  step('lint:all', 'npm', ['run', 'lint:all']),
  step('format:check', 'npm', ['run', 'format:check']),
  step('typecheck', 'npm', ['run', 'typecheck']),
  step('build:web', 'npm', ['run', 'build:web']),
  step('check:size', 'npm', ['run', 'check:size']),
  step('ui:check', 'npm', ['run', 'ui:check'], 'web-changed'),
]);

// 测试步骤任何情况下都不跳过；npm test 不追加参数，保留其临时 DATA_DIR 行为。
export const GATE_TEST_STEPS = Object.freeze([
  step('test', 'npm', ['test']),
  step('test:web', 'npm', ['run', 'test:web']),
  step('e2e', 'npm', ['run', 'e2e']),
]);

// 串行执行；任一步失败立即返回该步退出码（信号/启动失败按 1），后续不跑。
// 条件步骤合法跳过视为成功，不影响后续步骤与记录写入。
export function runSteps(steps, { cwd, env = process.env, label = 'gate', log = console.log }) {
  for (const [index, item] of steps.entries()) {
    const tag = `[${label}] ${index + 1}/${steps.length}`;
    if (item.when === 'web-changed') {
      const decision = decideWebStep({ cwd, env, name: item.name });
      log(`${tag} ${decision.message}`);
      if (!decision.run) continue;
    }
    log(`${tag} ${item.name}: ${item.cmd} ${item.args.join(' ')}`);
    const result = spawnSync(item.cmd, item.args, { cwd, env, stdio: 'inherit' });
    if (result.error || result.status !== 0) {
      const rc = typeof result.status === 'number' && result.status !== 0 ? result.status : 1;
      log(`[${label}] ${item.name} 失败（exit ${rc}），后续步骤不再执行`);
      return rc;
    }
  }
  return 0;
}

// 执行 gate:dev 全部步骤；全部成功且运行前后指纹一致才写记录。返回退出码。
export function runGateDev({
  cwd,
  env = process.env,
  recordPath,
  steps = GATE_DEV_STEPS,
  log = console.log,
}) {
  const file = recordPath || gateRecordPath(cwd);
  const before = computeGateFingerprint({ cwd, env });
  const rc = runSteps(steps, { cwd, env, label: 'gate:dev', log });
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
  log(`[gate:dev] 通过，已记录指纹（HEAD ${after.head.slice(0, 7)}）`);
  return 0;
}

export function describeReuse(decision) {
  if (decision.reuse) {
    const head = decision.record.head.slice(0, 7);
    return `[gate:test] 复用 gate:dev 结果（HEAD ${head}，记录时间 ${decision.record.recordedAt}）`;
  }
  return `[gate:test] 不复用 gate:dev 结果：${decision.reason}`;
}
