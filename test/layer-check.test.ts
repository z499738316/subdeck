import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { buildImportGraph } from '../scripts/lib/import-cycles.ts';
import {
  LAYER_ALLOWLIST,
  LAYER_ROOTS,
  PRIVATE_DIRS,
  PRIVATE_DIR_EXTRA_IMPORTERS,
  RESPONSE_HELPERS,
  checkLayers,
  evaluateLayers,
  findLayerViolations,
  isLayerException,
  layerOf,
  privateDirViolation,
} from '../scripts/lib/layer-check.ts';
import {
  findDisableViolations,
  judgeDirective,
  scanDisableComments,
} from '../scripts/lib/disable-comments.ts';

/*
 * 分层/私有目录门禁（B7 改写）：旧根门面与旧装配删除后，规则只描述 3.0 结构。
 * - 组装根：server.ts、src/entry/fastify-entry.ts；
 * - 私有目录：tvbox/holidays/legado/settings 的内部实现子目录、auth/core 与 src/composition；
 * - modules→http 必须为 0（旧 public-content 例外已删除）。
 */
const root = path.join(import.meta.dirname, '..');

interface EdgeRef {
  from: string;
  to: string;
}
type EvaluateLayers = (input: {
  violations: Array<EdgeRef & { rule: string; private?: boolean }>;
  allowlist: Array<EdgeRef & { reason?: string; task?: string }>;
  baseAllowlist?: Array<EdgeRef & { reason?: string; task?: string }> | null;
  baseViolations?: Array<EdgeRef & { rule: string; private?: boolean }>;
}) => { ok: boolean; errors: string[] };

function write(dir: string, rel: string, content: string) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function git(cwd: string, args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function tempDir(t: TestContext, prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function violationsOf(dir: string) {
  return findLayerViolations(dir, buildImportGraph(dir, LAYER_ROOTS)).map(
    (v) => `${v.rule}: ${v.from} -> ${v.to}`,
  );
}

const BASE_FILES = {
  'server.ts': "import './src/entry/fastify-entry.js';\n",
  'src/entry/fastify-entry.ts':
    "import '../composition/fastify-app.js';\nimport '../infra/config.js';\n",
  'src/composition/fastify-app.ts': "import '../modules/a/service.js';\n",
  'src/shared/flag.js': 'export const flag = 1;\n',
  'src/infra/config.js': "import '../shared/flag.js';\n",
  'src/http/fastify/route.js': 'export const r = 1;\n',
  'src/modules/a/service.js': "import '../../shared/flag.js';\n",
};

test('分层归属：shared/infra/http/modules；组装根与 composition 不受分层限制', () => {
  assert.equal(layerOf('src/shared/slug.js'), 'shared');
  assert.equal(layerOf('src/infra/client-ip.js'), 'infra');
  assert.equal(layerOf('src/http/fastify/errors.js'), 'http');
  assert.equal(layerOf('src/modules/b6a/tasks.ts'), 'modules');
  assert.equal(layerOf('server.ts'), null);
  assert.equal(layerOf('src/entry/fastify-entry.ts'), null);
  assert.equal(layerOf('src/composition/fastify-app.ts'), null);
  assert.equal(RESPONSE_HELPERS.size, 0, '旧 HTTP 响应 helper 例外必须为 0');
  assert.equal(isLayerException('src/modules/x/public-y.js', 'src/http/fastify/route.js'), false);
});

test('不误伤：组装根、composition、modules 互引、http 依赖下层均通过', (t) => {
  const dir = tempDir(t, 'subdeck-layer-ok-');
  for (const [rel, content] of Object.entries(BASE_FILES)) write(dir, rel, content);
  assert.deepEqual(violationsOf(dir), []);
});

test('三条规则：shared→infra、modules→http、infra→modules 均报违规', (t) => {
  const dir = tempDir(t, 'subdeck-layer-bad-');
  for (const [rel, content] of Object.entries(BASE_FILES)) write(dir, rel, content);
  write(dir, 'src/shared/flag.js', "import '../infra/config.js';\nexport const flag = 1;\n");
  write(dir, 'src/modules/a/export.js', "import '../../http/fastify/route.js';\n");
  write(dir, 'src/infra/tasks.js', "import '../modules/a/service.js';\n");
  assert.deepEqual(violationsOf(dir).sort(), [
    'infra -> modules: src/infra/tasks.js -> src/modules/a/service.js',
    'modules -> http: src/modules/a/export.js -> src/http/fastify/route.js',
    'shared -> infra: src/shared/flag.js -> src/infra/config.js',
  ]);
});

const EDGE_A = { from: 'src/infra/a.js', to: 'src/modules/x.js', rule: 'infra -> modules' };
const EDGE_B = { from: 'src/infra/b.js', to: 'src/modules/x.js', rule: 'infra -> modules' };
const entry = (edge: EdgeRef) => ({ from: edge.from, to: edge.to, reason: 'r', task: 'B7' });

test('白名单：覆盖存量违规通过；漏登、过期、新增、字段缺失均失败', () => {
  const base = [entry(EDGE_A), entry(EDGE_B)];
  const ok = (evaluateLayers as EvaluateLayers)({
    violations: [EDGE_A, EDGE_B],
    allowlist: base,
    baseAllowlist: base,
  });
  assert.equal(ok.ok, true, ok.errors.join('\n'));
  const missing = (evaluateLayers as EvaluateLayers)({
    violations: [EDGE_A, EDGE_B],
    allowlist: [entry(EDGE_A)],
    baseAllowlist: base,
  });
  assert.match(missing.errors.join('\n'), /分层违规（infra -> modules）：src\/infra\/b\.js/);
  const stale = (evaluateLayers as EvaluateLayers)({
    violations: [EDGE_A],
    allowlist: base,
    baseAllowlist: base,
  });
  assert.match(stale.errors.join('\n'), /白名单条目已过期/);
  const grown = (evaluateLayers as EvaluateLayers)({
    violations: [EDGE_A, EDGE_B],
    allowlist: base,
    baseAllowlist: [entry(EDGE_A)],
  });
  assert.match(grown.errors.join('\n'), /白名单只减不增/);
  const bad = (evaluateLayers as EvaluateLayers)({
    violations: [EDGE_A],
    allowlist: [{ from: EDGE_A.from, to: EDGE_A.to, reason: '' }],
    baseAllowlist: base,
  });
  assert.match(bad.errors.join('\n'), /缺少字段/);
});

test('checkLayers 读 git base：白名单增条失败、删条（违规仍在）失败、匹配时通过', (t) => {
  const dir = tempDir(t, 'subdeck-layer-git-');
  for (const [rel, content] of Object.entries(BASE_FILES)) write(dir, rel, content);
  write(dir, 'src/infra/module-use.js', "import '../modules/a/service.js';\n");
  const allow = [
    { from: 'src/infra/module-use.js', to: 'src/modules/a/service.js', reason: 'r', task: 'B7' },
  ];
  write(dir, LAYER_ALLOWLIST, `${JSON.stringify({ version: 1, entries: allow })}\n`);
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'layer@test.invalid']);
  git(dir, ['config', 'user.name', 'layer']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']).trim();
  assert.equal(checkLayers(dir, base).ok, true);
  write(dir, 'src/infra/more.js', "import '../modules/a/service.js';\n");
  const extra = [
    ...allow,
    { from: 'src/infra/more.js', to: 'src/modules/a/service.js', reason: 'r', task: 'B7' },
  ];
  write(dir, LAYER_ALLOWLIST, `${JSON.stringify({ version: 1, entries: extra })}\n`);
  assert.match(checkLayers(dir, base).errors.join('\n'), /白名单只减不增/);
  fs.rmSync(path.join(dir, 'src/infra/more.js'));
  write(dir, LAYER_ALLOWLIST, `${JSON.stringify({ version: 1, entries: [] })}\n`);
  assert.match(checkLayers(dir, base).errors.join('\n'), /分层违规（infra -> modules）/);
  assert.equal(checkLayers(dir, 'deadbeef').ok, false);
});

const TVBOX_CONFIG_RULE = 'private src/modules/tvbox/config/';
const TVBOX_BRIDGE = 'src/modules/tvbox/core/shared-deps.ts';
const PRIVATE_FILES = {
  [TVBOX_BRIDGE]: "export { b } from '../config/build.js';\n",
  'src/modules/tvbox/config/build.js':
    "import './load.js';\nimport './context.js';\nimport '../../../infra/config.js';\n",
  'src/modules/tvbox/config/load.js': "import './context.js';\n",
  'src/modules/tvbox/config/context.js': 'export const c = 1;\n',
  'src/modules/tvbox/config-x/a.js': 'export const a = 1;\n',
};

function privateDir(t: TestContext, extra: Record<string, string> = {}) {
  const dir = tempDir(t, 'subdeck-layer-private-');
  for (const [rel, content] of Object.entries({ ...BASE_FILES, ...PRIVATE_FILES, ...extra })) {
    write(dir, rel, content);
  }
  return dir;
}

test('目录私有：owner 桥接与目录内部引用通过，同前缀目录与目录外引用被拦截', (t) => {
  assert.deepEqual(violationsOf(privateDir(t)), []);
  assert.equal(privateDirViolation(TVBOX_BRIDGE, 'src/modules/tvbox/config/build.js'), null);
  assert.equal(
    privateDirViolation('src/modules/tvbox/config/build.js', 'src/modules/tvbox/config/load.js'),
    null,
  );
  assert.equal(privateDirViolation('src/foo.js', 'src/modules/tvbox/config-x/a.js'), null);
  const blocked = privateDirViolation('src/foo.js', 'src/modules/tvbox/config/build.js');
  assert.ok(blocked, '必须拦截私有目录引用');
  assert.equal(blocked.rule, TVBOX_CONFIG_RULE);
});

test('目录私有：组装根、入口、路径变体都被拦截，白名单不能吞私有违规', (t) => {
  const dir = privateDir(t, {
    'server.ts': "import './src/modules/tvbox/config/build.js';\n",
    'src/entry/fastify-entry.ts': "import '../modules/tvbox/config/context.js';\n",
    'src/foo.js': "import './modules/tvbox/./config/../config/load.js';\n",
  });
  assert.deepEqual(violationsOf(dir).sort(), [
    `${TVBOX_CONFIG_RULE}: server.ts -> src/modules/tvbox/config/build.js`,
    `${TVBOX_CONFIG_RULE}: src/entry/fastify-entry.ts -> src/modules/tvbox/config/context.js`,
    `${TVBOX_CONFIG_RULE}: src/foo.js -> src/modules/tvbox/config/load.js`,
  ]);
  const edge = privateDirViolation('src/foo.js', 'src/modules/tvbox/config/build.js');
  assert.ok(edge, '必须拦截私有目录引用');
  const allow = [entry(edge)];
  const result = (evaluateLayers as EvaluateLayers)({
    violations: [edge],
    allowlist: allow,
    baseAllowlist: allow,
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /分层违规（private src\/modules\/tvbox\/config\/）/);
});

test('composition 私有：只有装配根与入口可引用', (t) => {
  const dir = tempDir(t, 'subdeck-layer-composition-');
  for (const [rel, content] of Object.entries(BASE_FILES)) write(dir, rel, content);
  write(dir, 'src/composition/b3a-services.ts', 'export const s = 1;\n');
  write(dir, 'src/foo.js', "import './composition/b3a-services.js';\n");
  assert.deepEqual(violationsOf(dir), [
    'private src/composition/: src/foo.js -> src/composition/b3a-services.ts',
  ]);
  assert.equal(
    privateDirViolation('src/entry/fastify-entry.ts', 'src/composition/fastify-app.ts'),
    null,
  );
});

test('auth/core 私有：owner service.ts，仅 b3a-services 可外部引用', () => {
  assert.equal(
    privateDirViolation('src/modules/b5a/gateway/runtime.js', 'src/modules/auth/core/sessions.ts')
      ?.rule,
    'private src/modules/auth/core/',
  );
  assert.equal(
    privateDirViolation('src/modules/auth/core/service.ts', 'src/modules/auth/core/sessions.ts'),
    null,
  );
  assert.equal(
    privateDirViolation('src/composition/b3a-services.ts', 'src/modules/auth/core/service.ts'),
    null,
  );
});

test('仓库现状：PRIVATE_DIRS/额外 importer 指向存在文件；白名单 0 条、全图 0 违规', () => {
  for (const { dir, owner } of PRIVATE_DIRS) {
    assert.equal(fs.existsSync(path.join(root, dir)), true, `目录不存在：${dir}`);
    assert.equal(fs.existsSync(path.join(root, owner)), true, `owner 不存在：${owner}`);
  }
  for (const [from, dirs] of Object.entries(PRIVATE_DIR_EXTRA_IMPORTERS)) {
    assert.equal(fs.existsSync(path.join(root, from)), true, `额外 importer 不存在：${from}`);
    for (const dir of dirs) assert.equal(fs.existsSync(path.join(root, dir)), true, dir);
  }
  const allowlist = JSON.parse(fs.readFileSync(path.join(root, LAYER_ALLOWLIST), 'utf8')).entries;
  assert.deepEqual(allowlist, [], 'layer-allowlist 必须 0 条');
  const violations = findLayerViolations(root, buildImportGraph(root, LAYER_ROOTS));
  assert.deepEqual(violations, [], JSON.stringify(violations, null, 2));
  const graph = buildImportGraph(root, LAYER_ROOTS);
  const httpTargets = new Set();
  for (const [file, deps] of graph) {
    if (!path.relative(root, file).startsWith(`src${path.sep}modules${path.sep}`)) continue;
    for (const dep of deps) {
      const rel = path.relative(root, dep).split(path.sep).join('/');
      if (rel.startsWith('src/http/')) httpTargets.add(rel);
    }
  }
  assert.deepEqual([...httpTargets].sort(), [], 'modules→http 必须为 0（旧例外已删除）');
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
    '// eslint-disable-next-line No-Console',
  ];
  for (const line of allowed) assert.deepEqual(scanDisableComments(`${line}\n`), [], line);
  const directive = judgeDirective('eslint-disable', ' ');
  assert.ok(directive, 'eslint-disable 必须返回未写规则名');
  assert.match(directive, /未写规则名/);
  const found = scanDisableComments('const x = 1;\n\n// eslint-disable-next-line no-console\n');
  assert.deepEqual(
    found.map((item) => item.line),
    [3],
  );
});

test('仓库 src + web/src 当前无关键规则禁用注释', () => {
  const result = findDisableViolations(root);
  const srcOnly = findDisableViolations(root, ['src']);
  assert.ok(result.fileCount > srcOnly.fileCount);
  assert.deepEqual(result.violations, []);
});
