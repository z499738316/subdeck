/*
 * 订阅节点测速：协议分类与节点投影（0.1）。
 * 只读取节点的 type/name/server/port 四个字段，其余字段（uuid/密码/路径/SNI/
 * skip-cert-verify/dialer-proxy 等）一律忽略（security-threats T9）。
 * 加密隧道只测 TCP 层（00 协议分层）；HTTP/HTTPS/SOCKS5 额外测隧道层。
 */

/** 节点投影：测速所需的最小字段（其余节点字段不进入本模块）。 */
export interface SpeedtestNodeInput {
  name: unknown;
  type: unknown;
  server: unknown;
  port: unknown;
}

export interface SpeedtestNode {
  /** 显示名（原始值；落库前由 normalizeNodeName 归一化）。 */
  name: string;
  /** 小写协议名（mihomo/sing-box 原始 type，未映射别名）。 */
  protocol: string;
  server: string;
  port: number;
}

/** 隧道层支持的协议：HTTP(S) 代理与 SOCKS5。 */
const TUNNEL_PROTOCOLS: ReadonlySet<string> = new Set(['http', 'https', 'socks5', 'socks']);

/** 端口合法范围；非整数或越界即失败，不发起连接。 */
export const PORT_MIN = 1;
export const PORT_MAX = 65535;

/** 节点总数上限（单次测速；超出拒绝触发，security-threats T4）。 */
export const SPEEDTEST_NODE_LIMIT = 1000;

export function readPort(value: unknown): number | null {
  const port = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(port) || port < PORT_MIN || port > PORT_MAX) return null;
  return port;
}

export function readServer(value: unknown): string {
  const server = String(value ?? '').trim();
  return server ? server.slice(0, 253) : '';
}

/** 是否支持隧道层（HTTP/HTTPS/SOCKS5 类代理）。 */
export function supportsTunnel(protocol: string): boolean {
  return TUNNEL_PROTOCOLS.has(protocol);
}

/**
 * 把订阅内容中的代理节点投影为测速输入；无效节点（缺 type/server/port）返回 null，
 * 由调用方跳过（不记结果——与内容质量统计口径一致）。
 */
export function toSpeedtestNode(raw: Record<string, unknown>): SpeedtestNode | null {
  const type = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
  if (!type) return null;
  const server = readServer(raw.server);
  const port = readPort(raw.port);
  if (!server || port === null) return null;
  const name = typeof raw.name === 'string' ? raw.name : '';
  return { name, protocol: type, server, port };
}

/** 同名节点合并（01 不明确点 2）：按显示名取首个节点探测。 */
export function mergeByName(
  nodes: SpeedtestNode[],
): Array<{ node: SpeedtestNode; duplicates: number }> {
  const firstByName = new Map<string, { node: SpeedtestNode; duplicates: number }>();
  for (const node of nodes) {
    const key = node.name;
    const existing = firstByName.get(key);
    if (existing) existing.duplicates += 1;
    else firstByName.set(key, { node, duplicates: 1 });
  }
  return [...firstByName.values()];
}
