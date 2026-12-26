import { paginationOf, readPagination } from '../../../modules/b3b/pagination.js';
import type { AiCapabilityDeclaration } from '../../../modules/ai-workbench/rules.js';
import { createOfflinePackageStream } from '../../../modules/monitor-hosts/offline-package.js';
import { ROUTES, HOSTS_AI_DECLS } from '../contracts/b4-hosts-routes-contracts.js';
import { isPositiveIdLiteral } from '../contracts/runtime-params.js';
import {
  adminUsername,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
  writeAudit,
} from './b3b-helpers.js';
import { registerContractRoutes } from './b4-route-utils.js';

/*
 * 3.0-B4 hosts 管理路由（只挂根 /api/v1）。
 * 全部 auth:true；写/动作/reveal/下载按 01 §5.6 限流；审计带 request_id。
 */

const RATE_WRITE = { max: 30, windowMs: 60_000, key: 'ip' };
const RATE_SCRIPT = { max: 20, windowMs: 60_000, key: 'ip' };
const RATE_OFFLINE = { max: 5, windowMs: 60_000, key: 'ip' };
const RATE_METRICS = { max: 60, windowMs: 60_000, key: 'ip' };

interface RateLimit {
  max: number;
  windowMs: number;
  key: string;
}

/** 主机行/视图 seam：审计与下载头只读既有字段。 */
interface HostViewLike {
  id: unknown;
  name: unknown;
  [key: string]: unknown;
}

/** 主机服务 seam（本文件只调用这些方法）。 */
interface HostServiceLike {
  list(input: Record<string, unknown> & { page: number; pageSize: number; offset: number }): {
    items: unknown[];
    total: unknown;
    summary: unknown;
    agentLatestVersion: unknown;
    tags?: unknown;
    groups?: unknown;
  };
  create(body: Record<string, unknown>): HostViewLike;
  get(id: number): unknown;
  update(
    id: number,
    body: Record<string, unknown>,
  ): {
    view: HostViewLike;
    fields: unknown;
    autoUpdateChanged?: unknown;
    autoUpdate?: unknown;
  };
  remove(id: number, confirmName: unknown): HostViewLike;
  rotate(id: number): { row: HostViewLike; lastRotatedAt: unknown };
  reveal(id: number): { row: HostViewLike; token: unknown };
  installCommands(id: number, base: unknown): { row: HostViewLike; commands: { version: unknown } };
  installLink(
    id: number,
    base: unknown,
  ): { row: HostViewLike; payload: { version: unknown }; ttlSeconds: unknown };
  installScript(
    id: number,
    base: unknown,
  ): {
    row: HostViewLike;
    filename: string;
    content: string;
  };
  offlinePackageHead(
    id: number,
    base: unknown,
  ): {
    row: HostViewLike;
    filename: string;
    entries?: unknown;
  };
  offlinePackage(
    id: number,
    base: unknown,
  ): Promise<{ row: HostViewLike; filename: string; entries: unknown }>;
  findRow(id: number): unknown;
}

/** 原始响应 seam（离线包流 close/error 与 Buffer 发送所需成员）。 */
interface RawResponseLike extends NodeJS.WritableStream {
  headersSent?: boolean;
  destroy(error?: unknown): unknown;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  query: Record<string, unknown>;
  params: Record<string, string>;
  headers: Record<string, unknown>;
  method?: string;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
}

/** Fastify reply seam（含 headers 批量设置与原始 res）。 */
interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  headers(values: Record<string, unknown>): RouteReply;
  send(payload?: unknown): unknown;
  raw: RawResponseLike;
}

interface RouteContext {
  b4: {
    hosts: HostServiceLike;
    metrics: { hostMetrics(id: number, query: unknown): Promise<unknown> };
    agentVersion: unknown;
  };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

interface HostOperation {
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
  config?: { rateLimit?: RateLimit; ai?: boolean | AiCapabilityDeclaration; aiReason?: string };
  methods?: string[];
  preValidation?: (context: RouteContext) => (request: RouteRequest) => Promise<unknown>;
}

/** Fastify app seam（只声明 route 注册）。 */
interface RouteApp {
  route(options: Record<string, unknown>): unknown;
}

/*
 * 06-decision-01：metrics 先实体存在性（404）再 query 校验（422）。
 * Fastify 的 AJV 校验在 preValidation 之后执行，因此这里提前查实体；
 * 非法 id 不查实体，交给 params schema 返回 422（不改变既有接受集合）。
 */
function metricsPreValidation(context: RouteContext) {
  return async (request: RouteRequest) => {
    const raw = request.params?.id;
    if (!isPositiveIdLiteral(raw)) return;
    context.b4.hosts.findRow(Number(raw));
  };
}

function idOf(request: RouteRequest) {
  return Number(request.params.id);
}

async function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const { page, pageSize, offset } = readPagination(request.query);
  const result = context.b4.hosts.list({ ...request.query, page, pageSize, offset });
  return sendList(reply, result.items, paginationOf({ page, pageSize, total: result.total }), {
    summary: result.summary,
    agentLatestVersion: result.agentLatestVersion,
    tags: result.tags ?? [],
    groups: result.groups ?? [],
  });
}

async function handleCreate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const view = context.b4.hosts.create(request.body || {});
  writeAudit(
    context,
    request,
    'host.create',
    {
      targetType: 'host',
      targetId: view.id,
      targetName: view.name,
      detail: { group: view.group, expiresAt: view.expiresAt, tags: view.tags },
    },
    await adminUsername(context),
  );
  return sendCreated(reply, request, `/api/v1/hosts/${view.id}`, view);
}

async function handleGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  return sendData(reply, context.b4.hosts.get(idOf(request)));
}

async function handleUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b4.hosts.update(idOf(request), request.body || {});
  writeAudit(
    context,
    request,
    'host.update',
    {
      targetType: 'host',
      targetId: result.view.id,
      targetName: result.view.name,
      detail: {
        fields: result.fields,
        expiresAt: result.view.expiresAt,
        tags: result.view.tags,
      },
    },
    await adminUsername(context),
  );
  if (result.autoUpdateChanged) {
    writeAudit(
      context,
      request,
      'host.auto_update',
      {
        targetType: 'host',
        targetId: result.view.id,
        targetName: result.view.name,
        detail: { enabled: result.autoUpdate },
      },
      await adminUsername(context),
    );
  }
  return sendData(reply, result.view);
}

async function handleDelete(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const row = context.b4.hosts.remove(idOf(request), request.query.confirmName);
  writeAudit(
    context,
    request,
    'host.delete',
    { targetType: 'host', targetId: row.id, targetName: row.name, detail: {} },
    await adminUsername(context),
  );
  return sendNoContent(reply);
}

async function handleRotate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b4.hosts.rotate(idOf(request));
  writeAudit(
    context,
    request,
    'host.rotate_token',
    {
      targetType: 'host',
      targetId: result.row.id,
      targetName: result.row.name,
      detail: { lastRotatedAt: result.lastRotatedAt },
    },
    await adminUsername(context),
  );
  return sendData(reply, { lastRotatedAt: result.lastRotatedAt });
}

async function handleReveal(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b4.hosts.reveal(idOf(request));
  writeAudit(
    context,
    request,
    'host.reveal_token',
    { targetType: 'host', targetId: result.row.id, targetName: result.row.name, detail: {} },
    await adminUsername(context),
  );
  return sendData(reply, { token: result.token });
}

async function handleInstallCommand(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const result = context.b4.hosts.installCommands(idOf(request), request.body?.base);
  writeAudit(
    context,
    request,
    'host.install_command',
    {
      targetType: 'host',
      targetId: result.row.id,
      targetName: result.row.name,
      detail: { version: result.commands.version },
    },
    await adminUsername(context),
  );
  return sendData(reply, result.commands);
}

async function handleInstallLink(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b4.hosts.installLink(idOf(request), request.body?.base);
  writeAudit(
    context,
    request,
    'host.install_link',
    {
      targetType: 'host',
      targetId: result.row.id,
      targetName: result.row.name,
      detail: { version: result.payload.version, ttlSeconds: result.ttlSeconds },
    },
    await adminUsername(context),
  );
  return sendData(reply, result.payload);
}

async function handleInstallScript(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const base = request.headers['x-subdeck-base'];
  const result = context.b4.hosts.installScript(idOf(request), base);
  writeAudit(
    context,
    request,
    'host.install_script',
    {
      targetType: 'host',
      targetId: result.row.id,
      targetName: result.row.name,
      detail: { version: context.b4.agentVersion },
    },
    await adminUsername(context),
  );
  reply.code(200).headers({
    'Content-Type': 'text/x-shellscript; charset=utf-8',
    'Content-Disposition': `attachment; filename="${result.filename}"`,
    'Content-Length': String(Buffer.byteLength(result.content)),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.method === 'HEAD') return reply.send();
  return reply.send(Buffer.from(result.content, 'utf8'));
}

async function handleOfflinePackage(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const base = request.headers['x-subdeck-base'];
  const headOnly = request.method === 'HEAD';
  const result = headOnly
    ? context.b4.hosts.offlinePackageHead(idOf(request), base)
    : await context.b4.hosts.offlinePackage(idOf(request), base);
  writeAudit(
    context,
    request,
    'host.offline_package',
    {
      targetType: 'host',
      targetId: result.row.id,
      targetName: result.row.name,
      detail: { version: context.b4.agentVersion },
    },
    await adminUsername(context),
  );
  reply.code(200).headers({
    'Content-Type': 'application/gzip',
    'Content-Disposition': `attachment; filename="${result.filename}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (headOnly) return reply.send();
  const stream = createOfflinePackageStream(result.entries);
  stream.on('error', () => reply.raw.destroy());
  reply.raw.on('close', () => stream.destroy());
  return reply.send(stream);
}

async function handleMetrics(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const payload = await context.b4.metrics.hostMetrics(idOf(request), request.query);
  return sendData(reply, payload);
}

const HOST_OPERATIONS: Record<string, HostOperation> = {
  hostsList: {
    handler: handleList,
    config: {
      ai: HOSTS_AI_DECLS.hostsList.ai,
      aiReason: HOSTS_AI_DECLS.hostsList.aiReason,
    },
  },
  hostsCreate: {
    handler: handleCreate,
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_WRITE,
    },
  },
  hostsGet: {
    handler: handleGet,
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
  },
  hostsUpdate: {
    handler: handleUpdate,
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_WRITE,
    },
  },
  hostsDelete: {
    handler: handleDelete,
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_WRITE,
    },
  },
  hostsRotateToken: {
    handler: handleRotate,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
  },
  hostsRevealToken: {
    handler: handleReveal,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
  },
  hostsInstallCommand: {
    handler: handleInstallCommand,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
  },
  hostsInstallLink: {
    handler: handleInstallLink,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
  },
  hostsInstallScript: {
    handler: handleInstallScript,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_SCRIPT,
    },
    methods: ['GET', 'HEAD'],
  },
  hostsOfflinePackage: {
    handler: handleOfflinePackage,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_OFFLINE,
    },
    methods: ['GET', 'HEAD'],
  },
  hostsMetrics: {
    handler: handleMetrics,
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_METRICS,
    },
    preValidation: metricsPreValidation,
  },
};

function operationsFor(context: RouteContext) {
  return Object.fromEntries(
    Object.entries(HOST_OPERATIONS).map(([key, value]) => [
      key,
      {
        ...value,
        ...(value.preValidation ? { preValidation: value.preValidation(context) } : {}),
        handler: (request: RouteRequest, reply: RouteReply) =>
          value.handler(context, request, reply),
      },
    ]),
  );
}

export function registerB4HostsRoutes(app: RouteApp, context: RouteContext) {
  registerContractRoutes(app, ROUTES, operationsFor(context));
}
