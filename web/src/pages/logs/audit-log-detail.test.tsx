import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import type { AuditLog } from './log-model';
import { AuditLogDetail } from './audit-log-detail';

function log(overrides: Partial<AuditLog> = {}): AuditLog {
  return {
    id: 1,
    createdAt: '2026-01-01T10:00:00.000Z',
    action: 'settings.update',
    targetType: 'settings',
    targetName: '系统设置',
    changes: [],
    content: null,
    snapshot: false,
    summary: '',
    structured: true,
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
    ...overrides,
  };
}

describe('审计详情：PAT 归属与拒绝详情', () => {
  it('业务写经 PAT 时显示「经访问令牌」与令牌名称', () => {
    renderWithProviders(
      <AuditLogDetail
        log={log({ via: 'pat', tokenId: 7, tokenName: 'CI 部署' })}
        onOpenChange={() => {}}
      />,
    );
    expect(screen.getByText('经访问令牌')).toBeInTheDocument();
    expect(screen.getByText('CI 部署')).toBeInTheDocument();
  });

  it('Cookie 记录不显示来源行', () => {
    renderWithProviders(<AuditLogDetail log={log()} onOpenChange={() => {}} />);
    expect(screen.queryByText('经访问令牌')).toBeNull();
  });

  it('pat.write_denied 显示原因/方法/路径，不显示旧版兜底', () => {
    renderWithProviders(
      <AuditLogDetail
        log={log({
          action: 'pat.write_denied',
          targetType: 'pat_token',
          targetName: '只读令牌',
          structured: false,
          reason: 'readonly',
          method: 'PUT',
          path: '/api/v1/settings',
        })}
        onOpenChange={() => {}}
      />,
    );
    expect(screen.getByText('拒绝详情')).toBeInTheDocument();
    expect(screen.getByText('只读令牌不能写入')).toBeInTheDocument();
    expect(screen.getByText('PUT')).toBeInTheDocument();
    expect(screen.getByText('/api/v1/settings')).toBeInTheDocument();
    expect(screen.queryByText('旧版日志未记录结构化明细。')).toBeNull();
  });
});

describe('审计详情：访问令牌中文动作与字段标签', () => {
  it('pat.create 使用中文动作与目标类型，无旧版兜底', () => {
    renderWithProviders(
      <AuditLogDetail
        log={log({ action: 'pat.create', targetType: 'pat_token', targetName: 'CI' })}
        onOpenChange={() => {}}
      />,
    );
    expect(screen.getAllByText(/创建访问令牌/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/访问令牌/).length).toBeGreaterThan(0);
    expect(screen.queryByText('旧版日志未记录结构化明细。')).toBeNull();
  });

  it('pat.purge 使用中文动作与目标类型，revokedAt 字段显示「吊销时间」', () => {
    renderWithProviders(
      <AuditLogDetail
        log={log({
          action: 'pat.purge',
          targetType: 'pat_token',
          targetName: 'CI',
          changes: [{ field: 'revokedAt', type: 'text', to: '2026-01-02T00:00:00.000Z' }],
        })}
        onOpenChange={() => {}}
      />,
    );
    expect(screen.getAllByText(/删除访问令牌/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/访问令牌/).length).toBeGreaterThan(0);
    expect(screen.getByText('吊销时间')).toBeInTheDocument();
    expect(screen.getByText('2026-01-02T00:00:00.000Z')).toBeInTheDocument();
    expect(screen.queryByText('旧版日志未记录结构化明细。')).toBeNull();
  });
});
