/**
 * S6-8 收官不变量静态守护（AC-04 / AC-01+AC-03 / AC-05）。
 *
 * - 用例 1（AC-04）：`src/*.js` 恰 30 个根，全部 ≤100 行纯门面
 *   （顶层语句仅 import / 带 source 的 re-export / `export const` 字面量；
 *   无 `export *`、无函数/类/箭头/分支/循环/try/`new`/工厂调用）；
 * - 用例 2（AC-01/AC-03）：`src/**` 无 >800 行文件，`.quality/size-exempt.json`
 *   与 `.quality/layer-allowlist.json` 均为 0 条；
 * - 用例 3（AC-05）：spawn `node scripts/check-import-cycles.mjs` 复跑导入环检查，
 *   退出 0 且输出「0 个导入环」。
 *
 * 纯静态只读：不启动服务、不 import `src/**`、不联网、不写仓库 `data/`
 * （唯一 spawn 是只读的 `scripts/check-import-cycles.mjs`）；本文件函数 ≤60。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as espree from 'espree';

const ROOT = path.resolve(import.meta.dirname, '..');
const FACADE_MAX_LINES = 100;
const SRC_MAX_LINES = 800;
const LITERAL_INIT_TYPES = new Set([
  'Literal',
  'ArrayExpression',
  'ObjectExpression',
  'UnaryExpression',
]);
const IMPLEMENTATION_PATTERN =
  /\b(function|class)\s|=>|\bif\s*\(|\bfor\s*\(|\bwhile\s*\(|\btry\s*\{|\bnew\s+/;

function lineCount(source) {
  return source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
}

function listJsFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// `export const` 只允许字面量初始化（Literal/Array/Object/Unary），工厂调用不算门面。
function isLiteralConstDeclaration(declaration) {
  if (declaration?.type !== 'VariableDeclaration') return false;
  return declaration.declarations.every(
    (item) => item.init && LITERAL_INIT_TYPES.has(item.init.type),
  );
}

// 返回非白名单顶层语句的 [行号, 类型] 清单；空数组即纯门面。
function topLevelOffenders(source) {
  const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const offenders = [];
  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') continue;
    if (node.type === 'ExportNamedDeclaration') {
      if (node.source) continue;
      if (isLiteralConstDeclaration(node.declaration)) continue;
    }
    offenders.push([node.loc.start.line, node.type]);
  }
  return offenders;
}

function listRootFacades() {
  return fs
    .readdirSync(path.join(ROOT, 'src'))
    .filter((name) => name.endsWith('.js'))
    .sort();
}

test('AC-04：src/*.js 恰 30 个纯门面（≤100 行，仅 import / re-export / export const 字面量）', () => {
  const roots = listRootFacades();
  assert.equal(roots.length, 30, 'src/*.js 根文件数');
  for (const name of roots) {
    const rel = 'src/' + name;
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = lineCount(source);
    assert.ok(lines <= FACADE_MAX_LINES, `${rel} ${lines} 行 > ${FACADE_MAX_LINES}`);
    assert.deepEqual(topLevelOffenders(source), [], `${rel} 含非白名单顶层语句`);
    assert.doesNotMatch(source, /\bexport\s+\*/, `${rel} 不得 export *`);
    assert.doesNotMatch(source, IMPLEMENTATION_PATTERN, `${rel} 含实现语句`);
  }
});

test('AC-01/AC-03：src 无 >800 行文件，size-exempt 与 layer-allowlist 均 0 条', () => {
  const oversized = listJsFiles(path.join(ROOT, 'src'))
    .map((file) => ({
      rel: path.relative(ROOT, file).split(path.sep).join('/'),
      lines: lineCount(fs.readFileSync(file, 'utf8')),
    }))
    .filter((item) => item.lines > SRC_MAX_LINES);
  assert.deepEqual(oversized, [], `src 下不得有 >${SRC_MAX_LINES} 行文件`);
  const size = JSON.parse(fs.readFileSync(path.join(ROOT, '.quality/size-exempt.json'), 'utf8'));
  assert.deepEqual(Object.keys(size.files || {}), [], 'size-exempt 必须 0 条');
  const layer = JSON.parse(
    fs.readFileSync(path.join(ROOT, '.quality/layer-allowlist.json'), 'utf8'),
  );
  assert.deepEqual(layer.entries || [], [], 'layer-allowlist 必须 0 条');
});

test('AC-05：导入环 0（只读复跑 scripts/check-import-cycles.mjs）', () => {
  const stdout = execFileSync(process.execPath, ['scripts/check-import-cycles.mjs'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(stdout, /扫描 \d+ 个文件，0 个导入环/);
});
