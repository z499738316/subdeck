import { HttpError } from '../errors.js';
import { VERSION } from '../infra/config.js';
import { errText, moduleLogger } from '../infra/logger.js';
import { sendError, sendText } from './response.js';
import { isDeckPath, serveStatic } from './static.js';

/* 探活：无需鉴权，供容器编排与反向代理区分「进程存活」和「鉴权失败」。 */
function sendHealth(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, {
      allow: 'GET, HEAD',
      'content-type': 'text/plain; charset=utf-8',
    });
    res.end('Method Not Allowed');
    return;
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ status: 'ok', version: VERSION }));
}

async function handleDeckRequest(req, res, deckPath, query, handlers) {
  const { handleApi, statusPage, hostInstallLink } = handlers;
  if (deckPath === '/api' || deckPath.startsWith('/api/')) {
    await handleApi(req, res, deckPath, query);
    return;
  }
  // 公开服务状态页同样挂在部署前缀下；与根路径同一实现。
  if (deckPath === '/status-page' || deckPath.startsWith('/status-page/')) {
    await statusPage(req, res, deckPath, query);
    return;
  }
  // 一次性安装短链接：/deck/i/<id> 与根路径 /i/<id> 共用兑换实现。
  if (deckPath === '/i' || deckPath.startsWith('/i/')) {
    await hostInstallLink(req, res, { pathname: deckPath });
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (serveStatic(req, res, deckPath || '/index.html')) return;
  }
  sendText(res, 404, 'Not Found');
}

// 500 只记错误类型名 + 去 URL、截断的 message，不记整个 err（stack/请求信息）；ctx.logger 可注入（测试用）。
const LOG_MODULE = 'server';
const serverLogger = moduleLogger(LOG_MODULE);

function handleRequestError(res, err, logger = serverLogger) {
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      /* ignore */
    }
    return;
  }
  if (err instanceof HttpError) {
    sendError(res, err.status, err.message, err.extra);
    return;
  }
  moduleLogger(LOG_MODULE, logger).error('未处理的错误', {
    name: typeof err?.name === 'string' ? err.name : 'Error',
    error: errText(err),
  });
  sendError(res, 500, '服务器内部错误');
}

/*
 * 单一 HTTP 入口的顺序：健康检查 → /deck → /cc → /mcp → 公开订阅 → /api → 静态。
 * 顺序是公开契约的一部分，不能重排；/deck 与根路径共享同一套静态资源。
 */
async function routeRequest(ctx, req, res, url) {
  const pathname = url.pathname;
  if (pathname === '/health') {
    sendHealth(req, res);
    return;
  }
  // 1. 工作台固定在同源 /deck 下：登录页、面板静态文件与 API。
  if (isDeckPath(pathname)) {
    const deckPath = pathname === '/deck' ? '/index.html' : pathname.slice('/deck'.length);
    await handleDeckRequest(req, res, deckPath, url.searchParams, {
      handleApi: ctx.handleApi,
      statusPage: ctx.monitorStatusPage,
      hostInstallLink: ctx.hostInstallLink,
    });
    return;
  }
  // 2. AI 模型网关：公开地址，使用聚合自己的访问密钥；支持 POST / OPTIONS。
  if (pathname === '/cc' || pathname.startsWith('/cc/')) {
    if (await ctx.handleAiGateway(req, res, pathname, url.searchParams)) return;
  }
  // 2.5 MCP 网关：/mcp、/mcp/s/<slug>、/mcp/g/<slug>。只接受 Bearer Token。
  if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
    await ctx.handleMcpEndpoint(req, res, pathname);
    return;
  }
  // 2.6 服务监控公开状态页：默认关闭；关闭/错误 token 统一 404（no-store）。
  if (pathname === '/status-page' || pathname.startsWith('/status-page/')) {
    await ctx.monitorStatusPage(req, res, pathname, url.searchParams);
    return;
  }
  // 2.7 一次性主机安装短链接：GET 兑换后即失效；HEAD/其他方法 405 不消耗。
  if (pathname === '/i' || pathname.startsWith('/i/')) {
    await ctx.hostInstallLink(req, res, { pathname });
    return;
  }
  // 3. 已发布的规则集 / TVBox 源 / 聚合订阅始终公开，带 token 的照常校验。
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (await ctx.subscriptionsPublicRoutes.handlePublic(req, res, pathname, url.searchParams)) {
      return;
    }
  }
  // 4. 工作台 API（登录保护）。
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    await ctx.handleApi(req, res, pathname, url.searchParams);
    return;
  }
  // 5. 单入口工作台：登录页与全部管理页面都由同一套静态资源提供。
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (serveStatic(req, res, pathname)) return;
  }
  sendText(res, 404, 'Not Found');
}

export function createRequestHandler(ctx) {
  return async function handleRequest(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');

    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      sendText(res, 400, 'Bad Request');
      return;
    }

    try {
      await routeRequest(ctx, req, res, url);
    } catch (err) {
      handleRequestError(res, err, ctx.logger);
    }
  };
}
