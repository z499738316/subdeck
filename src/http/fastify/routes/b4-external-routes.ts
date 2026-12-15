import fs from 'node:fs';
import { resolveClientIp } from '../../../infra/client-ip.js';
import { DEFAULT_PING_TARGET } from '../../../modules/monitor-hosts/install-command.js';
import {
  buildInstallBootstrap,
  normalizeAccessBase,
} from '../../../modules/monitor-hosts/install-script.js';
import { installLinkIdFromPath } from '../../../modules/b4/install-links/store.js';
import { sendStatusPageNotFound } from '../../../modules/monitor-services/public-status-page.js';
import {
  externalBaseHeaders,
  logInternalError,
  sendInternalErrorExternal,
  sendJsonOld,
  sendTextExternal,
  wrapStatusPageResponse,
} from './b4-external-helpers.js';

/*
 * 3.0-B4 外部冻结面（逐方法显式注册；不得被根级 guards/errors/notFound 改写）。
 *
 * 4.1.0 起只注册新路径：/api/v1/host/report、/api/v1/host/agent、/install、/status。
 * 旧 /api/host/*、/i、/status-page 不再注册（统一 404，不消耗短链/不渲染状态页）。
 * 路由只做协议分发；业务顺序在注入的 service 内。所有响应直接写 reply.raw，
 * 路由级 onRequest 在 body 解析前 hijack，保证 report 的“校验前不读 body”
 * 与 /install、/status 非读方法不解析 body。
 */

const EXTERNAL_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/**
 * 429 秒数 seam：上报服务与安装短链限流在生产路径恒提供整数秒
 * （服务层 Math.max(1, Math.ceil(...))）；缺失时 fail-closed 抛 TypeError（不可达）。
 */
function retryAfterHeader(seconds: number | undefined): string {
  if (seconds === undefined) throw new TypeError('retryAfterSec 缺失');
  return String(Math.max(1, Math.ceil(seconds)));
}

/** 原始请求 seam（resolveClientIp / report 服务 / status 渲染器所需成员）。 */
interface RawRequestLike {
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string; [key: symbol]: unknown };
  connection?: { remoteAddress?: string };
}

/** 原始响应 seam：writeHead/end/destroy + 流式写入。 */
interface RawResponseLike extends NodeJS.WritableStream {
  headersSent?: boolean;
  writeHead(status: number, headers?: Record<string, unknown>): unknown;
  destroy(error?: unknown): unknown;
}

/** Fastify 请求 seam：外部面只读取 method/params/raw/id。 */
interface ExternalRequest {
  method?: string;
  id?: unknown;
  params?: Record<string, string>;
  raw: RawRequestLike;
}

/** Fastify reply seam：hijack 后直接写原始 res。 */
interface ExternalReply {
  raw: RawResponseLike;
  hijack(): void;
}

type RawHandler = (request: ExternalRequest, reply: ExternalReply) => unknown;

/** Fastify app seam（只声明 route 注册）。 */
interface ExternalApp {
  route(options: {
    method: unknown;
    url: string;
    config: Record<string, unknown>;
    handler: RawHandler;
    onRequest: RawHandler;
  }): unknown;
}

/** 安装短链兑换结果 seam。 */
interface RedeemedLike {
  ok: unknown;
  reason?: unknown;
  hostId?: unknown;
  baseUrl?: unknown;
}

/** 外部面服务 seam（由组合根注入）。 */
interface B4ExternalContext {
  b4: {
    report: {
      process(raw: RawRequestLike): Promise<{
        status: number;
        upgrade?: unknown;
        retryAfterSec?: number;
        message?: string;
      }>;
    };
    agentAssets: {
      open(
        version: unknown,
        file: unknown,
      ): { contentType: string; size: number; cacheControl: string; filePath: string } | null;
    };
    installLinkLimiter: {
      consume(ip: string): { allowed: unknown; retryAfterSec?: number };
    };
    installLinks: { redeemInstallLink(id: string): RedeemedLike };
    hosts: {
      store: { findHostRowById(id: unknown): unknown };
      tokens: { reveal(row: unknown): unknown };
    };
    agentVersion: string;
    statusPageRenderer(
      raw: RawRequestLike,
      response: unknown,
      pathname: string,
      searchParams: URLSearchParams,
    ): Promise<unknown>;
  };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  internalErrorSink?: unknown;
}

function registerRawRoute(
  app: ExternalApp,
  methods: string | string[],
  url: string,
  handler: RawHandler,
  internalErrorSink?: unknown,
) {
  app.route({
    method: methods,
    url,
    config: { auth: false, external: true },
    handler: async () => {},
    onRequest: async (request, reply) => {
      reply.hijack();
      try {
        await handler(request, reply);
      } catch (err) {
        logInternalError(internalErrorSink, err as Parameters<typeof logInternalError>[1], request);
        sendInternalErrorExternal(request, reply.raw);
      }
    },
  });
}

async function handleReport(
  request: ExternalRequest,
  reply: ExternalReply,
  b4: B4ExternalContext['b4'],
  context: B4ExternalContext,
) {
  const raw = reply.raw;
  if (String(request.method).toUpperCase() !== 'POST') {
    sendJsonOld(request, raw, 405, { error: { message: '仅支持 POST' } }, { Allow: 'POST' });
    return;
  }
  const result = await b4.report.process(request.raw);
  if (result.status === 200) {
    sendJsonOld(
      request,
      raw,
      200,
      result.upgrade ? { ok: true, upgrade: result.upgrade } : { ok: true },
    );
    return;
  }
  const headers: Record<string, unknown> = {};
  if (result.status === 429) {
    headers['Retry-After'] = retryAfterHeader(result.retryAfterSec);
  }
  if (result.status >= 500) {
    const error = Object.assign(new Error('主机上报处理失败'), { name: 'HostReportError' });
    logInternalError(context.internalErrorSink, error, request);
  }
  const message = result.message || (result.status === 401 ? '主机凭据无效' : '服务器内部错误');
  sendJsonOld(request, raw, result.status, { error: { message } }, headers);
}

function handleAgentAsset(
  request: ExternalRequest,
  reply: ExternalReply,
  b4: B4ExternalContext['b4'],
) {
  const raw = reply.raw;
  const method = String(request.method).toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    // 旧实现对非 GET/HEAD 命中 /api 缺省 404 JSON；保持状态与体形状。
    sendJsonOld(request, raw, 404, { error: { message: '接口不存在' } });
    return;
  }
  const asset = b4.agentAssets.open(request.params?.version, request.params?.file);
  if (!asset) {
    sendTextExternal(request, raw, 404, 'Not Found');
    return;
  }
  raw.writeHead(200, {
    ...externalBaseHeaders(request),
    'Content-Type': asset.contentType,
    'Content-Length': asset.size,
    'Cache-Control': asset.cacheControl,
  });
  if (method === 'HEAD') {
    raw.end();
    return;
  }
  const stream = fs.createReadStream(asset.filePath);
  stream.on('error', () => {
    try {
      raw.destroy();
    } catch {
      /* 连接已断开 */
    }
  });
  stream.pipe(raw);
}

function handleAgentNotFound(request: ExternalRequest, reply: ExternalReply) {
  sendTextExternal(request, reply.raw, 404, 'Not Found');
}

function handleReportNotFound(request: ExternalRequest, reply: ExternalReply) {
  sendJsonOld(request, reply.raw, 404, { error: { message: '接口不存在' } });
}

function auditRedeem(context: B4ExternalContext, request: ExternalRequest, redeemed: RedeemedLike) {
  if (!redeemed.ok && redeemed.reason === 'not_found') return;
  if (!context.auditWriter) return;
  try {
    context.auditWriter.write({
      action: 'host.install_link.redeem',
      targetType: 'host',
      targetId: redeemed.ok ? redeemed.hostId : null,
      targetName: '',
      detail: { result: redeemed.ok ? 'success' : redeemed.reason },
      requestId: request.id || '',
    });
  } catch {
    /* 审计失败不影响公开响应 */
  }
}

async function handleInstallLink(
  request: ExternalRequest,
  reply: ExternalReply,
  b4: B4ExternalContext['b4'],
  context: B4ExternalContext,
) {
  const raw = reply.raw;
  if (String(request.method).toUpperCase() !== 'GET') {
    sendTextExternal(request, raw, 405, 'Method Not Allowed', { Allow: 'GET' });
    return;
  }
  const limited = b4.installLinkLimiter.consume(resolveClientIp(request.raw));
  if (!limited.allowed) {
    sendTextExternal(request, raw, 429, '请求过于频繁，请稍后重试', {
      'Retry-After': retryAfterHeader(limited.retryAfterSec),
    });
    return;
  }
  let pathname: string;
  try {
    pathname = new URL(String(request.raw.url || '/'), 'http://localhost').pathname;
  } catch {
    pathname = String(request.raw.url || '/').split('?')[0];
  }
  const id = installLinkIdFromPath(pathname);
  if (!id) {
    sendTextExternal(request, raw, 404, 'Not Found');
    return;
  }
  const redeemed = b4.installLinks.redeemInstallLink(id);
  if (!redeemed.ok) {
    auditRedeem(context, request, redeemed);
    sendTextExternal(request, raw, 404, 'Not Found');
    return;
  }
  let script: unknown;
  try {
    const row = b4.hosts.store.findHostRowById(redeemed.hostId);
    if (!row) throw new Error('host missing');
    script = buildInstallBootstrap({
      base: normalizeAccessBase(redeemed.baseUrl),
      token: b4.hosts.tokens.reveal(row),
      version: b4.agentVersion,
      pingTarget: DEFAULT_PING_TARGET,
    });
  } catch {
    // 链接已消费但脚本无法生成时照旧 404；成功审计只在脚本生成后写。
    sendTextExternal(request, raw, 404, 'Not Found');
    return;
  }
  auditRedeem(context, request, redeemed);
  sendTextExternal(request, raw, 200, script, {
    'Content-Type': 'text/x-shellscript; charset=utf-8',
  });
}

/** 导出给单测直接覆盖 URL 解析兜底（正常请求由下方注册的逐方法路由进入）。 */
export async function handleStatusPage(
  request: ExternalRequest,
  reply: ExternalReply,
  b4: B4ExternalContext['b4'],
) {
  const rawRequest = request.raw;
  const response = wrapStatusPageResponse(request, reply.raw);
  let url: URL;
  try {
    url = new URL(String(rawRequest.url || '/'), 'http://localhost');
  } catch {
    // 异常 URL 兜底也走同一包装层，保持 404 与全局安全头逐字节一致。
    sendStatusPageNotFound(rawRequest, response);
    return;
  }
  await b4.statusPageRenderer(rawRequest, response, url.pathname, url.searchParams);
}

export function registerB4ExternalRoutes(app: ExternalApp, context: B4ExternalContext) {
  const b4 = context.b4;
  const add = (methods: string | string[], url: string, handler: RawHandler) =>
    registerRawRoute(app, methods, url, handler, context.internalErrorSink);
  for (const method of EXTERNAL_METHODS) {
    add(method, '/api/v1/host/report', (request, reply) =>
      handleReport(request, reply, b4, context),
    );
  }
  add(EXTERNAL_METHODS, '/api/v1/host/report/*', handleReportNotFound);

  for (const method of EXTERNAL_METHODS) {
    add(method, '/api/v1/host/agent/:version/:file', (request, reply) =>
      handleAgentAsset(request, reply, b4),
    );
  }
  add(EXTERNAL_METHODS, '/api/v1/host/agent', handleAgentNotFound);
  add(EXTERNAL_METHODS, '/api/v1/host/agent/*', handleAgentNotFound);

  for (const method of EXTERNAL_METHODS) {
    add(method, '/install', (request, reply) => handleInstallLink(request, reply, b4, context));
    add(method, '/install/:id', (request, reply) => handleInstallLink(request, reply, b4, context));
  }
  add(EXTERNAL_METHODS, '/install/*', (request, reply) =>
    handleInstallLink(request, reply, b4, context),
  );

  for (const method of EXTERNAL_METHODS) {
    add(method, '/status', (request, reply) => handleStatusPage(request, reply, b4));
    add(method, '/status/:slug', (request, reply) => handleStatusPage(request, reply, b4));
  }
  add(EXTERNAL_METHODS, '/status/*', (request, reply) => handleStatusPage(request, reply, b4));
}
