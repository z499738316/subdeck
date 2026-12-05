import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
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
import { assertB6aRouteManifest } from './helpers/b6a-route-manifest.js';

/*
 * P2-C/D 契约测试（静态）+ B6a 路由集合快照。
 *
 * 生产入口已切到 Fastify：旧 apiRoutes 路由快照改为 buildApp().routeManifest 的
 * {method,path,auth} 集合断言（不锁绝对顺序）；旧 /api 路由优先级/尾斜杠探测由
 * test/fastify-b1-404-405.test.js、test/fastify-b3b-contract.test.js 的新入口用例覆盖。
 * 模块边界、R0/R1 冻结与 gate 脚本结构断言保留。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const appSource = fs.readFileSync(path.join(root, 'src/composition/app.js'), 'utf8');

const BASE_COMMIT = '83690f4';
const DEV_DEPENDENCY_UPGRADES = {
  eslint: { from: '10.14.0', to: '10.15.0' },
  prettier: { from: '3.9.10', to: '3.10.1' },
};
const DOMAIN_MODULES = {
  resourcesHandlers: {
    file: 'src/modules/resources/handlers.js',
    factory: 'createResourcesHandlers',
  },
  aggregatesHandlers: {
    file: 'src/modules/aggregates/handlers.js',
    factory: 'createAggregatesHandlers',
  },
  subscriptionsHandlers: {
    file: 'src/modules/subscriptions/handlers.js',
    factory: 'createSubscriptionsHandlers',
  },
};
const MCP_MODULE = {
  file: 'src/modules/mcp/handlers.js',
  factory: 'createMcpHandlers',
};
const MCP_HANDLERS = [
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p2cd-contract-'));
  const { db } = initDb({ dataDir });
  try {
    const app = await buildApp({ db, dataDir });
    try {
      return await fn(app);
    } finally {
      await app.close();
    }
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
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

/* ------------------------------ 存量模块边界 ------------------------------ */

function listJsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listJsFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

function countInTree(pattern) {
  const files = [path.join(root, 'server.js'), ...listJsFiles(path.join(root, 'src'))];
  let count = 0;
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const matches = source.match(pattern);
    if (matches) count += matches.length;
  }
  return count;
}

const LEGACY_RESOURCE_HANDLERS = [
  'handleListResources',
  'handleValidateResources',
  'handleCreateResource',
  'handleImportResource',
  'handleGetResource',
  'handleUpdateResource',
  'handleDeleteResource',
  'handleDuplicateResource',
  'handleResourceAvailability',
  'handleListResourceVersions',
  'handleDiffResourceVersions',
  'handleRestoreResourceVersion',
  'handleSyncResource',
  'handleRevealResourceAiKey',
  'handleGetResourceAiBudget',
  'updateResourceAiBudgetHandler',
  'handleListResourceUpstreamKeys',
  'handleCreateResourceUpstreamKey',
  'handleUpdateResourceUpstreamKey',
  'handleDeleteResourceUpstreamKey',
  'handleUpdateTvboxTemplates',
  'handlePreviewTvboxTemplates',
  'handlePreviewRuleFormat',
  'handleListAggregates',
  'handleGetAggregate',
  'handlePreviewAggregate',
  'handleCreateAggregate',
  'handleUpdateAggregate',
  'handleSetAggregateEnabled',
  'handleDeleteAggregate',
  'handleProfilePreview',
  'handleProfileDownload',
  'handleProfileVersions',
  'handleProfileVersionDiff',
  'handleProfileRestore',
  'handleGetAggregateAiBudget',
  'handleUpdateAggregateAiBudget',
];

const SHARED_HELPERS = [
  'aggregateConflictsWithResource',
  'assertResourceSlugAvailable',
  'assertAggregateSlugAvailable',
  'budgetPayload',
  'collectRuleFormatSourcesForAggregate',
  'serializeResource',
  'requireAiModelResource',
  'budgetUsagePreview',
  'enrichLegacyAggregateSubscriptions',
  'handleUpdateResourceAiBudget',
];

test('三个域工厂与 MCP 工厂在旧入口只构造一次，server.js 不再定义旧 handler', () => {
  for (const [prefix, spec] of Object.entries(DOMAIN_MODULES)) {
    assert.equal(
      (appSource.match(new RegExp(`${spec.factory}\\(handlerDeps\\)`, 'g')) || []).length,
      1,
      `${spec.factory} 必须只构造一次`,
    );
    assert.equal(
      (appSource.match(new RegExp(`const ${prefix} = ${spec.factory}`, 'g')) || []).length,
      1,
      `${prefix} 必须只赋值一次`,
    );
    assert.ok(
      fs
        .readFileSync(path.join(root, spec.file), 'utf8')
        .includes(`export function ${spec.factory}(`),
      `${spec.file} 缺少 ${spec.factory}`,
    );
  }
  assert.equal(
    (appSource.match(new RegExp(`${MCP_MODULE.factory}\\(handlerDeps\\)`, 'g')) || []).length,
    1,
    `${MCP_MODULE.factory} 必须只构造一次`,
  );
  assert.equal(
    (appSource.match(/const mcpHandlers = createMcpHandlers/g) || []).length,
    1,
    'mcpHandlers 必须只赋值一次',
  );
  const mcpSource = fs.readFileSync(path.join(root, MCP_MODULE.file), 'utf8');
  assert.ok(mcpSource.includes(`export function ${MCP_MODULE.factory}(`));
  for (const handler of [...LEGACY_RESOURCE_HANDLERS, ...MCP_HANDLERS]) {
    assert.equal(
      (serverSource.match(new RegExp(`function ${handler}\\(`, 'g')) || []).length,
      0,
      `server.js 仍定义 ${handler}`,
    );
  }
});

test('server.js 净减少超过 600 行；共享 helper 单一实现', () => {
  const baselineSource = execFileSync('git', ['show', `${BASE_COMMIT}:server.js`], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  const baselineLines = baselineSource.split('\n').length;
  const currentLines = serverSource.split('\n').length;
  assert.ok(
    currentLines <= baselineLines - 600,
    `server.js ${currentLines} 行，基线 ${baselineLines} 行`,
  );
  for (const name of SHARED_HELPERS) {
    assert.equal(
      countInTree(new RegExp(`function ${name}\\(`, 'g')),
      1,
      `${name} 必须全仓唯一实现`,
    );
  }
});

test('模块边界：无 server.js 反向 import、域间互不 import、无 SQL/fetch/console', () => {
  const resourcesFiles = listJsFiles(path.join(root, 'src/modules/resources'));
  const aggregateFiles = listJsFiles(path.join(root, 'src/modules/aggregates'));
  const subscriptionFiles = listJsFiles(path.join(root, 'src/modules/subscriptions'));
  assert.ok(resourcesFiles.length >= 5);
  assert.ok(aggregateFiles.length >= 4);
  assert.ok(subscriptionFiles.length >= 7);
  for (const file of resourcesFiles) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /from\s+['"][^'"]*server\.js['"]/, `${file} 反向 import server.js`);
    assert.doesNotMatch(source, /modules\/aggregates/, `${file} 跨域 import aggregates`);
    assert.doesNotMatch(source, /(?:node:sqlite|Database|\.prepare\(|trackAccess\()/, file);
    assert.doesNotMatch(source, /(?:^|[^\w.])fetch\(/m, `${file} 直接 fetch`);
    assert.doesNotMatch(source, /\bconsole\./, `${file} 直接 console`);
  }
  for (const file of aggregateFiles) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /from\s+['"][^'"]*server\.js['"]/, `${file} 反向 import server.js`);
    assert.doesNotMatch(source, /modules\/resources/, `${file} 跨域 import resources`);
    assert.doesNotMatch(source, /(?:node:sqlite|Database|\.prepare\(|trackAccess\()/, file);
    assert.doesNotMatch(source, /(?:^|[^\w.])fetch\(/m, `${file} 直接 fetch`);
    assert.doesNotMatch(source, /\bconsole\./, `${file} 直接 console`);
  }
  for (const file of subscriptionFiles) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /from\s+['"][^'"]*server\.js['"]/, `${file} 反向 import server.js`);
    assert.doesNotMatch(source, /modules\/(?:resources|aggregates)/, `${file} 跨域 import`);
    assert.doesNotMatch(source, /(?:node:sqlite|Database|\.prepare\()/, `${file} 直接 SQL`);
    assert.doesNotMatch(source, /(?:^|[^\w.])fetch\(/m, `${file} 直接 fetch`);
    assert.doesNotMatch(source, /\bconsole\./, `${file} 直接 console`);
  }
  // Sub-Store adapter 属于共享基础设施，不得迁入订阅模块或在此重写。
  assert.ok(fs.existsSync(path.join(root, 'src/substore.js')));
  assert.equal(
    listJsFiles(path.join(root, 'src/modules/subscriptions')).filter((file) =>
      /adapter|substore/i.test(path.basename(file)),
    ).length,
    0,
  );
});

const NODE_ENGINE = '>=26.13.0';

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

function changedDocsFiles() {
  const tracked = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, '--', 'docs'], {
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

const R1_SCRIPTS = new Set([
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

function assertFrontendRemoved() {
  const changed = execFileSync(
    'git',
    [
      'status',
      '--porcelain',
      '--',
      'data',
      '.testdata',
      '.quality',
      'docker',
      'nginx',
      `:(exclude)${SIZE_EXEMPT_PATH}`,
      ':(exclude).quality/layer-allowlist.json',
    ],
    { cwd: root, encoding: 'utf8' },
  ).trim();
  assert.equal(changed, '');
  assertSizeExemptPolicy(root);
  const trackedPublic = execFileSync('git', ['ls-files', 'public'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  assert.equal(trackedPublic, '', 'public/ 下不得再跟踪旧前端文件');
}

function baseJson(file) {
  return JSON.parse(
    execFileSync('git', ['show', `${BASE_COMMIT}:${file}`], { cwd: root, encoding: 'utf8' }),
  );
}

function assertPackageBaseline() {
  const basePackage = baseJson('package.json');
  const currentPackage = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const [name, value] of Object.entries(basePackage.scripts)) {
    if (R1_SCRIPTS.has(name)) continue;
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
  assert.equal(currentPackage.engines.node, NODE_ENGINE);
  assertDocsWhitelist();
}

function assertLockBaseline() {
  const baseLock = baseJson('package-lock.json');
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
  assert.equal(currentLock.packages[''].engines.node, NODE_ENGINE);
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

test('R1：旧前端已从 public/ 移除，数据/质量/部署基线冻结；后端依赖与脚本不漂移', () => {
  assertFrontendRemoved();
  assertPackageBaseline();
  assertLockBaseline();
  assertDockerfileBaseline();
});

test('S2a：scripts.test 与 gate:dev / gate:test 实际执行步骤完整', async () => {
  await assertGateScriptsContract(root);
});
