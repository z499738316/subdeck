/*
 * 契约 registry 加载器：支持 index.js 与 index.ts 两种入口。
 * - 优先 index.ts（全量 TS 迁移批次 7 改名后仍可用），否则 index.js。
 * - 用 Node 26 类型剥离 + 模块解析钩子把相对 .js 说明符映射到存在的 .ts；
 *   入口是 .js 时其传递依赖也可能是已迁移的 .ts（批次 6a 起 b5a 契约 import quota.ts），
 *   因此钩子始终注册；遇到不可剥离语法或其他无法解析的 TS import 时明确抛错，不静默跳过。
 * - 不读取环境变量、不写文件；只打印仓库相对路径由调用方负责。
 */
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REGISTRY_DIR = 'src/http/fastify/contracts';

export type ContractSchema = {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  items?: ContractSchema;
  properties?: Record<string, ContractSchema>;
  required?: string[];
  additionalProperties?: boolean | ContractSchema;
};

export type ContractRouteSuccess = {
  status: number;
  schema?: string | null;
  contentType?: string;
};

/** AI 暴露声明：能力对象或严格布尔 false（与路由 config.ai 同形）。 */
export type ContractRouteAi =
  | {
      tool: string;
      description: string;
      risk: string;
      elevated?: boolean;
      inputSchema?: Record<string, unknown>;
    }
  | false;

export type ContractRoute = {
  method: string;
  path: string;
  operationId: string;
  summary: string;
  params?: string;
  query?: string;
  body?: string;
  success: ContractRouteSuccess;
  errors?: number[];
  /** AI 暴露声明（Phase 1 批次 1 起必填；缺失由 contract:check A1 报错）。 */
  ai?: ContractRouteAi;
  /** 不暴露理由（ai === false 时必填，≥8 字）。 */
  aiReason?: string;
  /** 认证声明镜像：仅公开认证端点显式 false（对应运行期路由 config.auth === false）；缺省受保护。 */
  auth?: boolean;
};

export type ContractRegistry = {
  API_ROUTES: ContractRoute[];
  API_SCHEMAS: Record<string, ContractSchema>;
};

export function resolveRegistryFile(root: string = process.cwd()): string {
  const dir = path.join(root, REGISTRY_DIR);
  for (const name of ['index.ts', 'index.js']) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) return file;
  }
  throw new Error(`缺少契约 registry：${REGISTRY_DIR}/index.ts 或 index.js`);
}

function resolveTsSpecifier(specifier: string, parentURL: string): string | null {
  if (!specifier.startsWith('.') || !specifier.endsWith('.js')) return null;
  const target = new URL(specifier, parentURL);
  const candidate = new URL(`${target.href.slice(0, -3)}.ts`);
  try {
    if (fs.statSync(fileURLToPath(candidate)).isFile()) return candidate.href;
  } catch {
    return null;
  }
  return null;
}

/**
 * 注册 .js → .ts 说明符解析钩子（Node 26 类型剥离）。
 * 供 check.ts 等需要静态 import src/**.ts（其传递依赖以 .js 书写）的脚本复用；
 * loadContractRegistry 内部也使用同一注册。
 */
export function registerTypeScriptResolution() {
  if (typeof registerHooks !== 'function') {
    throw new Error('当前 Node 不支持 module.registerHooks，无法加载 .ts 契约 registry');
  }
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const mapped = context.parentURL ? resolveTsSpecifier(specifier, context.parentURL) : null;
      if (mapped) return { url: mapped, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
}

function errorReason(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    if ('code' in error && error.code) return String(error.code);
    if ('message' in error && error.message) return String(error.message);
  }
  return '未知错误';
}

export async function loadContractRegistry(
  root: string = process.cwd(),
): Promise<ContractRegistry> {
  const file = resolveRegistryFile(root);
  const relative = path.relative(root, file).split(path.sep).join('/');
  registerTypeScriptResolution();
  let module;
  try {
    module = await import(pathToFileURL(file).href);
  } catch (error) {
    const reason = errorReason(error);
    throw new Error(`无法加载契约 registry ${relative}：${reason}`, { cause: error });
  }
  if (
    !Array.isArray(module.API_ROUTES) ||
    typeof module.API_SCHEMAS !== 'object' ||
    !module.API_SCHEMAS
  ) {
    throw new Error(`契约 registry ${relative} 缺少 API_ROUTES/API_SCHEMAS`);
  }
  return { API_ROUTES: module.API_ROUTES, API_SCHEMAS: module.API_SCHEMAS };
}
