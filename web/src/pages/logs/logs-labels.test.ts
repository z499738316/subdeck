import { describe, expect, it } from 'vitest';
import {
  auditActionLabel,
  auditActionTone,
  BUDGET_STATUS_LABELS,
  FIELD_LABELS,
  fieldLabel,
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
