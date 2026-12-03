import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_DIR } from '../../infra/paths.js';

/*
 * 采集器公开产物定位（GET/HEAD，无需登录）。
 *
 * - 版本化路径不可变：`<dir>/<version>/<file>`，二进制与安装脚本长缓存 immutable；
 * - SHA256SUMS 必须 no-store，避免升级后拿到旧清单；
 * - 只允许 install.sh / SHA256SUMS / linux-amd64 / linux-arm64；
 * - 只返回普通文件（拒绝目录、符号链接与目录穿越）；流式读取由 handler 负责。
 */

const ALLOWED_FILES = new Set(['install.sh', 'SHA256SUMS', 'linux-amd64', 'linux-arm64']);
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const CONTENT_TYPES = {
  'install.sh': 'text/x-shellscript',
  SHA256SUMS: 'text/plain',
  'linux-amd64': 'application/octet-stream',
  'linux-arm64': 'application/octet-stream',
};
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

export function agentAssetDir() {
  const configured = process.env.HOST_AGENT_ASSET_DIR;
  return configured ? path.resolve(configured) : path.join(PUBLIC_DIR, 'agent');
}

export function resolveAgentAssetPath(version, fileName) {
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) return null;
  if (typeof fileName !== 'string' || !ALLOWED_FILES.has(fileName)) return null;
  const root = agentAssetDir();
  const filePath = path.join(root, version, fileName);
  if (!filePath.startsWith(`${root}${path.sep}`)) return null;
  return filePath;
}

/**
 * 返回可直接流式响应的资产描述；不存在/非法/非普通文件返回 null。
 * 调用方负责写 404（no-store 纯文本）与 HEAD 语义。
 */
export function openAgentAsset(version, fileName) {
  const filePath = resolveAgentAssetPath(version, fileName);
  if (!filePath) return null;
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return null;
  return {
    filePath,
    size: stat.size,
    contentType: CONTENT_TYPES[fileName],
    cacheControl: fileName === 'SHA256SUMS' ? 'no-store' : IMMUTABLE_CACHE,
  };
}
