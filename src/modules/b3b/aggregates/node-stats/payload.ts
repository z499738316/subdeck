/*
 * 节点骤降通知正文（4.9.0）：只含聚合名、格式、上一点→当前、减少数/比例、统计时间。
 * 不含节点名、服务器、端口、凭据、路径、公开 slug、token 或上游 URL。
 */

export const NODE_DROP_EVENT = 'subscription_nodes_dropped';

export const FORMAT_LABELS: Readonly<Record<string, string>> = Object.freeze({
  mihomo: 'mihomo',
  singbox: 'sing-box',
});

export function formatLabel(formatId: unknown): string {
  return FORMAT_LABELS[String(formatId)] || String(formatId || '');
}

function cleanName(value: unknown): string {
  return String(value ?? '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface PayloadAggregate {
  id?: unknown;
  name?: unknown;
  [key: string]: unknown;
}

interface PayloadPoint {
  nodeCount: number;
  statsAt?: unknown;
  [key: string]: unknown;
}

interface NodeDropPayloadInput {
  aggregate?: PayloadAggregate | null;
  formatId?: unknown;
  previous: PayloadPoint;
  current: PayloadPoint;
  percent?: number | null;
  at?: unknown;
}

export function buildNodeDropPayload({
  aggregate,
  formatId,
  previous,
  current,
  percent,
  at,
}: NodeDropPayloadInput) {
  const name = cleanName(aggregate?.name) || '未命名聚合';
  const dropped = previous.nodeCount - current.nodeCount;
  const ratio = typeof percent === 'number' && Number.isFinite(percent) ? Math.round(percent) : 0;
  const title = `订阅节点骤降：${name}`.slice(0, 160);
  const message = [
    `聚合：${name}`,
    `格式：${formatLabel(formatId)}`,
    `节点数：${previous.nodeCount} → ${current.nodeCount}`,
    `减少：${dropped} 个（${ratio}%）`,
    `统计时间：${String(at || current.statsAt || '')}`,
  ].join('\n');
  return {
    eventType: NODE_DROP_EVENT,
    eventKey: String(Number(aggregate?.id) || 0),
    objectName: name.slice(0, 200),
    title,
    message: message.slice(0, 1000),
  };
}
