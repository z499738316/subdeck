import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

/*
 * 托管构建后的 Sub-Store 前端（含 ConfigDeck 扩展）。
 *
 * 只监听回环地址：浏览器永远通过 ConfigDeck 的 8787 单一入口访问，
 * 登录校验后由 substore-proxy 代理到这里。设置 SUBSTORE_FRONTEND_DIST 后启用，
 * 未设置时继续使用 SUBSTORE_FRONTEND_URL 指向的官方前端。
 */

const DEFAULT_PROXY_PORT = 3101;
const DEFAULT_PROXY_HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

export function getSubStoreFrontendDist() {
  const value = String(process.env.SUBSTORE_FRONTEND_DIST || '').trim();
  if (!value) return '';
  return path.resolve(value);
}

export function getSubStoreFrontendProxyPort() {
  const parsed = Number(process.env.SUBSTORE_FRONTEND_PROXY_PORT || DEFAULT_PROXY_PORT);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : DEFAULT_PROXY_PORT;
}

function sendNotFound(res) {
  const body = 'Not Found';
  res.writeHead(404, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendMethodNotAllowed(res) {
  const body = 'Method Not Allowed';
  res.writeHead(405, {
    Allow: 'GET, HEAD',
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function resolveInsideRoot(root, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return '';
  }
  const filePath = path.resolve(root, `.${decoded}`);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) return '';
  return filePath;
}

function statFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

function sendFile(req, res, filePath, stat) {
  const ext = path.extname(filePath).toLowerCase();
  const isHtml = ext === '.html';
  // 扩展文件名不带哈希，升级后必须立即生效。
  const noStore = isHtml || /configdeck-extension\.(?:js|css)$/i.test(filePath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': noStore ? 'no-store' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.writableEnded) res.destroy();
  });
  stream.pipe(res);
}

function acceptsHtml(req) {
  return String(req.headers.accept || '').toLowerCase().includes('text/html');
}

export function createSubStoreFrontendServer(root = getSubStoreFrontendDist()) {
  if (!root) return null;
  const indexPath = path.join(root, 'index.html');
  const indexStat = statFile(indexPath);
  if (!indexStat) return null;

  return http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res);
      return;
    }

    let pathname = '/';
    try {
      pathname = new URL(req.url, 'http://configdeck-frontend.local').pathname;
    } catch {
      sendNotFound(res);
      return;
    }

    const filePath = resolveInsideRoot(root, pathname);
    if (!filePath) {
      sendNotFound(res);
      return;
    }

    const direct = pathname.endsWith('/') ? '' : statFile(filePath);
    if (direct) {
      sendFile(req, res, filePath, direct);
      return;
    }

    // SPA 回退：非静态资源路径交给前端路由处理。
    if (acceptsHtml(req) || path.extname(pathname) === '') {
      sendFile(req, res, indexPath, indexStat);
      return;
    }

    sendNotFound(res);
  });
}

/**
 * 启动内置前端服务。返回 { server, url } 表示成功；null 表示未配置或启动失败。
 * 启动失败时保留 SUBSTORE_FRONTEND_URL（若已设置）作为回退。
 */
export function startSubStoreFrontendServer() {
  const root = getSubStoreFrontendDist();
  if (!root) return Promise.resolve(null);

  if (!statFile(path.join(root, 'index.html'))) {
    console.warn(`[frontend] SUBSTORE_FRONTEND_DIST 中缺少 index.html：${root}`);
    return Promise.resolve(null);
  }

  const server = createSubStoreFrontendServer(root);
  if (!server) return Promise.resolve(null);

  const port = getSubStoreFrontendProxyPort();
  const host = DEFAULT_PROXY_HOST;

  return new Promise((resolve) => {
    const onStartupError = (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[frontend] 端口 ${host}:${port} 已被占用，内置 Sub-Store 前端未启动`);
      } else {
        console.error('[frontend] 内置 Sub-Store 前端启动失败:', err.message);
      }
      resolve(null);
    };

    server.once('error', onStartupError);
    server.listen(port, host, () => {
      server.removeListener('error', onStartupError);
      server.on('error', (err) => {
        console.error('[frontend] 内置 Sub-Store 前端运行异常:', err.message);
      });
      resolve({ server, url: `http://${host}:${port}` });
    });
  });
}
