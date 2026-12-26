#!/usr/bin/env node
// 私有 main → public-snapshot 同步检查/脚本：默认只读 dry-run，不创建分支/commit、不推送、不改工作区。
// 写/推送必须显式 --write --confirm <branch>（与 --branch 完全一致），默认拒绝；绝不 force-push。
// 写入前自动为公开子集重算 .quality/structure-baseline.json（把候选树物化到临时目录，
// 复用 scripts/check-structure-baseline.ts 的 --write/--check --root），
// 修复公开树因 manifest 排除内部文件导致的基线漂移（2026-12-26）。
// 用法：
//   node scripts/public-snapshot-sync.ts [--branch public-snapshot] [--remote <远端名>] [--root <dir>]
//   node scripts/public-snapshot-sync.ts --write --confirm public-snapshot [--push --push-remote <url>]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadManifest } from './public-check.ts';
import { validatePublicSnapshot } from './lib/public-snapshot-validation.ts';
import type { ExportTestRunner } from './lib/public-snapshot-validation.ts';
import {
  buildSnapshotCommit,
  currentBranch,
  diffSnapshot,
  gitBlobSha,
  listTargetTree,
  pushSnapshot,
  readSourceEntries,
  snapshotRef,
  updateBranchRef,
} from './lib/public-snapshot-git.ts';
import type { SnapshotDiff, SourceEntry } from './lib/public-snapshot-git.ts';
import {
  sanitizeLogText,
  validateBranchName,
  validateRemoteName,
  validateRemoteUrl,
} from './lib/git-safe.ts';

interface CliOptions {
  root: string;
  branch: string;
  remoteName?: string;
  write: boolean;
  confirm?: string;
  push: boolean;
  pushRemote?: string;
  help?: boolean;
}

export interface SyncDeps {
  runExportTestsImpl?: ExportTestRunner;
}

const USAGE =
  '用法：node scripts/public-snapshot-sync.ts [--branch public-snapshot] [--remote <远端名>] [--root <dir>]\n' +
  '      node scripts/public-snapshot-sync.ts --write --confirm <branch> [--push --push-remote <https-url|临时本地路径>]';

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    root: process.cwd(),
    branch: 'public-snapshot',
    write: false,
    push: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--write') options.write = true;
    else if (arg === '--push') options.push = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (
      arg === '--root' ||
      arg === '--branch' ||
      arg === '--remote' ||
      arg === '--confirm' ||
      arg === '--push-remote'
    ) {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} 缺少参数值`);
      if (arg === '--root') options.root = path.resolve(value);
      else if (arg === '--branch') options.branch = value;
      else if (arg === '--remote') options.remoteName = value;
      else if (arg === '--confirm') options.confirm = value;
      else options.pushRemote = value;
      i += 1;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  if (options.help) return options;
  validateBranchName(options.branch);
  if (options.remoteName) validateRemoteName(options.remoteName);
  if (options.confirm !== undefined && !options.write)
    throw new Error('--confirm 只能与 --write 一起使用');
  if (options.write && options.confirm !== options.branch) {
    throw new Error('--write 必须显式提供 --confirm <branch> 且与 --branch 完全一致');
  }
  if (options.push && !options.write) throw new Error('--push 必须与 --write 及显式确认一起使用');
  if (options.push && !options.pushRemote) throw new Error('--push 需要 --push-remote <url>');
  if (options.pushRemote && !options.push) throw new Error('--push-remote 只能与 --push 一起使用');
  if (options.write && options.remoteName)
    throw new Error('写模式只更新本地分支，不能与 --remote 同用');
  if (options.pushRemote) validateRemoteUrl(options.pushRemote);
  return options;
}

function validateRoot(root: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(root);
  } catch {
    throw new Error(`根目录不存在：${root}`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('--root 必须是普通目录');
}

function printList(label: string, mark: string, files: string[]): void {
  if (!files.length) return;
  console.log(`${label}（${files.length}）：`);
  for (const file of files) console.log(`  ${mark} ${sanitizeLogText(file)}`);
}

function printDiff(ref: string, diff: SnapshotDiff, violations: string[]): void {
  console.log(`目标分支：${sanitizeLogText(ref, 200)}`);
  printList('将新增', '+', diff.toAdd);
  printList('将更新', '~', diff.toUpdate);
  printList('将删除/额外', '-', diff.toDelete);
  console.log(`保留：${diff.kept.length} 个文件`);
  for (const violation of violations) console.log(`违规：${sanitizeLogText(violation)}`);
  const drift = diff.toAdd.length + diff.toUpdate.length + diff.toDelete.length;
  console.log(
    `差异摘要：新增 ${diff.toAdd.length}，更新 ${diff.toUpdate.length}，删除/额外 ${diff.toDelete.length}，保留 ${diff.kept.length}，漂移=${drift > 0 || violations.length > 0 ? '是' : '否'}`,
  );
}

const STRUCTURE_BASELINE_FILE = '.quality/structure-baseline.json';

/**
 * 公开子集结构基线重算：公开树按 manifest 合法排除内部文件（pipeline 工具/脚本/测试），
 * 私有树基线直接带入会在公开树上必然漂移（baseline:check 失败，2026-12-23 起公开 CI 每快照必红）。
 * 把候选公开树物化到临时目录，复用仓库自带的 check-structure-baseline（--write 后 --check 复核），
 * 用重算结果替换条目内容；候选集不含基线文件时为无操作（含单元测试夹具）。
 */
function applyPublicBaseline(entries: Map<string, SourceEntry>): void {
  const entry = entries.get(STRUCTURE_BASELINE_FILE);
  if (!entry) return;
  const hasChecker =
    entries.has('scripts/check-structure-baseline.ts') &&
    entries.has('scripts/lib/structure-baseline.ts');
  if (!hasChecker) {
    throw new Error(
      '候选公开树含 .quality/structure-baseline.json 但缺少结构基线脚本，无法为公开子集重算基线',
    );
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-public-baseline-'));
  try {
    for (const [file, source] of entries) {
      const target = path.join(dir, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, source.content);
    }
    const checkerPath = path.join(dir, 'scripts', 'check-structure-baseline.ts');
    for (const step of ['--write', ''] as const) {
      const args = step ? [step] : [];
      const run = spawnSync(process.execPath, [checkerPath, ...args, '--root', dir], {
        encoding: 'utf8',
      });
      if (run.status !== 0) {
        throw new Error(
          `公开树结构基线${step ? '重算' : '复核'}失败：${sanitizeLogText(
            `${run.stdout ?? ''}${run.stderr ?? ''}`,
          )}`,
        );
      }
    }
    const recomputed = fs.readFileSync(path.join(dir, STRUCTURE_BASELINE_FILE));
    if (!recomputed.equals(entry.content)) {
      console.log(
        `已为公开子集重算 ${STRUCTURE_BASELINE_FILE}（排除内部文件后的计数；--write 重算 + --check 复核均通过）`,
      );
    }
    entries.set(STRUCTURE_BASELINE_FILE, {
      mode: entry.mode,
      sha: gitBlobSha(recomputed),
      content: recomputed,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeSnapshot(
  options: CliOptions,
  ref: string,
  entries: Parameters<typeof buildSnapshotCommit>[2],
): number {
  const current = currentBranch(options.root);
  if (current === options.branch) {
    console.error(
      `[public-snapshot-sync] 目标分支 ${options.branch} 当前已检出，拒绝原地改写工作区`,
    );
    return 1;
  }
  try {
    const { commit, oldTip } = buildSnapshotCommit(options.root, ref, entries);
    if (options.push && options.pushRemote) {
      pushSnapshot(options.root, options.pushRemote, options.branch, commit);
    }
    updateBranchRef(options.root, ref, commit, oldTip);
    console.log(
      `已更新 ${ref}：${oldTip.slice(0, 12)} → ${commit.slice(0, 12)}（快进提交，未重写历史）`,
    );
    if (options.push) console.log('已推送提交到远端（未使用强制推送）');
    console.log('public-snapshot-sync: WRITTEN');
    return 0;
  } catch (error) {
    console.error(
      `[public-snapshot-sync] ${sanitizeLogText(error instanceof Error ? error.message : String(error))}`,
    );
    console.error('public-snapshot-sync: FAILED（已停止，未强制推送或重写历史）');
    return 1;
  }
}

function validateSnapshot(
  options: CliOptions,
  deps: SyncDeps,
): { manifest: ReturnType<typeof loadManifest>; files: string[] } | null {
  const manifest = loadManifest();
  const validation = validatePublicSnapshot(options.root, manifest, {
    exportGate: options.write,
    runExportTestsImpl: deps.runExportTestsImpl,
  });
  if (validation.exportGateRan) {
    console.log(
      `导出树门禁：export_tests=${validation.exportTests} export_failures=${validation.exportFailures} hits=${validation.hits}`,
    );
  }
  if (!validation.ok) {
    for (const finding of validation.findings) console.log(`规则违规：${sanitizeLogText(finding)}`);
    console.error(
      `public-snapshot-sync: FAILED（候选公开树未通过检查，${validation.findings.length} 项）`,
    );
    return null;
  }
  return { manifest, files: validation.files };
}

function finishSync(
  options: CliOptions,
  ref: string,
  diff: SnapshotDiff,
  violations: string[],
  entries: Parameters<typeof buildSnapshotCommit>[2],
): number {
  const drift = diff.toAdd.length + diff.toUpdate.length + diff.toDelete.length > 0;
  if (!options.write) {
    if (drift || violations.length) {
      console.log(
        'public-snapshot-sync: DRIFT（dry-run 只读，未创建分支/commit，未推送，未修改工作区）',
      );
      return 1;
    }
    console.log('public-snapshot-sync: UP TO DATE（dry-run 只读，未修改工作区）');
    return 0;
  }
  if (violations.length) {
    console.error('public-snapshot-sync: FAILED（存在违规，拒绝写入）');
    return 1;
  }
  if (!drift) {
    console.log('public-snapshot-sync: UP TO DATE（无漂移，无需写入）');
    return 0;
  }
  return writeSnapshot(options, ref, entries);
}

function runSync(options: CliOptions, deps: SyncDeps = {}): number {
  try {
    validateRoot(options.root);
    const prepared = validateSnapshot(options, deps);
    if (!prepared) return 1;
    const source = readSourceEntries(options.root, prepared.files);
    if (source.findings.length) {
      for (const finding of source.findings) console.log(`规则违规：${sanitizeLogText(finding)}`);
      console.error(`public-snapshot-sync: FAILED（源文件检查失败，${source.findings.length} 项）`);
      return 1;
    }
    applyPublicBaseline(source.entries);
    const ref = snapshotRef(options.branch, options.remoteName);
    let target;
    try {
      target = listTargetTree(options.root, ref);
    } catch (error) {
      console.error(
        `[public-snapshot-sync] ${sanitizeLogText(error instanceof Error ? error.message : '无法访问目标分支')}；未修改任何文件`,
      );
      return 1;
    }
    const diff = diffSnapshot(source.entries, target.entries, prepared.manifest);
    const violations = [...target.violations, ...diff.violations];
    printDiff(ref, diff, violations);
    return finishSync(options, ref, diff, violations, source.entries);
  } catch (error) {
    console.error(
      `[public-snapshot-sync] ${sanitizeLogText(error instanceof Error ? error.message : String(error))}`,
    );
    return 1;
  }
}

export function main(argv: string[] = process.argv.slice(2), deps: SyncDeps = {}): number {
  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(
      `[public-snapshot-sync] ${sanitizeLogText(error instanceof Error ? error.message : String(error))}\n${USAGE}`,
    );
    return 2;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  return runSync(options, deps);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
