/*
 * 订阅节点测速：结果存储（迁移 015）与每节点滚动保留（AC-05，T8）。
 * 插入与清理在同一事务；清理条件限定聚合 id + 显示名 + 层级类型。
 * 只写节点显示名/协议/层级/延迟/成败/失败类别/时间；不写地址端口凭据（T6/T9）。
 */
import type { PlatformDatabase, SqlRow } from '../../../../types/db.js';

/** 每节点每层级保留的最近记录数（01 AC-05）。 */
export const SPEEDTEST_RETENTION = 20;

export type SpeedtestLayer = 'tcp' | 'tunnel';

export interface SpeedtestResultRow extends SqlRow {
  id: number;
  aggregate_id: number;
  node_name: string;
  protocol: string;
  layer: SpeedtestLayer;
  latency_ms: number | null;
  ok: number;
  failure: string;
  run_seq: number;
  measured_at: string;
}

export interface SpeedtestResultInsert {
  aggregateId: number;
  nodeName: string;
  protocol: string;
  layer: SpeedtestLayer;
  latencyMs: number | null;
  ok: boolean;
  failure: string;
  /** 轮次序号（每次触发/重测作业递增）；「最近一次」按它优先排序。 */
  runSeq: number;
  measuredAt: string;
}

const RESULT_COLUMNS = `id, aggregate_id, node_name, protocol, layer, latency_ms, ok, failure, run_seq, measured_at`;

function rowToResult(row: SpeedtestResultRow): SpeedtestResultRow {
  return row;
}

/** 插入一条结果并滚动清理该节点该层级超出保留数的最旧记录（同一事务，T8）。 */
function insertWithRetention(
  db: PlatformDatabase,
  input: SpeedtestResultInsert,
  retention = SPEEDTEST_RETENTION,
): number {
  db.exec('BEGIN IMMEDIATE');
  try {
    const info = db
      .prepare(
        `INSERT INTO subscription_speedtest_results
           (aggregate_id, node_name, protocol, layer, latency_ms, ok, failure, run_seq, measured_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        Number(input.aggregateId),
        String(input.nodeName),
        String(input.protocol),
        input.layer,
        input.latencyMs === null ? null : Math.max(0, Math.trunc(Number(input.latencyMs))),
        input.ok ? 1 : 0,
        String(input.failure),
        Math.max(0, Math.trunc(Number(input.runSeq) || 0)),
        String(input.measuredAt),
      );
    db.prepare(
      `DELETE FROM subscription_speedtest_results
       WHERE aggregate_id = ? AND node_name = ? AND layer = ?
         AND id NOT IN (
           SELECT id FROM subscription_speedtest_results
           WHERE aggregate_id = ? AND node_name = ? AND layer = ?
           ORDER BY measured_at DESC, id DESC LIMIT ?
         )`,
    ).run(
      Number(input.aggregateId),
      String(input.nodeName),
      input.layer,
      Number(input.aggregateId),
      String(input.nodeName),
      input.layer,
      Math.max(1, Math.trunc(retention)),
    );
    db.exec('COMMIT');
    return Number(info.lastInsertRowid);
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw err;
  }
}

export function createSpeedtestRepository(db: PlatformDatabase) {
  return {
    insertWithRetention: (input: SpeedtestResultInsert, retention?: number) =>
      insertWithRetention(db, input, retention),
    /** 聚合全部结果（供视图合并最近一次与历史）。 */
    listByAggregate(aggregateId: number): SpeedtestResultRow[] {
      return db
        .prepare(
          `SELECT ${RESULT_COLUMNS} FROM subscription_speedtest_results
           WHERE aggregate_id = ? ORDER BY run_seq DESC, measured_at DESC, id DESC`,
        )
        .all(Number(aggregateId)) as SpeedtestResultRow[];
    },
    /** 全库最大轮次序号（同步；供作业计数跨重启单调递增，N2）。 */
    maxRunSeq(): number {
      const row = db
        .prepare('SELECT COALESCE(MAX(run_seq), 0) AS max_seq FROM subscription_speedtest_results')
        .get() as { max_seq: number } | undefined;
      return Number(row?.max_seq) || 0;
    },

    /** 删除聚合全部记录（聚合删除由外键级联兜底，此方法供显式清理）。 */
    deleteByAggregate(aggregateId: number): void {
      db.prepare('DELETE FROM subscription_speedtest_results WHERE aggregate_id = ?').run(
        Number(aggregateId),
      );
    },
    rowToResult,
  };
}

export type SpeedtestRepository = ReturnType<typeof createSpeedtestRepository>;
