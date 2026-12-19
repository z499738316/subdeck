/* L2 插件管理路由公共辅助：请求类型、schema 解析、参数校验与 multipart 读取。 */
import { HttpError } from '../../../infra/errors.js';
import { resolveClientIp } from '../../../infra/client-ip.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { derefSchema } from './b4-route-utils.js';
import { adminUsername } from './audit-helper.js';
import { denyPatRequest } from './pat-cookie-only.js';
import type { PluginHostService } from '../../../modules/plugin-host/service.js';
import type { AuditMeta } from '../../../modules/plugin-host/audit.js';

export type SchemaName = keyof typeof API_SCHEMAS;

export interface RequestLike {
  auth?: { kind?: unknown };
  params: Record<string, string>;
  query: Record<string, unknown>;
  headers?: Record<string, unknown>;
  body?: unknown;
  id?: unknown;
  method?: unknown;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
  parts?: (options?: unknown) => AsyncIterable<MultipartPart>;
}

export interface MultipartPart {
  type: 'file' | 'field';
  fieldname: string;
  filename?: string;
  value?: unknown;
  file?: AsyncIterable<Buffer> & { truncated?: boolean };
}

export interface ReplyLike {
  header(name: string, value: string): ReplyLike;
  type(value: string): ReplyLike;
  code(status: number): ReplyLike;
  send(payload?: unknown): unknown;
}

export interface RouteApp {
  get(
    path: string,
    options: unknown,
    handler: (request: RequestLike, reply: ReplyLike) => unknown,
  ): unknown;
  post(
    path: string,
    options: unknown,
    handler: (request: RequestLike, reply: ReplyLike) => unknown,
  ): unknown;
  put(
    path: string,
    options: unknown,
    handler: (request: RequestLike, reply: ReplyLike) => unknown,
  ): unknown;
  delete(
    path: string,
    options: unknown,
    handler: (request: RequestLike, reply: ReplyLike) => unknown,
  ): unknown;
}

export interface RouteContext {
  services?: { pluginHost?: PluginHostService };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

export const BASE = '/api/v1/extensions/plugins';
export const RATE_HEAVY = Object.freeze({ max: 10, windowMs: 60_000, key: 'ip' });
export const RATE_WRITE = Object.freeze({ max: 30, windowMs: 60_000, key: 'ip' });
export const RATE_TOKEN = Object.freeze({ max: 60, windowMs: 60_000, key: 'ip' });
export const EMPTY_QUERY = { type: 'object', properties: {} };
export const ID_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    id: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,38}[a-z0-9]$', minLength: 2, maxLength: 40 },
  },
};

export function schemaOf(name: SchemaName) {
  return derefSchema(API_SCHEMAS[name]);
}

export function serviceOf(context: RouteContext): PluginHostService {
  const service = context.services?.pluginHost;
  if (!service) throw new Error('pluginHost 服务未装配');
  return service;
}

export function validation(fieldErrors: Array<{ path: string; message: string }>): never {
  throw new HttpError(422, '请求参数校验未通过', { code: 'validation_failed', fieldErrors });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringField(body: Record<string, unknown>, key: string, max = 300): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max) {
    validation([{ path: `body.${key}`, message: '字段格式无效' }]);
  }
  return value;
}

function boolField(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') validation([{ path: `body.${key}`, message: '必须是布尔值' }]);
  return value;
}

function assertKnownGitBody(body: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) validation([{ path: `body.${key}`, message: '不支持的字段' }]);
  }
}

export interface GitBuilt {
  kind: 'git';
  repoUrl: string;
  path?: string;
  ref?: string;
  expectedCommit?: string;
  expectedSha256?: string;
  flags: Record<string, unknown>;
}

export function gitPackageFromBody(body: unknown, options: { requireRepo: boolean }): GitBuilt {
  if (!isObject(body)) validation([{ path: 'body', message: '请求体必须是 JSON 对象' }]);
  const allowed = [
    'sourceKind',
    'repoUrl',
    'path',
    'ref',
    'expectedCommit',
    'expectedSha256',
    'acknowledgeRisk',
    'acknowledgePermissions',
    'preUpgradeBackup',
  ];
  assertKnownGitBody(body, allowed);
  if (body.sourceKind !== undefined && body.sourceKind !== 'git') {
    validation([{ path: 'body.sourceKind', message: 'JSON 请求仅支持 git 来源' }]);
  }
  const repoUrl = stringField(body, 'repoUrl') || '';
  if (options.requireRepo && !repoUrl)
    validation([{ path: 'body.repoUrl', message: '缺少仓库地址' }]);
  const pathValue = stringField(body, 'path', 200);
  const ref = stringField(body, 'ref', 100);
  const expectedCommit = stringField(body, 'expectedCommit', 64);
  const expectedSha256 = stringField(body, 'expectedSha256', 128);
  return {
    kind: 'git',
    repoUrl,
    ...(pathValue !== undefined ? { path: pathValue } : {}),
    ...(ref !== undefined ? { ref } : {}),
    ...(expectedCommit !== undefined ? { expectedCommit } : {}),
    ...(expectedSha256 !== undefined ? { expectedSha256 } : {}),
    flags: {
      acknowledgeRisk: boolField(body, 'acknowledgeRisk'),
      acknowledgePermissions: boolField(body, 'acknowledgePermissions'),
      preUpgradeBackup: boolField(body, 'preUpgradeBackup'),
    },
  };
}

export function parseBoolString(value: unknown, path: string): boolean | undefined {
  if (value === undefined || value === '') return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  validation([{ path, message: '只接受 true 或 false' }]);
}

export async function readMultipart(request: RequestLike, maxBytes = 20 * 1024 * 1024) {
  if (typeof request.parts !== 'function') {
    validation([{ path: 'body', message: '缺少 multipart 解析器' }]);
  }
  const fields: Record<string, string> = {};
  let file: { bytes: Buffer; fileName: string } | null = null;
  let fieldCount = 0;
  try {
    for await (const part of request.parts({
      limits: { fields: 50, files: 1, fileSize: maxBytes + 1 },
    })) {
      if (part.type === 'file') {
        if (part.fieldname !== 'package' || file) {
          validation([{ path: 'package', message: '只允许上传一个 package 文件' }]);
        }
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of part.file || []) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buffer.length;
          if (total > maxBytes) {
            throw new HttpError(413, '插件包超过 20 MiB 上限', { code: 'payload_too_large' });
          }
          chunks.push(buffer);
        }
        file = { bytes: Buffer.concat(chunks), fileName: String(part.filename || '') };
      } else {
        fieldCount += 1;
        if (fieldCount > 50) validation([{ path: 'body', message: '表单字段过多' }]);
        const value = String(part.value ?? '');
        if (value.length > 4096)
          validation([{ path: `body.${part.fieldname}`, message: '字段过长' }]);
        fields[part.fieldname] = value;
      }
    }
  } catch (err) {
    if (
      (err as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE' ||
      (err as { statusCode?: number })?.statusCode === 413
    ) {
      throw new HttpError(413, '插件包超过 20 MiB 上限', { code: 'payload_too_large' });
    }
    throw err;
  }
  return { fields, file };
}

export async function auditMetaOf(context: RouteContext, request: RequestLike): Promise<AuditMeta> {
  const username = await adminUsername(context);
  return {
    username: String(username || ''),
    ip: String(resolveClientIp(request.raw) || ''),
    userAgent: String(request.headers?.['user-agent'] || ''),
    requestId: String(request.id || ''),
  };
}

export { denyPatRequest };
