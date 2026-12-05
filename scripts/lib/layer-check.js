// 分层依赖检查（coding-standards 2.2）：全图生效，不受变更集限制，不提供行内忽略注释。
// 分层：src/shared=shared、src/infra=infra、src/http=http、src/modules 与 legacy 根模块 src/*.js=modules；
// 组装根 server.js（进程入口）与 src/app.js（路由/handler 装配）不受分层限制（目录私有规则除外）。
// 规则：shared 不得依赖 infra/modules/http；modules 不得依赖 http（响应 helper 例外）；
// infra 不得依赖 modules。存量违规登记在 .quality/layer-allowlist.json：只减不增、过期即失败。
// 目录私有（S4-4/S4-5）：拆分出的实现目录只能被各自入口文件与目录内部引用；组装根同样受限，
// 且该类违规不可登记白名单（evaluateLayers 对 private 违规始终报错）。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { readBaseFile, readFileSafe, runGit, toPosix } from './gate-common.js';
import { buildGraphFromSources, buildImportGraph } from './import-cycles.js';

export const LAYER_ROOTS = ['server.js', 'src'];
export const LAYER_ALLOWLIST = '.quality/layer-allowlist.json';
// 规范例外：modules 的 handler / public-* 文件可以使用 http 的响应发送 helper（含 res 写出逻辑）。
export const RESPONSE_HELPERS = new Set(['src/http/public-content.js']);
const EXCEPTION_FROM = /^src\/modules\/(?:.+\/)?(?:public-[^/]+|[^/]*handlers?)\.js$/;
const EXCEPTION_FROM_DIR = /^src\/modules\/(?:.+\/)?handlers\/[^/]+\.js$/;
const SOURCE_EXT = /\.(js|mjs|cjs|ts|tsx)$/;

const FORBIDDEN = {
  shared: new Set(['infra', 'modules', 'http']),
  modules: new Set(['http']),
  infra: new Set(['modules']),
};

export const COMPOSITION_ROOTS = new Set([
  'server.js',
  'src/app.js',
  'src/composition/app.js',
  'src/entry/fastify-entry.js',
  'src/entry/legacy-entry.js',
]);

// dir 必须以 / 结尾：避免 ai-config-x/ 之类同前缀目录被误判为目录内部。
export const PRIVATE_DIRS = [
  { dir: 'src/db/', owner: 'src/db.js' },
  { dir: 'src/modules/aggregates/normalize/', owner: 'src/modules/aggregates/core/shared-deps.js' },
  {
    dir: 'src/modules/aggregates/config-build/',
    owner: 'src/modules/aggregates/core/shared-deps.js',
  },
  { dir: 'src/modules/aggregates/stats/', owner: 'src/modules/aggregates/core/shared-deps.js' },
  { dir: 'src/modules/resources/ai-config/', owner: 'src/modules/resources/core/shared-deps.js' },
  { dir: 'src/modules/resources/normalize/', owner: 'src/modules/resources/core/shared-deps.js' },
  { dir: 'src/modules/logs/queries/', owner: 'src/modules/logs/core/shared-deps.js' },
  { dir: 'src/modules/tvbox/core/', owner: 'src/tvbox.js' },
  { dir: 'src/modules/tvbox/config/', owner: 'src/modules/tvbox/core/shared-deps.js' },
  { dir: 'src/modules/tvbox/normalize/', owner: 'src/modules/tvbox/core/shared-deps.js' },
  { dir: 'src/modules/tvbox/merge/', owner: 'src/modules/tvbox/core/shared-deps.js' },
  { dir: 'src/modules/mcp-server/profiles/', owner: 'src/modules/mcp-server/core/shared-deps.js' },
  { dir: 'src/modules/mcp-server/normalize/', owner: 'src/modules/mcp-server/service.js' },
  { dir: 'src/modules/mcp-server/export/', owner: 'src/modules/mcp-server/service.js' },
  { dir: 'src/modules/mcp/core/', owner: 'src/mcp.js' },
  { dir: 'src/modules/mcp/upstream/', owner: 'src/mcp-upstream.js' },
  { dir: 'src/modules/mcp/gateway/', owner: 'src/mcp-gateway.js' },
  { dir: 'src/modules/mcp/token-store/', owner: 'src/mcp-tokens.js' },
  { dir: 'src/modules/substore/hidden-links/', owner: 'src/modules/substore/core/shared-deps.js' },
  { dir: 'src/modules/settings/update/', owner: 'src/modules/settings/core/shared-deps.js' },
  { dir: 'src/modules/versions/', owner: 'src/versions.js' },
  { dir: 'src/modules/tvbox-aggregates/core/', owner: 'src/tvbox-aggregates.js' },
  {
    dir: 'src/modules/tvbox-aggregates/index/',
    owner: 'src/modules/tvbox-aggregates/core/shared-deps.js',
  },
  {
    dir: 'src/modules/notifications/normalize/',
    owner: 'src/modules/notifications/core/shared-deps.js',
  },
  {
    dir: 'src/modules/notifications/delivery/',
    owner: 'src/modules/notifications/core/shared-deps.js',
  },
  {
    dir: 'src/modules/audit-detail/resources/',
    owner: 'src/modules/audit-detail/core/shared-deps.js',
  },
  {
    dir: 'src/modules/audit-detail/aggregates/',
    owner: 'src/modules/audit-detail/core/shared-deps.js',
  },
  {
    dir: 'src/modules/audit-detail/subscriptions/',
    owner: 'src/modules/audit-detail/core/shared-deps.js',
  },
  {
    dir: 'src/modules/audit-detail/notifications/',
    owner: 'src/modules/audit-detail/core/shared-deps.js',
  },
  { dir: 'src/modules/audit-detail/ai/', owner: 'src/modules/audit-detail/core/shared-deps.js' },
  { dir: 'src/modules/audit-detail/core/', owner: 'src/audit-detail.js' },
  { dir: 'src/modules/book-source-checks/core/', owner: 'src/book-source-checks.js' },
  {
    dir: 'src/modules/book-source-checks/fetch/',
    owner: 'src/modules/book-source-checks/core/shared-deps.js',
  },
  {
    dir: 'src/modules/book-source-checks/run/',
    owner: 'src/modules/book-source-checks/core/shared-deps.js',
  },
  {
    dir: 'src/modules/book-source-checks/overview/',
    owner: 'src/modules/book-source-checks/core/shared-deps.js',
  },
  {
    dir: 'src/modules/book-source-checks/export/',
    owner: 'src/modules/book-source-checks/core/shared-deps.js',
  },
  {
    dir: 'src/modules/book-source-checks/detail/',
    owner: 'src/modules/book-source-checks/core/shared-deps.js',
  },
  {
    dir: 'src/modules/book-source-checks/maintenance/',
    owner: 'src/modules/book-source-checks/core/shared-deps.js',
  },
  {
    dir: 'src/modules/book-source-checks/auto/',
    owner: 'src/modules/book-source-checks/core/shared-deps.js',
  },
  { dir: 'src/modules/tvbox-checks/core/', owner: 'src/tvbox-checks.js' },
  { dir: 'src/modules/tvbox-checks/fetch/', owner: 'src/modules/tvbox-checks/core/shared-deps.js' },
  { dir: 'src/modules/tvbox-checks/run/', owner: 'src/modules/tvbox-checks/core/shared-deps.js' },
  {
    dir: 'src/modules/subscription-checks/probe/',
    owner: 'src/modules/subscription-checks/core/shared-deps.js',
  },
  {
    dir: 'src/modules/subscription-checks/run/',
    owner: 'src/modules/subscription-checks/core/shared-deps.js',
  },
  { dir: 'src/modules/subscription-checks/core/', owner: 'src/subscription-checks.js' },
  { dir: 'src/modules/holidays/core/', owner: 'src/holiday-fetch.js' },
  { dir: 'src/modules/holidays/parse/', owner: 'src/modules/holidays/core/shared-deps.js' },
  { dir: 'src/modules/holidays/fetch/', owner: 'src/modules/holidays/core/shared-deps.js' },
  { dir: 'src/modules/holidays/window/', owner: 'src/modules/holidays/core/shared-deps.js' },
  { dir: 'src/modules/auth/core/', owner: 'src/auth.js' },
  { dir: 'src/modules/resources/import/', owner: 'src/resource-import.js' },
  { dir: 'src/modules/resources/sync/', owner: 'src/resource-sync.js' },
  { dir: 'src/modules/legado/core/', owner: 'src/legado.js' },
  { dir: 'src/modules/legado/parse/', owner: 'src/modules/legado/core/shared-deps.js' },
  { dir: 'src/modules/legado/rules/', owner: 'src/legado-rules.js' },
  { dir: 'src/modules/profile/core/', owner: 'src/profile.js' },
  { dir: 'src/modules/aggregate-versions/', owner: 'src/aggregate-versions.js' },
  { dir: 'src/modules/mcp-server/core/', owner: 'src/mcp-server.js' },
  { dir: 'src/modules/resources/core/', owner: 'src/resources.js' },
  { dir: 'src/modules/aggregates/core/', owner: 'src/aggregates.js' },
  { dir: 'src/modules/logs/core/', owner: 'src/logs.js' },
  { dir: 'src/modules/substore/core/', owner: 'src/substore.js' },
  { dir: 'src/modules/settings/core/', owner: 'src/settings.js' },
  { dir: 'src/modules/notifications/core/', owner: 'src/notifications.js' },
  { dir: 'src/composition/', owner: 'src/app.js' },
];

// B3a：3.0 组合根/路由/域内公共文件需要引用可注入实现；
// 逐条登记，禁止通配。保持 PRIVATE_DIRS 条目数与 owner 不变。
export const PRIVATE_DIR_EXTRA_IMPORTERS = Object.freeze({
  // B6a：入口编排是新的组装根，只允许读取 composition 装配根。
  'src/entry/fastify-entry.js': new Set(['src/composition/']),
  'src/entry/legacy-entry.js': new Set(['src/composition/']),
  // B6a：通知派发复用 notifications 的纯投递链（不 import 旧 db）。
  'src/modules/b6a/notifications.js': new Set(['src/modules/notifications/delivery/']),
  'src/composition/b3a-services.js': new Set([
    'src/modules/auth/core/',
    'src/modules/holidays/core/',
    'src/modules/logs/queries/',
    'src/modules/settings/core/',
  ]),
  'src/http/fastify/routes/settings-routes.js': new Set(['src/modules/audit-detail/core/']),
  'src/modules/holidays/describe.js': new Set(['src/modules/holidays/core/']),
});

export function privateDirViolation(from, to) {
  for (const { dir, owner } of PRIVATE_DIRS) {
    if (!to.startsWith(dir)) continue;
    if (from === owner || from.startsWith(dir)) return null;
    if (PRIVATE_DIR_EXTRA_IMPORTERS[from]?.has(dir)) return null;
    return { from, to, rule: `private ${dir}`, private: true };
  }
  return null;
}

export function layerOf(rel) {
  if (COMPOSITION_ROOTS.has(rel)) return null;
  if (rel.startsWith('src/shared/')) return 'shared';
  if (rel.startsWith('src/infra/')) return 'infra';
  if (rel.startsWith('src/http/')) return 'http';
  if (rel.startsWith('src/modules/')) return 'modules';
  // legacy 根模块按 modules 层检查（S3-6c 助理裁决 ②）。
  if (/^src\/[^/]+\.(js|mjs|cjs)$/.test(rel)) return 'modules';
  return null;
}

export function isLayerException(from, to) {
  if (!RESPONSE_HELPERS.has(to)) return false;
  return EXCEPTION_FROM.test(from) || EXCEPTION_FROM_DIR.test(from);
}

export function edgeKey(edge) {
  return `${edge.from} -> ${edge.to}`;
}

// graph：绝对路径 -> 依赖绝对路径数组；返回按 from/to 排序的违规边。
export function findLayerViolations(cwd, graph) {
  const rel = (file) => toPosix(path.relative(cwd, file));
  const violations = [];
  for (const [file, deps] of graph) {
    const from = rel(file);
    const forbidden = FORBIDDEN[layerOf(from)];
    for (const dep of deps) {
      const to = rel(dep);
      const privateViolation = privateDirViolation(from, to);
      if (privateViolation) violations.push(privateViolation);
      const target = layerOf(to);
      if (!forbidden?.has(target) || isLayerException(from, to)) continue;
      violations.push({ from, to, rule: `${layerOf(from)} -> ${target}` });
    }
  }
  return violations.sort((a, b) => edgeKey(a).localeCompare(edgeKey(b)));
}

function validateEntries(entries, label, errors) {
  if (!Array.isArray(entries)) {
    errors.push(`${label} 格式非法：entries 必须是数组`);
    return [];
  }
  const seen = new Set();
  const valid = [];
  for (const [index, entry] of entries.entries()) {
    const fields = ['from', 'to', 'reason', 'task'];
    const missing = fields.filter((key) => typeof entry?.[key] !== 'string' || !entry[key].trim());
    if (missing.length) {
      errors.push(`${label} 第 ${index + 1} 条缺少字段：${missing.join('、')}`);
      continue;
    }
    const key = edgeKey(entry);
    if (seen.has(key)) errors.push(`${label} 重复条目：${key}`);
    seen.add(key);
    valid.push(entry);
  }
  return valid;
}

function growthErrors(entries, baseEntries, baseViolations) {
  if (baseEntries) {
    const baseKeys = new Set(baseEntries.map(edgeKey));
    return entries
      .filter((entry) => !baseKeys.has(edgeKey(entry)))
      .map((entry) => `白名单只减不增：base 中没有该条目 ${edgeKey(entry)}`);
  }
  const baseKeys = new Set((baseViolations || []).map(edgeKey));
  return entries
    .filter((entry) => !baseKeys.has(edgeKey(entry)))
    .map((entry) => `首次建立白名单只能收录 base 实测违规：${edgeKey(entry)}`);
}

// 纯判定：violations 当前违规；allowlist 当前白名单条目；baseAllowlist 为 null 表示 base 无白名单文件，
// 此时用 baseViolations（base 代码实测违规）约束条目。
export function evaluateLayers({ violations, allowlist, baseAllowlist, baseViolations }) {
  const errors = [];
  const entries = validateEntries(allowlist, LAYER_ALLOWLIST, errors);
  const baseEntries = baseAllowlist
    ? validateEntries(baseAllowlist, `base ${LAYER_ALLOWLIST}`, errors)
    : null;
  const allowed = new Set(entries.map(edgeKey));
  const current = new Set(violations.map(edgeKey));
  for (const violation of violations) {
    if (violation.private || !allowed.has(edgeKey(violation))) {
      errors.push(`分层违规（${violation.rule}）：${edgeKey(violation)}`);
    }
  }
  for (const entry of entries) {
    if (!current.has(edgeKey(entry)))
      errors.push(`白名单条目已过期（违规已消失，请删除）：${edgeKey(entry)}`);
  }
  errors.push(...growthErrors(entries, baseEntries, baseViolations));
  return {
    ok: errors.length === 0,
    errors,
    violationCount: violations.length,
    allowCount: entries.length,
  };
}

function parseAllowlist(text, label) {
  try {
    const data = JSON.parse(text);
    return { ok: true, entries: data?.entries };
  } catch (e) {
    return { ok: false, error: `${label} JSON 非法：${e.message}` };
  }
}

// 一次 git cat-file --batch 读出 base 下全部源码，避免逐文件 spawn。
function readBaseSources(cwd, base) {
  const tree = runGit(cwd, ['ls-tree', '-r', base, '--', ...LAYER_ROOTS]);
  if (!tree.ok) return { ok: false, error: tree.stderr.trim() || 'git ls-tree 失败' };
  const blobs = [];
  for (const line of tree.stdout.split('\n')) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (match && SOURCE_EXT.test(match[2])) blobs.push({ sha: match[1], rel: match[2] });
  }
  const input = blobs.map((blob) => blob.sha).join('\n');
  const result = spawnSync('git', ['cat-file', '--batch'], { cwd, input, maxBuffer: 1 << 28 });
  if (result.error || result.status !== 0)
    return { ok: false, error: 'git cat-file 读取 base 失败' };
  const out = result.stdout;
  const sources = new Map();
  let offset = 0;
  for (const blob of blobs) {
    const headerEnd = out.indexOf(10, offset);
    const size = Number(out.subarray(offset, headerEnd).toString('utf8').split(' ')[2]);
    const start = headerEnd + 1;
    sources.set(path.join(cwd, blob.rel), out.subarray(start, start + size).toString('utf8'));
    offset = start + size + 1;
  }
  return { ok: true, sources };
}

function loadBaseState(cwd, base) {
  const listed = runGit(cwd, ['ls-tree', '--name-only', base, '--', LAYER_ALLOWLIST]);
  if (!listed.ok) return { error: `无法读取 base 白名单：${listed.stderr.trim()}` };
  if (listed.stdout.trim()) {
    const text = readBaseFile(cwd, base, LAYER_ALLOWLIST);
    if (text === null) return { error: `无法读取 base 版本的 ${LAYER_ALLOWLIST}` };
    const parsed = parseAllowlist(text, `base ${LAYER_ALLOWLIST}`);
    return parsed.ok ? { baseAllowlist: parsed.entries || [] } : { error: parsed.error };
  }
  const read = readBaseSources(cwd, base);
  if (!read.ok) return { error: read.error };
  return {
    baseAllowlist: null,
    baseViolations: findLayerViolations(cwd, buildGraphFromSources(cwd, read.sources)),
  };
}

// 读取工作区与 base 状态并判定；任何读取失败都按失败处理（失败关闭）。
export function checkLayers(cwd, base) {
  const text = readFileSafe(path.join(cwd, LAYER_ALLOWLIST));
  let allowlist = [];
  if (text !== null) {
    const parsed = parseAllowlist(text, LAYER_ALLOWLIST);
    if (!parsed.ok) return { ok: false, errors: [parsed.error], violationCount: 0, allowCount: 0 };
    allowlist = parsed.entries || [];
  }
  const baseState = loadBaseState(cwd, base);
  if (baseState.error)
    return { ok: false, errors: [baseState.error], violationCount: 0, allowCount: 0 };
  const violations = findLayerViolations(cwd, buildImportGraph(cwd, LAYER_ROOTS));
  return evaluateLayers({ violations, allowlist, ...baseState });
}

export function formatLayerReport(result) {
  if (result.ok) {
    return `分层检查通过：${result.violationCount} 条存量违规均在白名单（${result.allowCount} 条），无新增。`;
  }
  const lines = [`分层检查未通过：${result.errors.length} 个问题（规则见 coding-standards 2.2）。`];
  for (const error of result.errors) lines.push(`  ${error}`);
  return lines.join('\n');
}
