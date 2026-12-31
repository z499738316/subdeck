import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import {
  auditActionLabel,
  auditActionTone,
  targetTypeLabel,
  workbenchDetailFieldLabel,
} from './logs-labels';
import { AuditLogDetail } from './audit-log-detail';
import type { AuditLog } from './log-model';

function log(overrides: Partial<AuditLog> = {}): AuditLog {
  return {
    id: 1,
    createdAt: '2026-12-30T03:12:05.000Z',
    action: 'ai.external_mcp.called',
    targetType: 'ai_run',
    targetName: '运行 #7',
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

it('4 个新动作中文标签/tone（不含「已」），对象类型 9 项不变', () => {
  const rows: Array<[string, string, string]> = [
    ['ai.external_mcp.called', '调用外部 MCP 工具', 'neutral'],
    ['ai.external_mcp.denied', '拒绝外部 MCP 工具调用', 'warn'],
    ['ai.external_mcp.rate_limited', '外部 MCP 工具限流', 'warn'],
    ['ai.external_mcp.grant_updated', '更新外部 MCP 授权', 'neutral'],
  ];
  for (const [action, label, tone] of rows) {
    expect(auditActionLabel(action)).toBe(label);
    expect(auditActionTone(action)).toBe(tone);
    expect(label.includes('已')).toBe(false);
  }
  expect(targetTypeLabel('ai_run')).toBe('运行');
  expect(targetTypeLabel('ai_agent')).toBe('角色');
});

it('detail 中文标签逐键（含 truncated 结果截断），未知键回退原键名', () => {
  const expected: Array<[string, string]> = [
    ['runId', '运行编号'],
    ['agentId', '角色编号'],
    ['agentName', '角色名称'],
    ['serverId', '服务器编号'],
    ['serverName', '服务器名称'],
    ['workbenchToolName', '工作台工具名'],
    ['externalToolName', '外部工具名'],
    ['argumentKeys', '参数键名'],
    ['argumentCount', '参数个数'],
    ['argumentBytes', '参数字节'],
    ['resultChars', '结果字符数'],
    ['truncated', '结果截断'],
    ['status', '状态'],
    ['durationMs', '耗时'],
    ['errorCode', '错误码'],
    ['reason', '原因'],
    ['scope', '限流范围'],
    ['limit', '限流上限'],
    ['retryAfter', '重试等待'],
    ['addedCount', '新增授权'],
    ['removedCount', '移除授权'],
    ['totalCount', '授权总数'],
    ['serverIds', '服务器编号列表'],
  ];
  for (const [key, label] of expected) {
    expect(workbenchDetailFieldLabel(key)).toBe(label);
    expect(label.includes('已')).toBe(false);
  }
  expect(workbenchDetailFieldLabel('unknownKey')).toBe('unknownKey');
});

it('AuditAiDetail：仅 ai.external_mcp.* 放行 truncated 键；其它 ai.* 仍过滤信封键', () => {
  renderWithProviders(
    <AuditLogDetail
      log={log({
        detail: {
          serverId: 101,
          serverName: '示例服务器',
          resultChars: 2048,
          truncated: true,
          status: 'ok',
          durationMs: 42,
        },
      })}
      onOpenChange={() => {}}
    />,
  );
  const detail = screen.getByTestId('audit-ai-detail');
  expect(detail.textContent).toContain('服务器编号');
  expect(detail.textContent).toContain('结果截断');
  expect(detail.textContent).toContain('true');
  expect(detail.textContent).toContain('结果字符数');
  expect(detail.textContent).toContain('2048');
});

it('非外部 ai.* 动作的 truncated 仍被过滤', () => {
  renderWithProviders(
    <AuditLogDetail
      log={log({
        action: 'ai.run.completed',
        detail: { runId: 7, truncated: true, model: 'unit-model' },
      })}
      onOpenChange={() => {}}
    />,
  );
  const detail = screen.getByTestId('audit-ai-detail');
  expect(detail.textContent).not.toContain('结果截断');
  expect(detail.textContent).toContain('运行编号');
  expect(detail.textContent).toContain('unit-model');
});
