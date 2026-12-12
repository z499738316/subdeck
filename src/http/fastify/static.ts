/*
 * 静态资源层（Fastify 官方 @fastify/static）。
 * - 只服务 GET/HEAD；不提供目录列表、不做 SPA fallback（仅根路径返回 index.html）；
 * - `public/agent/**` 与 API 路径不进入静态层；
 * - HTML/JS/CSS 为 no-cache，其他静态资源 public, max-age=300；
 * - HTML 的 CSP 由统一 onSend 安全头逻辑补充。
 */
import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import { isApiPath, MAX_PARAM_LENGTH, sendApiError } from './errors.js';

const NO_CACHE_EXTENSIONS = new Set(['.html', '.js', '.mjs', '.css']);
// 备份/密钥类产物绝不进入静态层：即使误放进 public/，也不得被直接下载。
const BLOCKED_ARTIFACT_PATTERN = /(?:\.tar\.gz(?:\.enc)?|\.enc|\.db|\.key|^subdeck-backup-)/i;
const PUBLIC_FAMILY_PREFIXES = [
  '/sub/',
  '/profile/',
  '/rules/',
  '/tvbox/',
  '/booksource/',
  '/opml/',
  '/raw/',
];

/** Fastify 请求 seam：只读取 raw.url 与路由 url。 */
interface StaticRequest {
  raw: { url?: string };
  routeOptions?: { url?: unknown } | null;
}

/** Fastify reply seam：静态命中/404 与统一错误出口。 */
interface StaticReply {
  sent?: unknown;
  callNotFound(): unknown;
  sendFile(filename: string): unknown;
  code(status: number): StaticReply;
  header(name: string, value: string): StaticReply;
  type(value: string): StaticReply;
  send(payload?: unknown): unknown;
}

/** @fastify/static 选项 seam：只声明本文件使用的 root/prefix/回调。 */
interface StaticPluginOptions {
  root: string;
  prefix: string;
  index: boolean;
  serveDotFiles: boolean;
  cacheControl: boolean;
  allowedPath(pathname: string): boolean;
  setHeaders(reply: { header(name: string, value: string): unknown }, filePath: string): void;
}

/** Fastify 实例 seam：hook、插件注册与根路由。 */
interface StaticApp {
  addHook(
    name: 'onRequest',
    handler: (request: StaticRequest, reply: StaticReply) => Promise<unknown>,
  ): unknown;
  register(plugin: unknown, options: StaticPluginOptions): Promise<unknown>;
  route(options: {
    method: string[];
    url: string;
    config: { auth: boolean };
    handler: (request: StaticRequest, reply: StaticReply) => Promise<unknown>;
  }): unknown;
}

function isPublicFamilyPath(pathname: string) {
  return PUBLIC_FAMILY_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** 静态根 fail-fast：绝对路径、存在、是目录。 */
function resolveStaticRoot(staticRoot: unknown) {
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

function relativePath(rawUrl: unknown) {
  return String(rawUrl || '').split('?')[0] || '/';
}

/** 静态路径安全钩子：回收 agent、点段、反斜杠、符号链接与根外路径。 */
function isSafeStaticPath(pathname: unknown, rootReal: string) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(String(pathname || ''));
  } catch {
    return false;
  }
  if (decoded.includes('\\') || decoded.includes('\0')) return false;
  const segments = decoded.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '.' || segment === '..')) return false;
  // 旧 /deck 前缀已移除；即使 public/deck/** 被误放入也不得经静态层命中。
  if (segments[0]?.toLowerCase() === 'deck') return false;
  if (segments[0]?.toLowerCase() === 'agent') return false;
  if (segments.some((segment) => BLOCKED_ARTIFACT_PATTERN.test(segment))) return false;
  let current = rootReal;
  for (const segment of segments.slice(0, -1)) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      return true;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
  }
  if (segments.length === 0) return true;
  // 上方已排除空段数组，末段必然存在（下标读取不改运行期取值）。
  const candidate = path.join(current, segments[segments.length - 1]);
  let stat;
  try {
    stat = fs.lstatSync(candidate);
  } catch {
    return true;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return false;
  try {
    const real = fs.realpathSync(candidate);
    return real === rootReal || real.startsWith(`${rootReal}${path.sep}`);
  } catch {
    return false;
  }
}

export async function registerStatic(app: StaticApp, { staticRoot }: { staticRoot?: string } = {}) {
  const root = resolveStaticRoot(staticRoot);
  const rootReal = fs.realpathSync(root);
  app.addHook('onRequest', async (request, reply) => {
    // 只拦截静态 wildcard；同封装内的 API/健康检查路由走自己的实现。
    if (request.routeOptions?.url !== '/*') return;
    const relative = relativePath(request.raw?.url);
    if (isPublicFamilyPath(relative)) return reply.callNotFound();
    if (isApiPath(relative)) {
      if (relative.length > MAX_PARAM_LENGTH) {
        return sendApiError(reply, request, { status: 414, code: 'uri_too_long' });
      }
      return reply.callNotFound();
    }
    if (relative.length > MAX_PARAM_LENGTH) return reply.callNotFound();
    if (relative === '/agent' || relative.startsWith('/agent/')) return reply.callNotFound();
  });
  await app.register(fastifyStatic, {
    root,
    prefix: '/',
    index: false,
    serveDotFiles: false,
    cacheControl: false,
    allowedPath(pathname) {
      return isSafeStaticPath(pathname, rootReal);
    },
    setHeaders(reply, filePath) {
      const extension = path.extname(filePath).toLowerCase();
      reply.header(
        'Cache-Control',
        NO_CACHE_EXTENSIONS.has(extension) ? 'no-cache' : 'public, max-age=300',
      );
    },
  });
  app.route({
    method: ['GET', 'HEAD'],
    url: '/',
    config: { auth: false },
    handler: async (request, reply) => reply.sendFile('index.html'),
  });
}
