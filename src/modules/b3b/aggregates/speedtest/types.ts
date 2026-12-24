/*
 * 订阅节点测速：视图类型与协议常量（service.ts 与 view.ts 共享，位于两者上游以避免导入环）。
 */
import type { SpeedtestLayer } from './repository.js';

export interface SpeedtestRecordView {
  nodeName: string;
  protocol: string;
  layer: SpeedtestLayer;
  latencyMs: number | null;
  ok: boolean;
  failure: string;
  measuredAt: string;
  runSeq: number;
}

export interface SpeedtestNodeView {
  nodeName: string;
  protocol: string;
  /** 最近一次结果（按轮次序号取最新；代理节点优先隧道层）。 */
  latest: SpeedtestRecordView | null;
  /** 仅 TCP 标注（AC-12：加密隧道协议）。 */
  tcpOnly: boolean;
  /** 同名节点数（≥2 显示标注）。 */
  duplicates: number;
  /** 最近记录（时间从近到远，≤20）。 */
  history: SpeedtestRecordView[];
}

export interface SpeedtestStatusView {
  running: boolean;
  jobId: string | null;
  done: number;
  total: number;
  startedAt: number | null;
}

/** 可测速性：available 可测；no_content 无可解析内容（从未成功生成/格式不支持）；no_nodes 解析出 0 节点。 */
export type SpeedtestAvailability = 'available' | 'no_content' | 'no_nodes';

export interface SpeedtestView {
  status: SpeedtestStatusView;
  lastRunSeq: number;
  lastMeasuredAt: string | null;
  availability: SpeedtestAvailability;
  nodes: SpeedtestNodeView[];
}

/** 加密隧道协议（AC-12「仅 TCP」标注）；与 node-stats PROTOCOL_ALIASES 对齐。 */
export const TCP_ONLY_PROTOCOLS: ReadonlySet<string> = new Set([
  'ss',
  'vmess',
  'vless',
  'trojan',
  'hysteria',
  'hysteria2',
  'tuic',
  'wireguard',
  'ssh',
]);

/** 隧道层探测结果（HTTP CONNECT / SOCKS5 共用）。 */
export interface TunnelProbeResult {
  ok: boolean;
  latencyMs: number | null;
  failure: string;
}
