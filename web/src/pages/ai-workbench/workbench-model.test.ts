/**
 * 归约器与映射单测（批次 4，W1-1 / W5-2）：R1 不重 / R2 跳号不应用 /
 * 终态收敛标记 / 两张展示映射与状态色只认后端字段。
 */
import { describe, expect, it } from 'vitest';
import { initialLiveRun, reduceTimeline, type LiveRunState } from './use-timeline-reducer';
import {
  agentLabel,
  chartLabel,
  eventAnnouncement,
  failureCopy,
  metricLabel,
  missingCount,
  outputTypeBadge,
  outputTypeTitle,
  periodLabel,
  primaryActionLabel,
  proposalTone,
  rangeLabel,
  readingsTickLabel,
  reportKindLabel,
  type ProposalView,
} from './workbench-model';

function frame(seq: number, type: string, data: Record<string, unknown> = {}) {
  return { seq, type: type as never, at: 1, data };
}

function proposal(overrides: Partial<ProposalView>): ProposalView {
  return {
    id: 1,
    number: 'PB-000001',
    toolName: 'toggle_aggregate',
    kind: 'toggle',
    targetType: 'aggregate',
    title: '启停聚合「聚合一号」',
    summary: '说明',
    risk: 'write',
    elevated: false,
    status: 'awaiting_approval',
    statusLabel: '待审批',
    proposalRevision: 1,
    requiresConfirm: true,
    snapshotReserved: false,
    ...overrides,
  } as ProposalView;
}

describe('归约规则（W1-1）', () => {
  const runId = 7;
  it('R1：序号 ≤ 游标的事件丢弃', () => {
    let state: LiveRunState = initialLiveRun(runId);
    state = reduceTimeline(state, {
      type: 'frames',
      runId,
      frames: [frame(1, 'run.started')],
    }).state;
    const { state: after } = reduceTimeline(state, {
      type: 'frames',
      runId,
      frames: [frame(1, 'run.started')],
    });
    expect(after.cursor).toBe(1);
  });
  it('R2：跳号事件不应用、游标不前进（上层整段重取）', () => {
    let state: LiveRunState = initialLiveRun(runId);
    state = reduceTimeline(state, {
      type: 'frames',
      runId,
      frames: [frame(1, 'run.started')],
    }).state;
    const { state: after } = reduceTimeline(state, {
      type: 'frames',
      runId,
      frames: [frame(3, 'run.round')],
    });
    expect(after.cursor).toBe(1);
    expect(after.rounds).toBe(0);
  });
  it('正文增量累加、工具行按 call 更新', () => {
    let state: LiveRunState = initialLiveRun(runId);
    const frames = [
      frame(1, 'run.started', { roundsLimit: 10 }),
      frame(2, 'tool.call.started', {
        call: 1,
        tool: 'get_access_summary',
        summary: '查询访问摘要',
      }),
      frame(3, 'tool.call.finished', { call: 1, ok: true, hint: '命中 3 条', durationMs: 120 }),
      frame(4, 'message.delta', { delta: '结论：' }),
      frame(5, 'message.delta', { delta: '配置错误' }),
      frame(6, 'run.done', { status: 'completed' }),
    ];
    state = reduceTimeline(state, { type: 'frames', runId, frames }).state;
    expect(state.text).toBe('结论：配置错误');
    expect(state.toolRows[0]?.ok).toBe(true);
    expect(state.toolRows[0]?.resultSummary).toBe('命中 3 条');
    expect(state.finished).toBe(true);
    expect(state.finalStatus).toBe('completed');
  });
});

describe('提案映射（W5-2/W5-3）', () => {
  it('主按钮文字按类别；删除风险统一「确认删除」', () => {
    expect(primaryActionLabel(proposal({ kind: 'create' }))).toBe('创建并启用');
    expect(primaryActionLabel(proposal({ kind: 'update' }))).toBe('确认修改');
    expect(primaryActionLabel(proposal({ kind: 'delete' }))).toBe('确认删除');
    expect(primaryActionLabel(proposal({ kind: 'toggle' }))).toBe('批准并执行');
    expect(primaryActionLabel(proposal({ kind: 'batch', risk: 'write' }))).toBe('批准并执行');
    expect(primaryActionLabel(proposal({ kind: 'batch', risk: 'delete' }))).toBe('确认删除');
  });
  it('标签色由风险与 elevated 决定（不按 kind 重算）', () => {
    expect(proposalTone(proposal({ risk: 'delete' }))).toBe('danger');
    expect(proposalTone(proposal({ elevated: true }))).toBe('danger');
    expect(proposalTone(proposal({ status: 'completed' }))).toBe('success');
    expect(proposalTone(proposal({ status: 'rejected' }))).toBe('neutral');
  });
  it('失败类别映射按后端 failureKind（target_changed 禁主按钮）', () => {
    const changed = failureCopy(
      proposal({ status: 'failed', failureKind: 'target_changed', retryable: false }),
    );
    expect(changed.disablePrimary).toBe(true);
    expect(changed.actions).toEqual(['regenerate']);
    const retryable = failureCopy(
      proposal({ status: 'failed', failureKind: 'engine_unavailable', retryable: true }),
    );
    expect(retryable.actions).toEqual(['retry']);
    const timedOut = failureCopy(
      proposal({ status: 'failed', failureKind: 'exec_timeout', retryable: false }),
    );
    expect(timedOut.actions).toEqual(['regenerate']);
    expect(timedOut.disablePrimary).toBe(true);
    expect(timedOut.message).toContain('结果未确认');
  });
});

describe('运行标签与播报（W4-1/U2/§5.3）', () => {
  it('角色标签：指定/自动', () => {
    expect(agentLabel({ name: '值班员', reason: 'specified' })).toBe('指定 · 值班员');
    expect(agentLabel({ name: '值班员', reason: 'auto' })).toBe('自动 · 值班员');
  });
  it('角色标签空名兜底「已删除角色」', () => {
    expect(agentLabel({ name: '', reason: 'specified' })).toBe('指定 · 已删除角色');
    expect(agentLabel({ name: '', reason: 'auto' })).toBe('自动 · 已删除角色');
    expect(agentLabel({ name: '   ', reason: 'auto' })).toBe('自动 · 已删除角色');
    expect(agentLabel({ name: '   ', reason: 'specified' })).toBe('指定 · 已删除角色');
  });
  it('事件播报：工具调用不播、完成播用时、提案播编号标题', () => {
    expect(eventAnnouncement('tool.call.started', {})).toBeNull();
    expect(
      eventAnnouncement('run.status', { status: 'completed', durationSeconds: 12 })?.text,
    ).toContain('12');
    expect(
      eventAnnouncement('proposal.created', { number: 'PB-000002', title: 'T' })?.text,
    ).toContain('PB-000002');
    expect(eventAnnouncement('run.done', { status: 'budget_exceeded' })?.urgent).toBe(true);
  });
});

describe('产出展示映射与读数纯函数（Phase 3 批 3）', () => {
  it('类型徽标 / 标题映射与未知键回退', () => {
    expect(outputTypeBadge('widget')).toBe('看板');
    expect(outputTypeBadge('report')).toBe('报表');
    expect(outputTypeBadge('postmortem')).toBe('复盘');
    expect(outputTypeBadge('other')).toBe('other');
    expect(outputTypeTitle('widget')).toBe('看板组件');
    expect(outputTypeTitle('report')).toBe('报表订阅');
    expect(outputTypeTitle('postmortem')).toBe('事故复盘');
    expect(outputTypeTitle('constructor')).toBe('constructor');
  });

  it('指标键映射与未知键回退', () => {
    expect(metricLabel('traffic.requests')).toBe('访问请求数');
    expect(metricLabel('traffic.bytes')).toBe('流量字节数');
    expect(metricLabel('traffic.errors')).toBe('访问错误数');
    expect(metricLabel('ai.requests')).toBe('AI 请求数');
    expect(metricLabel('ai.errors')).toBe('AI 错误数');
    expect(metricLabel('ai.cost')).toBe('AI 费用（估算）');
    expect(metricLabel('unknown.metric')).toBe('unknown.metric');
  });

  it('窗口 / 图表 / 报表种类 / 周期映射与未知键回退', () => {
    expect(rangeLabel('1h')).toBe('近 1 小时');
    expect(rangeLabel('24h')).toBe('近 24 小时');
    expect(rangeLabel('7d')).toBe('近 7 天');
    expect(rangeLabel('30d')).toBe('近 30 天');
    expect(rangeLabel('2h')).toBe('2h');
    expect(rangeLabel(undefined)).toBe('近 24 小时');
    expect(rangeLabel(null)).toBe('近 24 小时');
    expect(rangeLabel('')).toBe('近 24 小时');
    expect(chartLabel('line')).toBe('折线图');
    expect(chartLabel('bar')).toBe('柱状图');
    expect(chartLabel('stat')).toBe('单值');
    expect(chartLabel('pie')).toBe('pie');
    expect(reportKindLabel('traffic')).toBe('流量');
    expect(reportKindLabel('subscription_status')).toBe('订阅状态');
    expect(reportKindLabel('ai_cost')).toBe('AI 费用');
    expect(reportKindLabel('health')).toBe('体检');
    expect(reportKindLabel('host')).toBe('主机');
    expect(reportKindLabel('other')).toBe('other');
    expect(periodLabel('day')).toBe('日报');
    expect(periodLabel('week')).toBe('周报');
    expect(periodLabel('month')).toBe('月报');
    expect(periodLabel('year')).toBe('year');
  });

  it('readingsTickLabel：1h → HH:mm，6h → MM/DD HH:mm，1d → MM/DD', () => {
    const ms = new Date(2026, 11, 28, 9, 5).getTime();
    expect(readingsTickLabel(ms, 3_600_000)).toBe('09:05');
    expect(readingsTickLabel(ms, 6 * 3_600_000)).toBe('12/28 09:05');
    expect(readingsTickLabel(ms, 86_400_000)).toBe('12/28');
  });

  it('missingCount 只统计 value:null，不把 0 当缺数据', () => {
    expect(missingCount([{ value: 1 }, { value: null }, { value: 0 }, { value: null }])).toBe(2);
    expect(missingCount([])).toBe(0);
  });
});
