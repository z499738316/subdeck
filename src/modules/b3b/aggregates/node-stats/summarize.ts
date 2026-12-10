/*
 * 节点摘要（4.9.0）：协议归一、地区计数、重复身份判定。
 * 只输出计数与地区名；节点身份只在本次调用内存中比较，不返回、不落库、不哈希。
 */
import { NodeStatsParseError } from './parse-yaml.js';
import { detectRegion } from './regions.js';

/** 单节点 name/tag 与总节点数上限：超限按 parse_failed 处理，保证最坏输入有界。 */
export const MAX_NODE_COUNT = 5000;
export const MAX_LABEL_LENGTH = 256;
const SUMMARIZE_YIELD_EVERY = 64;

const PROTOCOL_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  shadowsocks: 'ss',
  ss: 'ss',
  socks: 'socks5',
  socks5: 'socks5',
  http: 'http',
  https: 'http',
  vmess: 'vmess',
  vless: 'vless',
  trojan: 'trojan',
  hysteria: 'hysteria',
  hysteria2: 'hysteria2',
  hy2: 'hysteria2',
  tuic: 'tuic',
  wireguard: 'wireguard',
  ssh: 'ssh',
  shadowtls: 'shadowtls',
  anytls: 'anytls',
  naive: 'naive',
  tor: 'tor',
});

/** 策略组/选择器/直连/拦截/DNS 不计入节点（两种格式共用）。 */
export const NON_NODE_TYPES: ReadonlySet<string> = Object.freeze(
  new Set(['selector', 'urltest', 'url-test', 'direct', 'block', 'dns', 'reject']),
);

interface TransportOptions {
  path?: unknown;
  serviceName?: unknown;
  'grpc-service-name'?: unknown;
  service_name?: unknown;
}

interface NodeLike {
  name?: unknown;
  tag?: unknown;
  type?: unknown;
  path?: unknown;
  'grpc-service-name'?: unknown;
  'ws-opts'?: TransportOptions | null;
  'h2-opts'?: TransportOptions | null;
  'http-opts'?: TransportOptions | null;
  'grpc-opts'?: TransportOptions | null;
  transport?: TransportOptions | null;
  uuid?: unknown;
  password?: unknown;
  auth?: unknown;
  auth_str?: unknown;
  token?: unknown;
  psk?: unknown;
  username?: unknown;
  server?: unknown;
  port?: unknown;
  server_port?: unknown;
  servername?: unknown;
  sni?: unknown;
  server_name?: unknown;
  'server-name'?: unknown;
}

export interface NodeSummary {
  nodeCount: number;
  dedupeCount: number;
  duplicateCount: number;
  protocolCounts: Record<string, number>;
  regionCounts: Record<string, number>;
}

export interface NodeSummaryLike {
  nodeCount?: number;
  dedupeCount?: number;
  duplicateCount?: number;
  protocolCounts?: Record<string, unknown> | null;
  regionCounts?: Record<string, unknown> | null;
  partial?: unknown;
}

type Checkpoint = () => unknown | Promise<unknown>;

export function normalizeProtocol(type: unknown): string {
  const key = String(type ?? '')
    .trim()
    .toLowerCase();
  return PROTOCOL_ALIASES[key] || '其他';
}

function readPath(node: NodeLike): string {
  const direct = node.path ?? node['grpc-service-name'];
  if (direct !== undefined && direct !== null && String(direct).trim()) return String(direct);
  const keys: Array<'ws-opts' | 'h2-opts' | 'http-opts' | 'grpc-opts' | 'transport'> = [
    'ws-opts',
    'h2-opts',
    'http-opts',
    'grpc-opts',
    'transport',
  ];
  for (const key of keys) {
    const opts = node[key];
    if (!opts || typeof opts !== 'object') continue;
    const value = opts.path ?? opts.serviceName ?? opts['grpc-service-name'] ?? opts.service_name;
    if (value !== undefined && value !== null && String(value).trim()) return String(value);
  }
  return '';
}

function readAuth(node: NodeLike): string {
  const candidates = [node.uuid, node.password, node.auth, node.auth_str, node.token, node.psk];
  for (const value of candidates) {
    if (value !== undefined && value !== null && String(value).trim() !== '') return String(value);
  }
  const username = String(node.username ?? '').trim();
  const password = String(node.password ?? '').trim();
  return username && password ? `${username}\u0000${password}` : '';
}

/**
 * 连接身份：协议 + 服务器 + 端口 + 认证标识 + 路径 + SNI。
 * 缺服务器/端口/认证标识（且无路径）时返回空串，表示不参与重复判定。
 */
export function nodeIdentity(node: NodeLike): string {
  const type = normalizeProtocol(node.type);
  const server = String(node.server ?? '').trim();
  const port = String(node.port ?? node.server_port ?? '').trim();
  const auth = readAuth(node);
  const path = readPath(node);
  if (!server || !port || (!auth && !path)) return '';
  const sni = String(
    node.servername ?? node.sni ?? node.server_name ?? node['server-name'] ?? '',
  ).trim();
  return [type, server, port, auth, path, sni].join('\u0001');
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] || 0) + 1;
}

/**
 * 节点数组 → 摘要计数；协议/地区和均等于 nodeCount。
 * 逐节点循环定期 checkpoint（deadline/关闭检查并让出事件循环），最坏输入受 5 秒预算约束。
 */
export async function summarizeNodes(
  nodes: unknown,
  { checkpoint }: { checkpoint?: Checkpoint } = {},
): Promise<NodeSummary> {
  const list: NodeLike[] = Array.isArray(nodes) ? nodes : [];
  const protocolCounts: Record<string, number> = {};
  const regionCounts: Record<string, number> = {};
  const identities = new Set<string>();
  let nodeCount = 0;
  let duplicateCount = 0;
  for (let index = 0; index < list.length; index += 1) {
    if (typeof checkpoint === 'function' && index % SUMMARIZE_YIELD_EVERY === 0) {
      await checkpoint();
    }
    const node = list[index];
    const name = node?.name;
    const tag = node?.tag;
    if (
      (typeof name === 'string' && name.length > MAX_LABEL_LENGTH) ||
      (typeof tag === 'string' && tag.length > MAX_LABEL_LENGTH)
    ) {
      throw new NodeStatsParseError('节点名称过长');
    }
    const type = String(node?.type ?? '')
      .trim()
      .toLowerCase();
    if (NON_NODE_TYPES.has(type)) continue;
    nodeCount += 1;
    if (nodeCount > MAX_NODE_COUNT) throw new NodeStatsParseError('节点数量超出上限');
    bump(protocolCounts, normalizeProtocol(type));
    bump(regionCounts, detectRegion(name ?? tag));
    const identity = nodeIdentity(node);
    if (!identity) continue;
    if (identities.has(identity)) duplicateCount += 1;
    else identities.add(identity);
  }
  return {
    nodeCount,
    dedupeCount: nodeCount - duplicateCount,
    duplicateCount,
    protocolCounts,
    regionCounts,
  };
}

function stableCounts(counts: Record<string, unknown> | null | undefined): string {
  const source: Record<string, unknown> = counts && typeof counts === 'object' ? counts : {};
  return Object.keys(source)
    .sort()
    .map((key) => `${key}:${Number(source[key]) || 0}`)
    .join('|');
}

/** 摘要等价比较（键序无关；partial 单独由存储层处理）。 */
export function sameSummary(
  left: NodeSummaryLike | null | undefined,
  right: NodeSummaryLike | null | undefined,
): boolean {
  if (!left || !right) return false;
  return (
    left.nodeCount === right.nodeCount &&
    left.dedupeCount === right.dedupeCount &&
    left.duplicateCount === right.duplicateCount &&
    stableCounts(left.protocolCounts) === stableCounts(right.protocolCounts) &&
    stableCounts(left.regionCounts) === stableCounts(right.regionCounts) &&
    Number(left.partial) === Number(right.partial)
  );
}
