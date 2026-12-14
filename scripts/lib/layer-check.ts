// 分层依赖检查（coding-standards 2.2）：全图生效，不受变更集限制，不提供行内忽略注释。
// 分层：src/shared=shared、src/infra=infra、src/http=http、src/modules 与 legacy 根模块 src/*.js=modules；
// 组装根 server.ts（进程入口）与 src/entry/fastify-entry.ts 不受分层限制（目录私有规则除外）。
// 规则：shared 不得依赖 infra/modules/http；modules 不得依赖 http；
// infra 不得依赖 modules。存量违规登记在 .quality/layer-allowlist.json：只减不增、过期即失败。
// 目录私有（S4-4/S4-5）：拆分出的实现目录只能被各自入口文件与目录内部引用；组装根同样受限，
// 且该类违规不可登记白名单（evaluateLayers 对 private 违规始终报错）。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { readBaseFile, readFileSafe, runGit, toPosix } from './gate-common.ts';
import type { ImportGraph } from './import-cycles.ts';
import { buildGraphFromSources, buildImportGraph } from './import-cycles.ts';

export interface LayerViolation {
  from: string;
  to: string;
  rule: string;
  private?: boolean;
}

export interface LayerAllowEntry {
  from: string;
  to: string;
  reason: string;
  task: string;
}

export interface LayerEvaluation {
  ok: boolean;
  errors: string[];
  violationCount: number;
  allowCount: number;
}

export const LAYER_ROOTS = ['server.ts', 'src'];
export const LAYER_ALLOWLIST = '.quality/layer-allowlist.json';
// 规范例外：modules 的 handler / public-* 文件可以使用 http 的响应发送 helper（含 res 写出逻辑）。
// B7：旧 HTTP 响应 helper（src/http/public-content.js）已删除，永久例外清零。
export const RESPONSE_HELPERS = new Set();
const EXCEPTION_FROM = /^src\/modules\/(?:.+\/)?(?:public-[^/]+|[^/]*handlers?)\.js$/;
const EXCEPTION_FROM_DIR = /^src\/modules\/(?:.+\/)?handlers\/[^/]+\.js$/;
const SOURCE_EXT = /\.(js|mjs|cjs|ts|tsx)$/;

const FORBIDDEN: Record<string, Set<string>> = {
  shared: new Set(['infra', 'modules', 'http']),
  modules: new Set(['http']),
  infra: new Set(['modules']),
};

export const COMPOSITION_ROOTS = new Set(['server.ts', 'src/entry/fastify-entry.ts']);

// dir 必须以 / 结尾：避免 ai-config-x/ 之类同前缀目录被误判为目录内部。
// B7：旧根门面删除后，域 core/index.js 与 service.js 即公共入口；只保留
// "内部实现子目录"（由同域 core/shared-deps 桥接）与 composition 的私有限制。
// 多数 core 已公开；auth/core 仍私有（owner service.ts，唯一外部 importer 为
// src/composition/b3a-services.ts），按 06-decision-02「owner 改挂不删」登记。
export const PRIVATE_DIRS = [
  { dir: 'src/modules/tvbox/config/', owner: 'src/modules/tvbox/core/shared-deps.ts' },
  { dir: 'src/modules/tvbox/normalize/', owner: 'src/modules/tvbox/core/shared-deps.ts' },
  { dir: 'src/modules/tvbox/merge/', owner: 'src/modules/tvbox/core/shared-deps.ts' },
  { dir: 'src/modules/holidays/parse/', owner: 'src/modules/holidays/core/shared-deps.ts' },
  { dir: 'src/modules/holidays/fetch/', owner: 'src/modules/holidays/core/shared-deps.ts' },
  { dir: 'src/modules/holidays/window/', owner: 'src/modules/holidays/core/shared-deps.ts' },
  { dir: 'src/modules/legado/parse/', owner: 'src/modules/legado/core/shared-deps.ts' },
  { dir: 'src/modules/settings/update/', owner: 'src/modules/settings/core/shared-deps.ts' },
  { dir: 'src/modules/auth/core/', owner: 'src/modules/auth/core/service.ts' },
  { dir: 'src/composition/', owner: 'src/composition/fastify-app.ts' },
];

// 3.0 组合根/入口的显式额外 importer；逐条登记，禁止通配。
export const PRIVATE_DIR_EXTRA_IMPORTERS: Record<string, Set<string>> = Object.freeze({
  // B6a：入口编排是新的组装根，只允许读取 composition 装配根。
  'src/entry/fastify-entry.ts': new Set(['src/composition/']),
  // B7：auth/core 的内部实现在 3.0 由 b3a-services 装配为公共 auth 服务。
  'src/composition/b3a-services.ts': new Set(['src/modules/auth/core/']),
});

export function privateDirViolation(from: string, to: string): LayerViolation | null {
  for (const { dir, owner } of PRIVATE_DIRS) {
    if (!to.startsWith(dir)) continue;
    if (from === owner || from.startsWith(dir)) return null;
    if (PRIVATE_DIR_EXTRA_IMPORTERS[from]?.has(dir)) return null;
    return { from, to, rule: `private ${dir}`, private: true };
  }
  return null;
}

export function layerOf(rel: string): string | null {
  if (COMPOSITION_ROOTS.has(rel)) return null;
  if (rel.startsWith('src/shared/')) return 'shared';
  if (rel.startsWith('src/infra/')) return 'infra';
  if (rel.startsWith('src/http/')) return 'http';
  if (rel.startsWith('src/modules/')) return 'modules';
  // legacy 根模块按 modules 层检查（S3-6c 助理裁决 ②）。
  if (/^src\/[^/]+\.(js|mjs|cjs)$/.test(rel)) return 'modules';
  return null;
}

export function isLayerException(from: string, to: string): boolean {
  if (!RESPONSE_HELPERS.has(to)) return false;
  return EXCEPTION_FROM.test(from) || EXCEPTION_FROM_DIR.test(from);
}

export function edgeKey(edge: { from: string; to: string }): string {
  return `${edge.from} -> ${edge.to}`;
}

// graph：绝对路径 -> 依赖绝对路径数组；返回按 from/to 排序的违规边。
export function findLayerViolations(cwd: string, graph: ImportGraph): LayerViolation[] {
  const rel = (file: string): string => toPosix(path.relative(cwd, file));
  const violations: LayerViolation[] = [];
  for (const [file, deps] of graph) {
    const from = rel(file);
    const fromLayer = layerOf(from);
    const forbidden = fromLayer ? FORBIDDEN[fromLayer] : undefined;
    for (const dep of deps) {
      const to = rel(dep);
      const privateViolation = privateDirViolation(from, to);
      if (privateViolation) violations.push(privateViolation);
      const target = layerOf(to);
      if (target === null || !forbidden?.has(target) || isLayerException(from, to)) continue;
      violations.push({ from, to, rule: `${layerOf(from)} -> ${target}` });
    }
  }
  return violations.sort((a, b) => edgeKey(a).localeCompare(edgeKey(b)));
}

function validateEntries(entries: unknown, label: string, errors: string[]): LayerAllowEntry[] {
  if (!Array.isArray(entries)) {
    errors.push(`${label} 格式非法：entries 必须是数组`);
    return [];
  }
  const seen = new Set();
  const valid: LayerAllowEntry[] = [];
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

function growthErrors(
  entries: LayerAllowEntry[],
  baseEntries: LayerAllowEntry[] | null,
  baseViolations?: LayerViolation[] | null,
): string[] {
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
export function evaluateLayers({
  violations,
  allowlist,
  baseAllowlist,
  baseViolations,
}: {
  violations: LayerViolation[];
  allowlist: unknown;
  baseAllowlist?: unknown;
  baseViolations?: LayerViolation[] | null;
  error?: string;
}): LayerEvaluation {
  const errors: string[] = [];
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

type AllowlistParseResult =
  | { ok: true; entries: LayerAllowEntry[]; error?: string }
  | { ok: false; entries?: LayerAllowEntry[]; error: string };

function parseAllowlist(text: string, label: string): AllowlistParseResult {
  try {
    const data = JSON.parse(text);
    return { ok: true, entries: data?.entries };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `${label} JSON 非法：${message}` };
  }
}

// 一次 git cat-file --batch 读出 base 下全部源码，避免逐文件 spawn。
function readBaseSources(
  cwd: string,
  base: string,
):
  | { ok: true; sources: Map<string, string>; error?: string }
  | { ok: false; sources?: Map<string, string>; error: string } {
  const tree = runGit(cwd, ['ls-tree', '-r', base, '--', ...LAYER_ROOTS]);
  if (!tree.ok) return { ok: false, error: tree.stderr.trim() || 'git ls-tree 失败' };
  const blobs: Array<{ sha: string; rel: string }> = [];
  for (const line of tree.stdout.split('\n')) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (match && SOURCE_EXT.test(match[2])) blobs.push({ sha: match[1], rel: match[2] });
  }
  const input = blobs.map((blob) => blob.sha).join('\n');
  const result = spawnSync('git', ['cat-file', '--batch'], { cwd, input, maxBuffer: 1 << 28 });
  if (result.error || result.status !== 0)
    return { ok: false, error: 'git cat-file 读取 base 失败' };
  const out = result.stdout;
  const sources = new Map<string, string>();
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

type BaseLayerState =
  | { baseAllowlist: LayerAllowEntry[] | null; baseViolations?: LayerViolation[] }
  | { error: string };

function loadBaseState(cwd: string, base: string): BaseLayerState {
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
export function checkLayers(cwd: string, base: string): LayerEvaluation {
  const text = readFileSafe(path.join(cwd, LAYER_ALLOWLIST));
  let allowlist: LayerAllowEntry[] = [];
  if (text !== null) {
    const parsed = parseAllowlist(text, LAYER_ALLOWLIST);
    if (!parsed.ok) return { ok: false, errors: [parsed.error], violationCount: 0, allowCount: 0 };
    allowlist = parsed.entries || [];
  }
  const baseState = loadBaseState(cwd, base);
  if ('error' in baseState)
    return { ok: false, errors: [baseState.error], violationCount: 0, allowCount: 0 };
  const violations = findLayerViolations(cwd, buildImportGraph(cwd, LAYER_ROOTS));
  return evaluateLayers({ violations, allowlist, ...baseState });
}

export function formatLayerReport(result: {
  ok: boolean;
  errors: string[];
  violationCount?: number;
  allowCount?: number;
}): string {
  if (result.ok) {
    return `分层检查通过：${result.violationCount} 条存量违规均在白名单（${result.allowCount} 条），无新增。`;
  }
  const lines = [`分层检查未通过：${result.errors.length} 个问题（规则见 coding-standards 2.2）。`];
  for (const error of result.errors) lines.push(`  ${error}`);
  return lines.join('\n');
}
