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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { API_REFERENCE_REL } from '../lib/api-reference.ts';
import { installSignalCleanup, removeOwnedTempDir } from '../lib/secure-tmp.ts';
import { loadContractRegistry, registerTypeScriptResolution } from './load-registry.ts';
import type { AiExposureOperation } from '../../src/modules/ai-workbench/rules.js';

type AiExposureRules = {
  collectAiExposureViolations: (operations: readonly AiExposureOperation[]) => string[];
  collectNonRouteCapabilityViolations: (
    entries: readonly NonRouteCapabilityInput[],
    routeCapabilities: readonly { operationId: string; tool: string }[],
  ) => string[];
  openApiPathShape: (path: string) => string;
};
type NonRouteCapabilityInput = {
  operationId: string;
  method: string;
  path: string;
  ai: unknown;
  aiReason?: unknown;
};

// AI 暴露规则模块（src/**，单一实现）：以 .js 说明符动态导入——
// 直跑（node scripts/...）由 registerTypeScriptResolution 钩子映射到 .ts，
// 测试 dist-loader 把同一说明符映射到 dist 产物。
// 这里不顶层 await：加载失败统一在 main() 内抛出，由调用方 catch → fail()
// 输出明确错误并保持退出码 1（不静默跳过，安全 prep T2-04）。
// 先挂空 catch：仅 import 本模块而不调用 main 的调用方（如测试）不会遭遇未处理的拒绝。
registerTypeScriptResolution();
const aiExposureRulesPromise: Promise<AiExposureRules> =
  import('../../src/modules/ai-workbench/rules.js');
aiExposureRulesPromise.catch(() => {});
type PatPolicy = { isCookieOnlyRoute: (routeUrl: unknown, method: unknown) => boolean };
const patPolicyPromise: Promise<PatPolicy> = import('../../src/modules/auth/pat/policy.js');
patPolicyPromise.catch(() => {});

async function loadPatPolicy(): Promise<PatPolicy> {
  try {
    return await patPolicyPromise;
  } catch (error) {
    throw new Error(
      `PAT 策略模块加载失败：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/** 规则不可用时抛出带明确前缀的错误（经 fail() 输出，退出码 1）。 */
async function loadAiExposureRules(): Promise<AiExposureRules> {
  try {
    return await aiExposureRulesPromise;
  } catch (error) {
    throw new Error(
      `AI 暴露规则模块加载失败：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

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

export type GeneratedContractFiles = {
  dir: string;
  openapi: Buffer;
  types: Buffer;
  apiReference: Buffer;
};

type OpenApiOperation = {
  operationId?: string;
  'x-ai'?: unknown;
  'x-ai-reason'?: unknown;
  security?: unknown;
};
type OpenApiPathItem = Record<string, OpenApiOperation | null | undefined>;
/** 非路由能力声明扩展条目（N1 甲方案：generate.ts 写入文档顶层，随契约评审）。 */
type NonRouteCapabilityExtension = {
  operationId?: string;
  method?: string;
  path?: string;
  ai?: unknown;
  'ai-reason'?: unknown;
};
type OpenApiDocument = {
  paths?: Record<string, OpenApiPathItem>;
  servers?: unknown;
  security?: unknown;
  'x-ai-non-route-capabilities'?: NonRouteCapabilityExtension[];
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
      apiReference: fs.readFileSync(path.join(dir, 'api-reference.md')),
    };
  } catch (err) {
    removeOwnedTempDir(dir, { prefix: CONTRACT_TEMP_PREFIX });
    throw err;
  }
}

export function compareCommitted(temp: GeneratedContractFiles, root: string = REPO_ROOT): string[] {
  const violations = [];
  const openapiCommitted = fs.readFileSync(path.join(root, OPENAPI_REL));
  const typesCommitted = fs.readFileSync(path.join(root, TYPES_REL));
  if (!openapiCommitted.equals(temp.openapi)) violations.push(`${OPENAPI_REL} 与重新生成不一致`);
  if (!typesCommitted.equals(temp.types)) violations.push(`${TYPES_REL} 与重新生成不一致`);
  const refPath = path.join(root, API_REFERENCE_REL);
  if (!fs.existsSync(refPath)) {
    violations.push(`${API_REFERENCE_REL} 缺失（应由生成器产出并提交）`);
  } else if (!fs.readFileSync(refPath).equals(temp.apiReference)) {
    violations.push(`${API_REFERENCE_REL} 与重新生成不一致（API 参考漂移）`);
  }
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

function scanCalls(openApi: OpenApiDocument, root: string = REPO_ROOT): string[] {
  const paths = collectPaths(openApi);
  const operations = collectOperations(openApi);
  const violations = [];
  const literalPattern = /['"`](\/api\/v1[^'"`]*)['"`]/g;
  const operationPattern = /(?:apiPath|operationPath)\(\s*['"]([A-Za-z0-9_]+)['"]/g;
  for (const dir of SCAN_DIRS) {
    for (const file of walkFiles(path.join(root, dir))) {
      const relative = path.relative(root, file);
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

/*
 * AI 暴露声明检查：对 openapi.json 的每个操作执行 A1–A10 + 安全 prep 补充规则。
 * 规则纯函数只此一份（src/modules/ai-workbench/rules.ts），启动校验复用同一实现；
 * 本检查的数据源是契约 registry（x-ai），对路由侧 config.ai 是盲的——由 npm test 的
 * 「config.ai 与 registry 深度相等」等价性测试与启动期全量校验兜底（安全 prep T2-01 路径甲）。
 * OpenAPI 路径按 PAT 策略同法折叠为 :param 形状后再判定（A8-a / A8-d）。
 */
function scanAiExposure(openApi: OpenApiDocument, rules: AiExposureRules): string[] {
  const { collectAiExposureViolations, collectNonRouteCapabilityViolations, openApiPathShape } =
    rules;
  const operations: AiExposureOperation[] = [];
  const routeCapabilities: Array<{ operationId: string; tool: string }> = [];
  for (const [rawPath, item] of Object.entries(openApi.paths ?? {})) {
    const path = openApiPathShape(rawPath);
    for (const [method, operation] of Object.entries(item ?? {})) {
      if (!operation || typeof operation !== 'object') continue;
      operations.push({
        method: method.toUpperCase(),
        path,
        ai: operation['x-ai'],
        aiReason: operation['x-ai-reason'],
      });
      // MAJ-3 收紧：operationId 对照集合 = registry 全量操作（tool 只取带能力声明的）。
      const ai = operation['x-ai'];
      routeCapabilities.push({
        operationId: String(operation.operationId ?? ''),
        tool:
          ai && typeof ai === 'object' && typeof (ai as { tool?: unknown }).tool === 'string'
            ? (ai as { tool: string }).tool
            : '',
      });
    }
  }
  const violations = collectAiExposureViolations(operations);
  // 非路由能力声明扩展（N1）：与路由声明同一规则实现校验（T1-01 单一规则实现）；
  // 数据源只有已提交契约，缺失扩展由 compareCommitted 的逐字节比对兜底（多一少一即红）。
  violations.push(
    ...collectNonRouteCapabilityViolations(
      (openApi['x-ai-non-route-capabilities'] ?? []).map((entry) => ({
        operationId: String(entry.operationId ?? ''),
        method: String(entry.method ?? ''),
        path: String(entry.path ?? ''),
        ai: entry.ai,
        aiReason: entry['ai-reason'],
      })),
      routeCapabilities,
    ),
  );
  return violations;
}

type SecurityRoute = { operationId?: string; auth?: boolean };
const SECURITY_COOKIE_ONLY = JSON.stringify([{ sessionCookie: [] }]);
const SECURITY_SESSION_OR_PAT = JSON.stringify([{ sessionCookie: [] }, { patBearer: [] }]);

/**
 * 每个操作必须声明与路由策略一致的 security：
 * 公开认证端点（契约 auth:false）[]、Cookie-only 路由仅 sessionCookie、其余 sessionCookie 或 patBearer。
 */
function scanOpenApiSecurity(
  openApi: OpenApiDocument,
  isCookieOnlyRoute: PatPolicy['isCookieOnlyRoute'],
  routes: readonly SecurityRoute[],
): string[] {
  const violations: string[] = [];
  if (JSON.stringify(openApi.security) !== SECURITY_SESSION_OR_PAT) {
    violations.push('openapi.json 根级默认 security 缺失或与策略不一致');
  }
  const publicOperations = new Set(
    routes.filter((route) => route.auth === false).map((route) => String(route.operationId ?? '')),
  );
  const seenPublic = new Set<string>();
  for (const [rawPath, item] of Object.entries(openApi.paths ?? {})) {
    const routePath = rawPath.replace(/\{([A-Za-z0-9_]+)\}/g, ':$1');
    for (const [method, operation] of Object.entries(item ?? {})) {
      if (!operation || typeof operation !== 'object') continue;
      const actual = JSON.stringify(operation.security);
      const label = `${method.toUpperCase()} ${rawPath}`;
      const operationId = String(operation.operationId ?? '');
      if (publicOperations.has(operationId)) {
        seenPublic.add(operationId);
        if (actual !== '[]') violations.push(`${label}: 公开认证端点必须声明 security: []`);
        continue;
      }
      if (actual === '[]') {
        violations.push(`${label}: 非公开认证端点不得声明 security: []`);
        continue;
      }
      if (isCookieOnlyRoute(routePath, method)) {
        if (actual !== SECURITY_COOKIE_ONLY) {
          violations.push(`${label}: Cookie-only 路由只能声明 sessionCookie`);
        }
        continue;
      }
      if (actual !== SECURITY_SESSION_OR_PAT) {
        violations.push(`${label}: 受保护路由必须声明 sessionCookie 或 patBearer`);
      }
    }
  }
  for (const operationId of publicOperations) {
    if (!seenPublic.has(operationId)) {
      violations.push(`公开认证端点 ${operationId} 未出现在 openapi.json`);
    }
  }
  return violations;
}

function scanGenerated(
  openApi: OpenApiDocument,
  typesSource: string,
  apiReferenceSource: Buffer = Buffer.alloc(0),
): string[] {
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
  if (SECRET_PATTERNS.some((pattern) => pattern.test(apiReferenceSource.toString('utf8'))))
    violations.push(`${API_REFERENCE_REL} 含疑似密钥模式`);
  if (
    apiReferenceSource.toString('utf8').includes('http://') ||
    apiReferenceSource.toString('utf8').includes('https://')
  )
    violations.push(`${API_REFERENCE_REL} 不得包含绝对 URL/域名`);
  if (!Object.keys(openApi.paths ?? {}).length) violations.push('openapi.json 路径为空');
  return violations;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let root = REPO_ROOT;
  const rootIndex = argv.indexOf('--root');
  if (rootIndex >= 0) {
    const value = argv[rootIndex + 1];
    if (!value || value.startsWith('--')) {
      fail('用法：node scripts/contract/check.ts [--root <目录>]');
      return 1;
    }
    root = path.resolve(value);
  }
  // 规则先于重新生成加载：规则不可用时不做任何比较，直接以明确错误失败（退出码 1）。
  const aiExposureRules = await loadAiExposureRules();
  const patPolicy = await loadPatPolicy();
  const { API_ROUTES } = await loadContractRegistry(REPO_ROOT);
  let activeTempDir: string | null = null;
  const uninstallSignals = installSignalCleanup(() => {
    if (activeTempDir) removeOwnedTempDir(activeTempDir, { prefix: CONTRACT_TEMP_PREFIX });
  });
  const temp = generateToTemp();
  activeTempDir = temp.dir;
  try {
    const violations = compareCommitted(temp, root);
    const openApi = JSON.parse(fs.readFileSync(path.join(root, OPENAPI_REL), 'utf8'));
    const typesSource = fs.readFileSync(path.join(root, TYPES_REL), 'utf8');
    violations.push(...scanGenerated(openApi, typesSource, temp.apiReference));
    violations.push(...scanAiExposure(openApi, aiExposureRules));
    violations.push(...scanOpenApiSecurity(openApi, patPolicy.isCookieOnlyRoute, API_ROUTES));
    violations.push(...scanCalls(openApi, root));
    if (violations.length) {
      fail(`发现 ${violations.length} 个契约问题`, violations.slice(0, 50));
      return 1;
    }
    const operations = collectOperations(openApi);
    console.log(
      `[contract:check] 通过：${Object.keys(openApi.paths ?? {}).length} 路径 / ${operations.size} 操作；生成物（含 API 参考）与前端调用一致`,
    );
    return 0;
  } finally {
    removeOwnedTempDir(temp.dir, { prefix: CONTRACT_TEMP_PREFIX });
    activeTempDir = null;
    uninstallSignals();
  }
}

const isDirect =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1] as string)).href;
if (isDirect) {
  // 任何失败（含规则模块加载失败）都经 fail() 输出明确错误并保持退出码 1。
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      fail(`执行失败：${error instanceof Error ? error.message : String(error)}`);
    },
  );
}
