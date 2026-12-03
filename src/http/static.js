import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_DIR } from '../infra/paths.js';

/* 静态资源 MIME 与 CSP：工作台与公开页面共用同一套头部口径。 */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

const CSP_BASE =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'";

export function isDeckPath(pathname) {
  return pathname === '/deck' || pathname.startsWith('/deck/');
}

function cspFor() {
  return `${CSP_BASE}; frame-src 'self'; frame-ancestors 'none'`;
}

/**
 * 从 public/ 目录返回静态文件。路径穿越、非法编码、非文件一律视为未命中，
 * 由调用方决定 404；HEAD 只回头部不写 body。
 *
 * 采集器产物（public/agent/**）只经 `/api/host/agent/<version>/*` 的流式 handler
 * 公开提供，这里拒绝，避免同一大文件出现第二套公开路径与缓存语义（C-04）。
 * 其余文件用流式读取，不再整文件读入内存。
 */
export function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (rel === '/') rel = '/index.html';
  // 归一化后再判断，避免 `//agent/...`、`/.//agent/...` 等编码/重复斜杠绕过。
  const normalizedRel = path.posix.normalize(rel);
  if (normalizedRel === '/agent' || normalizedRel.startsWith('/agent/')) return false;
  const filePath = path.resolve(path.join(PUBLIC_DIR, rel));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) return false;

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(filePath).toLowerCase();
  const noCache = ext === '.html' || ext === '.js' || ext === '.css';
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': noCache ? 'no-cache' : 'public, max-age=300',
  };
  if (ext === '.html') headers['Content-Security-Policy'] = cspFor();
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    try {
      res.destroy();
    } catch {
      /* 连接已断开 */
    }
  });
  stream.pipe(res);
  return true;
}
