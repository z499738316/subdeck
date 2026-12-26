// 订阅统计与测速表（A4）脱敏：节点统计摘要 / 统计状态 / 测速结果。
import { mapHash, mapName } from './deterministic.ts';
import { newOutput, setColumn } from './mask-helpers.ts';
import type { MaskHelperContext, MaskOutput } from './mask-helpers.ts';

type Row = Record<string, unknown>;

interface StatsContext extends MaskHelperContext {
  consistency: MaskHelperContext['consistency'];
  bumpClass(name: string, count?: number): void;
  note(table: string, message: unknown): void;
  allowedClear(name: string): void;
}

export function maskSubscriptionNodeStats(row: Row, ctx: StatsContext): MaskOutput {
  const out = newOutput();
  if (row.member_sequence) {
    // sha256({collection, members, epoch}) 截断指纹可对候选订阅名做字典验证（T1-4），
    // 由哨兵重派生（R），不保留原值。
    ctx.bumpClass('hash');
    setColumn(row, out, 'member_sequence', mapHash(`node-stats-seq:${row.id}`, 32), 'R');
  }
  for (const column of ['protocol_counts', 'region_counts'] as const) {
    const raw = String(row[column] ?? '');
    if (!raw) continue;
    // 分布 JSON：键集来自订阅内容派生（协议名/地区名），无法证明闭合 → fail-closed 清洗。
    ctx.bumpClass('json_unknown_number');
    ctx.allowedClear(`subscription_node_stats.${column}`);
    setColumn(row, out, column, '{}', 'C');
    ctx.note('subscription_node_stats', `${column} 已按 fail-closed 清洗为 {}`);
  }
  return out;
}

// 统计状态表：last_failure 为封闭失败类别（src/modules/b3b/aggregates/node-stats/record.ts
// FAILURE_CATEGORIES，写入前已钳制），按保留 + EXACT_VALUES 处理；其余列为状态字段。
export function maskSubscriptionNodeStatsState(): MaskOutput {
  return newOutput();
}

// 测速结果表：node_name/protocol 为订阅内容派生私名，映射；其余为测速数据。
export function maskSubscriptionSpeedtestResult(
  row: Row,
  ctx: Pick<MaskHelperContext, 'bumpClass'>,
): MaskOutput {
  const out = newOutput();
  if (row.node_name) {
    ctx.bumpClass('name');
    setColumn(
      row,
      out,
      'node_name',
      mapName(`speedtest-node:${row.id}`, String(row.node_name).length),
      'M',
    );
  }
  if (row.protocol) {
    ctx.bumpClass('name');
    setColumn(
      row,
      out,
      'protocol',
      mapName(`speedtest-protocol:${row.id}`, String(row.protocol).length),
      'M',
    );
  }
  return out;
}
