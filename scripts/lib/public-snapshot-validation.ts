// 公开快照候选验证：复用 open-source-manifest 与 public:check 的同一组规则
// （敏感路径、内部引用守卫、docs:check、脱敏扫描、导出树结构测试）；不复制第二份 include 清单。
import fs from 'node:fs';
import path from 'node:path';
import {
  INTERNAL_PIPELINE_FILES,
  internalReferenceViolations,
  listPublishFiles,
  runExportTests,
  sensitivePathViolations,
  type loadManifest,
} from '../public-check.ts';
import { checkDocs } from '../check-docs.ts';
import { scanTree } from './public-scan.ts';
import { createOwnedTempDir, installSignalCleanup, removeOwnedTempDir } from './secure-tmp.ts';
import { checkPathComponents, runGit } from './git-safe.ts';

export type PublicManifest = ReturnType<typeof loadManifest>;

export interface ExportTestRun {
  status: number | null;
  tests?: number;
}

export type ExportTestRunner = (target: string) => ExportTestRun;

export interface ValidationOptions {
  /** 写入/推送前强制运行导出树门禁（与 public:check 同源结构测试 + hits/export_failures 检查）。 */
  exportGate?: boolean;
  /** 测试注入 seam；默认真实运行 public-check 的 EXPORT_STRUCTURE_TESTS。 */
  runExportTestsImpl?: ExportTestRunner;
}

export interface ValidationResult {
  ok: boolean;
  findings: string[];
  files: string[];
  scanned: number;
  hits: number;
  exportFailures: number;
  exportTests: number;
  exportGateRan: boolean;
}

const TEMP_PREFIX = 'subdeck-public-sync-';

function trackedFiles(root: string): { files: string[]; error?: string } {
  const result = runGit(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (!result.ok) return { files: [], error: '无法读取候选文件列表（git ls-files 失败）' };
  // 批次 4 返工 P2：工作区已删除但仍在索引里的文件（如前端重写批量删旧页面）不参与
  // 候选集——与 check-size/function-size 的 existsSync 过滤同口径，否则报「候选文件无法读取」。
  const files = result.stdout
    .toString('utf8')
    .split('\0')
    .filter((file) => {
      if (file === '') return false;
      try {
        fs.lstatSync(path.join(root, file));
        return true;
      } catch {
        return false;
      }
    })
    .sort();
  return { files };
}

function pathIssueMessage(issue: string, file: string): string {
  switch (issue) {
    case 'parent-symlink':
      return `父目录符号链接不得进入公开快照：${file}`;
    case 'symlink':
      return `符号链接不得进入公开快照：${file}`;
    case 'not-directory':
      return `路径包含非目录组件：${file}`;
    case 'not-regular-file':
      return `非普通文件不得进入公开快照：${file}`;
    case 'missing':
      return `候选文件无法读取：${file}`;
    default:
      return `路径越界：${file}`;
  }
}

function structuralFindings(
  root: string,
  manifest: PublicManifest,
  tracked: string[],
): { findings: string[]; files: string[] } {
  const findings: string[] = [];
  for (const violation of sensitivePathViolations(tracked)) {
    findings.push(`敏感文件进入发布集：${violation.file}（${violation.label}）`);
  }
  const files = listPublishFiles(manifest, tracked, root);
  for (const internal of INTERNAL_PIPELINE_FILES) {
    if (files.includes(internal)) findings.push(`内部流水线文件进入发布集：${internal}`);
  }
  for (const file of tracked) {
    const check = checkPathComponents(root, file);
    if (!check.ok) {
      findings.push(pathIssueMessage(check.issue || 'unsafe', file));
    }
  }
  for (const file of files) {
    if (!checkPathComponents(root, file).ok && !findings.some((item) => item.endsWith(file))) {
      findings.push(`路径越界：${file}`);
    }
  }
  return { findings, files };
}

function copyCandidateFiles(root: string, target: string, files: string[]): string[] {
  const findings: string[] = [];
  for (const file of files) {
    const check = checkPathComponents(root, file);
    if (!check.ok) {
      findings.push(pathIssueMessage(check.issue || 'unsafe', file));
      continue;
    }
    const destination = path.join(target, file);
    let fd: number | null = null;
    try {
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
      fd = fs.openSync(path.join(root, file), flags);
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) {
        findings.push(`非普通文件不得进入公开快照：${file}`);
        continue;
      }
      fs.writeFileSync(destination, fs.readFileSync(fd));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      findings.push(
        code === 'ELOOP' ? `符号链接不得进入公开快照：${file}` : `候选文件无法读取：${file}`,
      );
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  }
  return findings;
}

function scanCopiedTree(
  target: string,
  manifest: PublicManifest,
  files: string[],
): { findings: string[]; scanned: number; hits: number } {
  const findings: string[] = [];
  for (const finding of checkDocs(target).findings) {
    if (finding.level === 'error') {
      findings.push(
        `docs-check ${finding.rule} ${finding.file}:${finding.line} ${finding.message}`,
      );
    }
  }
  for (const violation of internalReferenceViolations(target, files)) {
    findings.push(`内部引用：${violation.file}:${violation.line} ${violation.kind}`);
  }
  const scan = scanTree(target, manifest);
  for (const hit of scan.hits) {
    findings.push(`公开扫描命中：${hit.file}:${hit.line} ${hit.category}`);
  }
  return { findings, scanned: scan.scanned, hits: scan.hits.length };
}

interface TempValidation {
  findings: string[];
  scanned: number;
  hits: number;
  exportFailures: number;
  exportTests: number;
  exportGateRan: boolean;
}

function defaultExportTestRunner(target: string): ExportTestRun {
  const result = runExportTests(target);
  return { status: result.status, tests: result.tests };
}

function emptyTempValidation(findings: string[]): TempValidation {
  return {
    findings,
    scanned: 0,
    hits: 0,
    exportFailures: 0,
    exportTests: 0,
    exportGateRan: false,
  };
}

function applyExportGate(
  temp: string,
  scan: { findings: string[]; scanned: number; hits: number },
  options: ValidationOptions,
): { findings: string[]; exportFailures: number; exportTests: number; exportGateRan: boolean } {
  const findings = [...scan.findings];
  if (!options.exportGate) {
    return { findings, exportFailures: 0, exportTests: 0, exportGateRan: false };
  }
  const runner = options.runExportTestsImpl || defaultExportTestRunner;
  const run = runner(temp);
  const exportTests = typeof run.tests === 'number' ? run.tests : 0;
  const exportFailures = run.status === 0 ? 0 : 1;
  if (exportFailures !== 0) {
    findings.push(`导出树门禁失败：export_failures=${exportFailures}（${exportTests} 个测试文件）`);
  }
  if (scan.hits !== 0) findings.push(`导出树门禁失败：hits=${scan.hits}`);
  return { findings, exportFailures, exportTests, exportGateRan: true };
}

function validateTempTree(
  root: string,
  manifest: PublicManifest,
  files: string[],
  temp: string,
  options: ValidationOptions,
): TempValidation {
  const copyFindings = copyCandidateFiles(root, temp, files);
  if (copyFindings.length) return emptyTempValidation(copyFindings);
  const scan = scanCopiedTree(temp, manifest, files);
  const gate = applyExportGate(temp, scan, options);
  return {
    findings: gate.findings,
    scanned: scan.scanned,
    hits: scan.hits,
    exportFailures: gate.exportFailures,
    exportTests: gate.exportTests,
    exportGateRan: gate.exportGateRan,
  };
}

function validateWithTemp(
  root: string,
  manifest: PublicManifest,
  files: string[],
  options: ValidationOptions,
): TempValidation {
  let temp: string | null = null;
  const cleanup = () => {
    if (temp) removeOwnedTempDir(temp, { prefix: TEMP_PREFIX });
  };
  const uninstall = installSignalCleanup(cleanup);
  try {
    temp = createOwnedTempDir(TEMP_PREFIX);
    return validateTempTree(root, manifest, files, temp, options);
  } catch (error) {
    return emptyTempValidation([
      `候选树验证失败：${error instanceof Error ? error.message : String(error)}`,
    ]);
  } finally {
    cleanup();
    uninstall();
  }
}

export function validatePublicSnapshot(
  root: string,
  manifest: PublicManifest,
  options: ValidationOptions = {},
): ValidationResult {
  const tracked = trackedFiles(root);
  if (tracked.error) {
    return {
      ok: false,
      findings: [tracked.error],
      files: [],
      scanned: 0,
      hits: 0,
      exportFailures: 0,
      exportTests: 0,
      exportGateRan: false,
    };
  }
  const structural = structuralFindings(root, manifest, tracked.files);
  const existing = structural.files.filter((file) => fs.existsSync(path.join(root, file)));
  const scanned =
    structural.findings.length > 0
      ? {
          findings: [] as string[],
          scanned: 0,
          hits: 0,
          exportFailures: 0,
          exportTests: 0,
          exportGateRan: false,
        }
      : validateWithTemp(root, manifest, existing, options);
  const findings = [...structural.findings, ...scanned.findings];
  return {
    ok: findings.length === 0,
    findings,
    files: structural.files,
    scanned: scanned.scanned,
    hits: scanned.hits,
    exportFailures: scanned.exportFailures,
    exportTests: scanned.exportTests,
    exportGateRan: scanned.exportGateRan,
  };
}
