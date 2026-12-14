// gate:dev / gate:test 结果复用：指纹计算与记录读写。只被 scripts/gate-*.ts 与单测调用。
// 指纹口径见 docs/coding-standards.md 24.1；记录文件位于仓库根且被 .gitignore 的 .tmp-* 覆盖。
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BaseResult } from './gate-common.ts';
import { runGit, writeJsonFile } from './gate-common.ts';

export interface GateFingerprint {
  ok: boolean;
  fingerprint?: string;
  head?: string;
  baseRef?: string;
  baseCommit?: string;
  envHash?: string;
  error?: string;
}

export interface GateRecord {
  [key: string]: unknown;
  version?: number;
  fingerprint?: string;
  head?: string;
  baseRef?: string;
  baseCommit?: string;
  envHash?: string;
  recordedAt?: string;
  logPath?: string;
}

type BufferResult =
  { ok: true; data: Buffer; error?: string } | { ok: false; data?: Buffer; error: string };

export type ReuseDecision =
  | {
      reuse: true;
      reason: string;
      current?: GateFingerprint;
      record: GateRecordReady;
      dirty?: boolean;
    }
  | {
      reuse: false;
      reason: string;
      current?: GateFingerprint;
      record?: GateRecordReady;
      dirty?: boolean;
    };

export type GateRecordReady = GateRecord & {
  head: string;
  baseRef: string;
  baseCommit: string;
  envHash: string;
  recordedAt: string;
};

export type GateRecordRead =
  | { ok: true; record: GateRecordReady; reason?: string }
  | { ok: false; record?: GateRecordReady; reason: string };

export const GATE_RECORD_FILE = '.tmp-gate-dev.json';
export const GATE_TEST_RECORD_FILE = '.tmp-gate-test.json';
export const GATE_RECORD_VERSION = 1;
// 工作区不干净时的固定失效原因：--explain 与全量运行都按此文案报告。
export const DIRTY_WORKTREE_REASON = '不复用（工作区不干净）';
const MAX_GIT_OUTPUT = 1024 * 1024 * 1024;
const RECORD_FIELDS = [
  'version',
  'fingerprint',
  'head',
  'baseRef',
  'baseCommit',
  'envHash',
  'recordedAt',
];
const TEST_RECORD_FIELDS = [...RECORD_FIELDS, 'logPath'];

export function gateRecordPath(cwd: string): string {
  return path.join(cwd, GATE_RECORD_FILE);
}

export function gateTestRecordPath(cwd: string): string {
  return path.join(cwd, GATE_TEST_RECORD_FILE);
}

// 复用前提：工作区干净 = git status --porcelain 为空；gitignored 文件不算脏。
export function worktreeStatus(cwd: string): { ok: boolean; dirty: boolean; error?: string } {
  const result = runGit(cwd, ['status', '--porcelain']);
  if (!result.ok) {
    return { ok: false, dirty: false, error: result.stderr.trim() || 'git status 失败' };
  }
  return { ok: true, dirty: result.stdout.trim() !== '' };
}

// 与 gate-common.resolveBase 同序（GATE_BASE_REF -> merge-base HEAD origin/main -> HEAD），
// 区别是 env 可注入，便于单测；gate 运行时传入 process.env，结论与 resolveBase 一致。
export function resolveGateBase(cwd: string, env: NodeJS.ProcessEnv = process.env): BaseResult {
  const envRef = String(env.GATE_BASE_REF || '').trim();
  if (envRef) {
    const verify = runGit(cwd, ['rev-parse', '--verify', `${envRef}^{commit}`]);
    if (!verify.ok) return { ok: false, error: `GATE_BASE_REF 无效：${envRef}` };
    return { ok: true, base: verify.stdout.trim(), source: 'GATE_BASE_REF' };
  }
  const origin = runGit(cwd, ['rev-parse', '--verify', 'origin/main^{commit}']);
  if (origin.ok) {
    const mergeBase = runGit(cwd, ['merge-base', 'HEAD', 'origin/main']);
    if (!mergeBase.ok || !mergeBase.stdout.trim()) {
      return { ok: false, error: '无法计算 merge-base HEAD origin/main' };
    }
    return { ok: true, base: mergeBase.stdout.trim(), source: 'merge-base' };
  }
  const head = runGit(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (!head.ok) return { ok: false, error: '无法解析 HEAD；仓库需要至少一次提交' };
  return { ok: true, base: head.stdout.trim(), source: 'HEAD' };
}

// diff 可能远超 runGit 默认 1MB 缓冲，这里按 Buffer 读取并放宽上限。
function gitBuffer(cwd: string, args: string[]): BufferResult {
  const result = spawnSync('git', args, { cwd, maxBuffer: MAX_GIT_OUTPUT });
  if (result.error || result.status !== 0) {
    const detail = result.error ? result.error.message : String(result.stderr || '').trim();
    return { ok: false, error: `git ${args[0]} 失败：${detail}` };
  }
  return { ok: true, data: result.stdout };
}

function hashUntrackedEntry(cwd: string, rel: string): string {
  const full = path.join(cwd, rel);
  try {
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) return `link:${fs.readlinkSync(full)}`;
    if (!stat.isFile()) return `other:${stat.mode}`;
    return crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
  } catch (e) {
    const code = typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined;
    return `unreadable:${code || 'error'}`;
  }
}

function untrackedDigest(
  cwd: string,
): { ok: true; data: string; error?: string } | { ok: false; data?: string; error: string } {
  const listed = gitBuffer(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (!listed.ok) return { ok: false, error: listed.error };
  const files = listed.data.toString('utf8').split('\0').filter(Boolean).sort();
  const lines = files.map((rel) => `${rel}\0${hashUntrackedEntry(cwd, rel)}`);
  return { ok: true, data: lines.join('\n') };
}

const DIFF_FLAGS = ['--binary', '--no-color', '--no-ext-diff', '--no-textconv'];

// 影响实际执行用例集合的环境项：值只以 sha256 参与指纹，不写入记录明文。
const ENV_FINGERPRINT_KEYS = Object.freeze([
  'VM_ENABLED',
  'VM_URL',
  'VM_TEST_BINARY',
  'SUBDECK_REALTEST_DIR',
  'E2E_VM_URL',
  'E2E_VM_ENABLED',
  'E2E_SHARDS',
  'HOST_AGENT_ASSET_DIR',
]);

function envFingerprint(env: NodeJS.ProcessEnv): string {
  const hash = crypto.createHash('sha256');
  for (const key of ENV_FINGERPRINT_KEYS) {
    const value = env[key];
    const digest =
      typeof value === 'string' && value !== ''
        ? crypto.createHash('sha256').update(value).digest('hex')
        : '';
    hash.update(`${key}=${digest}\n`);
  }
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : '';
  hash.update(`uid=${uid}\n`);
  return hash.digest('hex');
}

// 指纹 = sha256(HEAD、GATE_BASE_REF 原值、解析出的 base commit、工作区 vs HEAD 的 diff、
// 暂存区 diff、未跟踪且未忽略文件的路径+内容哈希)。gitignored 文件不计入。
export function computeGateFingerprint({
  cwd,
  env = process.env,
}: {
  cwd: string;
  env?: NodeJS.ProcessEnv;
}): GateFingerprint {
  const head = runGit(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (!head.ok) return { ok: false, error: '无法解析 HEAD' };
  const base = resolveGateBase(cwd, env);
  if (!base.ok) return { ok: false, error: base.error };
  const baseRef = String(env.GATE_BASE_REF || '').trim();
  const worktree = gitBuffer(cwd, ['diff', ...DIFF_FLAGS, 'HEAD', '--']);
  if (!worktree.ok) return { ok: false, error: worktree.error };
  const staged = gitBuffer(cwd, ['diff', '--cached', ...DIFF_FLAGS, '--']);
  if (!staged.ok) return { ok: false, error: staged.error };
  const untracked = untrackedDigest(cwd);
  if (!untracked.ok) return { ok: false, error: untracked.error };
  const envHash = envFingerprint(env);
  const hash = crypto.createHash('sha256');
  // 归一化口径（S6-Opt-6b）：只用解析后的 base commit 参与指纹。GATE_BASE_REF 原值
  // （tag/短 sha/空=merge-base）只是"如何找到 base"的方式，同一 commit 的不同写法不应触发重跑；
  // baseRef 仍写入记录供人查看。工作区不干净时 gate:test 级复用另有硬门槛。
  for (const part of [head.stdout.trim(), base.base, envHash]) hash.update(`${part}\n`);
  for (const [label, data] of [
    ['worktree', worktree.data],
    ['staged', staged.data],
    ['untracked', untracked.data],
  ]) {
    hash.update(`--${label}:${data.length}\n`);
    hash.update(data);
  }
  return {
    ok: true,
    fingerprint: hash.digest('hex'),
    head: head.stdout.trim(),
    baseRef,
    baseCommit: base.base,
    envHash,
  };
}

function isValidRecord(data: unknown): data is GateRecordReady {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const record = data as Record<string, unknown>;
  if (record.version !== GATE_RECORD_VERSION) return false;
  if (typeof record.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(record.fingerprint)) {
    return false;
  }
  return (
    ['head', 'baseRef', 'baseCommit', 'envHash', 'recordedAt'].every(
      (key) => typeof record[key] === 'string',
    ) && /^[0-9a-f]{64}$/.test(String(record.envHash))
  );
}

// 返回 { ok: true, record } 或 { ok: false, reason }；任何异常都折叠为“无记录”。
export function readGateRecord(file: string): GateRecordRead {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: false, reason: '无记录' };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, reason: '记录损坏（非 JSON）' };
  }
  if (!isValidRecord(data)) return { ok: false, reason: '记录格式不对（缺字段或版本不符）' };
  return { ok: true, record: data };
}

// test 记录比 dev 记录多 logPath；缺 logPath 视为不完整记录（无法引用机器门禁日志）。
export function readGateTestRecord(file: string): GateRecordRead {
  const stored = readGateRecord(file);
  if (!stored.ok) return stored;
  if (typeof stored.record.logPath !== 'string' || !stored.record.logPath.trim()) {
    return { ok: false, reason: '记录格式不对（缺 logPath）' };
  }
  return stored;
}

function buildRecord(current: GateFingerprint, now: Date): GateRecord {
  return {
    version: GATE_RECORD_VERSION,
    fingerprint: current.fingerprint,
    head: current.head,
    baseRef: current.baseRef,
    baseCommit: current.baseCommit,
    envHash: current.envHash,
    recordedAt: now.toISOString(),
  };
}

function writeRecord(file: string, record: GateRecord, fields: readonly string[]): GateRecord {
  writeJsonFile(file, Object.fromEntries(fields.map((key) => [key, record[key]])));
  return record;
}

export function writeGateRecord(
  file: string,
  current: GateFingerprint,
  now = new Date(),
): GateRecord {
  return writeRecord(file, buildRecord(current, now), RECORD_FIELDS);
}

// test 记录：同 dev 六字段 + logPath（仓库根相对路径）。
export function writeGateTestRecord(
  file: string,
  current: GateFingerprint,
  logPath: string,
  now = new Date(),
): GateRecord {
  const record = { ...buildRecord(current, now), logPath };
  return writeRecord(file, record, TEST_RECORD_FIELDS);
}

function mismatchReason(record: GateRecord, current: GateFingerprint): string {
  if (record.head !== current.head) return 'HEAD 变化';
  if (record.baseCommit !== current.baseCommit) {
    return 'base 变化（解析后的 base commit 不同）';
  }
  return '指纹不同（已跟踪/暂存/删除/未跟踪文件内容有变化）';
}

// 复用判定：指纹完全一致才复用；否则给出失效原因。不抛异常。
export function explainGateReuse({
  cwd,
  env = process.env,
  recordPath,
}: {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  recordPath?: string;
}): ReuseDecision {
  const file = recordPath || gateRecordPath(cwd);
  const current = computeGateFingerprint({ cwd, env });
  if (!current.ok) return { reuse: false, reason: `无法计算指纹：${current.error}`, current };
  const stored = readGateRecord(file);
  if (!stored.ok) return { reuse: false, reason: stored.reason, current };
  if (stored.record.fingerprint !== current.fingerprint) {
    return { reuse: false, reason: mismatchReason(stored.record, current), current };
  }
  return { reuse: true, reason: '指纹一致', current, record: stored.record };
}

// gate:test 复用判定：记录合法、指纹与 base 一致、工作区干净才复用。
// 工作区脏优先报告固定文案，不因记录缺失/损坏掩盖“脏不复用”的安全前提。不抛异常。
export function explainGateTestReuse({
  cwd,
  env = process.env,
  recordPath,
}: {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  recordPath?: string;
}): ReuseDecision {
  const file = recordPath || gateTestRecordPath(cwd);
  const current = computeGateFingerprint({ cwd, env });
  if (!current.ok) return { reuse: false, reason: `无法计算指纹：${current.error}`, current };
  const status = worktreeStatus(cwd);
  if (!status.ok) {
    return { reuse: false, reason: `无法读取工作区状态：${status.error}`, current };
  }
  if (status.dirty) return { reuse: false, reason: DIRTY_WORKTREE_REASON, current, dirty: true };
  const stored = readGateTestRecord(file);
  if (!stored.ok) return { reuse: false, reason: stored.reason, current };
  if (stored.record.fingerprint !== current.fingerprint) {
    return { reuse: false, reason: mismatchReason(stored.record, current), current };
  }
  return { reuse: true, reason: '指纹一致', current, record: stored.record };
}
