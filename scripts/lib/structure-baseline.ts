// 结构基线（单一事实来源）：迁移版本清单、全链表集合、路由/OpenAPI 计数、目录 .ts 计数、
// 少量门禁派生计数。更新：npm run baseline:sync；只读校验：npm run baseline:check（gate:dev）。
// 规则：测试不再硬编码这些结构数字/清单，统一读取 test/helpers/structure-baseline.ts 的导出；
// 结构变化（新增迁移/表/路由/源文件）后运行 npm run baseline:sync 并随改动提交基线。
// 只允许自动更新本文件；skip-baseline、open-source-manifest 等人工确认清单不在此范围。
import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { GATE_DEV_STEPS } from './gate-steps.ts';

export const STRUCTURE_BASELINE_REL = '.quality/structure-baseline.json';
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface DirStats {
  ts: number;
  topTs: number;
  js: number;
}

export interface RouteCounts {
  operations: number;
  paths: number;
}

export interface StructureBaseline {
  version: number;
  migrations: { versions: string[]; files: string[]; count: number; latest: string };
  tables: {
    fullChainCount: number;
    fullChain: string[];
    byVersion: Record<string, number>;
    columns: Record<string, number>;
  };
  routes: {
    apiRoutes: number;
    openapiOperations: number;
    openapiPaths: number;
    subsets: Record<string, RouteCounts>;
    hostApiPermissions: number;
    /** 声明为能力的操作清单（MIN-2 机器锁定）：x-ai 为对象的 [METHOD + 路径]，排序。 */
    aiCapabilityOperations: string[];
    /** 非路由能力声明工具清单（Phase 2 批 1，N1；从 openapi 顶层扩展派生，排序）。 */
    aiNonRouteCapabilityTools: string[];
  };
  dirs: Record<string, DirStats>;
  counts: Record<string, number>;
  tests: { groups: Record<string, number>; migrated: number; bPrefix: number };
}

export interface BaselineDiffItem {
  key: string;
  before: unknown;
  after: unknown;
}

const MIGRATIONS_DIR = 'src/platform/migrations/sql';
const DIR_ROOTS = ['src', 'test', 'tools', 'scripts', 'e2e', 'web/src', 'contracts'];
const TEST_PREFIX_GROUPS = [
  'c',
  'd',
  'e',
  'f',
  'g',
  'h',
  'l',
  'm',
  'n',
  'o',
  'p',
  'r',
  's',
  't',
  'u',
  'v',
  'w',
];
const MIGRATED_TEST_PREFIXES = 'abcdefghlmnoprstuvw';
const B3B_PREFIXES = [
  '/api/v1/resources',
  '/api/v1/rule-formats',
  '/api/v1/aggregates',
  '/api/v1/subscriptions',
  '/api/v1/notification-channels',
  '/api/v1/notification-deliveries',
];
const B3C_PREFIXES = [
  '/api/v1/check-runs',
  '/api/v1/subscription-checks',
  '/api/v1/book-source-checks',
  '/api/v1/tvbox-checks',
  '/api/v1/tvbox/preview',
  '/api/v1/ai/usage',
  '/api/v1/ai/models/actions/',
];
const B4_PATHS = [
  '/api/v1/hosts',
  '/api/v1/hosts/:id',
  '/api/v1/hosts/:id/actions/install-command',
  '/api/v1/hosts/:id/actions/install-link',
  '/api/v1/hosts/:id/actions/rotate-token',
  '/api/v1/hosts/:id/install-script',
  '/api/v1/hosts/:id/metrics',
  '/api/v1/hosts/:id/offline-package',
  '/api/v1/hosts/:id/secrets/token/reveal',
  '/api/v1/monitors',
  '/api/v1/monitors/:id',
  '/api/v1/monitors/:id/enabled',
  '/api/v1/monitors/:id/metrics',
  '/api/v1/monitors/:id/secrets/target/reveal',
  '/api/v1/monitor-maintenance-windows',
  '/api/v1/monitor-maintenance-windows/:id',
  '/api/v1/monitor-maintenance-windows/:id/actions/end',
  '/api/v1/status-page-events',
  '/api/v1/status-page-events/:id',
  '/api/v1/status-page-events/:id/actions/progress',
  '/api/v1/status-pages/current',
  '/api/v1/status-pages/current/actions/reset-slug',
  '/api/v1/status-pages/current/actions/rotate-token',
  '/api/v1/status-pages/current/secrets/token/reveal',
];

type PathItem = Record<string, unknown>;
type OpenApiDoc = {
  paths?: Record<string, PathItem>;
  components?: { schemas?: Record<string, unknown> };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sqlFileNames(root: string): string[] {
  const dir = path.join(root, MIGRATIONS_DIR);
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
}

function collectMigrations(root: string): StructureBaseline['migrations'] {
  const files = sqlFileNames(root);
  const versions = files
    .map((name) => name.slice(0, 3))
    .filter((version) => /^\d{3}$/.test(version));
  return {
    versions,
    files,
    count: versions.length,
    latest: versions[versions.length - 1] ?? '',
  };
}

function tableNames(db: Database): string[] {
  const rows = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as { name: string }[];
  return rows.map((row) => String(row.name));
}

function collectTables(root: string): StructureBaseline['tables'] {
  const dir = path.join(root, MIGRATIONS_DIR);
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY)');
    const byVersion: Record<string, number> = {};
    for (const file of sqlFileNames(root)) {
      db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
      byVersion[file.slice(0, 3)] = tableNames(db).length;
    }
    const fullChain = tableNames(db);
    const columns: Record<string, number> = {};
    for (const name of fullChain) {
      const info = db.prepare(`PRAGMA table_info("${name.replace(/"/g, '""')}")`).all();
      columns[name] = info.length;
    }
    return { fullChainCount: fullChain.length, fullChain, byVersion, columns };
  } finally {
    db.close();
  }
}

function countOperations(item: PathItem | undefined): number {
  return item ? Object.keys(item).length : 0;
}

function countSubset(
  entries: [string, PathItem][],
  predicate: (routePath: string) => boolean,
): RouteCounts {
  const matched = entries.filter(([routePath]) => predicate(routePath));
  return {
    operations: matched.reduce((sum, [, item]) => sum + countOperations(item), 0),
    paths: matched.length,
  };
}

function matchesSegmentPrefix(routePath: string, prefix: string): boolean {
  return routePath === prefix || routePath.startsWith(`${prefix}/`);
}

function matchesPrefix(routePath: string, prefix: string): boolean {
  return routePath === prefix || routePath.startsWith(prefix);
}

function normalizeOpenApiPath(routePath: string): string {
  return routePath.replace(/\{([^}]+)\}/g, ':$1');
}

function hostApiPermissionCount(doc: OpenApiDoc): number {
  const schemas = doc.components?.schemas;
  const permissions = schemas ? schemas.PluginHostPermissions : undefined;
  if (!isRecord(permissions)) return 0;
  const properties = permissions.properties;
  if (!isRecord(properties)) return 0;
  const hostApi = properties.hostApi;
  if (!isRecord(hostApi)) return 0;
  const items = hostApi.items;
  if (!isRecord(items) || !Array.isArray(items.enum)) return 0;
  return items.enum.length;
}

function collectRoutes(root: string): StructureBaseline['routes'] {
  const doc = JSON.parse(
    fs.readFileSync(path.join(root, 'contracts/openapi.json'), 'utf8'),
  ) as OpenApiDoc;
  const pathsMap = doc.paths ?? {};
  const entries = Object.entries(pathsMap);
  const operations = entries.reduce((sum, [, item]) => sum + countOperations(item), 0);
  const subsets: Record<string, RouteCounts> = {
    b3b: countSubset(entries, (p) =>
      B3B_PREFIXES.some((prefix) => matchesSegmentPrefix(p, prefix)),
    ),
    b3c: countSubset(entries, (p) => B3C_PREFIXES.some((prefix) => matchesPrefix(p, prefix))),
    b4: countSubset(entries, (p) => B4_PATHS.includes(normalizeOpenApiPath(p))),
    b5bMcp: countSubset(entries, (p) => p.startsWith('/api/v1/mcp/')),
    pluginHost: countSubset(entries, (p) => p.startsWith('/api/v1/extensions/plugins')),
  };
  // MIN-2 机器锁定：x-ai 为对象（能力声明）的操作清单。
  const aiCapabilityOperations: string[] = [];
  for (const [routePath, item] of entries) {
    for (const [method, operation] of Object.entries(item ?? {})) {
      const record = operation as Record<string, unknown> | null | undefined;
      if (
        record &&
        typeof record === 'object' &&
        Object.hasOwn(record, 'x-ai') &&
        record['x-ai'] !== false &&
        record['x-ai'] != null
      ) {
        aiCapabilityOperations.push(`${method.toUpperCase()} ${routePath}`);
      }
    }
  }
  aiCapabilityOperations.sort();
  // 非路由能力声明（N1）：openapi 文档顶层扩展的 tool 清单（机器锁定的非路由部分）。
  const aiNonRouteCapabilityTools: string[] = [];
  for (const entry of (
    doc as { 'x-ai-non-route-capabilities'?: Array<{ ai?: { tool?: unknown } }> }
  )['x-ai-non-route-capabilities'] ?? []) {
    const tool = entry.ai?.tool;
    if (typeof tool === 'string') aiNonRouteCapabilityTools.push(tool);
  }
  aiNonRouteCapabilityTools.sort();
  return {
    apiRoutes: operations,
    openapiOperations: operations,
    openapiPaths: entries.length,
    subsets,
    hostApiPermissions: hostApiPermissionCount(doc),
    aiCapabilityOperations,
    aiNonRouteCapabilityTools,
  };
}

function walkDir(abs: string, top: boolean, acc: DirStats): void {
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const full = path.join(abs, entry.name);
    if (entry.isDirectory()) {
      walkDir(full, false, acc);
      continue;
    }
    if (entry.name.endsWith('.ts')) {
      acc.ts += 1;
      if (top) acc.topTs += 1;
    } else if (entry.name.endsWith('.js')) {
      acc.js += 1;
    }
  }
}

function collectDirs(root: string): Record<string, DirStats> {
  const dirs: Record<string, DirStats> = {};
  const visit = (rel: string): void => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return;
    const stats: DirStats = { ts: 0, topTs: 0, js: 0 };
    walkDir(abs, true, stats);
    if (stats.ts || stats.js) dirs[rel] = stats;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (entry.isDirectory()) visit(`${rel}/${entry.name}`);
    }
  };
  for (const rootRel of DIR_ROOTS) visit(rootRel);
  return Object.fromEntries(Object.entries(dirs).sort(([a], [b]) => a.localeCompare(b)));
}

function collectTests(root: string): StructureBaseline['tests'] {
  const names = fs.readdirSync(path.join(root, 'test'));
  const testFiles = names.filter((name) => name.endsWith('.test.ts'));
  const groups: Record<string, number> = {};
  for (const prefix of TEST_PREFIX_GROUPS) {
    groups[prefix] = testFiles.filter((name) => name.startsWith(prefix)).length;
  }
  const migrated = testFiles.filter((name) =>
    MIGRATED_TEST_PREFIXES.includes(name.charAt(0)),
  ).length;
  const bPrefix = testFiles.filter((name) => name.startsWith('b')).length;
  return { groups, migrated, bPrefix };
}

function collectCounts(root: string, dirs: Record<string, DirStats>): Record<string, number> {
  const testTop = fs.readdirSync(path.join(root, 'test'));
  const counts: Record<string, number> = {
    gateDevSteps: GATE_DEV_STEPS.length,
    testTestFiles: testTop.filter((name) => name.endsWith('.test.ts')).length,
    testTopTsFiles: dirs.test?.topTs ?? 0,
    testHelpersTs: dirs['test/helpers']?.ts ?? 0,
    testFixturesTs: dirs['test/fixtures']?.ts ?? 0,
  };
  return counts;
}

export function collectStructureBaseline(root = REPO_ROOT): StructureBaseline {
  const migrations = collectMigrations(root);
  const tables = collectTables(root);
  const routes = collectRoutes(root);
  const dirs = collectDirs(root);
  return {
    version: 1,
    migrations,
    tables,
    routes,
    dirs,
    counts: collectCounts(root, dirs),
    tests: collectTests(root),
  };
}

export function serializeStructureBaseline(baseline: StructureBaseline): string {
  return `${JSON.stringify(baseline, null, 2)}\n`;
}

export function readStructureBaseline(root = REPO_ROOT): StructureBaseline {
  const file = path.join(root, STRUCTURE_BASELINE_REL);
  return JSON.parse(fs.readFileSync(file, 'utf8')) as StructureBaseline;
}

function flatten(value: unknown, prefix: string, out: Map<string, unknown>): void {
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, prefix ? `${prefix}.${key}` : key, out);
    }
    return;
  }
  out.set(prefix, value);
}

export function diffStructureBaseline(
  previous: StructureBaseline,
  current: StructureBaseline,
): BaselineDiffItem[] {
  const before = new Map<string, unknown>();
  const after = new Map<string, unknown>();
  flatten(previous, '', before);
  flatten(current, '', after);
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diffs: BaselineDiffItem[] = [];
  for (const key of keys) {
    const a = before.get(key);
    const b = after.get(key);
    if (JSON.stringify(a) !== JSON.stringify(b)) diffs.push({ key, before: a, after: b });
  }
  return diffs;
}

export function writeStructureBaseline(root = REPO_ROOT): StructureBaseline {
  const baseline = collectStructureBaseline(root);
  fs.writeFileSync(path.join(root, STRUCTURE_BASELINE_REL), serializeStructureBaseline(baseline));
  return baseline;
}
