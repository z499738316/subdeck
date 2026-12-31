/**
 * 审计详情扁平键值明细泛化（4.38.0 遗留清尾 D）：
 * 全部非结构化 ai.* 走扁平明细（ai.output.* 保持 audit-output-detail，其余 ai.* 用 audit-ai-detail）；
 * 值只进文本节点（标量 / 顿号数组 / 紧凑 JSON，无 HTML 节点）；信封键跳过；空明细不渲染区块；
 * 原型键键名回退原文不崩溃；ai.config.updated（structured）仍走「字段变更」分支。
 */
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import type { AuditLog } from './log-model';
import { AuditLogDetail } from './audit-log-detail';
import { detailValueText } from './audit-ai-detail';

function log(overrides: Partial<AuditLog> = {}): AuditLog {
  return {
    id: 1,
    createdAt: '2026-12-29T03:12:05.000Z',
    action: 'ai.run.budget_exceeded',
    targetType: 'ai_run',
    targetName: '运行 #42',
    changes: [],
    content: null,
    snapshot: false,
    summary: '',
    structured: false,
    truncated: false,
    omitted: 0,
    username: 'admin',
    ip: '127.0.0.1',
    userAgent: 'test',
    via: '',
    tokenId: null,
    tokenName: '',
    reason: '',
    method: '',
    path: '',
    detail: {},
    ...overrides,
  };
}

describe('detailValueText 值文本化', () => {
  it('空值 / 布尔 / 数字 / 字符串 / 数组 / 对象', () => {
    expect(detailValueText(null)).toBe('—');
    expect(detailValueText(undefined)).toBe('—');
    expect(detailValueText('')).toBe('—');
    expect(detailValueText([])).toBe('—');
    expect(detailValueText(true)).toBe('true');
    expect(detailValueText(false)).toBe('false');
    expect(detailValueText(12)).toBe('12');
    expect(detailValueText('budget_exceeded')).toBe('budget_exceeded');
    expect(detailValueText(['rounds', 'toolCalls'])).toBe('rounds、toolCalls');
    expect(detailValueText([1, null, { a: 1 }])).toBe('1、—、{"a":1}');
    expect(detailValueText({ exceeded: ['rounds', 'toolCalls'], rounds: 12 })).toBe(
      '{"exceeded":["rounds","toolCalls"],"rounds":12}',
    );
  });

  it('序列化抛错 → 「（结构化内容）」（循环引用）', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(detailValueText(cyclic)).toBe('（结构化内容）');
  });
});

function renderLog(overrides: Partial<AuditLog>) {
  return renderWithProviders(<AuditLogDetail log={log(overrides)} onOpenChange={() => {}} />);
}

describe('非结构化 ai.* 扁平明细：budget_exceeded', () => {
  it('数组顿号连接、对象紧凑 JSON、键中文标签、对象类型中文', () => {
    renderLog({
      action: 'ai.run.budget_exceeded',
      targetType: 'ai_run',
      detail: {
        reason: 'budget_exceeded',
        agentId: 3,
        model: '示例模型',
        exceeded: ['rounds', 'toolCalls'],
        budget: { exceeded: ['rounds', 'toolCalls'], rounds: 12, toolCalls: 30 },
      },
    });
    const section = screen.getByTestId('audit-ai-detail');
    for (const text of [
      '操作详情',
      '原因',
      'budget_exceeded',
      '角色编号',
      '示例模型',
      '超出项',
      'rounds、toolCalls',
      '预算',
      '{"exceeded":["rounds","toolCalls"],"rounds":12,"toolCalls":30}',
    ]) {
      expect(section).toHaveTextContent(text);
    }
    expect(screen.getAllByText(/运行/).length).toBeGreaterThan(0);
    expect(screen.queryByText('旧版日志未记录结构化明细。')).toBeNull();
  });
});

describe('非结构化 ai.* 扁平明细：信封键与 HTML 文本', () => {
  it('信封键不进明细；未知键回退原键名；不再落旧版兜底', () => {
    renderLog({
      action: 'ai.trigger.fired',
      targetType: 'ai_workbench_trigger',
      detail: {
        v: 1,
        changes: [{ field: 'name' }],
        content: { x: 1 },
        snapshot: { y: 2 },
        summary: 's',
        truncated: true,
        omitted: 2,
        triggerId: 5,
        presetKey: null,
        mysteryKey: '原文',
      },
    });
    const section = screen.getByTestId('audit-ai-detail');
    for (const text of ['触发器编号', '预设', 'mysteryKey', '原文']) {
      expect(section).toHaveTextContent(text);
    }
    expect(section.querySelectorAll('dt')).toHaveLength(3);
    expect(screen.queryByText('旧版日志未记录结构化明细。')).toBeNull();
  });

  it('HTML 样本只进文本节点，不产生 script / img 元素', () => {
    const { container } = renderLog({
      action: 'ai.proposal.created',
      targetType: 'ai_proposal',
      detail: { message: '<script>alert(1)</script><img src=x onerror=alert(2)>' },
    });
    expect(screen.getByTestId('audit-ai-detail')).toHaveTextContent('<script>alert(1)</script>');
    expect(container.querySelectorAll('script, img')).toHaveLength(0);
  });
});

describe('非结构化 ai.* 扁平明细：ai.output 与旧动作兼容', () => {
  it('ai.output.* 保持 audit-output-detail 且数组不再被过滤', () => {
    renderLog({
      action: 'ai.output.updated',
      targetType: 'ai_workbench_output',
      detail: { outputId: 9, changedFields: ['title', 'schedule'], title: '周报' },
    });
    const section = screen.getByTestId('audit-output-detail');
    expect(screen.queryByTestId('audit-ai-detail')).toBeNull();
    expect(section).toHaveTextContent('产出编号');
    expect(section).toHaveTextContent('改动字段');
    expect(section).toHaveTextContent('title、schedule');
  });

  it('空明细 / 仅信封键：不渲染明细区块，也不落旧版兜底（ai.chat 标签不变）', () => {
    renderLog({ action: 'ai.chat', targetType: 'ai', detail: { v: 1, summary: 'x' } });
    expect(screen.queryByTestId('audit-ai-detail')).toBeNull();
    expect(screen.queryByTestId('audit-output-detail')).toBeNull();
    expect(screen.queryByText('旧版日志未记录结构化明细。')).toBeNull();
    expect(screen.getByText('旧版 AI 对话')).toBeInTheDocument();
  });

  it('ai.key_reveal 使用中文动作标签且走扁平明细', () => {
    renderLog({
      action: 'ai.key_reveal',
      targetType: 'ai',
      detail: { resourceId: 2, message: '已揭示（掩码）' },
    });
    expect(screen.getByText('查看 AI 密钥')).toBeInTheDocument();
    const section = screen.getByTestId('audit-ai-detail');
    expect(section).toHaveTextContent('resourceId');
    expect(section).toHaveTextContent('已揭示（掩码）');
  });
});

describe('非结构化 ai.* 扁平明细：原型键与结构化分支', () => {
  it('原型键 detail 键不崩溃、返回原键名（文本）', () => {
    renderLog({
      action: 'ai.run.started',
      detail: {
        constructor: 'a',
        ['__proto__']: 'b',
        toString: 'c',
        valueOf: 'd',
        hasOwnProperty: 'e',
      },
    });
    expect(screen.getByTestId('audit-ai-detail')).toHaveTextContent('constructor');
  });

  it('ai.config.updated（structured=true）走字段变更分支，不走扁平明细', () => {
    renderLog({
      action: 'ai.config.updated',
      targetType: 'ai_workbench',
      structured: true,
      changes: [{ field: 'aiTriggerDailyRunLimit', type: 'number', from: 10, to: 25 }],
      detail: { changes: [{ field: 'aiTriggerDailyRunLimit' }] },
    });
    expect(screen.getByText('字段变更')).toBeInTheDocument();
    expect(screen.queryByTestId('audit-ai-detail')).toBeNull();
    expect(screen.queryByTestId('audit-output-detail')).toBeNull();
  });

  it('非 ai.* 非结构化动作仍走旧版兜底', () => {
    renderLog({ action: 'settings.update', targetType: 'settings', structured: false });
    expect(screen.getByText('旧版日志未记录结构化明细。')).toBeInTheDocument();
  });
});
