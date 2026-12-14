// B7 守卫：旧测试 helper 不得回流；src/scripts/test 不得再引用。
// 04 返工项：route-registry.js 与 s423-holiday-contract.js 已无引用者，删除并加守卫。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const self = path
  .relative(root, import.meta.filename)
  .split(path.sep)
  .join('/');
const REMOVED_HELPERS = ['test/helpers/route-registry.js', 'test/helpers/s423-holiday-contract.js'];
const REMOVED_NAMES = ['route-registry', 's423-holiday-contract'];
const SCAN_DIRS = ['src', 'scripts', 'test'];
// 01 §6.2：守卫测试为断言“旧路径不存在”而保留的字面量列入白名单。
// b7-legacy-removal 的 REMOVED_FILES 由并行返工维护；本测试自身也含被扫描词。
const GUARD_WHITELIST = new Set([self, 'test/b7-legacy-removal.test.ts']);

function walk(dir: string, out: string[] = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(m?js|cjs|ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('旧测试 helper 文件不存在', () => {
  for (const rel of REMOVED_HELPERS) {
    assert.equal(fs.existsSync(path.join(root, rel)), false, `${rel} 必须不存在`);
  }
});

test('src/scripts/test 不再引用已删除 helper（文件+行号）', () => {
  const hits: string[] = [];
  for (const dir of SCAN_DIRS) {
    for (const file of walk(path.join(root, dir))) {
      const relPath = path.relative(root, file).split(path.sep).join('/');
      if (GUARD_WHITELIST.has(relPath)) continue;
      fs.readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          for (const name of REMOVED_NAMES) {
            if (line.includes(name)) hits.push(`${relPath}:${index + 1} ${line.trim()}`);
          }
        });
    }
  }
  assert.deepEqual(hits, [], hits.join('\n'));
});
