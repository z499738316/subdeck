import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildImportGraph } from '../scripts/lib/import-cycles.js';
import {
  LAYER_ALLOWLIST,
  LAYER_ROOTS,
  checkLayers,
  evaluateLayers,
  findLayerViolations,
  isLayerException,
  layerOf,
} from '../scripts/lib/layer-check.js';
import {
  findDisableViolations,
  judgeDirective,
  scanDisableComments,
} from '../scripts/lib/disable-comments.js';

const root = path.join(import.meta.dirname, '..');

function write(dir, rel, content) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function violationsOf(dir) {
  return findLayerViolations(dir, buildImportGraph(dir, LAYER_ROOTS)).map(
    (v) => `${v.rule}: ${v.from} -> ${v.to}`,
  );
}

const BASE_FILES = {
  'server.js': "import './src/http/router.js';\nimport './src/infra/config.js';\n",
  'src/app.js': "import './http/router.js';\n",
  'src/shared/flag.js': 'export const flag = 1;\n',
  'src/infra/config.js': "import '../shared/flag.js';\n",
  'src/http/router.js': "import '../legacy.js';\n",
  'src/http/public-content.js': 'export function send() {}\n',
  'src/legacy.js': "import './modules/a/service.js';\n",
  'src/other-legacy.js': "import './legacy.js';\n",
  'src/modules/a/service.js': "import '../../legacy.js';\nimport '../../shared/flag.js';\n",
  'src/modules/a/public-a.js': "import '../../http/public-content.js';\n",
  'src/modules/a/handlers.js': "import '../../http/public-content.js';\n",
};

test('分层归属：legacy 根模块算 modules，组装根不受限', () => {
  assert.equal(layerOf('src/shared/slug.js'), 'shared');
  assert.equal(layerOf('src/infra/lifecycle.js'), 'infra');
  assert.equal(layerOf('src/http/router.js'), 'http');
  assert.equal(layerOf('src/modules/mcp/export.js'), 'modules');
  assert.equal(layerOf('src/family.js'), 'modules');
  assert.equal(layerOf('server.js'), null);
  assert.equal(layerOf('src/app.js'), null);
  assert.equal(isLayerException('src/modules/x/public-y.js', 'src/http/public-content.js'), true);
  assert.equal(isLayerException('src/modules/x/handlers.js', 'src/http/public-content.js'), true);
  assert.equal(isLayerException('src/modules/x/service.js', 'src/http/public-content.js'), false);
  assert.equal(isLayerException('src/public-x.js', 'src/http/public-content.js'), false);
  assert.equal(isLayerException('src/modules/x/public-y.js', 'src/http/router.js'), false);
});

test('不误伤：组装根、例外、legacy 与 modules 互引、http 依赖下层均通过', (t) => {
  const dir = tempDir(t, 'subdeck-layer-ok-');
  for (const [rel, content] of Object.entries(BASE_FILES)) write(dir, rel, content);
  assert.deepEqual(violationsOf(dir), []);
});

test('三条规则：shared→infra、modules/legacy→http、infra→modules/legacy 均报违规', (t) => {
  const dir = tempDir(t, 'subdeck-layer-bad-');
  for (const [rel, content] of Object.entries(BASE_FILES)) write(dir, rel, content);
  write(dir, 'src/shared/flag.js', "import '../infra/config.js';\nexport const flag = 1;\n");
  write(dir, 'src/modules/a/export.js', "import '../../http/router.js';\n");
  write(dir, 'src/modules/a/public-b.js', "import '../../http/router.js';\n");
  write(dir, 'src/other-legacy.js', "import './http/router.js';\n");
  write(dir, 'src/infra/tasks.js', "import '../legacy.js';\nimport '../modules/a/service.js';\n");
  assert.deepEqual(violationsOf(dir).sort(), [
    'infra -> modules: src/infra/tasks.js -> src/legacy.js',
    'infra -> modules: src/infra/tasks.js -> src/modules/a/service.js',
    'modules -> http: src/modules/a/export.js -> src/http/router.js',
    'modules -> http: src/modules/a/public-b.js -> src/http/router.js',
    'modules -> http: src/other-legacy.js -> src/http/router.js',
    'shared -> infra: src/shared/flag.js -> src/infra/config.js',
  ]);
});

const EDGE_A = { from: 'src/infra/a.js', to: 'src/db.js', rule: 'infra -> modules' };
const EDGE_B = { from: 'src/infra/b.js', to: 'src/db.js', rule: 'infra -> modules' };
const entry = (edge) => ({ from: edge.from, to: edge.to, reason: 'r', task: 'S4' });

test('白名单：覆盖存量违规通过；漏登、过期、新增、字段缺失均失败', () => {
  const base = [entry(EDGE_A), entry(EDGE_B)];
  const ok = evaluateLayers({ violations: [EDGE_A, EDGE_B], allowlist: base, baseAllowlist: base });
  assert.equal(ok.ok, true, ok.errors.join('\n'));
  assert.equal(ok.allowCount, 2);
  const missing = evaluateLayers({
    violations: [EDGE_A, EDGE_B],
    allowlist: [entry(EDGE_A)],
    baseAllowlist: base,
  });
  assert.match(
    missing.errors.join('\n'),
    /分层违规（infra -> modules）：src\/infra\/b\.js -> src\/db\.js/,
  );
  const stale = evaluateLayers({ violations: [EDGE_A], allowlist: base, baseAllowlist: base });
  assert.match(stale.errors.join('\n'), /白名单条目已过期.*src\/infra\/b\.js/);
  const grown = evaluateLayers({
    violations: [EDGE_A, EDGE_B],
    allowlist: base,
    baseAllowlist: [entry(EDGE_A)],
  });
  assert.match(grown.errors.join('\n'), /白名单只减不增：base 中没有该条目 src\/infra\/b\.js/);
  const reduced = evaluateLayers({
    violations: [EDGE_A],
    allowlist: [entry(EDGE_A)],
    baseAllowlist: base,
  });
  assert.equal(reduced.ok, true, reduced.errors.join('\n'));
  const bad = evaluateLayers({
    violations: [EDGE_A],
    allowlist: [{ from: EDGE_A.from, to: EDGE_A.to, reason: '' }],
    baseAllowlist: base,
  });
  assert.match(bad.errors.join('\n'), /缺少字段：reason、task/);
});

test('首次建立白名单（base 无文件）只能收录 base 代码实测违规', () => {
  const first = evaluateLayers({
    violations: [EDGE_A, EDGE_B],
    allowlist: [entry(EDGE_A), entry(EDGE_B)],
    baseAllowlist: null,
    baseViolations: [EDGE_A],
  });
  assert.match(first.errors.join('\n'), /首次建立白名单只能收录 base 实测违规：src\/infra\/b\.js/);
});

test('checkLayers 读 git base：白名单增条失败、删条（违规仍在）失败、匹配时通过', (t) => {
  const dir = tempDir(t, 'subdeck-layer-git-');
  for (const [rel, content] of Object.entries(BASE_FILES)) write(dir, rel, content);
  write(dir, 'src/infra/legacy-use.js', "import '../legacy.js';\n");
  const allow = [{ from: 'src/infra/legacy-use.js', to: 'src/legacy.js', reason: 'r', task: 'S4' }];
  write(dir, LAYER_ALLOWLIST, `${JSON.stringify({ version: 1, entries: allow })}\n`);
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'layer@test.invalid']);
  git(dir, ['config', 'user.name', 'layer']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']).trim();
  assert.equal(checkLayers(dir, base).ok, true);
  write(dir, 'src/infra/more.js', "import '../legacy.js';\n");
  const extra = [
    ...allow,
    { from: 'src/infra/more.js', to: 'src/legacy.js', reason: 'r', task: 'S4' },
  ];
  write(dir, LAYER_ALLOWLIST, `${JSON.stringify({ version: 1, entries: extra })}\n`);
  assert.match(checkLayers(dir, base).errors.join('\n'), /白名单只减不增/);
  fs.rmSync(path.join(dir, 'src/infra/more.js'));
  write(dir, LAYER_ALLOWLIST, `${JSON.stringify({ version: 1, entries: [] })}\n`);
  assert.match(
    checkLayers(dir, base).errors.join('\n'),
    /分层违规（infra -> modules）：src\/infra\/legacy-use\.js/,
  );
  const missingBase = checkLayers(dir, 'deadbeef');
  assert.equal(missingBase.ok, false);
});

test('仓库现状：白名单 18 条且与实测违规一致；background-tasks 无违规；modules→http 只剩响应 helper', () => {
  const allowlist = JSON.parse(fs.readFileSync(path.join(root, LAYER_ALLOWLIST), 'utf8')).entries;
  const violations = findLayerViolations(root, buildImportGraph(root, LAYER_ROOTS));
  const result = evaluateLayers({ violations, allowlist, baseAllowlist: allowlist });
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.ok(allowlist.length <= 18, `白名单条目 ${allowlist.length} > 18`);
  for (const item of allowlist) {
    assert.match(item.from, /^src\/infra\//);
    assert.ok(item.reason && item.task, `${item.from} -> ${item.to} 缺 reason/task`);
  }
  assert.equal(violations.filter((v) => v.from === 'src/infra/background-tasks.js').length, 0);
  const graph = buildImportGraph(root, LAYER_ROOTS);
  const httpTargets = new Set();
  for (const [file, deps] of graph) {
    if (!path.relative(root, file).startsWith(`src${path.sep}modules${path.sep}`)) continue;
    for (const dep of deps) {
      const rel = path.relative(root, dep).split(path.sep).join('/');
      if (rel.startsWith('src/http/')) httpTargets.add(rel);
    }
  }
  assert.deepEqual([...httpTargets].sort(), ['src/http/public-content.js']);
});

test('禁用注释拦截：关键规则各种写法都拦，其他规则带名 disable 放行', () => {
  const blocked = [
    '// eslint-disable-next-line max-statements-per-line',
    'const a = 1; const b = 2; // eslint-disable-line max-statements-per-line',
    '/* eslint-disable max-statements-per-line */',
    '/* eslint max-statements-per-line: off */',
    '/* eslint-disable */',
    '// eslint-disable-next-line',
    '// eslint-disable-next-line no-console -- 理由',
    'console.log(1); // eslint-disable-line no-control-regex, no-console',
    '/* eslint-disable no-console */',
    '/* eslint no-console: 0 */',
    '/* eslint "no-console": "warn" */',
  ];
  for (const line of blocked) assert.equal(scanDisableComments(`${line}\n`).length, 1, line);
  const allowed = [
    '// eslint-disable-next-line no-control-regex -- 控制字符过滤',
    '/^[\\x00-\\x1f]/.test(s); // eslint-disable-line no-control-regex',
    '/* eslint-enable no-console */',
    '/** eslint 相关说明，不是指令 */',
    '/* eslint no-unused-vars: off */',
  ];
  for (const line of allowed) assert.deepEqual(scanDisableComments(`${line}\n`), [], line);
  assert.match(judgeDirective('eslint-disable', ' '), /未写规则名/);
  const found = scanDisableComments('const x = 1;\n\n// eslint-disable-next-line no-console\n');
  assert.deepEqual(
    found.map((item) => item.line),
    [3],
  );
});

test('仓库 src/** 当前无关键规则禁用注释', () => {
  const result = findDisableViolations(root);
  assert.ok(result.fileCount > 0);
  assert.deepEqual(result.violations, []);
});
