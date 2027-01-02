#!/usr/bin/env node
/*
 * 3.0 契约生成器（B1）：JSON Schema registry -> OpenAPI 3.1 -> 前端 TypeScript 类型。
 * 只读取 package.json、registry 与刚写出的 OpenAPI 文件；
 * 不读环境变量/数据库/网络，不输出时间戳、随机值或 servers 绝对域名，两次生成逐字节一致。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import type { Options as PrettierOptions } from 'prettier';
import { loadContractRegistry } from './load-registry.ts';
import type { ContractRoute, ContractRouteSuccess, ContractSchema } from './load-registry.ts';
import { API_REFERENCE_REL, renderApiReference } from '../lib/api-reference.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// 契约 registry 可能是 index.js（当前）或 index.ts（批次 7 改名后）；无法处理时明确失败。
const { API_ROUTES, API_SCHEMAS } = await loadContractRegistry(REPO_ROOT);
// 非路由能力声明（N1）：在 .js→.ts 解析钩子注册之后动态加载（静态 import 会先于钩子解析）。
const { nonRouteCapabilityInputs } =
  await import('../../src/modules/ai-workbench/declaration-non-route.js');
// PAT 策略模块（src/**，单一实现）：Cookie-only 等路由级认证要求与运行期共用同一判定。
const { isCookieOnlyRoute } = await import('../../src/modules/auth/pat/policy.js');
const OPENAPI_REL_PATH = 'contracts/openapi.json';
const TYPES_REL_PATH = 'web/src/lib/contracts/generated.ts';
const API_TITLE = 'Subdeck API (v1)';
const JSON_INDENT = 2;

const TYPES_HEADER = `/*
 * 此文件由 contracts/openapi.json 自动生成，请勿手动修改。
 * 重新生成：npm run contract:generate
 */`;

const OPERATIONS_HEADER = `/*
 * 此文件由 contracts/openapi.json 自动生成，请勿手动修改。
 * 重新生成：npm run contract:generate
 * 路径/操作常量供 web/src/lib/api 使用；禁止在页面手写管理 API 路径。
 */`;

const ERROR_DESCRIPTIONS: Record<number, string> = {
  400: '请求格式错误',
  403: '来源校验或权限失败',
  405: '方法不被允许（带 Allow）',
  409: '状态冲突',
  413: '请求体过大',
  415: '不支持的内容类型',
  422: '参数校验失败',
  429: '请求过于频繁（Retry-After 只在响应头）',
  502: '上游服务错误（固定安全文案）',
  504: '上游服务超时（固定安全文案）',
  500: '服务器内部错误',
};

type RefSchema = { $ref: string };

type ParameterSpec = {
  name: string;
  in: string;
  required: boolean;
  schema: ContractSchema;
};

type ResponseSpec = {
  description: string;
  content?: Record<string, unknown>;
  headers?: unknown;
};

type SecurityRequirement = Record<string, string[]>;

type OperationSpec = {
  operationId: string;
  summary: string;
  security: SecurityRequirement[];
  responses: Record<string, ResponseSpec>;
  parameters?: ParameterSpec[];
  requestBody?: { required: boolean; content: Record<string, unknown> };
  /** AI 暴露声明扩展字段：路由 config.ai 的契约侧镜像（事实来源仍是路由声明）。 */
  'x-ai'?: unknown;
  'x-ai-reason'?: string;
};

function buildSecurity(route: ContractRoute): SecurityRequirement[] {
  if (route.auth === false) return [];
  if (isCookieOnlyRoute(route.path, route.method)) return [{ sessionCookie: [] }];
  return [{ sessionCookie: [] }, { patBearer: [] }];
}

type OpenApiDocument = {
  paths?: Record<string, Record<string, OperationSpec | undefined>>;
  components?: { schemas?: Record<string, ContractSchema> };
};

type OutputFiles = {
  openApiFile: string;
  typesFile: string;
  apiReferenceFile: string;
};

function schemaRef(name: string): RefSchema {
  return { $ref: `#/components/schemas/${name}` };
}

function jsonContent(schema: RefSchema): { 'application/json': { schema: RefSchema } } {
  return { 'application/json': { schema } };
}

// 路径参数/查询参数直接取 registry 中对象 schema 的属性，保证与运行期校验同源。
function buildParameters(route: ContractRoute): ParameterSpec[] {
  const parameters: ParameterSpec[] = [];
  if (route.params) parameters.push(...buildPropertyParameters(route.params, 'path'));
  if (route.query) parameters.push(...buildPropertyParameters(route.query, 'query'));
  return parameters;
}

function buildPropertyParameters(componentName: string, location: string): ParameterSpec[] {
  const schema: ContractSchema = API_SCHEMAS[componentName];
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties ?? {}).map(([name, property]) => ({
    name,
    in: location,
    required: location === 'path' ? true : required.has(name),
    schema: property,
  }));
}

function successResponse(success: ContractRouteSuccess): ResponseSpec {
  const description =
    success.status === 201 ? '已创建' : success.status === 202 ? '已接受' : '成功';
  if (success.contentType) {
    return {
      description,
      content: {
        [success.contentType]: {
          schema: success.schema ? schemaRef(success.schema) : { type: 'string' },
        },
      },
    };
  }
  if (!success.schema) return { description, headers: undefined };
  return { description, content: jsonContent(schemaRef(success.schema)) };
}

function errorResponse(status: number): ResponseSpec {
  return {
    description: ERROR_DESCRIPTIONS[status] || '错误响应',
    content: jsonContent(schemaRef('ApiError')),
  };
}

function buildResponses(route: ContractRoute): Record<string, ResponseSpec> {
  const responses: Record<string, ResponseSpec> = {
    [route.success.status]: successResponse(route.success),
  };
  for (const status of route.errors ?? []) responses[status] = errorResponse(status);
  return responses;
}

function buildOperation(route: ContractRoute): OperationSpec {
  const operation: OperationSpec = {
    operationId: route.operationId,
    summary: route.summary,
    security: buildSecurity(route),
    responses: buildResponses(route),
  };
  const parameters = buildParameters(route);
  if (parameters.length > 0) operation.parameters = parameters;
  if (route.body) {
    operation.requestBody = {
      required: true,
      content: jsonContent(schemaRef(route.body)),
    };
  }
  if (route.ai !== undefined) {
    operation['x-ai'] = route.ai;
    if (route.aiReason !== undefined) operation['x-ai-reason'] = route.aiReason;
  }
  return operation;
}

function toOpenApiPath(routePath: string): string {
  return routePath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function buildPaths(): Record<string, Record<string, OperationSpec>> {
  const paths: Record<string, Record<string, OperationSpec>> = {};
  for (const route of API_ROUTES) {
    const openApiPath = toOpenApiPath(route.path);
    paths[openApiPath] ??= {};
    paths[openApiPath][route.method.toLowerCase()] = buildOperation(route);
  }
  return paths;
}

function readPackageVersion(): string {
  const source = fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8');
  return JSON.parse(source).version;
}

function buildOpenApiDocument() {
  return {
    openapi: '3.1.0',
    info: {
      title: API_TITLE,
      version: readPackageVersion(),
      description:
        '管理 API 默认使用管理员 Cookie 会话；受保护 /api/v1 路由也接受 Authorization 请求头携带 pat_ 前缀的访问令牌。出现 Authorization 头即进入 PAT 通道，无效/过期/吊销统一 401 且不回落 Cookie；PAT 不用于公开端点。各操作以 security 声明认证要求：公开认证端点无认证（security: []），Cookie-only 路由仅 sessionCookie，其余路由允许 sessionCookie 或 patBearer。',
    },
    security: [{ sessionCookie: [] }, { patBearer: [] }],
    // 非路由能力声明扩展（Phase 2 批 1，N1 甲方案）：无路由承载、只经提案执行链的写
    // 提案工具声明随契约进入公开树——门禁数据源仍是已提交契约（compareCommitted 逐字节
    // 比对 + scanGenerated 密钥扫描 + scanAiExposure 同一规则校验）。
    'x-ai-non-route-capabilities': nonRouteCapabilityInputs().map((entry) => ({
      operationId: entry.operationId,
      method: entry.method,
      path: entry.path,
      ai: entry.ai,
      'ai-reason': entry.aiReason,
    })),
    paths: buildPaths(),
    components: {
      schemas: API_SCHEMAS,
      securitySchemes: {
        patBearer: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'PAT',
          description:
            '管理 API 访问令牌（pat_ 前缀 + 48 位 base62）；只读令牌仅允许 GET/HEAD，所有 PAT 禁止备份导出、secrets reveal、token/访问密钥创建轮换删除、主机安装资产、改密与 2FA、令牌管理。',
        },
        sessionCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: 'cd_session',
          description: '管理员登录会话（CSRF/Origin 校验保持不变）。',
        },
      },
    },
  };
}

function renderLiteral(value: unknown): string {
  if (typeof value === 'string') {
    return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
  }
  return JSON.stringify(value);
}

function renderSingleType(schema: ContractSchema, type: string | undefined): string {
  if (type === 'array') return `Array<${renderType(schema.items)}>`;
  if (type === 'object' || (type === undefined && schema.properties))
    return renderObjectType(schema);
  switch (type) {
    case 'string':
      return 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    default:
      return 'unknown';
  }
}

function renderType(schema: ContractSchema | undefined): string {
  if (!schema || typeof schema !== 'object') return 'unknown';
  if (schema.$ref) {
    const parts = schema.$ref.split('/');
    return parts[parts.length - 1];
  }
  if (Object.hasOwn(schema, 'const')) return renderLiteral(schema.const);
  if (Array.isArray(schema.enum)) {
    const literal = schema.enum.map(renderLiteral).join(' | ');
    return Array.isArray(schema.type) && schema.type.includes('null')
      ? `${literal} | null`
      : literal;
  }
  if (Array.isArray(schema.type)) {
    return schema.type.map((type) => renderSingleType(schema, type)).join(' | ');
  }
  return renderSingleType(schema, schema.type);
}

function renderObjectType(schema: ContractSchema): string {
  const required = new Set(schema.required ?? []);
  const properties = Object.entries(schema.properties ?? {}).map(([name, property]) => {
    const optional = required.has(name) ? '' : '?';
    return `${name}${optional}: ${renderType(property)};`;
  });
  if (properties.length) return `{ ${properties.join(' ')} }`;
  if (schema.additionalProperties === true) return 'Record<string, unknown>';
  if (
    schema.additionalProperties &&
    typeof schema.additionalProperties === 'object' &&
    !Array.isArray(schema.additionalProperties)
  ) {
    return `Record<string, ${renderType(schema.additionalProperties)}>`;
  }
  return 'Record<string, never>';
}

function renderNamedType(name: string, schema: ContractSchema): string {
  return `export type ${name} = ${renderType(schema)};`;
}

// 从已写出的 OpenAPI 文档生成路径/操作常量（operationId 排序，保证两次生成逐字节一致）。
function collectOperations(openApi: OpenApiDocument) {
  const operations: Array<{ operationId: string; method: string; path: string }> = [];
  for (const [path, item] of Object.entries(openApi.paths ?? {})) {
    for (const [method, operation] of Object.entries(item ?? {})) {
      if (!operation || typeof operation !== 'object') continue;
      const operationId = operation.operationId;
      if (typeof operationId !== 'string' || !operationId) continue;
      operations.push({ operationId, method: method.toUpperCase(), path });
    }
  }
  return operations.sort((left, right) => left.operationId.localeCompare(right.operationId));
}

function renderOperationsDocument(openApi: OpenApiDocument): string {
  const operations = collectOperations(openApi);
  const pathLines = operations.map((op) => `  '${op.operationId}': '${op.path}',`);
  const operationLines = operations.map(
    (op) => `  '${op.operationId}': { method: '${op.method}', path: '${op.path}' },`,
  );
  return [
    OPERATIONS_HEADER,
    `export const API_PATHS = {\n${pathLines.join('\n')}\n} as const;`,
    `export const API_OPERATIONS = {\n${operationLines.join('\n')}\n} as const;`,
    'export type ApiOperationId = keyof typeof API_OPERATIONS;',
  ].join('\n');
}

// 只消费已写出的 OpenAPI 文档，确保链路是 OpenAPI -> TypeScript 而不是直接读 registry。
// 单文件输出；类型别名配合 .prettierrc.json 对该生成物的 printWidth override 控制行数。
function renderTypesDocument(openApi: OpenApiDocument): string {
  const schemas = openApi.components?.schemas ?? {};
  const blocks = Object.entries(schemas).map(([name, schema]) => renderNamedType(name, schema));
  return [TYPES_HEADER, ...blocks].join('\n');
}

// 类型与操作常量同文件：生成物单一来源，前端只 import 该文件。
async function renderTypesAndOperations(
  openApi: OpenApiDocument,
  options: PrettierOptions,
): Promise<string> {
  const typeOptions = { ...options, printWidth: 20000 };
  const typesSource = await formatSource(renderTypesDocument(openApi), 'typescript', typeOptions);
  const operationsSource = await formatSource(
    renderOperationsDocument(openApi),
    'typescript',
    typeOptions,
  );
  return `${typesSource}${operationsSource}`;
}

async function loadPrettierOptions(): Promise<PrettierOptions> {
  return (await prettier.resolveConfig(path.join(REPO_ROOT, 'package.json'))) ?? {};
}

async function formatSource(
  source: string,
  parser: PrettierOptions['parser'],
  options: PrettierOptions,
): Promise<string> {
  const formatted = await prettier.format(source, { ...options, parser });
  return formatted.endsWith('\n') ? formatted : `${formatted}\n`;
}

function assertNoSymlinkWritePath(target: string): void {
  const absolute = path.resolve(target);
  let current = path.parse(absolute).root;
  for (const part of absolute.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) {
        throw new Error('路径包含符号链接，拒绝写入');
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('拒绝写入')) throw error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }
}

function writeFileEnsuringDir(file: string, content: string): void {
  assertNoSymlinkWritePath(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  assertNoSymlinkWritePath(file);
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error('目标文件不是普通文件（禁止符号链接）');
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('禁止符号链接')) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  fs.writeFileSync(file, content, 'utf8');
}

async function generateFiles(outputs: OutputFiles): Promise<void> {
  const options = await loadPrettierOptions();
  const document = buildOpenApiDocument();
  const openApiSource = await formatSource(
    JSON.stringify(document, null, JSON_INDENT),
    'json',
    options,
  );
  writeFileEnsuringDir(outputs.openApiFile, openApiSource);

  const writtenOpenApi = JSON.parse(fs.readFileSync(outputs.openApiFile, 'utf8'));
  // 生成物固定单行紧凑类型别名（格式门禁由 .prettierrc.json 的 override 对齐）。
  const typesSource = await renderTypesAndOperations(writtenOpenApi, options);
  writeFileEnsuringDir(outputs.typesFile, typesSource);
  // API 参考只消费已写出的 OpenAPI，输出确定性 Markdown。
  writeFileEnsuringDir(outputs.apiReferenceFile, renderApiReference(writtenOpenApi));
}

function resolveOutputs(args: string[]): OutputFiles {
  if (args.length === 0) {
    return {
      openApiFile: path.join(REPO_ROOT, OPENAPI_REL_PATH),
      typesFile: path.join(REPO_ROOT, TYPES_REL_PATH),
      apiReferenceFile: path.join(REPO_ROOT, API_REFERENCE_REL),
    };
  }
  if (args[0] !== '--out' || !args[1] || args.length > 2) {
    throw new Error('用法：node scripts/contract/generate.ts [--out <目录>]');
  }
  const outDir = path.resolve(args[1]);
  return {
    openApiFile: path.join(outDir, 'openapi.json'),
    typesFile: path.join(outDir, 'generated.ts'),
    apiReferenceFile: path.join(outDir, 'api-reference.md'),
  };
}

async function main() {
  const outputs = resolveOutputs(process.argv.slice(2));
  await generateFiles(outputs);
  console.log(
    `已生成 ${path.relative(process.cwd(), outputs.openApiFile)}、${path.relative(process.cwd(), outputs.typesFile)} 与 ${path.relative(process.cwd(), outputs.apiReferenceFile)}`,
  );
}

main().catch((error) => {
  console.error(`契约生成失败：${error.message}`);
  process.exitCode = 1;
});
