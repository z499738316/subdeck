/*
 * 公开树扫描纯函数（B8）：供 scripts/public-check.ts 与测试复用。
 * 只输出文件/行/类别，不输出命中值；不读 git、不写文件。
 * 清单文件本身与其他发布文件一样被扫描（无自跳过）。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { HostPattern } from './host-allowlist.ts';
import { hostAllowed, ipAllowed } from './host-allowlist.ts';

export interface ScanPattern {
  pattern: string;
  reason?: string;
}

export interface ScanManifest {
  allowlist?: {
    [key: string]: unknown;
    hosts?: HostPattern[];
    ips?: HostPattern[];
    paths?: { forbidden?: ScanPattern[] };
    secretAllowPatterns?: ScanPattern[];
  };
}

export interface ScanHit {
  file: string;
  line: number;
  category: string;
}

export interface ScanSummary {
  scanned: number;
  hits: ScanHit[];
}

interface UrlCandidate {
  value: string;
  start: number;
  end: number;
}

type AddHit = (file: string, line: number, category: string) => void;

const PNG_EXT = new Set(['.png']);
// URL host 一律检查，不按 TLD 放行；bare domain 用公开后缀集合降低代码标识符误报。
const COMMON_GTLD = new Set(
  `com org net info biz name pro mobi asia tel travel jobs cat coop aero museum post xxx
  gov edu mil int co io me ai cc cn hk tw jp kr de fr nl uk eu ca au br ru sg in
  app dev page tech site online store shop blog cloud xyz top club vip work life world today
  news media agency solutions systems services network digital global group company center
  expert guru ninja rocks social space live studio design software codes email chat plus run
  fun icu link click download host website zone one energy finance capital money market trade
  exchange fund bond credit bank insurance legal lawyer attorney law tax account accountant
  consulting academy education school university institute training courses study science
  engineering support help community community building build care clinic dental doctor
  hospital health healthcare fitness yoga beauty fashion style jewelry watch shoes clothing
  photography photo pics video videos music audio radio tv film movie theater games play
  gaming sports soccer football basketball tennis golf hockey racing motors auto cars bikes
  travel holidays hotel restaurant food cooking recipes coffee beer wine bar pub catering
  garden farm green eco solar power water air earth land property realestate homes house
  construction tools repair plumbing electric lighting furniture kitchen bathroom bed bath
  kids baby children family home life love date wedding events party gifts flowers cakes
  charity foundation church temple hall hotel motel inn suite rooms rent rental lease
  taxi limo transport logistics shipping delivery freight cargo express courier moving
  storage warehouse industrial supply supplies equipment machinery metal steel gold silver
  mining oil gas chemical plastic paper wood glass paint coating adhesive lab laboratory
  research analytics data database server servers hosting domains website websites web
  internet intranet extranet portal portals directory directories search seo marketing
  advertising ads promo sale sales deals discount coupons voucher tickets booking
  reservations menu order orders shop shopping store stores market markets mall outlet
  fashion shoes toys games books book library education degree college university
  test example invalid localhost local internal lan onion`.split(/\s+/),
);
const FILE_EXT = new Set(
  `json md js mjs cjs ts tsx jsx css html htm yaml yml txt png jpg jpeg gif svg webp ico
  pdf zip gz tar wasm map log db sqlite sql key pem crt p12 lock env sh go mod sum toml
  ini conf cfg out err tmp bak patch diff xml csv tsv mp4 webm mp3 opus wav ttf otf woff
  woff2 eot bin exe dll so dylib node py rb java class jar war apk dmg iso img qcow2 raw`.split(
    /\s+/,
  ),
);
// 裸域名只扫描非源码文本：源码中 obj.prop 会被误判为域名；URL/邮箱/IP/密钥/路径仍扫描全部文件。
const CODE_EXT = new Set('js mjs cjs ts tsx jsx go sh py rb java css sql html htm'.split(' '));
// 这些后缀在源码/配置里更多是属性名（obj.name、logger.info、result.audio 等），裸域名不据此命中；
// 真实域名仍可从 URL/邮箱形式命中。
const TLD_COLLISION = new Set(
  `name audio chat info run code codes email host data database server servers hosting web
  websites`.split(/\s+/),
);

function allowedByPatterns(value: string, entries: readonly ScanPattern[] | undefined): boolean {
  return (entries || []).some((entry) => {
    try {
      return new RegExp(`^(?:${entry.pattern})$`, 'i').test(value);
    } catch {
      return false;
    }
  });
}

function pathForbidden(value: string, forbidden: readonly ScanPattern[] | undefined): boolean {
  return (forbidden || []).some((entry) => {
    try {
      return new RegExp(entry.pattern).test(value);
    } catch {
      return false;
    }
  });
}

function stripUrlTail(value: unknown): string {
  return String(value).replace(/[\s.,;:!?)\]}>'"`|，。；：！？、]+$/u, '');
}

function urlCandidates(line: string): UrlCandidate[] {
  return [...line.matchAll(/https?:\/\/[^\s"'`<>\\]+/gi)].map((match) => ({
    value: stripUrlTail(match[0]),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function isBareDomainFile(file: string): boolean {
  const ext = path
    .extname(String(file || ''))
    .slice(1)
    .toLowerCase();
  return !CODE_EXT.has(ext);
}

function isKnownTld(tld: string): boolean {
  return COMMON_GTLD.has(tld);
}

function isBareDomainToken(token: string, file: string): boolean {
  if (!token || token.length > 253) return false;
  if (/^\d+(?:\.\d+)+$/.test(token)) return false;
  if (/[${}<>*]/.test(token)) return false;
  const labels = token.split('.');
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1].toLowerCase();
  if (!/^[a-z]{2,24}$/.test(tld)) return false;
  if (FILE_EXT.has(tld) || TLD_COLLISION.has(tld)) return false;
  if (!isKnownTld(tld)) return false;
  // 源码里的 obj.prop 会被当成裸域名（如 m.download、page.keyboard.press）；
  // 裸域名只在非源码文本检查，源码中的 URL/邮箱/IP/密钥/路径仍全量扫描。
  if (!isBareDomainFile(file)) return false;
  return labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function bareDomainCandidates(
  line: string,
  file: string,
  skipRanges: Array<{ start: number; end: number }> = [],
): string[] {
  const found: string[] = [];
  for (const match of line.matchAll(
    /(?<![A-Za-z0-9_.-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}(?![A-Za-z0-9_.-])/g,
  )) {
    if (match.index > 0 && line[match.index - 1] === '\\') continue;
    if (skipRanges.some((range) => match.index >= range.start && match.index < range.end)) continue;
    if (!isBareDomainToken(match[0], file)) continue;
    found.push(match[0]);
  }
  return found;
}

function secretHit(line: string, manifest: ScanManifest): boolean {
  const allow = manifest.allowlist?.secretAllowPatterns || [];
  const candidates = [];
  const patterns = [
    /\bghp_[A-Za-z0-9]{10,}\b/g,
    /\bgh[osu]_[A-Za-z0-9]{20,}\b/g,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    /\bpat_[A-Za-z0-9]{48}\b/g,
    /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
    /\bnpm_[A-Za-z0-9]{36}\b/g,
    /\bAKIA[0-9A-Z]{16}\b/g,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
    /\bsk-[A-Za-z0-9]{32,}\b/g,
    /\bsk-proj-[A-Za-z0-9_-]{20,}\b/g,
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}\b/g,
  ];
  for (const pattern of patterns) {
    for (const match of line.matchAll(pattern)) candidates.push(match[0]);
  }
  const privateKey = `${'BEGIN'} (?:RSA |EC |OPENSSH )?${'PRIVATE'} KEY`;
  if (new RegExp(privateKey).test(line)) candidates.push('private-key-shape');
  if (!candidates.length) return false;
  return candidates.some(
    (value) => value === 'private-key-shape' || !allowedByPatterns(value, allow),
  );
}

export function externalForbidden(env: NodeJS.ProcessEnv = process.env): ScanPattern[] {
  const raw = env.SUB_DECK_PUBLIC_DENY_PATHS;
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('SUB_DECK_PUBLIC_DENY_PATHS 必须是 JSON 数组');
  }
  if (!Array.isArray(parsed)) throw new Error('SUB_DECK_PUBLIC_DENY_PATHS 必须是 JSON 数组');
  const entries = parsed
    .map((entry) =>
      typeof entry === 'string'
        ? { pattern: entry, reason: '外部注入 denylist' }
        : { pattern: entry?.pattern, reason: entry?.reason || '外部注入 denylist' },
    )
    .filter((entry) => entry.pattern);
  for (const entry of entries) {
    try {
      new RegExp(entry.pattern);
    } catch {
      throw new Error('SUB_DECK_PUBLIC_DENY_PATHS 含无效正则');
    }
  }
  return entries;
}

export function withExternalDeny(
  manifest: ScanManifest,
  env: NodeJS.ProcessEnv = process.env,
): ScanManifest {
  const extra = externalForbidden(env);
  if (!extra.length) return manifest;
  const paths = manifest.allowlist?.paths || {};
  return {
    ...manifest,
    allowlist: {
      ...manifest.allowlist,
      paths: { ...paths, forbidden: [...(paths.forbidden || []), ...extra] },
    },
  };
}

function scanUrlHosts(
  line: string,
  {
    file,
    lineNo,
    hostList,
    ipList,
    add,
  }: {
    file: string;
    lineNo: number;
    hostList: HostPattern[];
    ipList: HostPattern[];
    add: AddHit;
  },
): UrlCandidate[] {
  const urls = urlCandidates(line);
  for (const { value: url, end } of urls) {
    // 源码字符串里的 \t/\n 等转义会把 URL 截断成不完整 host；不作为命中依据。
    if (line[end] === '\\') continue;
    // `'http://printer.' + 'local/'` 这类拼接会在点号处截断；不以残缺 host 判定。
    if (line[end - 1] === '.' && /["'`]/.test(line[end] || '')) continue;
    // 占位符只放宽 path/query 与端口/userinfo：host 部分含 ${}/{} 等占位符时无法判定 host 才跳过；
    // host 是真实域名时（即使路径/查询/端口含模板占位符）仍必须校验 host。
    const rest = url.slice(url.indexOf('://') + 3);
    const authorityEnd = rest.search(/[/?#]/);
    const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
    const at = authority.lastIndexOf('@');
    const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
    const colon = hostPort.startsWith('[') ? -1 : hostPort.indexOf(':');
    const hostPart = colon >= 0 ? hostPort.slice(0, colon) : hostPort;
    if (/[${}<>'"`\\]/.test(hostPart)) continue;
    let host;
    let parsed = true;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      parsed = false;
      if (rest.startsWith('[')) continue;
      host = (hostPart || '').toLowerCase();
    }
    host = host.replace(/^\[|\]$/g, '');
    if (!host || !/^[a-z0-9._-]+$/.test(host)) continue;
    if (net.isIP(host)) {
      if (!ipAllowed(host, ipList)) add(file, lineNo, 'ip');
      continue;
    }
    // 单标签 host 只在确为 URL 边界时判定；`https://exa mple.test` 这类被空格截断的
    // 残缺 URL 不按 `exa` 误报（后随内容仍像一个带点的域名时跳过）。
    if (!host.includes('.') && /^\s+\S*\.[A-Za-z]{2,}/.test(line.slice(end))) continue;
    if (!parsed && !host.includes('.')) continue;
    if (!hostAllowed(host, hostList, ipList)) add(file, lineNo, 'url-host');
  }
  return urls;
}

export function scanLine(
  line: string,
  {
    file,
    lineNo,
    manifest,
    add,
    binary = false,
  }: {
    file: string;
    lineNo: number;
    manifest: ScanManifest;
    add: AddHit;
    binary?: boolean;
  },
): void {
  const hostList = manifest.allowlist?.hosts || [];
  const ipList = manifest.allowlist?.ips || [];
  const paths = manifest.allowlist?.paths?.forbidden || [];

  const urls = scanUrlHosts(line, { file, lineNo, hostList, ipList, add });

  if (!binary) {
    for (const domain of bareDomainCandidates(line, file, urls)) {
      if (!hostAllowed(domain, hostList, ipList)) add(file, lineNo, 'domain');
    }

    for (const match of line.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
      if (!ipAllowed(match[0], ipList)) add(file, lineNo, 'ipv4');
    }

    for (const match of line.matchAll(/\b(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}\b/g)) {
      const value = match[0];
      if (!value.includes(':') || net.isIPv4(value)) continue;
      if (!net.isIPv6(value)) continue;
      if (!ipAllowed(value, ipList)) add(file, lineNo, 'ipv6');
    }
  }

  for (const match of line.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
    const at = match[0].lastIndexOf('@');
    const domain = match[0].slice(at + 1).toLowerCase();
    if (!hostAllowed(domain, hostList, ipList)) add(file, lineNo, 'email');
  }

  if (pathForbidden(line, paths)) add(file, lineNo, 'credential-path');
  if (secretHit(line, manifest)) add(file, lineNo, 'secret');
}

function isBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8192).includes(0);
}

function printableStrings(buffer: Buffer): string[] {
  return buffer
    .toString('latin1')
    .split(/[^\x20-\x7e]+/)
    .filter((item) => item.length >= 6);
}

export function scanTree(target: string, manifest: ScanManifest, env = process.env): ScanSummary {
  const effective = withExternalDeny(manifest, env);
  // 清单/外部 denylist 的路径与密钥允许正则必须可编译；写错时 fail-closed，而不是静默忽略。
  const regexLists: Array<[string, ScanPattern[]]> = [
    ['allowlist.paths.forbidden', effective.allowlist?.paths?.forbidden || []],
    ['allowlist.secretAllowPatterns', effective.allowlist?.secretAllowPatterns || []],
  ];
  for (const [label, entries] of regexLists) {
    for (const entry of entries) {
      try {
        new RegExp(entry.pattern);
      } catch {
        throw new Error(`${label} 含无效正则`);
      }
    }
  }
  const hits: ScanHit[] = [];
  const seen = new Set<string>();
  let scanned = 0;
  const add: AddHit = (file, line, category) => {
    const key = `${file}:${line}:${category}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({ file, line, category });
  };

  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const relative = path.relative(target, full).split(path.sep).join('/');
      scanned += 1;
      const buffer = fs.readFileSync(full);
      if (isBinary(buffer)) {
        // 非文本二进制只按可读字符串检查高信号类别（URL/邮箱/路径/密钥），不做裸域名/IP 判定。
        if (
          !PNG_EXT.has(path.extname(entry.name).toLowerCase()) &&
          buffer.length > 16 * 1024 * 1024
        )
          continue;
        for (const text of printableStrings(buffer)) {
          scanLine(text, { file: relative, lineNo: 1, manifest: effective, add, binary: true });
        }
        continue;
      }
      const lines = buffer.toString('utf8').split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        scanLine(lines[i], { file: relative, lineNo: i + 1, manifest: effective, add });
      }
    }
  };
  walk(target);
  return { scanned, hits };
}
