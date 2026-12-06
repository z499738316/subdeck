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
  sendInternalErrorExternal,
  sendJsonOld,
  sendTextExternal,
  stripDeckPrefix,
  wrapStatusPageResponse,
} from './b4-external-helpers.js';

/*
 * 3.0-B4 外部冻结面（逐方法显式注册；不得被根级 guards/errors/notFound 改写）。
 *
 * 路由只做协议分发；业务顺序在注入的 service 内。所有响应直接写 reply.raw，
 * 路由级 onRequest 在 body 解析前 hijack，保证 report 的“校验前不读 body”
 * 与 /i、/status-page 非读方法不解析 body。
 */

const EXTERNAL_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

function registerRawRoute(app, methods, url, handler) {
  app.route({
    method: methods,
    url,
    config: { auth: false, external: true },
    handler: async () => {},
    onRequest: async (request, reply) => {
      reply.hijack();
      try {
        await handler(request, reply);
      } catch {
        sendInternalErrorExternal(request, reply.raw);
      }
    },
  });
}

async function handleReport(request, reply, b4) {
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
  const headers = {};
  if (result.status === 429) {
    headers['Retry-After'] = String(Math.max(1, Math.ceil(result.retryAfterSec)));
  }
  const message = result.message || (result.status === 401 ? '主机凭据无效' : '服务器内部错误');
  sendJsonOld(request, raw, result.status, { error: { message } }, headers);
}

function handleAgentAsset(request, reply, b4) {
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

function handleAgentNotFound(request, reply) {
  sendTextExternal(request, reply.raw, 404, 'Not Found');
}

function handleReportNotFound(request, reply) {
  sendJsonOld(request, reply.raw, 404, { error: { message: '接口不存在' } });
}

function auditRedeem(context, request, redeemed) {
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

async function handleInstallLink(request, reply, b4, context) {
  const raw = reply.raw;
  if (String(request.method).toUpperCase() !== 'GET') {
    sendTextExternal(request, raw, 405, 'Method Not Allowed', { Allow: 'GET' });
    return;
  }
  const limited = b4.installLinkLimiter.consume(resolveClientIp(request.raw));
  if (!limited.allowed) {
    sendTextExternal(request, raw, 429, '请求过于频繁，请稍后重试', {
      'Retry-After': String(Math.max(1, Math.ceil(limited.retryAfterSec))),
    });
    return;
  }
  let pathname;
  try {
    pathname = new URL(String(request.raw.url || '/'), 'http://localhost').pathname;
  } catch {
    pathname = String(request.raw.url || '/').split('?')[0];
  }
  const id = installLinkIdFromPath(stripDeckPrefix(pathname));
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
  let script;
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
export async function handleStatusPage(request, reply, b4) {
  const rawRequest = request.raw;
  const response = wrapStatusPageResponse(request, reply.raw);
  let url;
  try {
    url = new URL(String(rawRequest.url || '/'), 'http://localhost');
  } catch {
    // 异常 URL 兜底也走同一包装层，保持 404 与全局安全头逐字节一致。
    sendStatusPageNotFound(rawRequest, response);
    return;
  }
  await b4.statusPageRenderer(
    rawRequest,
    response,
    stripDeckPrefix(url.pathname),
    url.searchParams,
  );
}

export function registerB4ExternalRoutes(app, context) {
  const b4 = context.b4;
  for (const base of ['/api/host/report', '/api/v1/host/report']) {
    for (const method of EXTERNAL_METHODS) {
      registerRawRoute(app, method, base, (request, reply) => handleReport(request, reply, b4));
    }
    registerRawRoute(app, EXTERNAL_METHODS, `${base}/*`, handleReportNotFound);
  }

  for (const base of ['/api/host/agent', '/api/v1/host/agent']) {
    for (const method of EXTERNAL_METHODS) {
      registerRawRoute(app, method, `${base}/:version/:file`, (request, reply) =>
        handleAgentAsset(request, reply, b4),
      );
    }
    registerRawRoute(app, EXTERNAL_METHODS, base, handleAgentNotFound);
    registerRawRoute(app, EXTERNAL_METHODS, `${base}/*`, handleAgentNotFound);
  }

  for (const method of EXTERNAL_METHODS) {
    for (const base of ['/i', '/install']) {
      registerRawRoute(app, method, base, (request, reply) =>
        handleInstallLink(request, reply, b4, context),
      );
      registerRawRoute(app, method, `${base}/:id`, (request, reply) =>
        handleInstallLink(request, reply, b4, context),
      );
    }
  }
  for (const base of ['/i', '/install']) {
    registerRawRoute(app, EXTERNAL_METHODS, `${base}/*`, (request, reply) =>
      handleInstallLink(request, reply, b4, context),
    );
  }

  for (const method of EXTERNAL_METHODS) {
    for (const base of ['/status-page', '/status']) {
      registerRawRoute(app, method, base, (request, reply) => handleStatusPage(request, reply, b4));
      registerRawRoute(app, method, `${base}/:slug`, (request, reply) =>
        handleStatusPage(request, reply, b4),
      );
    }
  }
  for (const base of ['/status-page', '/status']) {
    registerRawRoute(app, EXTERNAL_METHODS, `${base}/*`, (request, reply) =>
      handleStatusPage(request, reply, b4),
    );
  }
}
