import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findImportCycles } from '../scripts/lib/import-cycles.js';
import {
  assertLockfileDependencies,
  assertRuntimeDependencyWhitelist,
} from './helpers/runtime-deps.js';

/*
 * P5 模块结构契约：旧单体文件已删除、外部只经 service.js 进入各模块、
 * shared 保持纯函数、全仓 import 图无新增环、无兼容转发层、新 AI 文件规模达标、
 * 工具注册表与 P5 之前同名同序。只做静态检查与两次隔离导入，不访问网络。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p5-structure-'));
process.env.DATA_DIR = dataDir;

const OLD_FILES = [
  'src/ai-gateway.js',
  'src/ai-tools.js',
  'src/ai-protocol.js',
  'src/ai-pricing.js',
  'src/ai-budget.js',
  'src/ai-budget-config.js',
  'src/ai-holidays.js',
  'src/ai-upstream-keys.js',
  'src/ai-gateway-alerts.js',
  'src/ai.js',
  'src/tool-registry.js',
];

// 基线 39f523c 已存在、P5 未触碰的循环；除此之外全仓必须为 0 环。
const BASELINE_CYCLES = [['src/tvbox-templates.js', 'src/tvbox.js']];

// P5 新 AI 文件的规模上限（AC-P5-12：新 AI 文件 ≤600 行）。
const AI_DIRS = [
  'src/modules/ai-gateway',
  'src/modules/ai-tools',
  'src/modules/ai-assistant',
  'src/modules/ai-admin',
  'src/shared/ai',
];
const AI_EXTRA_FILES = [
  'src/modules/holidays/calendar.js',
  'src/modules/holidays/describe.js',
  'src/modules/holidays/service.js',
  'src/shared/tool-registry.js',
];
const AI_FILE_LINE_LIMIT = 600;

function listSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function relative(file) {
  return path.relative(root, file).split(path.sep).join('/');
}

/** 去掉注释但保留字符串内容，避免把注释或字符串里的片段误判成 import。 */
function stripComments(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i + 2);
      i = end < 0 ? source.length : end;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < source.length) {
        if (source[j] === '\\') {
          j += 2;
          continue;
        }
        if (source[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      out += source.slice(i, j);
      i = j;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 静态 import / export-from / 副作用 import / 动态 import；不做跨行拼接。 */
const IMPORT_PATTERN = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;

function importSpecifiers(source) {
  const found = [];
  for (const match of stripComments(source).matchAll(IMPORT_PATTERN)) found.push(match[1]);
  return found;
}

function resolveImport(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function buildImportGraph() {
  const files = [path.join(root, 'server.js'), ...listSourceFiles(srcDir)];
  const byPath = new Map();
  for (const file of files) {
    const targets = [];
    for (const specifier of importSpecifiers(fs.readFileSync(file, 'utf8'))) {
      const target = resolveImport(file, specifier);
      if (target) targets.push(target);
    }
    byPath.set(file, targets);
  }
  return { files, byPath };
}

function isPureForwarder(source) {
  const body = stripComments(source).replace(/\s+/g, ' ').trim();
  if (!body) return false;
  const statement = /^export\s+(?:\*|\{[^}]*\})\s+from\s+['"][^'"]+['"];?$/;
  return body
    .split(/;\s*/)
    .filter(Boolean)
    .every((item) => statement.test(`${item.trim()};`));
}

function forwardTargets(source) {
  return importSpecifiers(source);
}

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('P5 结构：旧单体文件已删除，源码与入口不再引用旧路径', () => {
  for (const rel of OLD_FILES) {
    assert.equal(fs.existsSync(path.join(root, rel)), false, `${rel} 应已删除`);
  }
  const { files } = buildImportGraph();
  const oldSet = new Set(OLD_FILES);
  const violations = [];
  for (const file of files) {
    for (const specifier of importSpecifiers(fs.readFileSync(file, 'utf8'))) {
      const target = resolveImport(file, specifier);
      if (target && oldSet.has(relative(target)))
        violations.push(`${relative(file)} -> ${specifier}`);
    }
  }
  assert.deepEqual(violations, [], '仍存在旧模块引用');
});

// 3.0-B4 监控域按 01 §4.3/prep 白名单显式复用旧监控模块中的纯规则
// （validation/install-command/install-script/offline-package/query-range/cache/queries）；
// 只登记精确的 from -> to，不改变跨模块默认规则，新增未登记依赖仍失败。
// 3.0-B5a：网关/助手/工具迁移显式复用的纯叶子与 core 入口（逐条精确登记）。
const B5A_PURE_RULE_IMPORTS = new Set([
  'src/modules/b5a/ai-chat/service.js -> src/modules/ai-assistant/core.js',
  'src/modules/b5a/ai-chat/tool-data.js -> src/modules/ai-gateway/core.js',
  'src/modules/b5a/gateway/dispatch-routes.js -> src/modules/ai-gateway/core.js',
  'src/modules/b5a/gateway/dispatch-errors.js -> src/modules/ai-gateway/core.js',
  'src/modules/b5a/gateway/dispatch.js -> src/modules/ai-gateway/core.js',
  'src/modules/b5a/gateway/runtime.js -> src/modules/ai-gateway/core.js',
  'src/modules/ai-assistant/chat.js -> src/modules/ai-tools/core.js',
  'src/modules/ai-assistant/prompt.js -> src/modules/b3b/resources/constants.js',
  'src/modules/ai-assistant/prompt.js -> src/modules/b3b/resources/context.js',
  'src/modules/ai-assistant/prompt.js -> src/modules/b3b/resources/kind-info.js',
  'src/modules/ai-tools/legacy-data.js -> src/modules/ai-gateway/test-upstream.js',
  'src/modules/ai-tools/legacy-data.js -> src/modules/ai-gateway/upstream-keys.js',
  'src/modules/ai-assistant/service.js -> src/modules/ai-tools/legacy-data.js',
  'src/modules/ai-assistant/result.js -> src/modules/b3b/resources/constants.js',
  'src/modules/ai-tools/definitions/admin.js -> src/modules/b3b/resources/constants.js',
  'src/modules/ai-tools/definitions/resource.js -> src/modules/b3b/resources/constants.js',
  'src/modules/ai-tools/resource-normalize.js -> src/modules/b3b/resources/ai-config/model-config.js',
  'src/modules/ai-tools/resource-normalize.js -> src/modules/b3b/resources/constants.js',
  'src/modules/ai-tools/resource-normalize.js -> src/modules/b3b/resources/intervals.js',
  'src/modules/ai-tools/resource-normalize.js -> src/modules/b3b/resources/normalize/index.js',
  'src/modules/ai-tools/tools/admin.js -> src/modules/b3b/resources/constants.js',
  'src/modules/ai-tools/tools/admin.js -> src/modules/b3b/resources/content.js',
  'src/modules/ai-tools/tools/resource.js -> src/modules/b3b/resources/constants.js',
  'src/modules/ai-tools/tools/resource.js -> src/modules/b3b/resources/content.js',
]);

// 3.0-B6a：Fastify 公开订阅插件显式复用 B3b 纯渲染/构造叶子（逐条精确登记）。
const B6A_PURE_RULE_IMPORTS = new Set([
  'src/modules/b6a/public/content.js -> src/modules/b3b/aggregates/config-build/rules-content-core.js',
  'src/modules/b6a/public/content.js -> src/modules/b3b/aggregates/config-build/file-content-core.js',
  'src/modules/b6a/public/content.js -> src/modules/b3b/aggregates/config-build/collection-core.js',
  'src/modules/b6a/public/content.js -> src/modules/b3b/aggregates/config-build/yaml.js',
  'src/modules/b6a/public/plugin.js -> src/modules/b3b/aggregates/links.js',
  'src/modules/b6a/public/plugin.js -> src/modules/b3b/resources/content.js',
  'src/modules/b6a/public/tvbox-builder.js -> src/modules/b3b/aggregates/tvbox-index/build.js',
  'src/modules/b6a/public/source.js -> src/modules/b3b/resources/content.js',
  // B6a 通知派发：只复用 3.0 纯投递/渠道常量，不 import 旧 db/通知门面。
  'src/modules/b6a/notifications.js -> src/modules/b3b/text.js',
  'src/modules/b6a/notifications.js -> src/modules/b3b/notifications/normalize/index.js',
  'src/modules/b6a/notifications.js -> src/modules/b3b/notifications/normalize/readers.js',
  'src/modules/b6a/notifications.js -> src/modules/notifications/delivery/request.js',
  'src/modules/b6a/notifications.js -> src/modules/notifications/delivery/deliver.js',
  // B6a 服务监控：只复用 monitor-services 的纯探测链（不 import 旧 store/notify/scheduler/旧 db）。
  'src/modules/b6a/tasks-monitor.js -> src/modules/monitor-services/probe-http.js',
  'src/modules/b6a/tasks-monitor.js -> src/modules/monitor-services/probe-tcp.js',
  'src/modules/b6a/tasks-monitor.js -> src/modules/monitor-services/probe-ping.js',
]);

const B4_PURE_RULE_IMPORTS = new Set([
  'src/modules/b4/hosts/series.js -> src/modules/monitor-hosts/validation.js',
  'src/modules/b4/hosts/service.js -> src/modules/monitor-hosts/install-command.js',
  'src/modules/b4/hosts/service.js -> src/modules/monitor-hosts/install-script.js',
  'src/modules/b4/hosts/service.js -> src/modules/monitor-hosts/offline-package.js',
  'src/modules/b4/hosts/service.js -> src/modules/monitor-hosts/validation.js',
  'src/modules/b4/hosts/store.js -> src/modules/monitor-hosts/validation.js',
  'src/modules/b4/metrics/service.js -> src/modules/vm-metrics/cache.js',
  'src/modules/b4/metrics/service.js -> src/modules/vm-metrics/query-range.js',
  'src/modules/b4/metrics/service.js -> src/modules/vm-metrics/queries.js',
  'src/modules/b4/monitors/service.js -> src/modules/monitor-services/validation.js',
  'src/modules/b4/monitors/store.js -> src/modules/monitor-services/validation.js',
  'src/modules/b4/report/service.js -> src/modules/monitor-hosts/validation.js',
  'src/modules/b4/status-page/store.js -> src/modules/monitor-services/validation.js',
]);

test('P5 结构：模块边界与依赖方向正确（跨模块只走 service.js）', () => {
  const { files, byPath } = buildImportGraph();
  const violations = [];
  for (const file of files) {
    const from = relative(file);
    const sourceModule = from.match(/^src\/modules\/([^/]+)\//)?.[1] || '';
    for (const target of byPath.get(file) || []) {
      const to = relative(target);
      const targetModule = to.match(/^src\/modules\/([^/]+)\//)?.[1] || '';
      if (sourceModule && targetModule && targetModule !== sourceModule) {
        const edge = `${from} -> ${to}`;
        const allowedPureRule =
          B4_PURE_RULE_IMPORTS.has(edge) ||
          B5A_PURE_RULE_IMPORTS.has(edge) ||
          B6A_PURE_RULE_IMPORTS.has(edge);
        if (!allowedPureRule && !to.endsWith('/service.js')) {
          violations.push(`${from} -> ${to}（跨模块只允许对方 service.js）`);
        }
      }
      if (!from.startsWith('src/modules/ai-gateway/') && to.startsWith('src/modules/ai-gateway/')) {
        const AI_ENTRY_SERVICES = new Set([
          'src/modules/ai-gateway/service.js',
          // B5a：3.0 网关纯 core 入口（不绑定旧 db/crypto/settings/通知）。
          'src/modules/ai-gateway/core.js',
          // B3b：资源域只做单密钥测试，使用不含预算/通知依赖的纯入口。
          'src/modules/ai-gateway/test/service.js',
          // B3c：AI 管理 test/fetch 的纯入口（不携带网关/预算/通知依赖）。
          'src/modules/ai-gateway/b3c-admin/service.js',
        ]);
        if (!AI_ENTRY_SERVICES.has(to)) {
          violations.push(`${from} -> ${to}（AI 网关外部只允许 service.js）`);
        }
      }
      if (from.startsWith('src/shared/') && toStartsOutsideShared(to)) {
        violations.push(`${from} -> ${to}（shared 反向依赖）`);
      }
      if (from.startsWith('src/infra/') && (/^src\/modules\//.test(to) || to === 'server.js')) {
        violations.push(`${from} -> ${to}（infra 反向依赖）`);
      }
    }
  }
  assert.deepEqual(violations, [], '模块边界被打破');
});

function toStartsOutsideShared(target) {
  const to = relative(target);
  return (
    to.startsWith('src/modules/') ||
    to.startsWith('src/infra/') ||
    (to.startsWith('src/') && !to.startsWith('src/shared/'))
  );
}

test('P5 结构：全仓 import 图无新增环（仅允许基线既有 tvbox 环）', () => {
  const { fileCount, cycles } = findImportCycles(root, ['server.js', 'src']);
  const { files } = buildImportGraph();
  assert.equal(fileCount, files.length, '环检测必须覆盖 server.js 与 src/** 的全部 JS 文件');
  const unexpected = cycles.filter(
    (cycle) =>
      !BASELINE_CYCLES.some(
        (baseline) =>
          cycle.files.length === baseline.length &&
          baseline.every((file) => cycle.files.includes(file)),
      ),
  );
  assert.deepEqual(
    unexpected.map((cycle) => cycle.files.join(' -> ')),
    [],
    'P5 新增循环依赖，必须消除（modules → infra → shared 不得反向）',
  );
});

// S6-6b-1（06-decision-02 D2-1）域内入口/依赖桥：按设计只做 re-export，目标是同域既有
// 私有目录（PRIVATE_DIRS owner 模型）或共享底层，不是为已删除实现保留的兼容转发层。
// 只放行下列精确文件，其余纯转发文件仍全量拦截。
// S6-6b-2 追加：8 个根门面化的域入口/依赖桥（core/index.js 与 core/shared-deps.js）
// 及 versions 域入口，按设计只做 re-export，目标为同域既有私有目录、父目录私有域
// 或共享底层（tvbox core/index.js 的 net-guard），不是兼容转发层；逐条精确放行。
const MODULE_ENTRY_FORWARDERS = new Set([
  'src/modules/aggregates/core/shared-deps.js',
  'src/modules/audit-detail/core/shared-deps.js',
  'src/modules/book-source-checks/core/shared-deps.js',
  'src/modules/family/core/shared-deps.js',
  'src/modules/holidays/core/shared-deps.js',
  'src/modules/legado/core/shared-deps.js',
  'src/modules/logs/core/index.js',
  'src/modules/logs/core/shared-deps.js',
  'src/modules/mcp-server/core/shared-deps.js',
  'src/modules/mcp/core/index.js',
  'src/modules/mcp/core/shared-deps.js',
  'src/modules/notifications/core/index.js',
  'src/modules/notifications/core/shared-deps.js',
  'src/modules/resources/core/index.js',
  'src/modules/resources/core/shared-deps.js',
  'src/modules/settings/core/shared-deps.js',
  'src/modules/substore/core/shared-deps.js',
  'src/modules/subscription-checks/core/shared-deps.js',
  'src/modules/tvbox-aggregates/core/shared-deps.js',
  'src/modules/tvbox-checks/core/shared-deps.js',
  'src/modules/tvbox/core/index.js',
  'src/modules/tvbox/core/shared-deps.js',
  'src/modules/versions/core/index.js',
  // B3b：跨模块只经 service.js 的专用纯入口（目标为本模块核心实现，无兼容语义）。
  'src/modules/ai-gateway/test/service.js',
  // B3c：AI 管理 test/fetch 的纯入口（不携带网关/预算/通知依赖）。
  'src/modules/ai-gateway/b3c-admin/service.js',
]);

test('P5 结构：不存在兼容转发层（纯 re-export 指向自身目录之外）', () => {
  const { files } = buildImportGraph();
  const violations = [];
  for (const file of files) {
    if (MODULE_ENTRY_FORWARDERS.has(relative(file))) continue;
    const source = fs.readFileSync(file, 'utf8');
    if (!isPureForwarder(source)) continue;
    const ownDir = path.dirname(file);
    const external = forwardTargets(source)
      .map((specifier) => resolveImport(file, specifier))
      .filter((target) => target && !target.startsWith(`${ownDir}${path.sep}`));
    if (external.length > 0) {
      violations.push(`${relative(file)} -> ${external.map(relative).join(', ')}`);
    }
  }
  assert.deepEqual(violations, [], '存在只做转发的兼容层，应删除并把实现收敛到唯一路径');
});

test('P5 结构：新 AI 文件均不超过 600 行', () => {
  const files = [
    ...AI_DIRS.flatMap((dir) => listSourceFiles(path.join(root, dir))),
    ...AI_EXTRA_FILES.map((rel) => path.join(root, rel)),
  ];
  assert.ok(files.length > 100, '新 AI 文件清单不完整');
  const tooLarge = [];
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split('\n').length;
    if (lines > AI_FILE_LINE_LIMIT) tooLarge.push(`${relative(file)}: ${lines} 行`);
  }
  assert.deepEqual(tooLarge, [], `新 AI 文件不得超过 ${AI_FILE_LINE_LIMIT} 行`);
});

test('P5 结构：service.js 导出既有契约符号且无运行时依赖', async () => {
  const service = await import('../src/modules/ai-gateway/service.js');
  const required = [
    'AI_CORS_HEADERS',
    'AiUpstreamError',
    'handleMessagesRequest',
    'handleChatCompletionsRequest',
    'handleEmbeddingsRequest',
    'handleAudioSpeechRequest',
    'handleAudioTranscriptionRequest',
    'handleImageGenerationRequest',
    'handleVideoCreateRequest',
    'createAiGatewayHandler',
    'testAiUpstream',
    'estimateRequestCost',
    'recordAiUsage',
    'checkBudgetScope',
    'createUpstreamKey',
    'recordAiGatewayFailure',
    'sanitizeOpenAiErrorChunk',
    'requestWithFailover',
    'requestNonChatWithFailover',
    'listAiAggregateModels',
  ];
  for (const name of required) assert.notEqual(service[name], undefined, name);
  assert.ok(Object.keys(service).length >= 150, 'service 导出数量应覆盖旧模块');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assertRuntimeDependencyWhitelist(pkg);
  assertLockfileDependencies(lock);
});

test('P5 结构：AI 工具注册表 26 项、顺序与提案工具暴露属性保持', async () => {
  const tools = await import('../src/modules/ai-tools/service.js');
  const names = tools.AI_TOOL_SPECS.map((item) => item.function.name);
  assert.equal(names.length, 26);
  assert.equal(new Set(names).size, 26);
  assert.deepEqual(names.slice(0, 8), [
    'fetch_url',
    'inspect_site',
    'probe_tvbox_api',
    'list_tvbox_resources',
    'get_tvbox_resource',
    'validate_tvbox_config',
    'propose_create_resource',
    'propose_update_resource',
  ]);
  const proposal = tools.AI_TOOL_REGISTRY.filter((tool) => tool.name.startsWith('propose_'));
  assert.equal(proposal.length, 4);
  for (const tool of proposal) {
    assert.equal(tool.mcpExposed, false, '提案工具不得暴露给 MCP');
    assert.equal(tool.defaultEnabled, false, '提案工具默认不得启用');
  }
  for (const spec of tools.AI_TOOL_SPECS) {
    assert.equal(spec.type, 'function');
    assert.equal(typeof spec.function.name, 'string');
    assert.equal(spec.function.parameters.type, 'object');
  }
});

test('P5 结构：AI 助手保留 legacy 回退入口', async () => {
  const assistant = await import('../src/modules/ai-assistant/service.js');
  const legacy = await import('../src/modules/ai-assistant/legacy.js');
  assert.equal(typeof assistant.runAiChat, 'function');
  assert.equal(typeof assistant.testAiConnection, 'function');
  assert.equal(typeof assistant.callChatCompletions, 'function');
  assert.equal(typeof legacy.runLegacyAiChat, 'function');
});
