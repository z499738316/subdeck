#!/usr/bin/env node
/*
 * 公开树脱敏检查：
 * 1. 读取 scripts/open-source-manifest.json（唯一清单），从 git 跟踪/待提交文件构建临时公开树；
 * 2. 在临时树运行 docs:check、结构不变式测试、公开文档/清单测试与内部引用守卫；
 * 3. 扫描全部文本与图片可读字符串，命中只输出“文件:行 类别”，不输出命中值；
 * 4. 末行固定 `scanned=<n> hits=<n> export_failures=<0|1>`（通过时为 hits=0 且 export_failures=0）。
 *
 * 不做 git 历史重写、不 push、不访问网络。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installSignalCleanup, removeOwnedTempDir } from './lib/secure-tmp.ts';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkDocs } from './check-docs.ts';
import { scanTree, type ScanManifest } from './lib/public-scan.ts';
import { checkPathComponents } from './lib/git-safe.ts';

export { scanTree };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = path.join(ROOT, 'scripts', 'open-source-manifest.json');

interface OpenSourceManifestExclusion {
  pattern: string;
  reason?: string;
}

interface OpenSourceManifest extends ScanManifest {
  version?: number;
  description?: string;
  include?: string[];
  exclude?: OpenSourceManifestExclusion[];
  notes?: string[];
}

interface InternalReferenceViolation {
  file: string;
  line: number;
  kind: string;
}

interface SensitivePathRule {
  label: string;
  test: (file: string) => boolean;
}

interface SensitivePathViolation {
  file: string;
  label: string;
}

interface ExportTestOptions {
  timeout?: number;
}

interface ExportTestResult {
  status: number | null;
  output: string;
  tests: number;
}

interface ScanSummaryInput {
  scanned: number;
  hits: number;
  exportFailures: number;
}

// 内部流水线 CLI 不得进入公开集；清单排除之外再做一次显式断言，防止误改清单。
export const INTERNAL_PIPELINE_FILES = [
  'tools/feishu-pipeline.ts',
  'tools/feishu-pipeline-metrics.ts',
  'scripts/check-pipeline-artifacts.ts',
];
// 公开树里允许出现的内部引用：只限解释“内部目录不发布”的策略文件；
// 其余代码/测试/配置出现内部目录名或内部 CLI 名一律失败。
const POLICY_REFERENCE_FILES = new Map([
  ['scripts/open-source-manifest.json', new Set(['internal-dir', 'internal-pipeline-cli'])],
  ['scripts/public-check.ts', new Set(['internal-dir', 'internal-pipeline-cli'])],
  ['.dockerignore', new Set(['internal-dir'])],
  ['.gitignore', new Set(['internal-dir'])],
  ['.prettierignore', new Set(['internal-dir'])],
  ['eslint.config.js', new Set(['internal-dir'])],
  ['docs/open-source.md', new Set(['internal-dir', 'internal-pipeline-cli'])],
  ['test/open-source-manifest.test.ts', new Set(['internal-pipeline-cli'])],
]);
const INTERNAL_REFERENCE_PATTERNS = [
  { kind: 'internal-dir', pattern: /\.claude(?:\/|\b)/ },
  {
    kind: 'internal-pipeline-cli',
    pattern: /feishu-pipeline|check-pipeline-artifacts/,
  },
];
// 导出树只读验证：公开树必须能在没有内部目录/内部 CLI 的情况下自洽运行。
// 列表覆盖 5 个结构不变式测试 + 所有读取 docs 的公开测试（含 docs/archive
// 相关用例，这些用例在文件缺失时必须跳过而不是失败）。
export const EXPORT_STRUCTURE_TESTS = [
  'test/b7-structure-invariants.test.ts',
  'test/b7-legacy-removal.test.ts',
  'test/docs-check.test.ts',
  'test/open-source-manifest.test.ts',
  'test/e2e-path-safety.test.ts',
  'test/open-source-files.test.ts',
  'test/fastify-b2-report.test.ts',
  'test/ai-assistant-mcp-doc.test.ts',
  'test/dockerfile-vm-bundle.test.ts',
  'test/english-docs.test.ts',
  // 批次 1 起该用例需要 dist loader/构建（平台 .ts 的运行期入口）；公开导出树不构建后端，
  // 其 schema/docs 结构断言由 test/vm-docs-contract.test.ts 在导出树覆盖，运行期语义在 npm test 全量覆盖。
  'test/vm-docs-contract.test.ts',
  'test/i18n-policy.test.ts',
  'test/api-reference-doc.test.ts',
  'test/api-reference-drift.test.ts',
  'test/release-policy.test.ts',
  'test/plugin-decision.test.ts',
];

export function loadManifest(): OpenSourceManifest {
  return JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
}

export function globToRegExp(pattern: string): RegExp {
  let source = '';
  const text = String(pattern);
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '*') {
      if (text[i + 1] === '*') {
        if (text[i + 2] === '/') {
          source += '(?:.*/)?';
          i += 2;
        } else {
          source += '.*';
          i += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

export function listTrackedFiles(root: string = ROOT) {
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);
}

export function listPublishFiles(
  manifest: OpenSourceManifest,
  tracked: string[] = listTrackedFiles(),
  root: string = ROOT,
): string[] {
  const includes = (manifest.include?.length ? manifest.include : ['**']).map(globToRegExp);
  const excludes = (manifest.exclude || []).map((entry) => globToRegExp(entry.pattern));
  return tracked
    .filter((file) => includes.some((re) => re.test(file)))
    .filter((file) => !excludes.some((re) => re.test(file)))
    .filter((file) => {
      try {
        return checkPathComponents(root, file).ok;
      } catch {
        return false;
      }
    })
    .sort();
}

function walkFiles(target: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        files.push(path.relative(target, full).split(path.sep).join('/'));
      }
    }
  };
  walk(target);
  return files.sort();
}

// 公开树内部引用守卫：内部目录名与内部流水线 CLI 名只允许出现在策略声明文件中。
export function internalReferenceViolations(
  target: string,
  files: string[] = walkFiles(target),
): InternalReferenceViolation[] {
  const violations: InternalReferenceViolation[] = [];
  for (const file of files) {
    const allowed: Set<string> = POLICY_REFERENCE_FILES.get(file) || new Set();
    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(path.join(target, file));
    } catch {
      continue;
    }
    if (buffer.subarray(0, 8192).includes(0)) continue;
    const lines = buffer.toString('utf8').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      for (const { kind, pattern } of INTERNAL_REFERENCE_PATTERNS) {
        if (allowed.has(kind)) continue;
        if (pattern.test(lines[i])) {
          violations.push({ file, line: i + 1, kind });
          break;
        }
      }
    }
  }
  return violations;
}

export function formatScanSummary({ scanned, hits, exportFailures }: ScanSummaryInput): string {
  return `scanned=${scanned} hits=${hits} export_failures=${exportFailures}`;
}

export function runExportTests(
  target: string,
  { timeout = 120_000 }: ExportTestOptions = {},
): ExportTestResult {
  const env = { ...process.env };
  delete env.SUB_DECK_PUBLIC_DENY_PATHS;
  const result = spawnSync(
    process.execPath,
    ['--no-warnings', '--test', ...EXPORT_STRUCTURE_TESTS],
    { cwd: target, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout, env },
  );
  return {
    status: result.status,
    output: `${result.stdout || ''}${result.stderr || ''}`,
    tests: EXPORT_STRUCTURE_TESTS.length,
  };
}

export function copyTree(files: string[], target: string): void {
  for (const file of files) {
    const source = path.join(ROOT, file);
    const destination = path.join(target, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
  }
}

// 敏感文件类不得进入发布集：即使被 force-add 到 git 索引，也必须直接失败。
export const SENSITIVE_PATH_RULES: SensitivePathRule[] = [
  { label: '内部数据目录', test: (file) => file === 'data' || file.startsWith('data/') },
  { label: '前端构建产物目录', test: (file) => file === 'public' || file.startsWith('public/') },
  { label: '后端构建产物目录', test: (file) => file === 'dist' || file.startsWith('dist/') },
  {
    label: '测试数据目录',
    test: (file) =>
      file === '.testdata' || file.startsWith('.testdata/') || file.startsWith('.testdata.'),
  },
  {
    label: '依赖目录',
    test: (file) => file === 'node_modules' || file.startsWith('node_modules/'),
  },
  { label: '密钥文件', test: (file) => /(^|\/)secret\.key$/.test(file) },
  {
    label: '环境变量文件',
    test: (file) => /(^|\/)\.env(?:\.[^/]*)?$/.test(file) && !/(^|\/)\.env\.example$/.test(file),
  },
  {
    label: '敏感文件扩展名',
    test: (file) => /\.(?:db|sqlite|sqlite3|pem|key|crt|p12|pfx|p8|tsbuildinfo)$/i.test(file),
  },
];

export function sensitivePathViolations(files: string[]): SensitivePathViolation[] {
  const violations: SensitivePathViolation[] = [];
  for (const file of files) {
    for (const rule of SENSITIVE_PATH_RULES) {
      if (rule.test(file)) violations.push({ file, label: rule.label });
    }
  }
  return violations;
}

function publicPathSafetyViolations(tracked: string[]): string[] {
  const findings: string[] = [];
  for (const file of tracked) {
    const check = checkPathComponents(ROOT, file);
    if (check.ok || check.issue === 'missing') continue;
    const label =
      check.issue === 'parent-symlink'
        ? '父目录符号链接'
        : check.issue === 'symlink'
          ? '符号链接'
          : check.issue === 'unsafe'
            ? '路径越界或非法'
            : '非普通文件';
    findings.push(`E PUBLIC 路径不安全（${label}）：${file}`);
  }
  return findings;
}

function reportPreflightViolations(tracked: string[], files: string[]): number {
  let errors = 0;
  for (const line of publicPathSafetyViolations(tracked)) {
    console.error(line);
    errors += 1;
  }
  for (const violation of sensitivePathViolations(tracked)) {
    console.error(`E PUBLIC 敏感文件进入发布集：${violation.file}（${violation.label}）`);
    errors += 1;
  }
  for (const internal of INTERNAL_PIPELINE_FILES) {
    if (files.includes(internal)) {
      console.error(`E PUBLIC 内部流水线文件进入发布集：${internal}`);
      errors += 1;
    }
  }
  return errors;
}

function cleanupPublicTemp(temp: string | null): void {
  if (temp) removeOwnedTempDir(temp, { prefix: 'subdeck-public-' });
}

export function main(): number {
  let temp: string | null = null;
  const uninstallSignals = installSignalCleanup(() => cleanupPublicTemp(temp));
  try {
    const manifest = loadManifest();
    const tracked = listTrackedFiles();
    const files = listPublishFiles(manifest, tracked);
    let errors = reportPreflightViolations(tracked, files);
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-public-'));
    copyTree(files, temp);
    const docs = checkDocs(temp);
    for (const finding of docs.findings) {
      console.log(
        `${finding.level === 'error' ? 'E' : 'W'} ${finding.rule} ${finding.file}:${finding.line} ${finding.message}`,
      );
    }
    errors += docs.stats.errors;

    for (const violation of internalReferenceViolations(temp, files)) {
      console.error(`E PUBLIC 内部引用：${violation.file}:${violation.line} ${violation.kind}`);
      errors += 1;
    }

    const exported = runExportTests(temp);
    const exportFailures = exported.status === 0 ? 0 : 1;
    if (exported.status !== 0) {
      console.error(`E PUBLIC 导出树结构测试失败（${exported.tests} 个文件）`);
      if (exported.output.trim()) console.error(exported.output.trim());
      errors += 1;
    }
    console.log(`export_tests=${exported.tests} export_failures=${exportFailures}`);

    const { scanned, hits } = scanTree(temp, manifest);
    for (const hit of hits) console.log(`${hit.file}:${hit.line} ${hit.category}`);
    console.log(
      `public:check — files=${files.length} scanned=${scanned} hits=${hits.length} docs_errors=${docs.stats.errors} export_failures=${exportFailures}`,
    );
    // 末行同时给出 hits 与 export_failures：导出树失败时不得只显示 hits=0。
    console.log(formatScanSummary({ scanned, hits: hits.length, exportFailures }));
    return hits.length === 0 && errors === 0 ? 0 : 1;
  } catch (error) {
    console.error(`[public:check] ${error instanceof Error ? error.message : String(error)}`);
    console.log(formatScanSummary({ scanned: 0, hits: 1, exportFailures: 1 }));
    return 1;
  } finally {
    cleanupPublicTemp(temp);
    uninstallSignals();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
