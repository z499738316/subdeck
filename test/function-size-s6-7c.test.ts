/**
 * S6-7c test/tools 长函数清零静态守护（AC-01/AC-03/AC-07）。
 *
 * - 用 `git ls-files -z`（与 check:size 同源）枚举全仓
 *   `.js/.mjs/.cjs/.ts/.tsx`，全量 `parseFunctions`：>60 = 0、解析失败 0、>190 = 0；
 * - 读 `scripts/check-size.js` 源码，锁定 `FUNCTION_MAX = 60`、`RENDER_MAX = 60`、
 *   `FUNCTION_CAPS.tooling = { functionCap: 60, renderCap: 60 }`（S6-7c 收紧）；
 * - 负向自证通过导出的纯判定入口 `findLongFunctions` 在内存构造 61 行样本；
 * - 本测试自身函数 ≤60。
 *
 * 只读源码，不联网、不写仓库 data/、无全局副作用、不 spawn 服务；git 枚举失败时
 * `execFileSync` 抛错 → 用例失败（不静默跳过），因此须在仓库内运行。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseFunctions } from '../scripts/lib/function-size.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const REPO_FILE_RE = /\.(js|mjs|cjs|ts|tsx)$/;
const MAX_FUNCTION_LINES = 60;
const MAX_ABSOLUTE_LINES = 190;

type FunctionRecord = { name: string; key: string; length: number };
type ScanRecord = { file: string; error: string | null; functions: FunctionRecord[] };

// R-08/§0.7 口径：git ls-files 枚举受版本控制的源码（与 check:size 同源）。
// 同时并入 untracked（check-size --all 同样计入），工作区已删除但仍在索引里的文件
// 跳过，避免前端批量删除时 ENOENT；git 不可用/命令失败时 execFileSync 抛错 →
// 用例失败，不静默跳过。
function listRepoFiles() {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  const untracked = execFileSync('git', ['ls-files', '-z', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return [...new Set(`${tracked}\0${untracked}`.split('\0'))]
    .filter((rel) => rel && REPO_FILE_RE.test(rel))
    .map((rel) => path.join(ROOT, rel))
    .filter((file) => fs.existsSync(file))
    .sort();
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
export function findLongFunctions(records: ScanRecord[], maxLines = MAX_FUNCTION_LINES) {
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

function scanRepoRecords() {
  return listRepoFiles().map((file) => scanSourceFile(file));
}

function readCheckSizeSource() {
  return fs.readFileSync(path.join(ROOT, 'scripts', 'check-size.js'), 'utf8');
}

test('全仓 >60 行函数为 0，解析失败 0，>190 仍 0（AC-01/AC-07）', () => {
  const records = scanRepoRecords();
  assert.ok(records.length >= 1663, `全仓扫描结果过少：${records.length}`);
  assert.deepEqual(findLongFunctions(records), []);
  assert.deepEqual(findLongFunctions(records, MAX_ABSOLUTE_LINES), []);
});

test('阈值常量：FUNCTION_MAX / RENDER_MAX / tooling 均为 60（AC-03/AC-07）', () => {
  const source = readCheckSizeSource();
  assert.match(source, /const FUNCTION_MAX = 60;/);
  assert.match(source, /const RENDER_MAX = 60;/);
  assert.match(source, /tooling: \{ functionCap: 60, renderCap: 60 \}/);
  assert.match(source, /S6-7c/);
  // 反向守护：阈值不得回到旧值（用拼接避免把旧阈值写成本文件的第二个事实源）。
  const staleTooling = ['functionCap', '90'].join(': ');
  assert.ok(!source.includes(staleTooling), 'tooling 函数上限不得回到旧阈值');
});

test('负向样本：61 行判违规、60 行通过（AC-07）', () => {
  const record = (length: number): ScanRecord => ({
    file: 'test/synthetic-guard.test.js',
    error: null,
    functions: [{ name: 'demoCase', key: 'demoCase#0', length }],
  });
  const violations = findLongFunctions([record(MAX_FUNCTION_LINES + 1)]);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /demoCase 61 > 60/);
  assert.deepEqual(findLongFunctions([record(MAX_FUNCTION_LINES)]), []);
  const failed: ScanRecord[] = [{ file: 'test/broken.test.js', error: 'boom', functions: [] }];
  assert.match(findLongFunctions(failed)[0], /解析失败/);
});

test('本测试文件自身函数 ≤60（AC-07）', () => {
  const record = scanSourceFile(path.join(ROOT, 'test', 'function-size-s6-7c.test.ts'));
  assert.equal(record.error, null, `测试文件解析失败：${record.error}`);
  assert.deepEqual(findLongFunctions([record]), []);
});
