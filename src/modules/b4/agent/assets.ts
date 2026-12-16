import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isAgentVersion } from '../../../shared/agent-version.js';

/*
 * 3.0-B4 采集器产物定位（GET/HEAD 公开 + 自动升级内部读取）。
 *
 * - 查找顺序由注入的 roots 决定：镜像内置 `public/agent` 优先，
 *   `HOST_AGENT_ASSET_DIR` 作为旧版本只读回退目录；
 * - 每个版本按 roots 顺序选出首个四件公开文件齐全（install.sh / SHA256SUMS /
 *   linux-amd64 / linux-arm64 均通过安全检查）的完整根，作为该版本唯一根；
 *   高优先根只有部分文件时整版本跳过，不逐文件回退，下载与升级不跨根拼凑；
 * - 只允许 install.sh / SHA256SUMS / linux-amd64 / linux-arm64；版本必须 x.y.z；
 * - 拒绝目录穿越、目录、符号链接（含父目录组件），并用 realpath 做根包含校验；
 * - `.sig` 不在公开白名单，只能由升级生成器在选定根/版本目录内解析；
 * - 版本化路径不可变：二进制与安装脚本长缓存 immutable，SHA256SUMS 必须 no-store。
 */

export const ALLOWED_FILES = Object.freeze([
  'install.sh',
  'SHA256SUMS',
  'linux-amd64',
  'linux-arm64',
]);
const ALLOWED_SET = new Set(ALLOWED_FILES);
const UPGRADE_ARCHES = new Set(['linux-amd64', 'linux-arm64']);
const CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  'install.sh': 'text/x-shellscript',
  SHA256SUMS: 'text/plain',
  'linux-amd64': 'application/octet-stream',
  'linux-arm64': 'application/octet-stream',
});
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
const MANIFEST_LINE = /^([0-9a-f]{64}) {2}(install\.sh|linux-amd64|linux-arm64)$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const SIGNATURE_BYTES = 64;
const CACHE_LIMIT = 8;

const VERSION_PATTERN = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

type VersionParts = [number, number, number];

export interface UpgradeFacts {
  sha256: string;
  signature: string;
}

export interface UpgradeAssets {
  root: string;
  binaryPath: string;
  signaturePath: string;
  manifestPath: string;
}

export interface AgentAssetFile {
  filePath: string;
  size: number;
  contentType: string;
  cacheControl: string;
}

interface CachedFacts {
  stamps: string;
  facts: UpgradeFacts;
}

interface AgentAssetsState {
  rootList: string[];
  cache: Map<string, CachedFacts>;
}

export interface AgentAssets {
  roots: string[];
  resolvePath(version: string, fileName: string): string | null;
  open(version: string, fileName: string): AgentAssetFile | null;
  resolveUpgradeAssets(version: string, arch: string): UpgradeAssets | null;
  upgradeFacts(version: string, arch: string): UpgradeFacts | null;
}

interface AgentAssetsOptions {
  roots?: unknown[];
}

function isRegularFile(filePath: string): boolean {
  try {
    const stat = fs.lstatSync(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function isPlainDirectory(dirPath: string): boolean {
  try {
    const stat = fs.lstatSync(dirPath);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/** 逐级拒绝符号链接 + realpath 根包含校验；返回真实文件路径或 null。 */
function resolveInRoot(root: string, version: string, fileName: string): string | null {
  if (!path.isAbsolute(root)) return null;
  const rootReal = fs.existsSync(root) ? fs.realpathSync(root) : null;
  if (!rootReal) return null;
  if (!isPlainDirectory(root)) return null;
  const versionDir = path.join(root, version);
  if (!isPlainDirectory(versionDir)) return null;
  const versionReal = fs.realpathSync(versionDir);
  if (versionReal !== rootReal && !versionReal.startsWith(`${rootReal}${path.sep}`)) return null;
  const candidate = path.join(versionDir, fileName);
  if (!candidate.startsWith(`${versionDir}${path.sep}`)) return null;
  if (!isRegularFile(candidate)) return null;
  let real: string;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  if (real !== rootReal && !real.startsWith(`${rootReal}${path.sep}`)) return null;
  return real;
}

function parseVersion(value: unknown): VersionParts | null {
  if (typeof value !== 'string' || value.length > 32) return null;
  const match = VERSION_PATTERN.exec(value);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareVersions(left: VersionParts, right: VersionParts): number {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

const ARCH_MAP = new Map([
  ['x86_64', 'linux-amd64'],
  ['amd64', 'linux-amd64'],
  ['aarch64', 'linux-arm64'],
  ['arm64', 'linux-arm64'],
]);

export function mapReportArch(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return ARCH_MAP.get(value.trim().toLowerCase()) || null;
}

export function isNewerVersion(reported: unknown, target: unknown): boolean {
  const current = parseVersion(reported);
  const expected = parseVersion(target);
  if (!current || !expected) return false;
  return compareVersions(current, expected) < 0;
}

function readSignatureText(file: string): string | null {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    if (!text || text.length > 128 || text.length % 4 !== 0) return null;
    if (!SIGNATURE_PATTERN.test(text)) return null;
    const bytes = Buffer.from(text, 'base64');
    if (bytes.length !== SIGNATURE_BYTES) return null;
    return bytes.toString('base64') === text ? text : null;
  } catch {
    return null;
  }
}

function readManifestHash(file: string, arch: string): string | null {
  try {
    const entries = new Map<string, string>();
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      const match = MANIFEST_LINE.exec(line);
      if (!match) return null;
      if (entries.has(match[2])) return null;
      entries.set(match[2], match[1]);
    }
    return entries.get(arch) || null;
  } catch {
    return null;
  }
}

function fileStamp(file: string): string {
  const stat = fs.lstatSync(file);
  return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
}

function computeFacts(assets: UpgradeAssets, arch: string): UpgradeFacts | null {
  try {
    const actual = createHash('sha256').update(fs.readFileSync(assets.binaryPath)).digest('hex');
    if (readManifestHash(assets.manifestPath, arch) !== actual) return null;
    const signature = readSignatureText(assets.signaturePath);
    return signature ? { sha256: actual, signature } : null;
  } catch {
    return null;
  }
}

function isCompleteVersionRoot(root: string, version: string): boolean {
  for (const fileName of ALLOWED_FILES) {
    if (!resolveInRoot(root, version, fileName)) return false;
  }
  return true;
}

/** 按优先级选出该版本首个包含完整公开四件套的根；部分根整版本跳过。 */
function selectVersionRoot(state: AgentAssetsState, version: string): string | null {
  if (!isAgentVersion(version)) return null;
  for (const root of state.rootList) {
    if (isCompleteVersionRoot(root, version)) return root;
  }
  return null;
}

function resolvePathIn(state: AgentAssetsState, version: string, fileName: string): string | null {
  if (!isAgentVersion(version)) return null;
  if (typeof fileName !== 'string' || !ALLOWED_SET.has(fileName)) return null;
  const root = selectVersionRoot(state, version);
  if (!root) return null;
  return resolveInRoot(root, version, fileName);
}

function openIn(state: AgentAssetsState, version: string, fileName: string): AgentAssetFile | null {
  const filePath = resolvePathIn(state, version, fileName);
  if (!filePath) return null;
  let stat: fs.Stats;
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

function resolveUpgradeIn(
  state: AgentAssetsState,
  version: string,
  arch: string,
): UpgradeAssets | null {
  if (!isAgentVersion(version)) return null;
  if (typeof arch !== 'string' || !UPGRADE_ARCHES.has(arch)) return null;
  const root = selectVersionRoot(state, version);
  if (!root) return null;
  const binaryPath = resolveInRoot(root, version, arch);
  if (!binaryPath) return null;
  const signaturePath = resolveInRoot(root, version, `${arch}.sig`);
  if (!signaturePath) return null;
  const manifestPath = resolveInRoot(root, version, 'SHA256SUMS');
  if (!manifestPath) return null;
  return { root, binaryPath, signaturePath, manifestPath };
}

function upgradeFactsIn(
  state: AgentAssetsState,
  version: string,
  arch: string,
): UpgradeFacts | null {
  const assets = resolveUpgradeIn(state, version, arch);
  if (!assets) return null;
  const key = `${version}/${arch}`;
  let stamps: string;
  try {
    stamps = [
      assets.root,
      assets.binaryPath,
      fileStamp(assets.binaryPath),
      assets.signaturePath,
      fileStamp(assets.signaturePath),
      assets.manifestPath,
      fileStamp(assets.manifestPath),
    ].join('|');
  } catch {
    return null;
  }
  const cached = state.cache.get(key);
  if (cached && cached.stamps === stamps) return cached.facts;
  const facts = computeFacts(assets, arch);
  if (!facts) {
    state.cache.delete(key);
    return null;
  }
  state.cache.set(key, { stamps, facts });
  if (state.cache.size > CACHE_LIMIT) {
    const oldest = state.cache.keys().next().value;
    if (oldest !== undefined) state.cache.delete(oldest);
  }
  return facts;
}

// roots：绝对路径根（按优先级）；不读环境变量。
export function createAgentAssets({ roots = [] }: AgentAssetsOptions = {}): AgentAssets {
  const state: AgentAssetsState = {
    rootList: roots.filter(
      (root): root is string => typeof root === 'string' && path.isAbsolute(root),
    ),
    cache: new Map(),
  };
  return {
    roots: state.rootList,
    resolvePath: (version, fileName) => resolvePathIn(state, version, fileName),
    open: (version, fileName) => openIn(state, version, fileName),
    resolveUpgradeAssets: (version, arch) => resolveUpgradeIn(state, version, arch),
    upgradeFacts: (version, arch) => upgradeFactsIn(state, version, arch),
  };
}
