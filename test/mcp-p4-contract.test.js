import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertGateScriptsContract } from './helpers/gate-scripts-contract.js';
import { assertSizeExemptPolicy, SIZE_EXEMPT_PATH } from './helpers/size-exempt-policy.js';
import { checkLayers, formatLayerReport, LAYER_ALLOWLIST } from '../scripts/lib/layer-check.js';
import { parseApiRoutes as parseRegisteredRoutes } from './helpers/route-registry.js';

/*
 * P4 静态契约冻结：路由表、模块边界、删除项、工具/Token 口径。
 * 基线 e923e6a 是唯一对照；本测试不启服务、不触网。
 *
 * 隔离：应用模块（mcp-server/mcp-tokens/mcp-gateway/handlers/ai-tools/...）
 * 会经 src/db.js 打开 DATA_DIR 下的 SQLite。必须先设置临时 DATA_DIR，
 * 再用动态 import 加载，禁止静态 import 应用模块，避免打开仓库 data/。
 * test/helpers/route-registry.js 只做源码静态解析，可保持静态。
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
// S6-Opt-1 显式授权升级表（任务 20261124214821-s6-opt-1-依赖健康与性能基线-含-opt，00/01 §4）：
// 只列 BASE 冻结集内本批升级的 2 项；from 必须等于 BASE 版本，to 必须等于 package.json 当前版本。
// 未列出的 devDependency 仍严格等于 BASE，不得降级、不得漂移。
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

function gitShow(file) {
  return execFileSync('git', ['show', `${BASE}:${file}`], { cwd: root, encoding: 'utf8' });
}

function parseRoutes(source) {
  const block = source.match(/const apiRoutes = \[([\s\S]*?)\n\];/);
  assert.ok(block, '找不到 apiRoutes 区块');
  const re =
    /\{\s*method:\s*'([A-Z]+)',\s*path:\s*([\s\S]*?),\s*auth:\s*(true|false),\s*handler:\s*([A-Za-z0-9_.]+)\s*,?\s*\}/g;
  const routes = [];
  let match;
  while ((match = re.exec(block[1]))) {
    routes.push([match[1], match[2].replace(/\s+/g, ' ').trim(), match[3], match[4]]);
  }
  return routes;
}

function registeredRouteTuples() {
  return parseRegisteredRoutes(root).map((route) => [
    route.method,
    route.path.startsWith('re:') ? `/${route.path.slice(3)}/` : `'${route.path}'`,
    String(route.auth),
    route.handler,
  ]);
}

function isMcpRoute(route) {
  return /(?:Mcp|Aggregation)/.test(route[3]);
}

function moduleSource(file) {
  return fs.readFileSync(path.join(root, 'src', 'modules', 'mcp', file), 'utf8');
}

const INSERTED_ROUTE_INDEX = 21;
const INSERTED_ROUTE = [
  'POST',
  '/^\\/api\\/mcp\\/servers\\/(\\d+)\\/test-call$/',
  'true',
  'handleTestCallMcpServer',
];
// P1a 第二轮在资源版本域末尾追加额外密钥排序路由，位于当前 #76。
const APPENDED_ROUTE_INDEX = 88;
const APPENDED_ROUTE = [
  'PUT',
  '/^\\/api\\/resources\\/(\\d+)\\/ai-upstream-keys\\/order$/',
  'true',
  'resourcesHandlers.handleReorderResourceUpstreamKeys',
];
// 2.6.6 功能批：单密钥测试路由，位于当前 #77。
const KEY_TEST_ROUTE_INDEX = 89;
const KEY_TEST_ROUTE = [
  'POST',
  '/^\\/api\\/resources\\/(\\d+)\\/ai-upstream-keys\\/(\\d+)\\/test$/',
  'true',
  'resourcesHandlers.handleTestResourceUpstreamKey',
];
// P1a 1a 新增 FetchModels 路由，位于当前 #85。
const FETCH_ROUTE_INDEX = 97;
const FETCH_ROUTE = ['POST', "'/api/ai/models/fetch'", 'true', 'handleFetchAiModels'];
// 2.7.0 内容快照清除路由追加在表尾（当前 #168），不改变既有绝对索引。
const CONTENT_CACHE_ROUTE_INDEX = 168;
const CONTENT_CACHE_ROUTE = [
  'DELETE',
  '/^\\/api\\/aggregates\\/(\\d+)\\/content-cache$/',
  'true',
  'aggregatesHandlers.handleClearAggregateContentCache',
];
// 2.8.1 主机接入新方式三条管理端路由继续追加在表尾（#169–#171）。
const HOST_ACCESS_ROUTE_INDEXES = [169, 170, 171];
// 2.10.0 长期指标查询两条 GET 继续追加在表尾（#172–#173）。
const METRICS_ROUTE_INDEXES = [172, 173];

test('注册表 174 条、MCP 39 条连续位于第 10–48 位且与基线逐条一致', () => {
  const base = parseRoutes(gitShow('server.js'));
  const current = registeredRouteTuples();
  assert.equal(base.length, 152);
  assert.equal(current.length, 174);
  // 历史版本 2.5.0 在 MCP server 块 #21 插入试调用路由；移除后应与基线逐条一致。
  assert.deepEqual(current[INSERTED_ROUTE_INDEX], INSERTED_ROUTE);
  assert.deepEqual(current[APPENDED_ROUTE_INDEX], APPENDED_ROUTE);
  assert.deepEqual(current[KEY_TEST_ROUTE_INDEX], KEY_TEST_ROUTE);
  assert.deepEqual(current[FETCH_ROUTE_INDEX], FETCH_ROUTE);
  assert.deepEqual(current[CONTENT_CACHE_ROUTE_INDEX], CONTENT_CACHE_ROUTE);
  assert.deepEqual(
    current.filter(
      (_, index) =>
        index !== INSERTED_ROUTE_INDEX &&
        index !== APPENDED_ROUTE_INDEX &&
        index !== KEY_TEST_ROUTE_INDEX &&
        index !== FETCH_ROUTE_INDEX &&
        index !== CONTENT_CACHE_ROUTE_INDEX &&
        !HOST_ACCESS_ROUTE_INDEXES.includes(index) &&
        !METRICS_ROUTE_INDEXES.includes(index) &&
        !(index >= 48 && index <= 76),
    ),
    base.filter(
      (route) => !String(route[1]).includes('family') && !String(route[1]).includes('client'),
    ),
  );
  const positions = current
    .map((route, index) => (isMcpRoute(route) ? index : -1))
    .filter((i) => i >= 0);
  assert.equal(positions.length, 39);
  assert.deepEqual(
    positions,
    Array.from({ length: 39 }, (_, i) => i + 9),
  );
  const handlers = new Set(positions.map((index) => current[index][3]));
  assert.equal(handlers.size, 37);
  assert.deepEqual([...handlers].sort(), [...FROZEN_HANDLERS].sort());
  for (const index of positions) {
    assert.equal(current[index][2], 'true', `MCP 路由 ${index} 必须 auth:true`);
    assert.match(current[index][1], /api\\?\/mcp/, `MCP 路由 ${index} 前缀`);
  }
});

test('35 个删除项从 server.js 清零、工厂 37 个导出且只绑定一次', () => {
  const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const appSource = fs.readFileSync(path.join(root, 'src/composition/app.js'), 'utf8');
  for (const name of [...FROZEN_HANDLERS, ...REMOVED_HELPERS]) {
    const definition = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`);
    assert.doesNotMatch(source, definition, `server.js 仍定义 ${name}`);
  }
  assert.equal(appSource.match(/createMcpHandlers\s*\(\s*handlerDeps\s*\)/g)?.length, 1);
  const handlers = createMcpHandlers({});
  assert.deepEqual(Object.keys(handlers).sort(), [...FROZEN_HANDLERS].sort());
  assert.equal(Object.keys(handlers).length, 37);
});

test('server.js 仅保留公开网关/后台刷新接线，模块不反向依赖入口', () => {
  const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const httpSource = fs.readFileSync(path.join(root, 'src/http/server.js'), 'utf8');
  const lifecycleSource = fs.readFileSync(path.join(root, 'src/infra/lifecycle.js'), 'utf8');
  const tasksSource = fs.readFileSync(path.join(root, 'src/infra/background-tasks.js'), 'utf8');
  assert.equal(source.match(/handleMcpEndpoint\(req, res, pathname\)/g)?.length || 0, 0);
  assert.equal(source.match(/ensureMcpProfiles\(\)/g)?.length || 0, 0);
  assert.equal(source.match(/startMcpBackgroundRefresh\(\)/g)?.length || 0, 0);
  assert.equal(httpSource.match(/handleMcpEndpoint\(req, res, pathname\)/g)?.length, 1);
  assert.equal(lifecycleSource.match(/ensureMcpProfiles\(\)/g)?.length, 1);
  assert.equal(tasksSource.match(/startMcpBackgroundRefresh\(\)/g)?.length, 1);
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

// R0 授权改动白名单：docs/** 其余文件（已提交 diff 或未提交/未跟踪改动）一律失败。
const DOCS_ALLOWED_CHANGES = new Set([
  // P9 2.0.0 发布明确授权：文档标题版本对齐 2.0.0（01-requirements.md §2）。
  'docs/ai-model-types.md',
  'docs/ai-assistant-mcp.md',
  'docs/coding-standards.md',
  'docs/test-data-fixture.md',
  // 2026-11-13 文档规范化（01-requirements.md AC-22 修正）：历史文档归档与索引/架构/用法新增。
  'docs/README.md',
  'docs/architecture.md',
  'docs/pipeline-artifacts.md',
  // S1 门禁整顿：新增技术债清单。
  'docs/tech-debt.md',
  'docs/reports/ui-audit-2026-11-13.md',
  // S6-8 收官核验：新增时点收官报告（任务 20261124210201-s6-8-收官核验与报告 授权）。
  'docs/reports/s6-closing-2026-11-25.md',
  // S6-Opt-1 依赖健康与性能基线：新增时点基线报告（任务 20261124214821-s6-opt-1-依赖健康与性能基线-含-opt 授权）。
  'docs/reports/s6-opt-1-baseline-2026-11-25.md',
  // S6-Opt-3 慢接口与启动优化：新增时点优化报告（任务 20261124235149-s6-opt-3-慢接口与启动优化-含-opt 授权）。
  'docs/reports/s6-opt-3-report-2026-11-25.md',
  'docs/usage.md',
  // 2026-12-01 用户要求新增代理订阅快照兜底方案草稿（draft，待研发任务）。
  'docs/subscription-content-fallback.md',
  'docs/archive/product-mcp-and-ai-tools-1.31.md',
  'docs/archive/product-mcp-gateway-next.md',
  'docs/archive/refactor-baseline.md',
  'docs/archive/refactor-plan.md',
  'docs/archive/relay-qa-review-2026-11-04.html',
  // 旧路径（更早的 BASE 上真实存在，归档 rename 后 diff 仍会列出删除）。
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
  // `git diff BASE` 覆盖 BASE..HEAD 的已提交变化与工作区已跟踪文件的未提交改动。
  const tracked = execFileSync('git', ['diff', '--name-only', BASE, '--', 'docs'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  // 未跟踪的新文件不会被 `git diff` 捕获，单独用 ls-files 覆盖。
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
  const unexpected = changedDocsFiles().filter((file) => !DOCS_ALLOWED_CHANGES.has(file));
  assert.deepEqual(
    unexpected,
    [],
    `docs/** 仅允许 R0 授权文件变化：${[...DOCS_ALLOWED_CHANGES].join(', ')}`,
  );
}

function dockerfileFromLines(text) {
  return text.split('\n').filter((line) => line.startsWith('FROM '));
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
  // S1 门禁整顿：test 脚本默认使用临时 DATA_DIR（纵深防御），允许变化。
  'test',
  // S3-5b：lint 基线机制移除，lint:baseline 必须删除（下方单独断言）。
  'lint:baseline',
]);
// 上面放行的是字符串写法；test / gate:dev / gate:test 的实际步骤由
// assertGateScriptsContract 结构断言（S2a），不得因放行而漏掉 lint、e2e 等步骤。

function assertFrozenPaths() {
  const frozenPaths = ['data', '.testdata', '.quality', 'docker', 'nginx'];
  // format 基线只能由 format:baseline 显式重建（S1）；lint 基线已在 S3-5b 删除，删除本身不算冻结违规。
  const rebuildable = [
    ':(exclude).quality/lint-baseline.json',
    ':(exclude).quality/format-exempt.json',
    // size 豁免允许按规范登记（S3-6b2），改为口径校验，见 assertSizeExemptPolicy。
    `:(exclude)${SIZE_EXEMPT_PATH}`,
    // S3-6c 分层检查白名单：只减不增、过期即失败，口径由 checkLayers 约束（下方调用）。
    `:(exclude)${LAYER_ALLOWLIST}`,
  ];
  const changed = execFileSync(
    'git',
    ['diff', '--name-only', BASE, '--', ...frozenPaths, ...rebuildable],
    {
      cwd: root,
      encoding: 'utf8',
    },
  )
    .split('\n')
    .filter(Boolean);
  assert.deepEqual(changed, []);
  assertSizeExemptPolicy(root);
  // BASE 早于 S3-6c 的目录迁移，不能作白名单增长基线；这里对 HEAD 校验口径（无未登记违规、
  // 无过期条目、工作区不得扩大白名单），相对任务 base 的增长由 gate:dev 的分层检查约束。
  const layers = checkLayers(root, 'HEAD');
  assert.ok(layers.ok, formatLayerReport(layers));
  const trackedPublic = execFileSync('git', ['ls-files', 'public'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  assert.equal(trackedPublic, '', 'public/ 下不得再跟踪旧前端文件');
}

function assertPackageBaseline() {
  const basePackage = JSON.parse(gitShow('package.json'));
  const currentPackage = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  // R0/R1 只允许新增前端与门禁脚本、移除旧 test:ui；既有后端脚本不得变化。
  for (const [name, value] of Object.entries(basePackage.scripts)) {
    if (ALLOWED_SCRIPTS.has(name)) continue;
    assert.equal(currentPackage.scripts[name], value, `package.json scripts.${name} 不得修改`);
  }
  for (const name of ['dev:web', 'typecheck', 'build:web', 'test:web', 'e2e']) {
    assert.equal(typeof currentPackage.scripts[name], 'string', `缺少 scripts.${name}`);
  }
  assert.equal(currentPackage.scripts['test:ui'], undefined, '旧 test:ui 脚本应移除');
  assert.equal(currentPackage.scripts['lint:baseline'], undefined, 'lint:baseline 脚本应移除');
  assert.deepEqual(currentPackage.dependencies ?? {}, basePackage.dependencies ?? {});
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
  assert.deepEqual(
    currentLock.packages[''].dependencies ?? {},
    baseLock.packages[''].dependencies ?? {},
  );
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
  assert.deepEqual(dockerfileFromLines(currentDockerfile), [
    'FROM node:26.13.0-alpine AS substore',
    'FROM node:26.13.0-alpine AS web',
    'FROM node:26.13.0-alpine AS agent',
    'FROM victoriametrics/victoria-metrics:v1.157.0 AS vm',
    'FROM node:26.13.0-alpine',
  ]);
  assert.match(currentDockerfile, /^RUN npm ci$/m, '前端构建阶段必须 npm ci');
  assert.match(currentDockerfile, /^RUN npm run build:web$/m, '前端构建阶段必须产出 public/');
  assert.match(
    currentDockerfile,
    /^COPY --from=web \/app\/public \.\/public$/m,
    '运行阶段必须从构建阶段复制 public/',
  );
  assert.match(
    currentDockerfile,
    /^RUN --mount=type=secret,id=agent_signing_key,required=true \\\n[\s\S]*?node scripts\/build-agent\.mjs$/m,
    '采集器构建阶段必须产出 public/agent/<version>/',
  );
  assert.match(
    currentDockerfile,
    /^COPY --from=agent \/app\/public\/agent \.\/public\/agent$/m,
    '运行阶段必须从采集器构建阶段复制产物',
  );
  const runtime = currentDockerfile.slice(
    currentDockerfile.lastIndexOf('FROM node:26.13.0-alpine'),
  );
  assert.doesNotMatch(runtime, /^COPY web /m, '运行阶段不得复制前端源码');
  assert.doesNotMatch(runtime, /node_modules/, '运行阶段不得携带前端 node_modules');
  assert.doesNotMatch(runtime, /^COPY agent /m, '运行阶段不得复制采集器源码');
  assert.doesNotMatch(runtime, /\/usr\/local\/go|golang:/, '运行阶段不得含 Go 工具链');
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
