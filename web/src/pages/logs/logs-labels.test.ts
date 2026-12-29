import { describe, expect, it } from 'vitest';
import {
  auditActionLabel,
  auditActionTone,
  BUDGET_STATUS_LABELS,
  FIELD_LABELS,
  fieldLabel,
  outputDetailFieldLabel,
} from './logs-labels';

describe('密钥用量/预算与版本恢复标签', () => {
  it('budget 字段标签与恢复事件标签可读', () => {
    expect(FIELD_LABELS.budget).toBe('费用/用量限额');
    expect(fieldLabel({ field: 'budget' })).toBe('费用/用量限额');
    expect(auditActionLabel('aggregate.version_restore')).toBe('恢复聚合版本');
    expect(auditActionLabel('mcp.aggregation_version_restore')).toBe('恢复 MCP 聚合版本');
  });

  it('访问密钥审计动作有中文标签', () => {
    expect(auditActionLabel('aggregate.key_create')).toBe('新建访问密钥');
    expect(auditActionLabel('aggregate.key_update')).toBe('更新访问密钥');
    expect(auditActionLabel('aggregate.key_rotate')).toBe('轮换访问密钥');
    expect(auditActionLabel('aggregate.key_delete')).toBe('删除访问密钥');
  });

  it('预算状态文案不带「已」', () => {
    expect(BUDGET_STATUS_LABELS).toEqual({
      ok: '正常',
      warn: '接近上限',
      limit: '超限',
      paused: '暂停',
    });
  });

  it('pat.purge 显示中文动作与危险色，revokedAt 字段标签为吊销时间（无原文兜底）', () => {
    expect(auditActionLabel('pat.purge')).toBe('删除访问令牌');
    expect(auditActionLabel('pat.purge')).not.toBe('pat.purge');
    expect(auditActionTone('pat.purge')).toBe('danger');
    expect(FIELD_LABELS.revokedAt).toBe('吊销时间');
    expect(fieldLabel({ field: 'revokedAt' })).toBe('吊销时间');
    expect(fieldLabel({ field: 'revokedAt' })).not.toBe('revokedAt');
  });
});

describe('产出审计十动作与 tone（Phase 3 批 3，AC-12）', () => {
  const actions: Array<[string, string, string]> = [
    ['ai.output.created', '新建产出', 'neutral'],
    ['ai.output.updated', '更新产出', 'neutral'],
    ['ai.output.deleted', '删除产出', 'warn'],
    ['ai.output.enabled', '启用产出', 'neutral'],
    ['ai.output.disabled', '停用产出', 'warn'],
    ['ai.output.generated', '生成产出', 'neutral'],
    ['ai.output.generate_failed', '产出生成失败', 'danger'],
    ['ai.output.delivered', '投递产出', 'neutral'],
    ['ai.output.deliver_failed', '产出投递失败', 'danger'],
    ['ai.output.bootstrap_disabled', '停用存量产出', 'warn'],
  ];

  it('十个动作逐字中文标签与 tone（disabled 显式 warn 不落 neutral）', () => {
    for (const [action, label, tone] of actions) {
      expect(auditActionLabel(action)).toBe(label);
      expect(auditActionTone(action)).toBe(tone);
    }
    expect(auditActionTone('ai.output.disabled')).not.toBe('neutral');
    expect(auditActionTone('ai.output.bootstrap_disabled')).toBe('warn');
  });

  it('既有动作标签与 tone 零变化（抽查）', () => {
    expect(auditActionTone('aggregate.key_enable')).toBe('neutral');
    expect(auditActionTone('resource.delete')).toBe('warn');
    expect(auditActionTone('pat.write_denied')).toBe('danger');
  });

  it('产出 detail 字段 16 键中文标签，未知键回退原键名', () => {
    const expected: Array<[string, string]> = [
      ['outputId', '产出编号'],
      ['title', '标题'],
      ['type', '类型'],
      ['targetEnabled', '目标启用状态'],
      ['changedFields', '改动字段'],
      ['source', '来源'],
      ['windowStart', '窗口起点'],
      ['windowEnd', '窗口终点'],
      ['eventId', '事件编号'],
      ['bytes', '正文字节'],
      ['failureKind', '失败类别'],
      ['channelId', '渠道编号'],
      ['attempts', '尝试次数'],
      ['errorKind', '错误类别'],
      ['disabledCount', '停用条数'],
      ['reason', '原因'],
    ];
    for (const [field, label] of expected) {
      expect(outputDetailFieldLabel(field)).toBe(label);
    }
    expect(outputDetailFieldLabel('unknownOutputField')).toBe('unknownOutputField');
  });
});
