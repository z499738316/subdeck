// gate:dev 结果复用：指纹计算与记录读写。只被 scripts/gate-*.mjs 与单测调用。
// 指纹口径见 docs/coding-standards.md 24.1；记录文件位于仓库根且被 .gitignore 的 .tmp-* 覆盖。
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runGit, writeJsonFile } from './gate-common.js';

export const GATE_RECORD_FILE = '.tmp-gate-dev.json';
export const GATE_RECORD_VERSION = 1;
const MAX_GIT_OUTPUT = 1024 * 1024 * 1024;
const RECORD_FIELDS = ['version', 'fingerprint', 'head', 'baseRef', 'baseCommit', 'recordedAt'];

export function gateRecordPath(cwd) {
  return path.join(cwd, GATE_RECORD_FILE);
}

// 与 gate-common.resolveBase 同序（GATE_BASE_REF -> merge-base HEAD origin/main -> HEAD），
// 区别是 env 可注入，便于单测；gate 运行时传入 process.env，结论与 resolveBase 一致。
export function resolveGateBase(cwd, env = process.env) {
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
function gitBuffer(cwd, args) {
  const result = spawnSync('git', args, { cwd, maxBuffer: MAX_GIT_OUTPUT });
  if (result.error || result.status !== 0) {
    const detail = result.error ? result.error.message : String(result.stderr || '').trim();
    return { ok: false, error: `git ${args[0]} 失败：${detail}` };
  }
  return { ok: true, data: result.stdout };
}

function hashUntrackedEntry(cwd, rel) {
  const full = path.join(cwd, rel);
  try {
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) return `link:${fs.readlinkSync(full)}`;
    if (!stat.isFile()) return `other:${stat.mode}`;
    return crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
  } catch (e) {
    return `unreadable:${e.code || 'error'}`;
  }
}

function untrackedDigest(cwd) {
  const listed = gitBuffer(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (!listed.ok) return listed;
  const files = listed.data.toString('utf8').split('\0').filter(Boolean).sort();
  const lines = files.map((rel) => `${rel}\0${hashUntrackedEntry(cwd, rel)}`);
  return { ok: true, data: lines.join('\n') };
}

const DIFF_FLAGS = ['--binary', '--no-color', '--no-ext-diff', '--no-textconv'];

// 指纹 = sha256(HEAD、GATE_BASE_REF 原值、解析出的 base commit、工作区 vs HEAD 的 diff、
// 暂存区 diff、未跟踪且未忽略文件的路径+内容哈希)。gitignored 文件不计入。
export function computeGateFingerprint({ cwd, env = process.env } = {}) {
  const head = runGit(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (!head.ok) return { ok: false, error: '无法解析 HEAD' };
  const base = resolveGateBase(cwd, env);
  if (!base.ok) return { ok: false, error: base.error };
  const baseRef = String(env.GATE_BASE_REF || '').trim();
  const worktree = gitBuffer(cwd, ['diff', ...DIFF_FLAGS, 'HEAD', '--']);
  if (!worktree.ok) return worktree;
  const staged = gitBuffer(cwd, ['diff', '--cached', ...DIFF_FLAGS, '--']);
  if (!staged.ok) return staged;
  const untracked = untrackedDigest(cwd);
  if (!untracked.ok) return untracked;
  const hash = crypto.createHash('sha256');
  for (const part of [head.stdout.trim(), baseRef, base.base]) hash.update(`${part}\n`);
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
  };
}

function isValidRecord(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (data.version !== GATE_RECORD_VERSION) return false;
  if (typeof data.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(data.fingerprint)) {
    return false;
  }
  return ['head', 'baseRef', 'baseCommit', 'recordedAt'].every(
    (key) => typeof data[key] === 'string',
  );
}

// 返回 { ok: true, record } 或 { ok: false, reason }；任何异常都折叠为“无记录”。
export function readGateRecord(file) {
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

export function writeGateRecord(file, current, now = new Date()) {
  const record = {
    version: GATE_RECORD_VERSION,
    fingerprint: current.fingerprint,
    head: current.head,
    baseRef: current.baseRef,
    baseCommit: current.baseCommit,
    recordedAt: now.toISOString(),
  };
  writeJsonFile(file, Object.fromEntries(RECORD_FIELDS.map((key) => [key, record[key]])));
  return record;
}

function mismatchReason(record, current) {
  if (record.head !== current.head) return 'HEAD 变化';
  if (record.baseRef !== current.baseRef || record.baseCommit !== current.baseCommit) {
    return 'base 变化（GATE_BASE_REF 或 merge-base）';
  }
  return '指纹不同（已跟踪/暂存/删除/未跟踪文件内容有变化）';
}

// 复用判定：指纹完全一致才复用；否则给出失效原因。不抛异常。
export function explainGateReuse({ cwd, env = process.env, recordPath } = {}) {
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
