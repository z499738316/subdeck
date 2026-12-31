/*
 * Shadowrocket 完整配置节点转换：引擎 target=V2Ray 输出 Base64 URI 列表，
 * 解码为逐行 URI 并转换为 `.conf` `[Proxy]` 行（`名称 = 协议, 服务器, 端口, ...`）。
 * 无法转换的 URI 行跳过（整段不失败）；字段清洗控制字符/逗号防注入。
 * 说明：`.conf` 内嵌 `[Proxy]` 是否被 Shadowrocket 真机接受未经真机验证，仅做结构输出。
 */
import { type IniNodeLine, sanitizeNodeText } from './full-config-ini.js';

const MAX_BASE64_LENGTH = 512 * 1024;
const SCHEMES = ['vless://', 'trojan://', 'ss://', 'hysteria2://', 'hy2://', 'vmess://'];

function decodeBase64(text: string): string {
  const compact = text.replace(/\s+/g, '');
  if (!compact || compact.length > MAX_BASE64_LENGTH) return '';
  const normalized = compact.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  try {
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    if (!decoded || decoded.includes('\uFFFD')) return '';
    return decoded;
  } catch {
    return '';
  }
}

function decodeEngineUris(engineOutput: unknown): string[] {
  const text = String(engineOutput ?? '').trim();
  if (!text) return [];
  const raw = text.includes('://') ? text : decodeBase64(text);
  if (!raw) return [];
  return raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => sanitizeNodeText(line))
    .filter(Boolean);
}

function cleanField(value: unknown): string {
  return sanitizeNodeText(value).replace(/,/g, ' ').trim();
}

function cleanHost(hostname: string): string {
  let host = sanitizeNodeText(hostname);
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host || /[\s,]/.test(host)) return '';
  return host;
}

function portOf(value: unknown): number {
  const text = String(value ?? '').trim();
  if (!/^\d{1,5}$/.test(text)) return 0;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : 0;
}

function fragmentName(hash: string, fallback: string): string {
  let name = fallback;
  if (hash.startsWith('#')) {
    try {
      name = decodeURIComponent(hash.slice(1));
    } catch {
      name = hash.slice(1);
    }
  }
  return cleanField(name);
}

function urlFields(raw: string) {
  try {
    const parsed = new URL(raw);
    return {
      user: decodeURIComponent(parsed.username || ''),
      pass: decodeURIComponent(parsed.password || ''),
      host: cleanHost(parsed.hostname),
      port: portOf(parsed.port),
      name: fragmentName(parsed.hash, ''),
      query: parsed.searchParams,
    };
  } catch {
    return null;
  }
}

function truthy(value: string | null): boolean {
  return value === '1' || value === 'true';
}

function transportParams(query: URLSearchParams): string[] {
  const params: string[] = [];
  const network = String(query.get('type') || query.get('net') || '').toLowerCase();
  if (network === 'ws' || network === 'websocket') {
    params.push('ws=true');
    const path = cleanField(query.get('path') || '');
    if (path) params.push(`ws-path=${path}`);
    const wsHost = cleanField(query.get('host') || '');
    if (wsHost) params.push(`ws-headers=Host:${wsHost}`);
  }
  const sni = cleanField(query.get('sni') || query.get('peer') || '');
  if (sni) params.push(`sni=${sni}`);
  if (truthy(query.get('allowInsecure')) || truthy(query.get('insecure'))) {
    params.push('skip-cert-verify=true');
  }
  return params;
}

function convertVless(raw: string, query: URLSearchParams): { name: string; line: string } | null {
  const fields = urlFields(raw);
  if (!fields || !fields.user || !fields.host || !fields.port || !fields.name) return null;
  const params = [`username=${cleanField(fields.user)}`];
  const security = String(query.get('security') || '').toLowerCase();
  if (security === 'tls' || security === 'reality') params.push('tls=true');
  const flow = cleanField(query.get('flow') || '');
  if (flow) params.push(`flow=${flow}`);
  params.push(...transportParams(query));
  return {
    name: fields.name,
    line: `${fields.name} = vless, ${fields.host}, ${fields.port}, ${params.join(', ')}`,
  };
}

function convertTrojan(raw: string, query: URLSearchParams): { name: string; line: string } | null {
  const fields = urlFields(raw);
  if (!fields || !fields.user || !fields.host || !fields.port || !fields.name) return null;
  const params = [`password=${cleanField(fields.user)}`, ...transportParams(query)];
  return {
    name: fields.name,
    line: `${fields.name} = trojan, ${fields.host}, ${fields.port}, ${params.join(', ')}`,
  };
}

function convertHysteria2(
  raw: string,
  query: URLSearchParams,
): { name: string; line: string } | null {
  const fields = urlFields(raw);
  if (!fields || !fields.user || !fields.host || !fields.port || !fields.name) return null;
  const params = [`password=${cleanField(fields.user)}`];
  const sni = cleanField(query.get('sni') || '');
  if (sni) params.push(`sni=${sni}`);
  if (truthy(query.get('insecure')) || truthy(query.get('allowInsecure'))) {
    params.push('skip-cert-verify=true');
  }
  return {
    name: fields.name,
    line: `${fields.name} = hysteria2, ${fields.host}, ${fields.port}, ${params.join(', ')}`,
  };
}

function splitHostPort(value: string): { host: string; port: number } | null {
  const match = /^\[([^\]]+)\]:(\d{1,5})$/.exec(value) || /^([^:]+):(\d{1,5})$/.exec(value);
  if (!match) return null;
  const host = cleanHost(match[1]);
  const port = portOf(match[2]);
  if (!host || !port) return null;
  return { host, port };
}

function decodeBase64Text(value: string): string {
  return decodeBase64(value);
}

function convertShadowsocks(raw: string): { name: string; line: string } | null {
  const withoutScheme = raw.slice('ss://'.length);
  const hashIndex = withoutScheme.indexOf('#');
  const namePart = hashIndex >= 0 ? withoutScheme.slice(hashIndex + 1) : '';
  const main = (hashIndex >= 0 ? withoutScheme.slice(0, hashIndex) : withoutScheme).split('?')[0];
  const atIndex = main.lastIndexOf('@');
  let credentialsPart: string;
  let hostPart: string;
  if (atIndex >= 0) {
    credentialsPart = main.slice(0, atIndex);
    hostPart = main.slice(atIndex + 1);
  } else {
    const decoded = decodeBase64Text(main);
    const decodedAt = decoded.lastIndexOf('@');
    if (decodedAt < 0) return null;
    credentialsPart = decoded.slice(0, decodedAt);
    hostPart = decoded.slice(decodedAt + 1);
    const credentials = credentialsPart.split(':');
    if (credentials.length < 2) return null;
    credentialsPart = `${credentials[0]}:${credentials.slice(1).join(':')}`;
  }
  let credentials = credentialsPart;
  if (!credentials.includes(':')) credentials = decodeBase64Text(credentialsPart);
  const colon = credentials.indexOf(':');
  if (colon <= 0) return null;
  const method = cleanField(credentials.slice(0, colon));
  const password = cleanField(credentials.slice(colon + 1));
  const hostPort = splitHostPort(hostPart);
  if (!method || !password || !hostPort) return null;
  let name: string;
  try {
    name = cleanField(decodeURIComponent(namePart));
  } catch {
    name = cleanField(namePart);
  }
  if (!name) return null;
  return {
    name,
    line: `${name} = ss, ${hostPort.host}, ${hostPort.port}, encrypt-method=${method}, password=${password}`,
  };
}

function convertVmess(raw: string): { name: string; line: string } | null {
  const payload = raw.slice('vmess://'.length).split('#')[0];
  const decoded = decodeBase64Text(payload);
  if (!decoded) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(decoded) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const host = cleanHost(String(parsed.add ?? ''));
  const port = portOf(parsed.port);
  const id = cleanField(parsed.id ?? '');
  if (!host || !port || !id) return null;
  const name = cleanField(parsed.ps ?? '') || `${host}:${port}`;
  const params = [
    `username=${id}`,
    `alterId=${cleanField(parsed.aid ?? 1) || '1'}`,
    `cipher=${cleanField(parsed.scy ?? 'auto') || 'auto'}`,
  ];
  if (String(parsed.tls ?? '').toLowerCase() === 'tls') params.push('tls=true');
  const sni = cleanField(parsed.sni ?? '');
  if (sni) params.push(`sni=${sni}`);
  if (String(parsed.net ?? '').toLowerCase() === 'ws') {
    params.push('ws=true');
    const path = cleanField(parsed.path ?? '');
    if (path) params.push(`ws-path=${path}`);
    const wsHost = cleanField(parsed.host ?? '');
    if (wsHost) params.push(`ws-headers=Host:${wsHost}`);
  }
  return { name, line: `${name} = vmess, ${host}, ${port}, ${params.join(', ')}` };
}

function convertUri(uri: string): IniNodeLine | null {
  const lower = uri.toLowerCase();
  if (!SCHEMES.some((scheme) => lower.startsWith(scheme))) return null;
  let converted: { name: string; line: string } | null = null;
  if (lower.startsWith('vless://')) {
    const query = urlFields(uri)?.query ?? new URLSearchParams();
    converted = convertVless(uri, query);
  } else if (lower.startsWith('trojan://')) {
    const query = urlFields(uri)?.query ?? new URLSearchParams();
    converted = convertTrojan(uri, query);
  } else if (lower.startsWith('hysteria2://') || lower.startsWith('hy2://')) {
    const query = urlFields(uri)?.query ?? new URLSearchParams();
    converted = convertHysteria2(uri, query);
  } else if (lower.startsWith('ss://')) {
    converted = convertShadowsocks(uri);
  } else if (lower.startsWith('vmess://')) {
    converted = convertVmess(uri);
  }
  if (!converted) return null;
  const name = sanitizeNodeText(converted.name);
  if (!name || /[\r\n]/.test(name)) return null;
  return { name, line: converted.line };
}

/** 将引擎输出的 Base64 URI 列表转换为 Shadowrocket `.conf` [Proxy] 行；不可转换行跳过。 */
export function convertShadowrocketNodes(engineOutput: unknown): IniNodeLine[] {
  const uris = decodeEngineUris(engineOutput);
  if (!uris.length && String(engineOutput ?? '').trim()) {
    // 无法解码 Base64 或输出异常：按“全部不可转换”处理（保留模板静态节点）。
    return [];
  }
  const out: IniNodeLine[] = [];
  const seen = new Set<string>();
  for (const uri of uris) {
    const converted = convertUri(uri);
    if (!converted || seen.has(converted.name)) continue;
    seen.add(converted.name);
    out.push(converted);
  }
  return out;
}
