import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_DIR } from '../../infra/paths.js';
import { isAgentVersion } from '../../shared/agent-version.js';

/*
 * 采集器公开产物定位（GET/HEAD，无需登录）。
 *
 * - 查找顺序：`public/agent/<version>/<file>`（当前镜像内置产物）→
 *   `HOST_AGENT_ASSET_DIR/<version>/<file>`（可选只读目录，用于保留旧版本产物）；
 *   两处都没有才 404。旧版本长命令/卸载命令因此不会因新镜像只含当前版本而失效。
 * - 版本化路径不可变：二进制与安装脚本长缓存 immutable；SHA256SUMS 必须 no-store，
 *   避免升级后拿到旧清单。
 * - 只允许 install.sh / SHA256SUMS / linux-amd64 / linux-arm64；版本必须是 x.y.z，
 *   只返回普通文件（拒绝目录、符号链接与目录穿越）；流式读取由 handler 负责。
 */

const ALLOWED_FILES = new Set(['install.sh', 'SHA256SUMS', 'linux-amd64', 'linux-arm64']);
const UPGRADE_ARCHES = new Set(['linux-amd64', 'linux-arm64']);
const CONTENT_TYPES = {
  'install.sh': 'text/x-shellscript',
  SHA256SUMS: 'text/plain',
  'linux-amd64': 'application/octet-stream',
  'linux-arm64': 'application/octet-stream',
};
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

/** 产物根目录：镜像内置目录优先，HOST_AGENT_ASSET_DIR 作为旧版本回退目录。 */
export function agentAssetRoots() {
  const roots = [path.join(PUBLIC_DIR, 'agent')];
  const configured = process.env.HOST_AGENT_ASSET_DIR;
  if (configured) {
    const resolved = path.resolve(configured);
    if (!roots.includes(resolved)) roots.push(resolved);
  }
  return roots;
}

function resolveFileInRoot(root, version, fileName) {
  const filePath = path.join(root, version, fileName);
  if (!filePath.startsWith(`${root}${path.sep}`)) return null;
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
  } catch {
    return null;
  }
  return filePath;
}

/** 返回第一个存在的合法产物路径；非法版本/文件名或全部缺失返回 null。 */
export function resolveAgentAssetPath(version, fileName) {
  if (!isAgentVersion(version)) return null;
  if (typeof fileName !== 'string' || !ALLOWED_FILES.has(fileName)) return null;
  for (const root of agentAssetRoots()) {
    const filePath = resolveFileInRoot(root, version, fileName);
    if (filePath) return filePath;
  }
  return null;
}

/**
 * 自动升级内部读取（2.9.0）：在同一根目录/版本目录内同时解析二进制、`.sig` 与
 * `SHA256SUMS`，缺一即不参与自动升级。`.sig` 不在公开 `ALLOWED_FILES`/公开路由里，
 * 只能由升级指令生成器读取；`lstat` 拒绝目录、符号链接与目录穿越。
 */
export function resolveAgentUpgradeAssets(version, arch) {
  if (!isAgentVersion(version)) return null;
  if (typeof arch !== 'string' || !UPGRADE_ARCHES.has(arch)) return null;
  for (const root of agentAssetRoots()) {
    const binaryPath = resolveFileInRoot(root, version, arch);
    if (!binaryPath) continue;
    const signaturePath = resolveFileInRoot(root, version, `${arch}.sig`);
    if (!signaturePath) continue;
    const manifestPath = resolveFileInRoot(root, version, 'SHA256SUMS');
    if (!manifestPath) continue;
    return { root, binaryPath, signaturePath, manifestPath };
  }
  return null;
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
