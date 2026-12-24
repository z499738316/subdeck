// 结构基线（单一事实来源）：迁移清单、全链表数、路由/OpenAPI 计数、目录 .ts 计数。
// 数据来自 .quality/structure-baseline.json（npm run baseline:sync 生成，gate:dev 校验）。
// 测试不得再硬编码这些结构数字/清单，统一从这里读取。
import fs from 'node:fs';
import path from 'node:path';
import { readStructureBaseline, REPO_ROOT } from '../../scripts/lib/structure-baseline.ts';
import type {
  DirStats,
  RouteCounts,
  StructureBaseline,
} from '../../scripts/lib/structure-baseline.ts';

export const STRUCTURE: StructureBaseline = readStructureBaseline(REPO_ROOT);

export const MIGRATION_VERSIONS: readonly string[] = STRUCTURE.migrations.versions;
export const MIGRATION_FILES: readonly string[] = STRUCTURE.migrations.files;
export const MIGRATION_COUNT = STRUCTURE.migrations.count;
export const MIGRATION_LATEST = STRUCTURE.migrations.latest;
export const FULL_CHAIN_TABLES: readonly string[] = STRUCTURE.tables.fullChain;
export const FULL_CHAIN_TABLE_COUNT = STRUCTURE.tables.fullChainCount;
export const API_ROUTES_COUNT = STRUCTURE.routes.apiRoutes;
export const OPENAPI_OPERATIONS = STRUCTURE.routes.openapiOperations;
export const OPENAPI_PATHS = STRUCTURE.routes.openapiPaths;
export const HOST_API_PERMISSION_COUNT = STRUCTURE.routes.hostApiPermissions;
export const TEST_FILE_GROUPS: Record<string, number> = STRUCTURE.tests.groups;
export const TEST_MIGRATED_FILES = STRUCTURE.tests.migrated;
export const TEST_B_PREFIX_FILES = STRUCTURE.tests.bPrefix;

/** 应用迁移 001..指定版本后的表数（含 schema_migrations）。 */
export function tablesAt(version: string): number {
  const value = STRUCTURE.tables.byVersion[version];
  if (value === undefined) throw new Error(`结构基线缺少迁移版本表数：${version}`);
  return value;
}

/** 全链迁移后的指定表列数。 */
export function tableColumnCount(table: string): number {
  const value = STRUCTURE.tables.columns[table];
  if (value === undefined) throw new Error(`结构基线缺少表列数：${table}`);
  return value;
}

export function routeSubset(key: string): RouteCounts {
  const value = STRUCTURE.routes.subsets[key];
  if (!value) throw new Error(`结构基线缺少路由子集：${key}（请运行 npm run baseline:sync）`);
  return value;
}

export function dirStats(rel: string): DirStats {
  const value = STRUCTURE.dirs[rel];
  if (!value) throw new Error(`结构基线缺少目录：${rel}（请运行 npm run baseline:sync）`);
  return value;
}

/** 目录递归 .ts 文件数（含 .d.ts）。 */
export function dirTs(rel: string): number {
  return dirStats(rel).ts;
}

/** 目录顶层（不含子目录） .ts 文件数。 */
export function dirTopTs(rel: string): number {
  return dirStats(rel).topTs;
}

/** 目录递归 .js 文件数。 */
export function dirJs(rel: string): number {
  return dirStats(rel).js;
}

export function baselineCount(key: string): number {
  const value = STRUCTURE.counts[key];
  if (value === undefined) throw new Error(`结构基线缺少计数字段：${key}`);
  return value;
}

export function baselineCountRecord(): Record<string, number> {
  return STRUCTURE.counts;
}

/** 列出仓库某目录下全部 .ts 文件（仓库相对路径、排序）；top=true 仅顶层文件。 */
export function listTsFiles(rel: string, options: { top?: boolean } = {}): string[] {
  const names = fs
    .readdirSync(path.join(REPO_ROOT, rel), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((name) => name.endsWith('.ts') && (!options.top || !name.includes('/')))
    .map((name) => `${rel}/${name}`)
    .sort();
  return names;
}
