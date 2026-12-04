import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { getSetting } from '../../db.js';
import { isTrustedProxyRequest } from '../../infra/client-ip.js';
import { resolvePublicUrl } from '../../infra/public-url.js';
import { AGENT_VERSION } from '../../shared/agent-version.js';
import { resolveAgentUpgradeAssets } from './agent-assets.js';

/*
 * 上报响应中的升级指令（2.9.0，01 §4.2 冻结）。
 *
 * - 只有上报成功（200）路径调用；任一条件不满足返回 null，调用方保持 `{ok:true}`；
 * - URL 只由服务端官方产物路径构造：public_base_url 优先，否则可信代理/请求 Host；
 *   强制 HTTPS、只允许根或 `/deck` 前缀、无 userinfo/query/fragment；
 * - 二进制、`.sig` 与 `SHA256SUMS` 必须同根同版本；`.sig` 只在这里读取，不公开；
 * - sha256 取实际字节并与清单一致；按 version+arch+stat 缓存，文件变化即失效；
 * - 本模块不记录 URL/token/签名内容，异常一律 fail closed（由调用方兜底）。
 */

const ARCH_MAP = new Map([
  ['x86_64', 'linux-amd64'],
  ['amd64', 'linux-amd64'],
  ['aarch64', 'linux-arm64'],
  ['arm64', 'linux-arm64'],
]);
// 与采集器同一口径：严格三段十进制，拒绝前导零（02.9.0）与超长数字。
const VERSION_PATTERN = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const SIGNATURE_BYTES = 64;
const MANIFEST_LINE = /^([0-9a-f]{64}) {2}(install\.sh|linux-amd64|linux-arm64)$/;
const CACHE_LIMIT = 8;
const assetCache = new Map();

function parseVersion(value) {
  if (typeof value !== 'string' || value.length > 32) return null;
  const match = VERSION_PATTERN.exec(value);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersion(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/** 上报 `arch` 到产物架构的严格映射；其余值不支持自动升级。 */
export function mapReportArch(value) {
  if (typeof value !== 'string') return null;
  return ARCH_MAP.get(value.trim().toLowerCase()) || null;
}

/**
 * 解析升级指令的公开基地址。无法解析、非 HTTPS、路径不是根或 `/deck`、含
 * userinfo/query/fragment 时返回 null（fail closed）。只接受 `public_base_url`
 * 或可信代理（TRUST_PROXY/PROXY_SECRET）推导；未配置且非可信代理时不采信请求
 * `Host`（避免升级 URL 受客户端输入影响）。可信代理下直接访问 `/deck` 且缺少
 * `X-Forwarded-Prefix` 时按请求路径补 `/deck`。
 */
export function resolveUpgradeBaseUrl(req) {
  let configured;
  try {
    configured = String(getSetting('public_base_url', '') || '').trim();
  } catch {
    return null;
  }
  const resolved = resolvePublicUrl(req, { configured });
  if (!resolved.publicUrlAvailable || !resolved.baseUrl) return null;
  if (resolved.urlSource === 'request' && !isTrustedProxyRequest(req)) return null;
  let parsed;
  try {
    parsed = new URL(resolved.baseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  let prefix = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  if (prefix !== '' && prefix !== '/deck') return null;
  if (prefix === '' && resolved.urlSource === 'request') {
    const requestPath = String(req?.url || '').split('?', 1)[0];
    if (requestPath.startsWith('/deck/')) prefix = '/deck';
  }
  return `${parsed.protocol}//${parsed.host}${prefix}`;
}

function readSignature(file) {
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

function readManifestHash(file, arch) {
  try {
    const entries = new Map();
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

function fileStamp(file) {
  const stat = fs.lstatSync(file);
  return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
}

function computeFacts(assets, arch) {
  try {
    const actual = createHash('sha256').update(fs.readFileSync(assets.binaryPath)).digest('hex');
    if (readManifestHash(assets.manifestPath, arch) !== actual) return null;
    const signature = readSignature(assets.signaturePath);
    return signature ? { sha256: actual, signature } : null;
  } catch {
    return null;
  }
}

function assetFacts(assets, arch) {
  const key = `${AGENT_VERSION}/${arch}`;
  let stamps;
  try {
    stamps = `${fileStamp(assets.binaryPath)}|${fileStamp(assets.signaturePath)}|${fileStamp(assets.manifestPath)}`;
  } catch {
    return null;
  }
  const cached = assetCache.get(key);
  if (cached && cached.stamps === stamps) return cached.facts;
  const facts = computeFacts(assets, arch);
  if (!facts) {
    assetCache.delete(key);
    return null;
  }
  assetCache.set(key, { stamps, facts });
  if (assetCache.size > CACHE_LIMIT) assetCache.delete(assetCache.keys().next().value);
  return facts;
}

/**
 * 生成升级指令；任一条件不满足返回 null。调用方只应在 200 成功路径调用，
 * 不得让本函数异常改变上报状态码。
 */
export function buildUpgradeCommand({ req, hostRow, agentVersion, arch }) {
  if (!hostRow || hostRow.auto_update !== 1) return null;
  const current = parseVersion(agentVersion);
  const target = parseVersion(AGENT_VERSION);
  if (!current || !target || compareVersion(current, target) >= 0) return null;
  const archName = mapReportArch(arch);
  if (!archName) return null;
  const assets = resolveAgentUpgradeAssets(AGENT_VERSION, archName);
  if (!assets) return null;
  const facts = assetFacts(assets, archName);
  if (!facts) return null;
  const baseUrl = resolveUpgradeBaseUrl(req);
  if (!baseUrl) return null;
  return {
    version: AGENT_VERSION,
    url: `${baseUrl}/api/host/agent/${AGENT_VERSION}/${archName}`,
    sha256: facts.sha256,
    arch: archName,
    signature: facts.signature,
  };
}
