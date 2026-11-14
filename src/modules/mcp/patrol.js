import { db } from '../../db.js';
import { checkAggregationServer, checkMcpServer } from './check.js';

/*
 * MCP 后台巡检：首跑延迟 30 秒，此后每 5 分钟一轮。
 *
 * - 单轮串行、不可重入：上一轮未结束时直接返回 false，不排队、不并发；
 * - 只检查启用的资源与「成员和聚合都启用」的聚合成员；
 * - 单项失败只记录并继续，不影响进程启动或其他后台任务；
 * - 定时器 unref，不阻止进程退出；SUB_DECK_MCP_SCHEDULER=0 时不注册。
 */

let backgroundTimer = null;
let patrolRunning = false;

export async function runMcpPatrolOnce() {
  if (patrolRunning) return false;
  patrolRunning = true;
  try {
    const rows = db.prepare('SELECT id FROM mcp_servers WHERE enabled = 1').all();
    for (const row of rows) await checkMcpServer(row.id).catch(() => null);
    const members = db
      .prepare(
        `SELECT member.aggregation_id, member.id
           FROM mcp_aggregation_servers AS member
           JOIN mcp_aggregations AS aggregation ON aggregation.id = member.aggregation_id
          WHERE member.enabled = 1 AND aggregation.enabled = 1`,
      )
      .all();
    for (const member of members) {
      await checkAggregationServer(member.aggregation_id, member.id).catch(() => null);
    }
    return true;
  } finally {
    patrolRunning = false;
  }
}

export function startMcpBackgroundRefresh() {
  if (String(process.env.SUB_DECK_MCP_SCHEDULER || '') === '0') return null;
  if (backgroundTimer) return backgroundTimer;
  const run = () => runMcpPatrolOnce().catch(() => null);
  const initial = setTimeout(run, 30_000);
  if (typeof initial.unref === 'function') initial.unref();
  backgroundTimer = setInterval(run, 5 * 60 * 1000);
  if (typeof backgroundTimer.unref === 'function') backgroundTimer.unref();
  return backgroundTimer;
}
