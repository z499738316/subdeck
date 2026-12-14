// gate:test 全量运行支撑：日志 tee 与 test 复用记录写入。判定逻辑在 gate-fingerprint.ts。
// 记录口径见 docs/coding-standards.md 24.1：只有全部步骤成功、运行前后指纹一致且工作区干净才写。
import fs from 'node:fs';
import path from 'node:path';
import type { GateFingerprint, ReuseDecision } from './gate-fingerprint.ts';
import { fromCwd } from './gate-common.ts';
import {
  computeGateFingerprint,
  DIRTY_WORKTREE_REASON,
  gateTestRecordPath,
  worktreeStatus,
  writeGateTestRecord,
} from './gate-fingerprint.ts';

export {
  explainGateTestReuse,
  GATE_TEST_RECORD_FILE,
  gateTestRecordPath,
  readGateTestRecord,
  writeGateTestRecord,
} from './gate-fingerprint.ts';

export const GATE_TEST_LOG_DIR = '.quality/logs';

// 日志路径：.quality/logs/gate-test-<ISO 紧凑时间戳>.log（gitignored，本机保留）。
export function gateTestLogPath(cwd: string, now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:.]/g, '');
  return path.join(cwd, GATE_TEST_LOG_DIR, `gate-test-${stamp}.log`);
}

// 开一次全量运行：建日志、记运行前指纹，返回写日志函数与收尾（写记录）函数。
export interface GateTestRunOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  recordPath?: string;
  logPath?: string;
  now?: Date;
  log?: (line: string) => void;
}

export interface GateTestRun {
  logPath: string;
  log: (line: string) => void;
  finish: () => number;
}

export function openGateTestRun({
  cwd,
  env = process.env,
  recordPath,
  logPath,
  now = new Date(),
  log = console.log,
}: GateTestRunOptions): GateTestRun {
  const file = logPath || gateTestLogPath(cwd, now);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  const before = computeGateFingerprint({ cwd, env });
  const write = (line: string): void => {
    log(line);
    fs.appendFileSync(file, `${line}\n`);
  };
  const finish = () => finalizeGateTest({ cwd, env, recordPath, file, before, log: write });
  return { logPath: file, log: write, finish };
}

// 收尾：指纹/工作区不满足时明确说明并返回 0（通过但不可复用）；满足时写 test 记录。
function finalizeGateTest({
  cwd,
  env,
  recordPath,
  file,
  before,
  log,
}: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  recordPath?: string;
  file: string;
  before: GateFingerprint;
  log: (line: string) => void;
}): number {
  if (!before.ok) {
    log(`[gate:test] 通过，但无法计算指纹（${before.error}），不写复用记录`);
    return 0;
  }
  const after = computeGateFingerprint({ cwd, env });
  if (!after.ok || after.fingerprint !== before.fingerprint) {
    log('[gate:test] 通过，但运行期间工作区发生变化，不写复用记录');
    return 0;
  }
  const status = worktreeStatus(cwd);
  if (!status.ok) {
    log(`[gate:test] 通过，但无法读取工作区状态（${status.error}），不写复用记录`);
    return 0;
  }
  if (status.dirty) {
    log('[gate:test] 通过但工作区脏，不写复用记录');
    return 0;
  }
  const rel = fromCwd(cwd, file);
  writeGateTestRecord(recordPath || gateTestRecordPath(cwd), after, rel);
  log(`[gate:test] 通过，已记录复用指纹（HEAD ${after.head?.slice(0, 7)}，日志 ${rel}）`);
  return 0;
}

export function describeTestReuse(decision: ReuseDecision): string {
  if (decision.reuse) {
    const { head, recordedAt, logPath } = decision.record;
    const at = `HEAD ${head.slice(0, 7)}，记录于 ${recordedAt}，日志路径 ${logPath}`;
    return `[gate:test] 复用上次 gate:test 结果（${at}）`;
  }
  if (decision.reason === DIRTY_WORKTREE_REASON) return `[gate:test] ${decision.reason}`;
  return `[gate:test] 不复用 gate:test 结果：${decision.reason}`;
}
