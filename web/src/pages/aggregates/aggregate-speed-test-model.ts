/*
 * 订阅节点测速分区：纯函数模型（状态推导、失败类别文案、延迟格式）。
 * 失败类别只显示固定文案，不透出原始错误/地址/端口（AC-04/AC-07）。
 */

export type SpeedtestState = 'loading' | 'error' | 'unavailable' | 'empty' | 'running' | 'ready';

export interface SpeedtestRecordLike {
  ok: boolean;
  failure: string;
  latencyMs: number | null;
  layer: 'tcp' | 'tunnel';
  measuredAt: string;
}

export interface SpeedtestNodeViewLike {
  nodeName: string;
  protocol: string;
  tcpOnly: boolean;
  duplicates: number;
  latest: SpeedtestRecordLike | null;
  history: SpeedtestRecordLike[];
}

/** 失败类别 → 固定文案（02 §3.2 建议 + 03 定值）；未知类别统一「探测失败」。 */
const FAILURE_TEXT: Readonly<Record<string, string>> = Object.freeze({
  '': '',
  blocked: '地址被阻止',
  timeout: '超时',
  refused: '连接失败',
  reset: '连接被重置',
  dns: '域名解析失败',
  tls: 'TLS 握手失败',
  proxy: '隧道失败',
  auth: '需要认证',
  target: '探测目标失败',
  invalid: '节点无效',
  aborted: '中止',
  other: '探测失败',
});

export function failureText(failure: string): string {
  return FAILURE_TEXT[failure] || '探测失败';
}

/** 延迟取整毫秒展示；空值显示「—」。 */
export function formatLatency(latencyMs: number | null): string {
  if (latencyMs === null || !Number.isFinite(latencyMs)) return '—';
  return `${Math.max(0, Math.trunc(latencyMs))} ms`;
}

/** 代理节点以隧道结果为准，其余节点以 TCP 结果为准（02 §1 第 3 点口径）。 */
export function latestOf(node: SpeedtestNodeViewLike): SpeedtestRecordLike | null {
  return node.latest;
}

/** 状态矩阵推导（02 §3.1）：loading → error → unavailable → running → empty → ready。 */
export function deriveSpeedtestState(
  view: { isPending: boolean; isError: boolean },
  availability: SpeedtestAvailability,
  busy: boolean,
  nodeCount: number,
): SpeedtestState {
  if (view.isPending) return 'loading';
  if (view.isError) return 'error';
  if (availability !== 'available') return 'unavailable';
  if (busy) return 'running';
  if (nodeCount === 0) return 'empty';
  return 'ready';
}

export type SpeedtestAvailability = 'available' | 'no_content' | 'no_nodes';

/** 不可用原因（02 §3.1「不可用」）；可测速返回 null。 */
export function speedtestUnavailableReason(availability: SpeedtestAvailability): string | null {
  if (availability === 'no_content')
    return '聚合还没有可解析的节点内容，生成成功一次后可测速（仅支持 mihomo 与 sing-box 格式）';
  if (availability === 'no_nodes') return '订阅没有解析到代理节点';
  return null;
}
