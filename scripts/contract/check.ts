#!/usr/bin/env node
/*
 * 契约一致性检查（B6a）：
 * 1) 生成物可重复：重新生成到临时目录，与工作区 contracts/openapi.json、generated.ts 逐字节比较；
 * 2) 前端管理调用只使用 OpenAPI 内路径：扫描 web/src/lib/api 与 pages/components 中的
 *    字面量 `/api/v1...` 与 apiPath('<operationId>')/operationPath('<operationId>') 调用；
 * 3) 生成物包含路径/操作常量且脱敏（无 servers、无密钥模式）。
 * 构建期离线脚本，不联网、不读写数据库。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installSignalCleanup, removeOwnedTempDir } from '../lib/secure-tmp.ts';

const CONTRACT_TEMP_PREFIX = 'subdeck-contract-';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OPENAPI_REL = 'contracts/openapi.json';
const TYPES_REL = 'web/src/lib/contracts/generated.ts';
const SCAN_DIRS = ['web/src/lib/api', 'web/src/pages', 'web/src/components'];
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9]{20,}/,
  /\bpat_[A-Za-z0-9]{48}\b/,
  /hk_[A-Za-z0-9]{20,}/,
  /spt_[A-Za-z0-9]{20,}/,
  /BEGIN [A-Z ]*PRIVATE KEY/,
];

type GeneratedContractFiles = {
  dir: string;
  openapi: Buffer;
  types: Buffer;
};

type OpenApiOperation = { operationId?: string };
type OpenApiPathItem = Record<string, OpenApiOperation | null | undefined>;
type OpenApiDocument = {
  paths?: Record<string, OpenApiPathItem>;
  servers?: unknown;
};

function fail(message: string, violations: string[] = []): void {
  console.error(`[contract:check] ${message}`);
  for (const item of violations) console.error(`  - ${item}`);
  process.exitCode = 1;
}

function generateToTemp(): GeneratedContractFiles {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), CONTRACT_TEMP_PREFIX));
  try {
    const result = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/contract/generate.ts'), '--out', dir],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    if (result.error || result.status !== 0) {
      throw new Error(`重新生成失败：${result.stderr || result.stdout || result.error?.message}`);
    }
    return {
      dir,
      openapi: fs.readFileSync(path.join(dir, 'openapi.json')),
      types: fs.readFileSync(path.join(dir, 'generated.ts')),
    };
  } catch (err) {
    removeOwnedTempDir(dir, { prefix: CONTRACT_TEMP_PREFIX });
    throw err;
  }
}

function compareCommitted(temp: GeneratedContractFiles): string[] {
  const violations = [];
  const openapiCommitted = fs.readFileSync(path.join(REPO_ROOT, OPENAPI_REL));
  const typesCommitted = fs.readFileSync(path.join(REPO_ROOT, TYPES_REL));
  if (!openapiCommitted.equals(temp.openapi)) violations.push(`${OPENAPI_REL} 与重新生成不一致`);
  if (!typesCommitted.equals(temp.types)) violations.push(`${TYPES_REL} 与重新生成不一致`);
  return violations;
}

function collectPaths(openApi: OpenApiDocument): Set<string> {
  return new Set(Object.keys(openApi.paths ?? {}));
}

function normalizeLiteralPath(value: string): string {
  return value
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
    .replace(/\/\d+(?=\/|$)/g, '/{id}');
}

function collectOperations(openApi: OpenApiDocument): Set<string> {
  const operations = new Set<string>();
  for (const item of Object.values(openApi.paths ?? {})) {
    for (const operation of Object.values(item ?? {})) {
      if (operation && typeof operation === 'object' && operation.operationId) {
        operations.add(operation.operationId);
      }
    }
  }
  return operations;
}

function walkFiles(dir: string, files: string[] = []): string[] {
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(target, files);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name))
      files.push(target);
  }
  return files;
}

function scanCalls(openApi: OpenApiDocument): string[] {
  const paths = collectPaths(openApi);
  const operations = collectOperations(openApi);
  const violations = [];
  const literalPattern = /['"`](\/api\/v1[^'"`]*)['"`]/g;
  const operationPattern = /(?:apiPath|operationPath)\(\s*['"]([A-Za-z0-9_]+)['"]/g;
  for (const dir of SCAN_DIRS) {
    for (const file of walkFiles(path.join(REPO_ROOT, dir))) {
      const relative = path.relative(REPO_ROOT, file);
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(literalPattern)) {
        const literal = normalizeLiteralPath(match[1]);
        const known = paths.has(literal) || paths.has(match[1].replace(/[?#].*$/, ''));
        if (!known) violations.push(`${relative}: 路径不在契约中：${match[1]}`);
      }
      for (const match of source.matchAll(operationPattern)) {
        if (!operations.has(match[1])) violations.push(`${relative}: 操作不在契约中：${match[1]}`);
      }
    }
  }
  return violations;
}

function scanGenerated(openApi: OpenApiDocument, typesSource: string): string[] {
  const violations = [];
  if (!typesSource.includes('export const API_OPERATIONS'))
    violations.push('generated.ts 缺少 API_OPERATIONS');
  if (!typesSource.includes('export const API_PATHS'))
    violations.push('generated.ts 缺少 API_PATHS');
  if (Object.hasOwn(openApi, 'servers')) violations.push('openapi.json 不得包含 servers');
  const source = JSON.stringify(openApi);
  if (SECRET_PATTERNS.some((pattern) => pattern.test(source)))
    violations.push('openapi.json 含疑似密钥模式');
  if (SECRET_PATTERNS.some((pattern) => pattern.test(typesSource)))
    violations.push('generated.ts 含疑似密钥模式');
  if (!Object.keys(openApi.paths ?? {}).length) violations.push('openapi.json 路径为空');
  return violations;
}

function main() {
  let activeTempDir: string | null = null;
  const uninstallSignals = installSignalCleanup(() => {
    if (activeTempDir) removeOwnedTempDir(activeTempDir, { prefix: CONTRACT_TEMP_PREFIX });
  });
  const temp = generateToTemp();
  activeTempDir = temp.dir;
  try {
    const violations = compareCommitted(temp);
    const openApi = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, OPENAPI_REL), 'utf8'));
    const typesSource = fs.readFileSync(path.join(REPO_ROOT, TYPES_REL), 'utf8');
    violations.push(...scanGenerated(openApi, typesSource));
    violations.push(...scanCalls(openApi));
    if (violations.length) {
      fail(`发现 ${violations.length} 个契约问题`, violations.slice(0, 50));
      return;
    }
    const operations = collectOperations(openApi);
    console.log(
      `[contract:check] 通过：${Object.keys(openApi.paths ?? {}).length} 路径 / ${operations.size} 操作；生成物与前端调用一致`,
    );
  } finally {
    removeOwnedTempDir(temp.dir, { prefix: CONTRACT_TEMP_PREFIX });
    activeTempDir = null;
    uninstallSignals();
  }
}

try {
  main();
} catch (error) {
  fail(`执行失败：${error instanceof Error ? error.message : String(error)}`);
}
