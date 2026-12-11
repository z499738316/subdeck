import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * 进程级配置：只读取环境变量与 package.json，不产生数据目录等副作用。
 * VERSION 以 package.json 为唯一来源，避免 server.js 再维护第二份版本字面量。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg: { version: string } = JSON.parse(
  fs.readFileSync(path.resolve(here, '../../package.json'), 'utf8'),
);

export const VERSION = pkg.version;
export const PORT = Number(process.env.PORT || 8787);
export const HOST = process.env.HOST || '0.0.0.0';
export const BODY_LIMIT = 8 * 1024 * 1024;
export const AI_BODY_LIMIT = 32 * 1024 * 1024;
// ASR 上传读取超时：避免慢速上传长期占用准入名额。
export const ASR_BODY_READ_TIMEOUT_MS = 60_000;
export const COOKIE_DOMAIN = String(process.env.COOKIE_DOMAIN || '').trim();
// 可选的 Unix socket：仅用于反向代理。TCP 端口仍用于直连和健康检查。
export const PROXY_SOCKET = String(process.env.PROXY_SOCKET || '').trim();
