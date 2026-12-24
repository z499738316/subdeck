/**
 * S6-6c src 长函数清零静态守护（AC-01/AC-04/AC-08）。
 *
 * - 用 `git ls-files -z --cached --others --exclude-standard src`（与 check:size 同源）
 *   枚举 src/**\/*.{js,mjs,cjs,ts}（含未跟踪文件），全量 `parseFunctions`：>60 = 0、解析失败 0；
 * - 3 个改造文件所有函数 ≤60（B7 删除 source-eval 后的保留项）；
 * - 6 个具名原函数仍可定位（opml 的 feeds.forEach 匿名回调已提为命名 helper，不按匿名 key 断言）；
 * - 本测试自身函数 ≤60。
 *
 * 只读源码，不联网、不写仓库 data/、无全局副作用；负向自证在 /tmp 调用导出的
 * `findFunctionViolations` 纯判定入口，不向仓库写入合成样本。git 枚举失败时
 * 用例直接失败（不静默跳过），因此测试须在仓库内运行。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseFunctions } from '../scripts/lib/function-size.ts';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC_FILE_RE = /\.(js|mjs|cjs|ts)$/;
const MAX_FUNCTION_LINES = 60;

type FunctionRecord = { name: string; key: string; length: number };
type ScanRecord = { file: string; error: string | null; functions: FunctionRecord[] };

const REFACTORED_FILES = [
  'src/shared/opml.ts',
  'src/modules/rule-formats/service.ts',
  'src/modules/proxy/service.ts',
];

const REQUIRED_FUNCTIONS = {
  'src/shared/opml.ts': ['normalizeOpmlContent', 'renderOpmlXml'],
  'src/modules/rule-formats/service.ts': ['renderAdGuard', 'parseRuleSource'],
  'src/modules/proxy/service.ts': ['analyzeProxyRules'],
};

// R-08/§0.7 口径：git ls-files 枚举 src 源码（与 check:size 同源）。
// 全量 TS 迁移期必须同时包含未跟踪的新 .ts（`--others --exclude-standard`）：
// 否则 rename 未暂存时负向探针会被静默漏检。git 不可用/命令失败时 execSync 抛错
// → 用例失败，不静默跳过。
function listSrcFiles() {
  const output = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'src'],
    {
      cwd: ROOT,
      encoding: 'utf8',
    },
  );
  return (
    output
      .split('\0')
      .filter((rel) => SRC_FILE_RE.test(rel))
      .map((rel) => path.join(ROOT, rel))
      // 工作区已删除但仍在索引里的文件跳过（删除随任务提交生效，避免 ENOENT）；
      // 最终 diff 仍由 gate/check-size 覆盖。
      .filter((file) => fs.existsSync(file))
      .sort()
  );
}

function scanSourceFile(file: string): ScanRecord {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const result = parseFunctions(fs.readFileSync(file, 'utf8'), rel);
  if (!result.ok) return { file: rel, error: result.error, functions: [] };
  return { file: rel, error: null, functions: result.functions };
}

/**
 * 纯判定入口：接受 [{file, error, functions:[{name, key, length}]}]，返回违规清单。
 * 供测试与 /tmp 负向自证复用，不读取文件、不产生副作用。
 */
export function findFunctionViolations(records: ScanRecord[], maxLines = MAX_FUNCTION_LINES) {
  const violations = [];
  for (const record of records) {
    if (record.error) {
      violations.push(`${record.file}: 解析失败（${record.error}）`);
      continue;
    }
    for (const fn of record.functions || []) {
      if (fn.length > maxLines) {
        const label = fn.name || fn.key || '(anonymous)';
        violations.push(`${record.file}: ${label} ${fn.length} > ${maxLines}`);
      }
    }
  }
  return violations;
}

function scanSrcRecords() {
  return listSrcFiles().map((file) => scanSourceFile(file));
}

function listScannedTs(dir: string, recursive = false) {
  const prefix = path.relative(ROOT, dir).split(path.sep).join('/');
  return fs
    .readdirSync(dir, { recursive })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith('.ts') && !path.basename(rel).startsWith('__probe'))
    .sort()
    .map((rel) => `${prefix}/${rel}`);
}

function assertScannedRange(
  scanned: Set<string>,
  dir: string,
  expected: number,
  label: string,
  recursive = false,
) {
  const files = listScannedTs(dir, recursive);
  assert.equal(files.length, expected, `${label} 必须 ${expected} 个 .ts`);
  for (const rel of files) {
    assert.ok(scanned.has(rel), `${rel} 必须进入 src 长函数扫描集合`);
  }
}

// 批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a/6b/6c/6d/6e/10b/10c/10d/10e/10f/10g/10h：modules 迁移目录与文件数。
const SCANNED_MODULE_DIRS: Array<[string, number]> = [
  ['auth', dirTs('src/modules/auth')],
  ['settings', dirTs('src/modules/settings')],
  ['audit-detail', dirTs('src/modules/audit-detail')],
  ['logs', dirTs('src/modules/logs')],
  ['profile', dirTs('src/modules/profile')],
  ['holidays', dirTs('src/modules/holidays')],
  ['b4', dirTs('src/modules/b4')],
  ['b3b', dirTs('src/modules/b3b')],
  ['b3c', dirTs('src/modules/b3c')],
  ['b5a', dirTs('src/modules/b5a')],
  ['b5b/mcp', dirTs('src/modules/b5b/mcp')],
  ['b6a', dirTs('src/modules/b6a')],
  ['ai-gateway', dirTs('src/modules/ai-gateway')],
  ['ai-assistant', dirTs('src/modules/ai-assistant')],
  ['ai-tools', dirTs('src/modules/ai-tools')],
  ['backup', dirTs('src/modules/backup')],
  ['tvbox', dirTs('src/modules/tvbox')],
  ['vm-metrics', dirTs('src/modules/vm-metrics')],
  ['monitor-services', dirTs('src/modules/monitor-services')],
  ['legado', dirTs('src/modules/legado')],
  ['notifications', dirTs('src/modules/notifications')],
  ['monitor-hosts', dirTs('src/modules/monitor-hosts')],
  ['rule-formats', dirTs('src/modules/rule-formats')],
  ['proxy', dirTs('src/modules/proxy')],
  ['plugin-host', dirTs('src/modules/plugin-host')],
];

function assertScannedSharedCollections(scanned: Set<string>) {
  // src/shared 顶层 35 + protocol 18 + holidays 4 + pricing 9 + ai 顶层 9（批次 2/3a/3b/3c + D 批共享脱敏拆分）。
  // 负向探针（__probe_*）也进入 scanned 并参与 fn>60 判定，但不计入存量覆盖断言。
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/shared'),
    dirTopTs('src/shared'),
    'src/shared 顶层',
  );
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/shared/ai/protocol'),
    dirTs('src/shared/ai/protocol'),
    'src/shared/ai/protocol',
  );
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/shared/ai/holidays'),
    dirTs('src/shared/ai/holidays'),
    'src/shared/ai/holidays',
  );
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/shared/ai/pricing'),
    dirTs('src/shared/ai/pricing'),
    'src/shared/ai/pricing',
  );
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/shared/ai'),
    dirTopTs('src/shared/ai'),
    'src/shared/ai 顶层',
  );
}

function assertScannedCollections(scanned: Set<string>) {
  assertScannedSharedCollections(scanned);
  // 批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a/6b/6c/6d/6e/10b/10c/10d/10e/10f/10g/10h 的 modules .ts 必须进入长函数扫描集合。
  for (const [dir, expected] of SCANNED_MODULE_DIRS) {
    assertScannedRange(
      scanned,
      path.join(ROOT, 'src/modules', dir),
      expected,
      `src/modules/${dir}`,
      true,
    );
  }
  // 批次 7a/7b：contracts 50 个 .ts 必须进入 src 长函数扫描集合（不计入 modules 339）。
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/http/fastify/contracts'),
    dirTs('src/http/fastify/contracts'),
    'src/http/fastify/contracts',
  );
  // 批次 7c/7d 起：routes 必须进入 src 长函数扫描集合（函数 ≤60）；015 起为 46 个。
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/http/fastify/routes'),
    dirTs('src/http/fastify/routes'),
    'src/http/fastify/routes',
  );
  // 批次 7e：fastify 顶层 22 个 .ts 必须进入 src 长函数扫描集合（函数 ≤60）。
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/http/fastify'),
    dirTopTs('src/http/fastify'),
    'src/http/fastify 顶层',
  );
  assertInfraCompositionEntryScanned(scanned);
}

function assertInfraCompositionEntryScanned(scanned: Set<string>) {
  assertScannedRange(scanned, path.join(ROOT, 'src/infra'), dirTs('src/infra'), 'src/infra');
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/composition'),
    dirTs('src/composition'),
    'src/composition',
  );
  assertScannedRange(scanned, path.join(ROOT, 'src/entry'), dirTs('src/entry'), 'src/entry');
}

test('src 全域 >60 行函数为 0，且解析失败为 0（AC-01/AC-08）', () => {
  const records = scanSrcRecords();
  assert.ok(records.length > 0, 'src 扫描结果不能为空');
  assertScannedCollections(new Set(records.map((record) => record.file)));
  assert.deepEqual(findFunctionViolations(records), []);
});

test('3 个改造文件所有函数 ≤60（AC-01/AC-04）', () => {
  for (const rel of REFACTORED_FILES) {
    const record = scanSourceFile(path.join(ROOT, rel));
    assert.equal(record.error, null, `${rel} 解析失败：${record.error}`);
    assert.deepEqual(findFunctionViolations([record]), [], rel);
  }
});

test('6 个具名原函数仍在各自文件中（AC-02/AC-08）', () => {
  for (const [rel, names] of Object.entries(REQUIRED_FUNCTIONS)) {
    const present = new Set(scanSourceFile(path.join(ROOT, rel)).functions.map((fn) => fn.name));
    for (const name of names) assert.ok(present.has(name), `${rel} 缺少函数 ${name}`);
  }
});

test('负向样本：61 行函数记录判定违规，60 行不违规（AC-08）', () => {
  const record: ScanRecord = {
    file: 'synthetic.js',
    error: null,
    functions: [{ name: 'tooLong', key: 'tooLong#0', length: MAX_FUNCTION_LINES + 1 }],
  };
  const violations = findFunctionViolations([record]);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /tooLong 61 > 60/);
  const boundary = [{ ...record, functions: [{ name: 'ok', key: 'ok#0', length: 60 }] }];
  assert.deepEqual(findFunctionViolations(boundary), []);
});

test('本测试文件自身函数 ≤60（AC-08）', () => {
  const record = scanSourceFile(path.join(ROOT, 'test', 'function-size-s6-6c.test.ts'));
  assert.equal(record.error, null, `测试文件解析失败：${record.error}`);
  assert.deepEqual(findFunctionViolations([record]), []);
});
