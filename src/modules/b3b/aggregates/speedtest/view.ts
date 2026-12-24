/*
 * 订阅节点测速：结果视图（AC-04）——最近一次 + 每节点历史 ≤20；进行中返回状态。
 * 代理节点以隧道结果为准，其余节点取 TCP（02 §3.2「可用」口径）。
 */
import { normalizeNodeName } from './normalize.js';
import { mergeByName, supportsTunnel, type SpeedtestNode } from './nodes.js';
import {
  TCP_ONLY_PROTOCOLS,
  type SpeedtestNodeView,
  type SpeedtestRecordView,
  type SpeedtestStatusView,
  type SpeedtestView,
} from './types.js';
import {
  SPEEDTEST_RETENTION as SPEEDTEST_RETENTION_VIEW,
  type SpeedtestRepository,
  type SpeedtestResultRow,
} from './repository.js';
import type { SpeedtestJobRegistry } from './jobs.js';

/** 结果行 → 视图记录；runSeq 为轮次序号（列表已按 run_seq、measured_at 倒序）。 */
function toRecordView(row: SpeedtestResultRow): SpeedtestRecordView {
  return {
    nodeName: row.node_name,
    protocol: row.protocol,
    layer: row.layer,
    latencyMs: row.latency_ms,
    ok: row.ok === 1,
    failure: row.failure,
    measuredAt: row.measured_at,
    runSeq: row.run_seq,
  };
}

/** 结果视图（AC-04）：代理节点以隧道结果为准，其余取 TCP；历史按时间从近到远 ≤20。 */
export function buildSpeedtestView(
  repo: SpeedtestRepository,
  jobs: SpeedtestJobRegistry,
  aggregateId: number,
  currentNodes: SpeedtestNode[] | null,
): SpeedtestView {
  const id = Number(aggregateId);
  const job = jobs.get(id);
  const status: SpeedtestStatusView = job
    ? {
        running: true,
        jobId: job.jobId,
        done: job.done,
        total: job.total,
        startedAt: job.startedAt,
      }
    : { running: false, jobId: null, done: 0, total: 0, startedAt: null };
  const rows = repo.listByAggregate(id).map(toRecordView);
  const byName = new Map<string, SpeedtestRecordView[]>();
  for (const row of rows) {
    const list = byName.get(row.nodeName);
    if (list) list.push(row);
    else byName.set(row.nodeName, [row]);
  }
  // 最近一轮 = 结果中最大的轮次序号（R3：按轮次而非写入时间）。
  const lastRunSeq = rows.reduce((max, row) => Math.max(max, row.runSeq), 0);
  const lastMeasuredAt = rows[0]?.measuredAt ?? null;
  const sources = currentNodes
    ? mergeByName(currentNodes).map((item) => ({
        nodeName: normalizeNodeName(item.node.name),
        duplicates: item.duplicates,
        protocol: item.node.protocol,
      }))
    : [...byName.keys()].map((nodeName) => ({
        nodeName,
        duplicates: 1,
        protocol: byName.get(nodeName)?.[0]?.protocol ?? '',
      }));
  const nodes: SpeedtestNodeView[] = sources.map((source) => {
    const history = (byName.get(source.nodeName) ?? []).slice(0, SPEEDTEST_RETENTION_VIEW);
    const tunnel = history.find((item) => item.layer === 'tunnel');
    const tcp = history.find((item) => item.layer === 'tcp');
    const latest = supportsTunnel(source.protocol) ? (tunnel ?? tcp ?? null) : (tcp ?? null);
    return {
      nodeName: source.nodeName,
      protocol: source.protocol,
      latest,
      tcpOnly: TCP_ONLY_PROTOCOLS.has(source.protocol),
      duplicates: source.duplicates,
      history,
    };
  });
  // currentNodes 由内容源投影：null = 无可解析内容；[] = 解析出 0 节点。
  const availability =
    currentNodes === null ? 'no_content' : currentNodes.length ? 'available' : 'no_nodes';
  return { status, lastRunSeq, lastMeasuredAt, availability, nodes };
}
