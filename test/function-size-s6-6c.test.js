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
import { parseFunctions } from '../scripts/lib/function-size.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC_FILE_RE = /\.(js|mjs|cjs|ts)$/;
const MAX_FUNCTION_LINES = 60;

const REFACTORED_FILES = [
  'src/shared/opml.ts',
  'src/modules/rule-formats/service.js',
  'src/modules/proxy/service.js',
];

const REQUIRED_FUNCTIONS = {
  'src/shared/opml.ts': ['normalizeOpmlContent', 'renderOpmlXml'],
  'src/modules/rule-formats/service.js': ['renderAdGuard', 'parseRuleSource'],
  'src/modules/proxy/service.js': ['analyzeProxyRules'],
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

function scanSourceFile(file) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const result = parseFunctions(fs.readFileSync(file, 'utf8'), rel);
  if (!result.ok) return { file: rel, error: result.error, functions: [] };
  return { file: rel, error: null, functions: result.functions };
}

/**
 * 纯判定入口：接受 [{file, error, functions:[{name, key, length}]}]，返回违规清单。
 * 供测试与 /tmp 负向自证复用，不读取文件、不产生副作用。
 */
export function findFunctionViolations(records, maxLines = MAX_FUNCTION_LINES) {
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

test('src 全域 >60 行函数为 0，且解析失败为 0（AC-01/AC-08）', () => {
  const records = scanSrcRecords();
  assert.ok(records.length > 0, 'src 扫描结果不能为空');
  const scanned = new Set(records.map((record) => record.file));
  const sharedTs = fs
    .readdirSync(path.join(ROOT, 'src/shared'))
    .filter((name) => name.endsWith('.ts'))
    .sort();
  assert.equal(sharedTs.length, 25, 'src/shared 顶层必须 25 个 .ts');
  for (const name of sharedTs) {
    assert.ok(scanned.has(`src/shared/${name}`), `${name} 必须进入 src 长函数扫描集合`);
  }
  // 批次 3a：protocol 18 个 .ts 必须进入长函数扫描集合，不能因嵌套目录/rename 失去覆盖（F-04）。
  // 负向探针（__probe_*）也进入 scanned 并参与 fn>60 判定，但不计入 18 个存量覆盖断言。
  const protocolTs = fs
    .readdirSync(path.join(ROOT, 'src/shared/ai/protocol'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(protocolTs.length, 18, 'src/shared/ai/protocol 必须 18 个 .ts');
  for (const name of protocolTs) {
    assert.ok(
      scanned.has(`src/shared/ai/protocol/${name}`),
      `src/shared/ai/protocol/${name} 必须进入 src 长函数扫描集合`,
    );
  }
  // 批次 3b：holidays 4 + pricing 9 个 .ts 必须进入长函数扫描集合（热点见 parsePrimary/
  // previewPricingExpression/buildRequestVariables/validateYearList，类型签名不得推过 60 行）。
  for (const [dir, expected] of [
    ['holidays', 4],
    ['pricing', 9],
  ]) {
    const nestedTs = fs
      .readdirSync(path.join(ROOT, 'src/shared/ai', dir))
      .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
      .sort();
    assert.equal(nestedTs.length, expected, `src/shared/ai/${dir} 必须 ${expected} 个 .ts`);
    for (const name of nestedTs) {
      assert.ok(
        scanned.has(`src/shared/ai/${dir}/${name}`),
        `src/shared/ai/${dir}/${name} 必须进入 src 长函数扫描集合`,
      );
    }
  }
  // 批次 3c：ai 顶层 6 个 .ts 必须进入长函数扫描集合（evaluateBudgetUsage/
  // computeBudgetPrediction 等热点类型签名不得推过 60 行）。
  const aiTopLevelTs = fs
    .readdirSync(path.join(ROOT, 'src/shared/ai'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(aiTopLevelTs.length, 6, 'src/shared/ai 顶层必须 6 个 .ts');
  for (const name of aiTopLevelTs) {
    assert.ok(
      scanned.has(`src/shared/ai/${name}`),
      `src/shared/ai/${name} 必须进入 src 长函数扫描集合`,
    );
  }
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
  const record = {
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
  const record = scanSourceFile(path.join(ROOT, 'test', 'function-size-s6-6c.test.js'));
  assert.equal(record.error, null, `测试文件解析失败：${record.error}`);
  assert.deepEqual(findFunctionViolations([record]), []);
});
