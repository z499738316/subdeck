import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/platform/db.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { API_ROUTES } from '../src/http/fastify/contracts/index.js';
import { assertGateScriptsContract } from './helpers/gate-scripts-contract.js';
import { assertSizeExemptPolicy, SIZE_EXEMPT_PATH } from './helpers/size-exempt-policy.js';
import {
  assertRuntimeDependencyWhitelist,
  assertLockfileDependencies,
} from './helpers/runtime-deps.js';
import { assertDockerRuntimeContract } from './helpers/docker-runtime-contract.js';
import { checkLayers, formatLayerReport, LAYER_ALLOWLIST } from '../scripts/lib/layer-check.js';
import { assertB6aRouteManifest } from './helpers/b6a-route-manifest.js';

/*
 * P4 静态契约冻结：路由集合、模块边界、删除项、工具/Token 口径。
 *
 * B6a 起生产入口是 Fastify：旧 apiRoutes 路由快照改为 buildApp().routeManifest
 * 的 {method,path,auth} 集合（不锁绝对顺序）。公开 /mcp 端点、工具注册表、
 * Profile/Token 口径与 MCP 模块边界继续冻结；旧 HTTP 层保留到 B7。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-p4-contract-'));
process.env.DATA_DIR = dataDir;

const { AI_TOOL_REGISTRY } = await import('../src/modules/ai-tools/service.js');
const { MCP_PROFILE_DEFS } = await import('../src/mcp-server.js');
const { TOOL_CATEGORIES } = await import('../src/shared/tool-registry.js');
const { generateToken, MCP_TOKEN_PREFIX_LENGTH } = await import('../src/mcp-tokens.js');
const { parseMcpPath } = await import('../src/mcp-gateway.js');
const { createMcpHandlers } = await import('../src/modules/mcp/handlers.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'e923e6a';
const DEV_DEPENDENCY_UPGRADES = {
  eslint: { from: '10.14.0', to: '10.15.0' },
  prettier: { from: '3.9.10', to: '3.10.1' },
};
const MODULE_FILES = [
  'handlers.js',
  'helpers.js',
  'servers.js',
  'aggregations.js',
  'tools.js',
  'tokens.js',
  'export.js',
  'test-call.js',
];
const FROZEN_HANDLERS = [
  'handleListMcpServers',
  'handleCreateMcpServer',
  'handleExportMcpConfig',
  'handleMcpPublicUrl',
  'handleGetMcpServerTools',
  'handleUpdateMcpServerTools',
  'handleListMcpServerTokens',
  'handleCreateMcpServerToken',
  'handleGetMcpServer',
  'handleUpdateMcpServer',
  'handleDeleteMcpServer',
  'handleCheckMcpServer',
  'handleTestCallMcpServer',
  'handleListMcpAggregations',
  'handleCreateMcpAggregation',
  'handleGetMcpAggregationTools',
  'handleUpdateMcpAggregationTools',
  'handleListMcpAggregationTokens',
  'handleCreateMcpAggregationToken',
  'handleCheckMcpAggregation',
  'handleCreateAggregationServer',
  'handleUpdateAggregationServer',
  'handleDeleteAggregationServer',
  'handleCheckAggregationServer',
  'handleGetMcpAggregation',
  'handleUpdateMcpAggregation',
  'handleDeleteMcpAggregation',
  'handleGetMcpTools',
  'handleUpdateMcpTools',
  'handleResetMcpTools',
  'handleListMcpProfiles',
  'handleListMcpTokens',
  'handleCreateMcpToken',
  'handleMcpPreview',
  'handleMcpTokenTools',
  'handleRotateMcpToken',
  'handleRevokeMcpToken',
];
const REMOVED_HELPERS = [
  'parseMcpId',
  'parseEndpointId',
  'mcpListPayload',
  'builtinCheckPayload',
  'auditExportTarget',
  'toolPreviewPayload',
];

/* ------------------------------ B6a 路由集合 ------------------------------ */

const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const PUBLIC_FAMILIES = [
  '/sub/*',
  '/profile/*',
  '/rules/*',
  '/tvbox/*',
  '/booksource/*',
  '/opml/*',
  '/raw/*',
];

function stripConstraint(url) {
  return url.replace(/\([^)]*\)/g, '');
}

function tuplesOf(app) {
  const tuples = [];
  for (const route of app.routeManifest) {
    for (const method of route.methods) {
      tuples.push({
        method,
        path: stripConstraint(route.url),
        auth: route.config?.auth,
        accessLog: route.config?.accessLog === true,
        external: route.config?.external === true,
      });
    }
  }
  return tuples;
}

function keyOf(item) {
  return `${item.method} ${item.path}`;
}

function expand(methods, paths) {
  return methods.flatMap((method) => paths.map((item) => `${method} ${item}`)).sort();
}

async function withBuiltApp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-p4-app-'));
  const { db: connection } = initDb({ dataDir: dir });
  try {
    const app = await buildApp({ db: connection, dataDir: dir });
    try {
      return await fn(app);
    } finally {
      await app.close();
    }
  } finally {
    try {
      connection.close();
    } catch {
      /* ignore */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('路由集合：157 条 /api/v1 操作 + /deck 副本 + 外部面 + 公开订阅 + 静态', async () => {
  await withBuiltApp((app) =>
    assertB6aRouteManifest(tuplesOf(app), {
      API_ROUTES,
      keyOf,
      expand,
      HTTP_METHODS,
      PUBLIC_FAMILIES,
    }),
  );
});

/* ------------------------------ MCP 模块边界 ------------------------------ */

function moduleSource(file) {
  return fs.readFileSync(path.join(root, 'src', 'modules', 'mcp', file), 'utf8');
}

test('37 个删除项从入口清零、工厂 37 个导出且只绑定一次', () => {
  const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const legacySource = fs.readFileSync(path.join(root, 'src/entry/legacy-entry.js'), 'utf8');
  const appSource = fs.readFileSync(path.join(root, 'src/composition/app.js'), 'utf8');
  for (const name of [...FROZEN_HANDLERS, ...REMOVED_HELPERS]) {
    const definition = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`);
    assert.doesNotMatch(source, definition, `server.js 仍定义 ${name}`);
    assert.doesNotMatch(legacySource, definition, `legacy-entry 仍定义 ${name}`);
  }
  assert.equal(appSource.match(/createMcpHandlers\s*\(\s*handlerDeps\s*\)/g)?.length, 1);
  const handlers = createMcpHandlers({});
  assert.deepEqual(Object.keys(handlers).sort(), [...FROZEN_HANDLERS].sort());
  assert.equal(Object.keys(handlers).length, 37);
});

test('入口只做 MCP 网关/后台巡检接线，模块不反向依赖入口', () => {
  const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const httpSource = fs.readFileSync(path.join(root, 'src/http/server.js'), 'utf8');
  const legacySource = fs.readFileSync(path.join(root, 'src/entry/legacy-entry.js'), 'utf8');
  const fastifyEntry = fs.readFileSync(path.join(root, 'src/entry/fastify-entry.js'), 'utf8');
  const tasksSource = fs.readFileSync(path.join(root, 'src/modules/b6a/tasks.js'), 'utf8');
  assert.equal(source.match(/handleMcpEndpoint\(req, res, pathname\)/g)?.length || 0, 0);
  assert.equal(source.match(/ensureMcpProfiles\(\)/g)?.length || 0, 0);
  assert.equal(source.match(/startMcpBackgroundRefresh\(\)/g)?.length || 0, 0);
  assert.equal(httpSource.match(/handleMcpEndpoint\(req, res, pathname\)/g)?.length, 1);
  assert.match(legacySource, /import \{ ensureMcpProfiles \} from '\.\.\/mcp-server\.js'/);
  assert.match(legacySource, /import \{ startMcpBackgroundRefresh \} from/);
  assert.match(fastifyEntry, /createBackgroundTasks/);
  assert.match(tasksSource, /function startMcpBackgroundRefresh\(ctx\)/);
  assert.match(tasksSource, /startMcpBackgroundRefresh: \(\) => startMcpBackgroundRefresh\(ctx\)/);
  for (const file of MODULE_FILES) {
    const code = moduleSource(file);
    assert.doesNotMatch(code, /from\s+['"][^'"]*\/server\.js['"]/, `${file} 反向依赖 server.js`);
    assert.doesNotMatch(
      code,
      /from\s+['"]node:(?:http|https|sqlite|child_process|net|tls|dns)['"]/,
    );
    assert.doesNotMatch(code, /\bfetch\s*\(/, `${file} 不得直接外呼`);
    assert.doesNotMatch(code, /\bconsole\./, `${file} 不得直接打日志`);
    assert.ok(code.split('\n').length <= 600, `${file} 行数超硬上限`);
  }
  for (const file of [
    'servers.js',
    'aggregations.js',
    'tools.js',
    'tokens.js',
    'export.js',
    'test-call.js',
  ]) {
    const code = moduleSource(file);
    for (const sibling of [
      'servers.js',
      'aggregations.js',
      'tools.js',
      'tokens.js',
      'export.js',
      'test-call.js',
    ]) {
      if (sibling === file) continue;
      assert.doesNotMatch(
        code,
        new RegExp(`from\\s+'\\./${sibling.replace('.', '\\.')}'`),
        `${file} 不应直接依赖 ${sibling}`,
      );
    }
  }
});

test('公开端点、工具注册表、Profile 与 Token 口径冻结', () => {
  assert.deepEqual(parseMcpPath('/mcp'), {
    type: 'resource',
    slug: 'subdeck',
    path: '/mcp',
    alias: true,
  });
  assert.equal(parseMcpPath('/mcp/s/demo').slug, 'demo');
  assert.equal(parseMcpPath('/mcp/g/demo').type, 'aggregation');
  assert.equal(parseMcpPath('/mcp/other'), null);
  assert.equal(AI_TOOL_REGISTRY.length, 26);
  assert.equal(AI_TOOL_REGISTRY.filter((tool) => tool.mcpExposed !== false).length, 22);
  assert.equal(TOOL_CATEGORIES.length, 7);
  assert.deepEqual(
    MCP_PROFILE_DEFS.map((profile) => profile.key),
    ['readonly', 'builder', 'full', 'admin'],
  );
  assert.equal(MCP_TOKEN_PREFIX_LENGTH, 12);
  for (let index = 0; index < 5; index += 1) {
    const generated = generateToken();
    assert.match(generated.plain, /^sk-[A-Za-z0-9]{48}$/);
    assert.equal(generated.prefix, generated.plain.slice(0, 12));
    assert.equal(generated.hash.length, 64);
  }
});

/* ------------------------------ 冻结基线 ------------------------------ */

const DOCS_ALLOWED_PREFIXES = ['docs/reports/rewrite-3.0/'];
const DOCS_ALLOWED_CHANGES = new Set([
  'docs/ai-model-types.md',
  'docs/ai-assistant-mcp.md',
  'docs/coding-standards.md',
  'docs/test-data-fixture.md',
  'docs/README.md',
  'docs/architecture.md',
  'docs/pipeline-artifacts.md',
  'docs/tech-debt.md',
  'docs/reports/ui-audit-2026-11-13.md',
  'docs/reports/s6-closing-2026-11-25.md',
  'docs/reports/s6-opt-1-baseline-2026-11-25.md',
  'docs/reports/s6-opt-3-report-2026-11-25.md',
  'docs/usage.md',
  'docs/subscription-content-fallback.md',
  'docs/schema-3.0.md',
  'docs/migrations/3.0-upgrade.md',
  'docs/archive/product-mcp-and-ai-tools-1.31.md',
  'docs/archive/product-mcp-gateway-next.md',
  'docs/archive/refactor-baseline.md',
  'docs/archive/refactor-plan.md',
  'docs/archive/relay-qa-review-2026-11-04.html',
  'docs/product-mcp-gateway-next.md',
  'docs/refactor-plan.md',
  'docs/screenshots/resources.png',
  'docs/screenshots/aggregates.png',
  'docs/screenshots/editor.png',
  'docs/screenshots/settings.png',
  'docs/screenshots/ai.png',
  'docs/screenshots/mobile.png',
]);

function gitShow(file) {
  return execFileSync('git', ['show', `${BASE}:${file}`], { cwd: root, encoding: 'utf8' });
}

function changedDocsFiles() {
  const tracked = execFileSync('git', ['diff', '--name-only', BASE, '--', 'docs'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  const untracked = execFileSync(
    'git',
    ['ls-files', '--others', '--exclude-standard', '--', 'docs'],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\n')
    .filter(Boolean);
  return [...new Set([...tracked, ...untracked])].sort();
}

function assertDocsWhitelist() {
  const unexpected = changedDocsFiles().filter(
    (file) =>
      !DOCS_ALLOWED_CHANGES.has(file) &&
      !DOCS_ALLOWED_PREFIXES.some((prefix) => file.startsWith(prefix)),
  );
  assert.deepEqual(
    unexpected,
    [],
    `docs/** 仅允许 R0 授权文件变化：${[...DOCS_ALLOWED_CHANGES].join(', ')}`,
  );
}

const ALLOWED_SCRIPTS = new Set([
  'dev:web',
  'typecheck',
  'build:web',
  'test:web',
  'e2e',
  'test:ui',
  'gate:dev',
  'gate:test',
  'test',
  'lint:baseline',
  'contract:generate',
  'contract:check',
]);

// B6a 入口切换的已知分层例外：默认入口 src/entry/* 指向 src/composition/*，
// b6a 公开订阅模块复用 http 的访问日志/条件请求 helper。B7 删除旧层时一并收敛；
// 其它任何新增违规仍必须失败。
// B6a：入口/composition 与公开订阅复用已通过 shared 模块与 COMPOSITION_ROOTS 收敛，无例外。
const B6A_LAYER_EXCEPTIONS = new Set([]);

function assertFrozenPaths() {
  const frozenPaths = ['data', '.testdata', '.quality', 'docker', 'nginx'];
  const rebuildable = [
    ':(exclude).quality/lint-baseline.json',
    ':(exclude).quality/format-exempt.json',
    `:(exclude)${SIZE_EXEMPT_PATH}`,
    `:(exclude)${LAYER_ALLOWLIST}`,
  ];
  const changed = execFileSync(
    'git',
    ['diff', '--name-only', BASE, '--', ...frozenPaths, ...rebuildable],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\n')
    .filter(Boolean);
  assert.deepEqual(changed, []);
  assertSizeExemptPolicy(root);
  const layers = checkLayers(root, 'HEAD');
  const unexpected = layers.errors.filter(
    (error) => ![...B6A_LAYER_EXCEPTIONS].some((edge) => error.endsWith(`：${edge}`)),
  );
  assert.deepEqual(unexpected, [], formatLayerReport(layers));
  assert.equal(layers.allowCount, 0, 'layer 白名单为空');
  assert.equal(layers.violationCount, 0, 'B6a 后不应有分层例外');
  const trackedPublic = execFileSync('git', ['ls-files', 'public'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  assert.equal(trackedPublic, '', 'public/ 下不得再跟踪旧前端文件');
}

function assertPackageBaseline() {
  const basePackage = JSON.parse(gitShow('package.json'));
  const currentPackage = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const [name, value] of Object.entries(basePackage.scripts)) {
    if (ALLOWED_SCRIPTS.has(name)) continue;
    assert.equal(currentPackage.scripts[name], value, `package.json scripts.${name} 不得修改`);
  }
  for (const name of ['dev:web', 'typecheck', 'build:web', 'test:web', 'e2e']) {
    assert.equal(typeof currentPackage.scripts[name], 'string', `缺少 scripts.${name}`);
  }
  assert.equal(currentPackage.scripts['test:ui'], undefined, '旧 test:ui 脚本应移除');
  assert.equal(currentPackage.scripts['lint:baseline'], undefined, 'lint:baseline 脚本应移除');
  assertRuntimeDependencyWhitelist(currentPackage);
  for (const [name, version] of Object.entries(basePackage.devDependencies ?? {})) {
    const upgrade = DEV_DEPENDENCY_UPGRADES[name];
    if (upgrade) {
      assert.equal(version, upgrade.from, `devDependencies.${name} 基线版本与升级表 from 不一致`);
      assert.equal(
        currentPackage.devDependencies?.[name],
        upgrade.to,
        `devDependencies.${name} 必须等于显式授权升级版本`,
      );
      continue;
    }
    assert.equal(
      currentPackage.devDependencies?.[name],
      version,
      `devDependencies.${name} 不得降级或漂移`,
    );
  }
  assert.equal(currentPackage.engines.node, '>=26.13.0');
  assertDocsWhitelist();
}

function assertLockBaseline() {
  const baseLock = JSON.parse(gitShow('package-lock.json'));
  const currentLock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assertLockfileDependencies(currentLock);
  for (const [name, version] of Object.entries(baseLock.packages[''].devDependencies ?? {})) {
    const upgrade = DEV_DEPENDENCY_UPGRADES[name];
    if (upgrade) {
      assert.equal(
        version,
        upgrade.from,
        `锁文件 devDependencies.${name} 基线版本与升级表 from 不一致`,
      );
      assert.equal(
        currentLock.packages[''].devDependencies?.[name],
        upgrade.to,
        `锁文件 devDependencies.${name} 必须等于显式授权升级版本`,
      );
      continue;
    }
    assert.equal(
      currentLock.packages[''].devDependencies?.[name],
      version,
      `锁文件 devDependencies.${name} 不得降级或漂移`,
    );
  }
  assert.equal(currentLock.packages[''].engines.node, '>=26.13.0');
}

function assertDockerfileBaseline() {
  const currentDockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.match(currentDockerfile, /^RUN npm ci$/m, '前端构建阶段必须 npm ci');
  assert.match(currentDockerfile, /^RUN npm run build:web$/m, '前端构建阶段必须产出 public/');
  assert.match(
    currentDockerfile,
    /^COPY --from=web \/app\/public \.\/public$/m,
    '运行阶段必须从构建阶段复制 public/',
  );
  assert.match(
    currentDockerfile,
    /^COPY --from=agent \/app\/public\/agent \.\/public\/agent$/m,
    '运行阶段必须从采集器构建阶段复制产物',
  );
  assertDockerRuntimeContract(currentDockerfile);
}

function assertServerReduction() {
  const baseLines = gitShow('server.js').split('\n').length;
  const currentLines = fs.readFileSync(path.join(root, 'server.js'), 'utf8').split('\n').length;
  assert.ok(baseLines - currentLines >= 600, `server.js 净减 ${baseLines - currentLines} 行`);
}

test('R1：数据/schema/部署基线冻结，旧前端已移除；后端依赖与脚本不漂移', () => {
  assertFrozenPaths();
  assertPackageBaseline();
  assertLockBaseline();
  assertDockerfileBaseline();
  assertServerReduction();
});

test('S2a：scripts.test 与 gate:dev / gate:test 实际执行步骤完整', async () => {
  await assertGateScriptsContract(root);
});
