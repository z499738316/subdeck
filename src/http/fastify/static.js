/*
 * 3.0 自写静态层（B0 PoC，替代第三方 static 插件）。
 *
 * 安全口径（R1/T1/T2/T3）：
 * - 只解码一次；拒绝含 `..`/`.` 段、反斜杠、NUL、非法编码的路径；
 * - 定位文件同时做 realpath 根校验、逐级 lstat 拒绝符号链接、只允许普通文件；
 * - 不提供目录列表、不做 SPA fallback（只有根路径返回 index.html）；
 * - `public/agent/**` 不由静态层提供（采集器产物只走 /api/host/agent/<x.y.z>/*）；
 * - 只有 HTML 带 CSP；HTML/JS/CSS 为 no-cache，其他静态资源 public, max-age=300；
 * - 只接受 GET/HEAD；HEAD 与 GET 同头、body 为空。
 */
import fs from 'node:fs';
import path from 'node:path';
import { isApiPath } from './errors.js';
import { CSP_POLICY } from './security.js';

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
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

const CSP_BASE = CSP_POLICY;

const NO_CACHE_EXTENSIONS = new Set(['.html', '.js', '.mjs', '.css']);

function notFound(reply) {
  return reply.callNotFound();
}

function decodeOnce(rawPath) {
  try {
    return decodeURIComponent(rawPath);
  } catch {
    return null;
  }
}

/** 解码后的路径 → 静态根内相对段；非法/越界返回 null。 */
function relativeSegments(decoded, mountPath) {
  let relative;
  if (mountPath === '/') {
    if (!decoded.startsWith('/')) return null;
    relative = decoded.slice(1);
  } else {
    if (decoded !== mountPath && !decoded.startsWith(`${mountPath}/`)) return null;
    relative = decoded.slice(mountPath.length).replace(/^\//, '');
  }
  if (relative.includes('\\') || relative.includes('\0')) return null;
  const trailingSlash = relative.endsWith('/');
  const segments = relative.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '.' || segment === '..')) return null;
  if (segments.some((segment) => segment.startsWith('.'))) return null;
  if (segments.length > 0 && trailingSlash) return null;
  if (segments[0]?.toLowerCase() === 'agent') return null;
  return { segments, rootRequest: segments.length === 0 };
}

function resolveSafeFile(root, segments) {
  let rootReal;
  try {
    rootReal = fs.realpathSync(root);
  } catch {
    return null;
  }
  let current = rootReal;
  for (const segment of segments.slice(0, -1)) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      return null;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
  }
  const candidate = path.join(current, segments.at(-1));
  let lstat;
  try {
    lstat = fs.lstatSync(candidate);
  } catch {
    return null;
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
  let real;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  if (real !== rootReal && !real.startsWith(`${rootReal}${path.sep}`)) return null;
  try {
    const stat = fs.statSync(real);
    if (!stat.isFile()) return null;
    return { filePath: real, size: stat.size };
  } catch {
    return null;
  }
}

function headersFor(extension, size) {
  const headers = {
    'content-type': MIME[extension] || 'application/octet-stream',
    'content-length': String(size),
    'cache-control': NO_CACHE_EXTENSIONS.has(extension) ? 'no-cache' : 'public, max-age=300',
  };
  if (extension === '.html') headers['content-security-policy'] = CSP_BASE;
  return headers;
}

function sendFile(request, reply, found, extension) {
  const headers = headersFor(extension, found.size);
  reply.code(200).headers(headers);
  if (request.method === 'HEAD') return reply.send();
  return reply.send(fs.createReadStream(found.filePath));
}

/** 静态根 fail-fast：绝对路径、存在、是目录；空值不再回退进程 cwd。 */
function resolveStaticRoot(staticRoot) {
  if (typeof staticRoot !== 'string' || !path.isAbsolute(staticRoot)) {
    throw new Error('静态根目录必须是绝对路径');
  }
  let stat;
  try {
    stat = fs.statSync(staticRoot);
  } catch {
    throw new Error('静态根目录不存在');
  }
  if (!stat.isDirectory()) throw new Error('静态根目录不是目录');
  return path.resolve(staticRoot);
}

export function registerStatic(app, { staticRoot, mountPath = '/' } = {}) {
  const root = resolveStaticRoot(staticRoot);
  const handle = async (request, reply) => {
    const rawUrl = String(request.raw?.url || '');
    const rawPath = rawUrl.split('?')[0] || '/';
    if (!rawPath.startsWith('/')) return notFound(reply);
    const decoded = decodeOnce(rawPath);
    if (decoded === null) return notFound(reply);
    if (isApiPath(decoded)) return notFound(reply);
    const parsed = relativeSegments(decoded, mountPath);
    if (!parsed) return notFound(reply);
    const segments = parsed.rootRequest ? ['index.html'] : parsed.segments;
    const found = resolveSafeFile(root, segments);
    if (!found) return notFound(reply);
    const extension = path.extname(segments.at(-1)).toLowerCase();
    return sendFile(request, reply, found, extension);
  };
  for (const url of ['/', '/*']) {
    app.route({ method: ['GET', 'HEAD'], url, config: { auth: false }, handler: handle });
  }
}
