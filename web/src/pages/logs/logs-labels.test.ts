import { describe, expect, it } from 'vitest';
import {
  accessKindLabel,
  auditActionLabel,
  auditActionTone,
  BUDGET_STATUS_LABELS,
  FIELD_LABELS,
  fieldLabel,
  outputDetailFieldLabel,
  rangeLabel,
  secretMaskText,
  targetTypeLabel,
  workbenchDetailFieldLabel,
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

  it('角色预算更新审计动作与目标类型标签（Phase 4 批 4）', () => {
    expect(auditActionLabel('ai.agent.budget_update')).toBe('更新角色预算');
    expect(auditActionTone('ai.agent.budget_update')).toBe('neutral');
    expect(targetTypeLabel('ai_agent')).toBe('角色');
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

const TEN_OUTPUT_ACTIONS: Array<[string, string, string]> = [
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

describe('产出审计十动作与 tone（Phase 3 批 3，AC-12）', () => {
  it('十个动作逐字中文标签与 tone（disabled 显式 warn 不落 neutral）', () => {
    for (const [action, label, tone] of TEN_OUTPUT_ACTIONS) {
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

const WORKBENCH_ACTIONS: Array<[string, string, string]> = [
  ['ai.trigger.created', '新建触发器', 'neutral'],
  ['ai.trigger.updated', '更新触发器', 'neutral'],
  ['ai.trigger.deleted', '删除触发器', 'warn'],
  ['ai.trigger.enabled', '启用触发器', 'neutral'],
  ['ai.trigger.disabled', '停用触发器', 'warn'],
  ['ai.trigger.fired', '触发器运行', 'neutral'],
  ['ai.trigger.limit_notice', '触发器限额提醒', 'warn'],
  ['ai.trigger.bootstrap_disabled', '停用存量触发器', 'warn'],
  ['ai.run.started', '运行开始', 'neutral'],
  ['ai.run.completed', '运行完成', 'neutral'],
  ['ai.run.failed', '运行失败', 'danger'],
  ['ai.run.budget_exceeded', '运行超预算', 'warn'],
  ['ai.run.aborted', '运行中止', 'warn'],
  ['ai.proposal.created', '新建提案', 'neutral'],
  ['ai.proposal.approved', '批准提案', 'neutral'],
  ['ai.proposal.executed', '执行提案', 'neutral'],
  ['ai.proposal.exec_failed', '提案执行失败', 'danger'],
  ['ai.proposal.rejected', '拒绝提案', 'warn'],
  ['ai.proposal.cancelled', '取消提案', 'neutral'],
  ['ai.capability.updated', '更新能力设置', 'neutral'],
  ['ai.retention.cleaned', '清理工作台过期数据', 'neutral'],
  ['ai.config.updated', '更新工作台配置', 'neutral'],
  ['ai.conversation.deleted', '删除对话', 'warn'],
];

describe('既有工作台审计动作标签与 tone（D）', () => {
  it('23 个动作逐字中文标签与 tone（含 .deleted/.disabled/_disabled/.failed 陷阱）', () => {
    for (const [action, label, tone] of WORKBENCH_ACTIONS) {
      expect(auditActionLabel(action)).toBe(label);
      expect(auditActionTone(action)).toBe(tone);
    }
    expect(auditActionTone('ai.run.failed')).toBe('danger');
    expect(auditActionTone('ai.trigger.deleted')).toBe('warn');
    expect(auditActionTone('ai.conversation.deleted')).toBe('warn');
  });

  it('ai.key_reveal 与产出十动作标签不变；旧 ai.chat 回退原始动作名', () => {
    expect(auditActionLabel('ai.chat')).toBe('ai.chat');
    expect(auditActionLabel('ai.key_reveal')).toBe('查看 AI 密钥');
    expect(auditActionTone('ai.chat')).toBe('neutral');
    expect(auditActionTone('ai.key_reveal')).toBe('neutral');
    expect(auditActionLabel('ai.output.generate_failed')).toBe('产出生成失败');
    expect(auditActionTone('ai.output.deliver_failed')).toBe('danger');
  });

  it('未知动作回退原始动作名', () => {
    expect(auditActionLabel('ai.unknown.thing')).toBe('ai.unknown.thing');
    expect(auditActionTone('ai.unknown.thing')).toBe('neutral');
  });
});

describe('审计动作原型键回退（D / m1）', () => {
  it('原型键动作名回退原文，不返回函数 / 对象、不抛错', () => {
    for (const key of [
      'constructor',
      '__proto__',
      'toString',
      'valueOf',
      'hasOwnProperty',
      'isPrototypeOf',
      'propertyIsEnumerable',
      'toLocaleString',
      '__defineGetter__',
      '__lookupGetter__',
    ]) {
      const label = auditActionLabel(key);
      expect(typeof label).toBe('string');
      expect(label).toBe(key);
      expect(() => auditActionTone(key)).not.toThrow();
      expect(auditActionTone(key)).toBe('neutral');
    }
  });
});

const WORKBENCH_DETAIL_LABELS: Array<[string, string]> = [
  ['triggerId', '触发器编号'],
  ['name', '名称'],
  ['type', '类型'],
  ['targetEnabled', '目标启用状态'],
  ['changedFields', '改动字段'],
  ['via', '来源'],
  ['proposal', '提案编号'],
  ['reason', '原因'],
  ['eventKey', '事件类型'],
  ['eventObjectTypeId', '事件对象类型编号'],
  ['objectTypeId', '对象编号'],
  ['runId', '运行编号'],
  ['message', '消息'],
  ['disabledCount', '停用条数'],
  ['agentId', '角色编号'],
  ['agentReason', '角色来源'],
  ['model', '模型'],
  ['ip', '来源地址'],
  ['requestId', '请求编号'],
  ['exceeded', '超出项'],
  ['budget', '预算'],
  ['kind', '操作类型'],
  ['risk', '风险等级'],
  ['elevated', '高危'],
  ['targetType', '目标类型'],
  ['tool', '工具'],
  ['proposalRevision', '提案版本'],
  ['status', '状态'],
  ['failureKind', '失败类别'],
  ['actor', '操作者'],
  ['affectedRuns', '关联运行数'],
  ['changed', '变更字段'],
  ['enabled', '启用状态'],
  ['stale', '逾期'],
  ['cancelled', '取消数'],
  ['proposals', '提案数'],
  ['events', '事件数'],
  ['runs', '运行数'],
  ['messages', '消息数'],
  ['conversations', '对话数'],
  ['presetKey', '预设'],
];

describe('工作台 detail 键标签（D）', () => {
  it('41 个 detail 键中文标签逐项；budget/events/kind/type 不与通用表串义', () => {
    for (const [field, label] of WORKBENCH_DETAIL_LABELS) {
      expect(workbenchDetailFieldLabel(field)).toBe(label);
    }
    expect(workbenchDetailFieldLabel('budget')).toBe('预算');
    expect(FIELD_LABELS.budget).toBe('费用/用量限额');
    expect(workbenchDetailFieldLabel('kind')).toBe('操作类型');
    expect(workbenchDetailFieldLabel('type')).toBe('类型');
    expect(workbenchDetailFieldLabel('events')).toBe('事件数');
  });

  it('未知键回退原键名；原型键不抛错并返回字符串原文', () => {
    expect(workbenchDetailFieldLabel('unknownWorkbenchField')).toBe('unknownWorkbenchField');
    for (const key of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
      const label = workbenchDetailFieldLabel(key);
      expect(typeof label).toBe('string');
      expect(label).toBe(key);
    }
  });
});

describe('工作台对象类型与通用字段查找（D）', () => {
  it('对象类型 8 项新增中文，既有类型零变化，原型键回退原键', () => {
    const expected: Array<[string, string]> = [
      ['ai_run', '运行'],
      ['ai_proposal', '提案'],
      ['ai_conversation', '对话'],
      ['ai_capability', '能力'],
      ['ai_workbench', 'AI 工作台'],
      ['ai_workbench_trigger', '触发器'],
      ['ai_workbench_output', '产出'],
      ['ai_trigger_scheduler', '自动运行设置'],
    ];
    for (const [key, label] of expected) {
      expect(targetTypeLabel(key)).toBe(label);
    }
    expect(targetTypeLabel('settings')).toBe('系统设置');
    expect(targetTypeLabel('resource')).toBe('资源');
    expect(targetTypeLabel('ai')).toBe('AI 用量');
    for (const key of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
      const label = targetTypeLabel(key);
      expect(typeof label).toBe('string');
      expect(label).toBe(key);
    }
    expect(targetTypeLabel(null)).toBe('—');
  });

  it('fieldLabel / outputDetailFieldLabel 原型键回退原键名，既有 16 键不变', () => {
    for (const key of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(fieldLabel({ field: key })).toBe(key);
      expect(outputDetailFieldLabel(key)).toBe(key);
    }
    expect(fieldLabel({ field: 'budget' })).toBe('费用/用量限额');
    expect(outputDetailFieldLabel('outputId')).toBe('产出编号');
    expect(rangeLabel('constructor')).toBe('constructor');
    expect(accessKindLabel('constructor')).toBe('constructor');
    expect(secretMaskText('constructor')).toBe('状态已记录');
  });
});
