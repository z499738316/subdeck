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
  privateDirViolation,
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

const RES_CORE_OWNER = 'src/modules/resources/core/shared-deps.js';
const AGG_CORE_OWNER = 'src/modules/aggregates/core/shared-deps.js';

const PRIVATE_FILES = {
  [AGG_CORE_OWNER]: "import '../normalize/index.js';\n",
  [RES_CORE_OWNER]:
    "import '../ai-config/model-config.js';\nexport { x } from '../ai-config/common.js';\n",
  'src/modules/aggregates/normalize/index.js': "import './common.js';\n",
  'src/modules/aggregates/normalize/common.js': 'export const c = 1;\n',
  'src/modules/resources/ai-config/model-config.js':
    "import './pricing.js';\nimport '../ai-config/common.js';\n",
  'src/modules/resources/ai-config/pricing.js': "import './common.js';\n",
  'src/modules/resources/ai-config/common.js': 'export const x = 1;\n',
  'src/modules/resources/ai-config-extra/x.js': 'export const y = 1;\n',
  'src/modules/resources/crud.js':
    "import '../../resources.js';\nimport './ai-config-extra/x.js';\n",
};

function privateDir(t, extra = {}) {
  const dir = tempDir(t, 'subdeck-layer-private-');
  for (const [rel, content] of Object.entries({ ...BASE_FILES, ...PRIVATE_FILES, ...extra })) {
    write(dir, rel, content);
  }
  return dir;
}

const NORMALIZE_RULE = 'private src/modules/aggregates/normalize/';
const AI_CONFIG_RULE = 'private src/modules/resources/ai-config/';

test('目录私有：入口文件与目录内部互引通过，同前缀的兄弟目录不受限', (t) => {
  assert.deepEqual(violationsOf(privateDir(t)), []);
  assert.equal(privateDirViolation(RES_CORE_OWNER, 'src/modules/resources/ai-config/x.js'), null);
  assert.equal(
    privateDirViolation(
      'src/modules/aggregates/normalize/a.js',
      'src/modules/aggregates/normalize/b.js',
    ),
    null,
  );
  assert.equal(
    privateDirViolation('src/foo.js', 'src/modules/resources/ai-config-extra/x.js'),
    null,
  );
});

test('目录私有：其他模块、legacy、handlers、交叉入口引用都被拦截', (t) => {
  const dir = privateDir(t, {
    'src/modules/other/x.js': "import '../resources/ai-config/pricing.js';\n",
    'src/modules/ai-admin/handlers.js': "import '../aggregates/normalize/index.js';\n",
    'src/foo.js': "import './modules/aggregates/normalize/common.js';\n",
    'src/aggregates.js':
      "import './modules/aggregates/normalize/index.js';\nimport './modules/resources/ai-config/common.js';\n",
    'src/resources.js':
      "import './modules/resources/ai-config/model-config.js';\nimport './modules/aggregates/normalize/index.js';\n",
  });
  assert.deepEqual(
    violationsOf(dir).sort(),
    [
      `${AI_CONFIG_RULE}: src/aggregates.js -> src/modules/resources/ai-config/common.js`,
      `${AI_CONFIG_RULE}: src/modules/other/x.js -> src/modules/resources/ai-config/pricing.js`,
      `${AI_CONFIG_RULE}: src/resources.js -> src/modules/resources/ai-config/model-config.js`,
      `${NORMALIZE_RULE}: src/aggregates.js -> src/modules/aggregates/normalize/index.js`,
      `${NORMALIZE_RULE}: src/foo.js -> src/modules/aggregates/normalize/common.js`,
      `${NORMALIZE_RULE}: src/modules/ai-admin/handlers.js -> src/modules/aggregates/normalize/index.js`,
      `${NORMALIZE_RULE}: src/resources.js -> src/modules/aggregates/normalize/index.js`,
    ].sort(),
  );
});

test('目录私有：组装根、同前缀目录、路径变体与 shared 引用都被拦截', (t) => {
  const dir = privateDir(t, {
    'server.js': "import './src/modules/resources/ai-config/common.js';\n",
    'src/app.js': "import './modules/aggregates/normalize/index.js';\n",
    'src/modules/resources/ai-config-extra/x.js':
      "import '../ai-config/common.js';\nexport const y = 1;\n",
    'src/modules/resources/crud.js': "import '../resources/./ai-config/../ai-config/pricing.js';\n",
    'src/shared/flag.js':
      "import '../modules/resources/ai-config/common.js';\nexport const flag = 1;\n",
  });
  assert.deepEqual(
    violationsOf(dir).sort(),
    [
      `${AI_CONFIG_RULE}: server.js -> src/modules/resources/ai-config/common.js`,
      `${AI_CONFIG_RULE}: src/modules/resources/ai-config-extra/x.js -> src/modules/resources/ai-config/common.js`,
      `${AI_CONFIG_RULE}: src/modules/resources/crud.js -> src/modules/resources/ai-config/pricing.js`,
      `${AI_CONFIG_RULE}: src/shared/flag.js -> src/modules/resources/ai-config/common.js`,
      `${NORMALIZE_RULE}: src/app.js -> src/modules/aggregates/normalize/index.js`,
      'shared -> modules: src/shared/flag.js -> src/modules/resources/ai-config/common.js',
    ].sort(),
  );
});

test('目录私有违规不能被白名单吞掉', () => {
  const edge = privateDirViolation('src/foo.js', 'src/modules/resources/ai-config/pricing.js');
  assert.equal(edge.private, true);
  const allow = [entry(edge)];
  const result = evaluateLayers({ violations: [edge], allowlist: allow, baseAllowlist: allow });
  assert.equal(result.ok, false);
  assert.match(
    result.errors.join('\n'),
    /分层违规（private src\/modules\/resources\/ai-config\/）：src\/foo\.js -> /,
  );
});

const RES_NORMALIZE_RULE = 'private src/modules/resources/normalize/';
const RES_NORMALIZE_FILES = {
  [RES_CORE_OWNER]: "import '../ai-config/model-config.js';\nimport '../normalize/index.js';\n",
  'src/legado.js': 'export const l = 1;\n',
  'src/modules/resources/normalize/index.js':
    "import './fields.js';\nimport '../normalize/tvbox.js';\nimport '../../../legado.js';\n",
  'src/modules/resources/normalize/fields.js': 'export const f = 1;\n',
  'src/modules/resources/normalize/tvbox.js': "import './fields.js';\n",
  'src/modules/resources/normalize-x/a.js': 'export const a = 1;\n',
  'src/modules/resources/crud.js':
    "import '../../resources.js';\nimport './normalize-x/a.js';\nimport './ai-config-extra/x.js';\n",
};

test('资源归一化目录私有（S4-5）：core 桥接与目录内部引用通过，normalize-x/ 不受限', (t) => {
  assert.deepEqual(violationsOf(privateDir(t, RES_NORMALIZE_FILES)), []);
  assert.equal(
    privateDirViolation(RES_CORE_OWNER, 'src/modules/resources/normalize/index.js'),
    null,
  );
  assert.equal(
    privateDirViolation(
      'src/modules/resources/normalize/tvbox.js',
      'src/modules/resources/normalize/fields.js',
    ),
    null,
  );
  assert.equal(privateDirViolation('src/foo.js', 'src/modules/resources/normalize-x/a.js'), null);
});

test('资源归一化目录私有（S4-5）：同级模块、ai-tools、legacy、组装根、交叉入口、路径变体都被拦截', (t) => {
  const dir = privateDir(t, {
    ...RES_NORMALIZE_FILES,
    'server.js': "import './src/modules/resources/normalize/index.js';\n",
    'src/app.js': "import './modules/resources/normalize/fields.js';\n",
    'src/aggregates.js':
      "import './modules/aggregates/normalize/index.js';\nimport './modules/resources/normalize/index.js';\n",
    'src/resource-audit.js': "import './modules/resources/normalize/index.js';\n",
    'src/modules/ai-tools/tools/admin.js': "import '../../resources/normalize/index.js';\n",
    'src/modules/resources/crud.js':
      "import '../resources/./normalize/../normalize/fields.js';\nimport './normalize-x/a.js';\n",
    'src/modules/resources/normalize-x/a.js': "import '../normalize/tvbox.js';\n",
  });
  const to = (file) => `src/modules/resources/normalize/${file}`;
  assert.deepEqual(
    violationsOf(dir).sort(),
    [
      `${NORMALIZE_RULE}: src/aggregates.js -> src/modules/aggregates/normalize/index.js`,
      `${RES_NORMALIZE_RULE}: server.js -> ${to('index.js')}`,
      `${RES_NORMALIZE_RULE}: src/aggregates.js -> ${to('index.js')}`,
      `${RES_NORMALIZE_RULE}: src/app.js -> ${to('fields.js')}`,
      `${RES_NORMALIZE_RULE}: src/modules/ai-tools/tools/admin.js -> ${to('index.js')}`,
      `${RES_NORMALIZE_RULE}: src/modules/resources/crud.js -> ${to('fields.js')}`,
      `${RES_NORMALIZE_RULE}: src/modules/resources/normalize-x/a.js -> ${to('tvbox.js')}`,
      `${RES_NORMALIZE_RULE}: src/resource-audit.js -> ${to('index.js')}`,
    ].sort(),
  );
});

test('资源归一化目录私有（S4-5）：normalize/ 直接引用 ai-config/ 被拦截且不能登记白名单', (t) => {
  const dir = privateDir(t, {
    ...RES_NORMALIZE_FILES,
    'src/modules/resources/normalize/fields.js':
      "import '../ai-config/model-config.js';\nexport const f = 1;\n",
  });
  assert.deepEqual(violationsOf(dir), [
    `${AI_CONFIG_RULE}: src/modules/resources/normalize/fields.js -> src/modules/resources/ai-config/model-config.js`,
  ]);
  const edge = privateDirViolation('src/foo.js', 'src/modules/resources/normalize/index.js');
  assert.equal(edge.rule, RES_NORMALIZE_RULE);
  assert.notEqual(edge.rule, NORMALIZE_RULE);
  const allow = [entry(edge)];
  const result = evaluateLayers({ violations: [edge], allowlist: allow, baseAllowlist: allow });
  assert.equal(result.ok, false);
  assert.match(
    result.errors.join('\n'),
    /分层违规（private src\/modules\/resources\/normalize\/）/,
  );
});

test('仓库现状（S4-5）：只有 resources/core 桥接引用 normalize/，normalize/ 不反向引用根门面与 ai-config/', () => {
  const rel = (file) => path.relative(root, file).split(path.sep).join('/');
  const importers = new Set();
  const outgoing = new Set();
  for (const [file, deps] of buildImportGraph(root, LAYER_ROOTS)) {
    const from = rel(file);
    for (const to of deps.map(rel)) {
      const inside = from.startsWith('src/modules/resources/normalize/');
      if (to.startsWith('src/modules/resources/normalize/') && !inside) importers.add(from);
      if (inside && !to.startsWith('src/modules/resources/normalize/')) outgoing.add(to);
    }
  }
  assert.deepEqual([...importers], ['src/modules/resources/core/shared-deps.js']);
  assert.ok(!outgoing.has('src/resources.js'));
  assert.ok(!outgoing.has('src/modules/resources/core/shared-deps.js'));
  assert.deepEqual(
    [...outgoing].filter((to) => to.startsWith('src/modules/resources/ai-config/')),
    [],
  );
});

const TVBOX_CONFIG_RULE = 'private src/modules/tvbox/config/';
const TVBOX_INDEX_RULE = 'private src/modules/tvbox-aggregates/index/';
const TVBOX_CORE_BRIDGE = 'src/modules/tvbox/core/shared-deps.js';
const TVBOX_INDEX_BRIDGE = 'src/modules/tvbox-aggregates/core/shared-deps.js';
const TVBOX_FILES = {
  'src/errors.js': 'export const e = 1;\n',
  'src/tvbox.js': "import './errors.js';\nimport './modules/tvbox/core/index.js';\n",
  'src/modules/tvbox/core/shared-deps.js': "export { b } from '../config/build.js';\n",
  'src/tvbox-aggregates.js':
    "import './tvbox.js';\nimport './modules/tvbox-aggregates/core/index.js';\n",
  'src/modules/tvbox-aggregates/core/shared-deps.js': "export { b } from '../index/build.js';\n",
  'src/modules/tvbox/config/build.js':
    "import './load.js';\nimport '../config/context.js';\nimport '../../../errors.js';\n",
  'src/modules/tvbox/config/load.js': "import './context.js';\n",
  'src/modules/tvbox/config/context.js': 'export const c = 1;\n',
  'src/modules/tvbox-aggregates/index/build.js':
    "import './entries.js';\nimport '../../../tvbox.js';\n",
  'src/modules/tvbox-aggregates/index/entries.js': 'export const n = 1;\n',
  'src/modules/tvbox/config-x/a.js': 'export const a = 1;\n',
  'src/modules/tvbox-checks/handlers.js': "import '../tvbox/config-x/a.js';\n",
};

test('TVBox 构建目录私有（S4-7/S6-6b-2）：owner 桥接与目录内部引用通过，config-x/、tvbox-checks/ 不受限', (t) => {
  assert.deepEqual(violationsOf(privateDir(t, TVBOX_FILES)), []);
  const cases = [
    [TVBOX_CORE_BRIDGE, 'src/modules/tvbox/config/build.js'],
    [TVBOX_INDEX_BRIDGE, 'src/modules/tvbox-aggregates/index/build.js'],
    ['src/modules/tvbox/config/build.js', 'src/modules/tvbox/config/context.js'],
    [
      'src/modules/tvbox-aggregates/index/build.js',
      'src/modules/tvbox-aggregates/index/entries.js',
    ],
    ['src/foo.js', 'src/modules/tvbox/config-x/a.js'],
    ['src/foo.js', 'src/modules/tvbox-checks/handlers.js'],
  ];
  for (const [from, to] of cases)
    assert.equal(privateDirViolation(from, to), null, `${from} -> ${to}`);
});

test('TVBox 构建目录私有（S4-7/S6-6b-2）：config/ 只允许 core/shared-deps.js，交叉入口、组装根、路径变体都被拦截', (t) => {
  const dir = privateDir(t, {
    ...TVBOX_FILES,
    'server.js': "import './src/modules/tvbox/config/build.js';\n",
    'src/app.js': "import './modules/tvbox/config/context.js';\n",
    'src/tvbox.js': "import './modules/tvbox/config/build.js';\n",
    'src/tvbox-aggregates.js': "import './modules/tvbox/config/build.js';\n",
    'src/modules/subscriptions/public-tvbox.js': "import '../tvbox/config/build.js';\n",
    'src/modules/tvbox-checks/handlers.js': "import '../tvbox/./config/../config/load.js';\n",
    'src/modules/tvbox-aggregates/index/build.js': "import '../../tvbox/config/build.js';\n",
  });
  const to = (file) => `src/modules/tvbox/config/${file}`;
  assert.deepEqual(
    violationsOf(dir).sort(),
    [
      `${TVBOX_CONFIG_RULE}: server.js -> ${to('build.js')}`,
      `${TVBOX_CONFIG_RULE}: src/app.js -> ${to('context.js')}`,
      `${TVBOX_CONFIG_RULE}: src/modules/subscriptions/public-tvbox.js -> ${to('build.js')}`,
      `${TVBOX_CONFIG_RULE}: src/modules/tvbox-checks/handlers.js -> ${to('load.js')}`,
      `${TVBOX_CONFIG_RULE}: src/modules/tvbox-aggregates/index/build.js -> ${to('build.js')}`,
      `${TVBOX_CONFIG_RULE}: src/tvbox-aggregates.js -> ${to('build.js')}`,
      `${TVBOX_CONFIG_RULE}: src/tvbox.js -> ${to('build.js')}`,
    ].sort(),
  );
});

test('TVBox 构建目录私有（S4-7/S6-6b-2）：index/ 只允许 tvbox-aggregates core/shared-deps.js，且不能登记白名单', (t) => {
  const dir = privateDir(t, {
    ...TVBOX_FILES,
    'src/tvbox.js': "import './modules/tvbox-aggregates/index/entries.js';\n",
    'src/aggregates.js': "import './modules/tvbox-aggregates/index/build.js';\n",
    'src/modules/tvbox/config/load.js': "import '../../tvbox-aggregates/index/entries.js';\n",
    'src/modules/tvbox-checks/handlers.js': "import '../tvbox-aggregates/index/build.js';\n",
    'src/tvbox-aggregates.js': "import './modules/tvbox-aggregates/index/build.js';\n",
  });
  const to = (file) => `src/modules/tvbox-aggregates/index/${file}`;
  assert.deepEqual(
    violationsOf(dir).sort(),
    [
      `${TVBOX_INDEX_RULE}: src/aggregates.js -> ${to('build.js')}`,
      `${TVBOX_INDEX_RULE}: src/modules/tvbox-checks/handlers.js -> ${to('build.js')}`,
      `${TVBOX_INDEX_RULE}: src/modules/tvbox/config/load.js -> ${to('entries.js')}`,
      `${TVBOX_INDEX_RULE}: src/tvbox-aggregates.js -> ${to('build.js')}`,
      `${TVBOX_INDEX_RULE}: src/tvbox.js -> ${to('entries.js')}`,
    ].sort(),
  );
  const edge = privateDirViolation('src/foo.js', to('build.js'));
  assert.equal(edge.rule, TVBOX_INDEX_RULE);
  const allow = [entry(edge)];
  const result = evaluateLayers({ violations: [edge], allowlist: allow, baseAllowlist: allow });
  assert.equal(result.ok, false);
  assert.match(
    result.errors.join('\n'),
    /分层违规（private src\/modules\/tvbox-aggregates\/index\/）/,
  );
});

test('仓库现状（S4-7/S6-6b-2）：config/ 只被 tvbox core/shared-deps.js 引用；index/ 只被 tvbox-aggregates core/shared-deps.js 引用', () => {
  const rel = (file) => path.relative(root, file).split(path.sep).join('/');
  const importers = { config: new Set(), index: new Set() };
  const outgoing = { config: new Set(), index: new Set() };
  const prefixes = {
    config: 'src/modules/tvbox/config/',
    index: 'src/modules/tvbox-aggregates/index/',
  };
  for (const [file, deps] of buildImportGraph(root, LAYER_ROOTS)) {
    const from = rel(file);
    for (const to of deps.map(rel)) {
      for (const name of ['config', 'index']) {
        const prefix = prefixes[name];
        const inside = from.startsWith(prefix);
        if (to.startsWith(prefix) && !inside) importers[name].add(from);
        if (inside && !to.startsWith(prefix)) outgoing[name].add(to);
      }
    }
  }
  assert.deepEqual([...importers.config], [TVBOX_CORE_BRIDGE]);
  assert.deepEqual([...importers.index], [TVBOX_INDEX_BRIDGE]);
  assert.ok(!outgoing.config.has('src/tvbox.js'));
  assert.ok(!outgoing.config.has('src/tvbox-aggregates.js'));
  assert.ok(!outgoing.config.has(TVBOX_CORE_BRIDGE));
  assert.ok(!outgoing.index.has('src/tvbox-aggregates.js'));
  assert.ok(!outgoing.index.has(TVBOX_INDEX_BRIDGE));
});

// B6a 入口切换的已知分层例外（dev 侧待登记 allowlist/规则，B7 收敛）：
// 默认入口 src/entry/* 引用 src/composition/*；b6a 公开订阅模块复用 http helper。
// B6a：通过 shared/access-context、shared/conditional-request 与入口白名单消除例外，
// 当前不应再有模块→http 或入口→composition 的私有目录违规。
const B6A_LAYER_EXCEPTIONS = new Set([]);

test('仓库现状：白名单与实测违规一致；B6a 无新增例外；background-tasks 无违规', () => {
  const allowlist = JSON.parse(fs.readFileSync(path.join(root, LAYER_ALLOWLIST), 'utf8')).entries;
  const violations = findLayerViolations(root, buildImportGraph(root, LAYER_ROOTS));
  const result = evaluateLayers({ violations, allowlist, baseAllowlist: allowlist });
  const unexpected = result.errors.filter(
    (error) => ![...B6A_LAYER_EXCEPTIONS].some((edge) => error.endsWith(`：${edge}`)),
  );
  assert.deepEqual(unexpected, [], result.errors.join('\n'));
  assert.ok(allowlist.length <= 18, `白名单条目 ${allowlist.length} > 18`);
  for (const item of allowlist) {
    assert.match(item.from, /^src\/infra\//);
    assert.ok(item.reason && item.task, `${item.from} -> ${item.to} 缺 reason/task`);
  }
  assert.deepEqual(
    violations.map((item) => `${item.from} -> ${item.to}`).sort(),
    [...B6A_LAYER_EXCEPTIONS].sort(),
    'B6a 后不应有分层例外',
  );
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
  assert.deepEqual(
    [...httpTargets].sort(),
    ['src/http/public-content.js'],
    'modules→http 仅剩旧公开响应 helper 例外（B6a 已改 shared）',
  );
});

test('禁用注释拦截：关键规则与 jsx-a11y 各种写法都拦，其他规则带名 disable 放行', () => {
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
    '// eslint-disable-next-line "no-console"',
    "// eslint-disable-next-line 'max-statements-per-line'",
    '// eslint-disable-next-line no-console --- 理由',
    '// eslint-disable-next-line jsx-a11y/click-events-have-key-events -- 理由',
    '// eslint-disable-line jsx-a11y/no-autofocus -- 理由',
    '/* eslint-disable jsx-a11y/no-autofocus */',
    '// eslint-disable-next-line jsx-a11y/no-autofocus',
    '// eslint-disable-next-line jsx-a11y/no-autofocus, jsx-a11y/anchor-is-valid -- 理由',
    '/* eslint jsx-a11y/no-autofocus: off */',
    '/* eslint "jsx-a11y/no-autofocus": "off", no-console: 0 */',
    '// eslint-disable-next-line jsx-a11y/* -- 理由',
  ];
  for (const line of blocked) assert.equal(scanDisableComments(`${line}\n`).length, 1, line);
  const allowed = [
    '// eslint-disable-next-line no-control-regex -- 控制字符过滤',
    '/^[\\x00-\\x1f]/.test(s); // eslint-disable-line no-control-regex',
    '/* eslint-enable no-console */',
    '/** eslint 相关说明，不是指令 */',
    '/* eslint no-unused-vars: off */',
    '// eslint-disable-next-line jsx-a11y/no-autofocus -- 有意初始焦点',
    '// eslint-disable-next-line jsx-a11y/media-has-caption -- 无字幕源',
    '// eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 键盘可达',
    '{/* eslint-disable-next-line jsx-a11y/media-has-caption -- TTS 试听无字幕源 */}',
    '// eslint-disable-next-line react-hooks/exhaustive-deps',
    // 大小写变体：ESLint 规则名大小写敏感，不生效（ESLint 自身会报未知规则 error）。
    '// eslint-disable-next-line No-Console',
  ];
  for (const line of allowed) assert.deepEqual(scanDisableComments(`${line}\n`), [], line);
  assert.match(judgeDirective('eslint-disable', ' '), /未写规则名/);
  const found = scanDisableComments('const x = 1;\n\n// eslint-disable-next-line no-console\n');
  assert.deepEqual(
    found.map((item) => item.line),
    [3],
  );
});

test('仓库 src + web/src 当前无关键规则禁用注释（含 8 处 jsx-a11y 例外放行）', () => {
  const result = findDisableViolations(root);
  const srcOnly = findDisableViolations(root, ['src']);
  assert.ok(result.fileCount > srcOnly.fileCount);
  assert.deepEqual(result.violations, []);
});
