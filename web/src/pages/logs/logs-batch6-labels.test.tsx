import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import {
  auditActionLabel,
  auditActionTone,
  outputDetailFieldLabel,
  targetTypeLabel,
  tvboxDetailFieldLabel,
  workbenchDetailFieldLabel,
} from './logs-labels';
import { AuditLogDetail } from './audit-log-detail';
import type { AuditLog } from './log-model';

function log(overrides: Partial<AuditLog> = {}): AuditLog {
  return {
    id: 1,
    createdAt: '2026-12-30T03:12:05.000Z',
    action: 'resource.tvbox_merge',
    targetType: 'resource',
    targetName: '家庭源',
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

describe('Phase 4 批 6 日志标签与 tone', () => {
  it('3 个新审计动作标签与 tone，标签不含「已」', () => {
    const rows: Array<[string, string, string]> = [
      ['resource.tvbox_merge', '合并 TVBox 站点', 'neutral'],
      ['resource.tvbox_sites_remove', '删除 TVBox 站点', 'warn'],
      ['ai.plan.approved', '整体确认计划', 'warn'],
    ];
    for (const [action, label, tone] of rows) {
      expect(auditActionLabel(action)).toBe(label);
      expect(auditActionTone(action)).toBe(tone);
      expect(label.includes('已')).toBe(false);
    }
    expect(targetTypeLabel('resource')).toBe('资源');
    expect(targetTypeLabel('ai_run')).toBe('运行');
    expect(auditActionTone('ai.output.updated')).toBe('neutral');
  });

  it('detail 标签：TVBox 10 键、工作台 4 键、产出 4 键逐字', () => {
    const tvbox: Array<[string, string]> = [
      ['kind', '资源类型'],
      ['revision', '资源版本'],
      ['versionRecorded', '版本记录'],
      ['addedSites', '新增站点'],
      ['addedLives', '新增直播源'],
      ['skippedSites', '跳过站点'],
      ['skippedLives', '跳过直播源'],
      ['removedSites', '删除站点'],
      ['remainingSites', '剩余站点'],
      ['nameOnly', '仅按名称'],
    ];
    for (const [key, label] of tvbox) {
      expect(tvboxDetailFieldLabel(key)).toBe(label);
      expect(label.includes('已')).toBe(false);
    }
    for (const [key, label] of [
      ['stepCount', '步骤数'],
      ['executedCount', '执行数'],
      ['stoppedAtStep', '停于步骤'],
      ['stoppedReason', '停止原因'],
    ]) {
      expect(workbenchDetailFieldLabel(key)).toBe(label);
    }
    for (const [key, label] of [
      ['draftAdopted', '采用草稿'],
      ['draftChars', '草稿字数'],
      ['previousChars', '原正文字数'],
      ['previousHash', '原正文指纹'],
    ]) {
      expect(outputDetailFieldLabel(key)).toBe(label);
    }
    expect(tvboxDetailFieldLabel('unknownKey')).toBe('unknownKey');
  });
});

describe('Phase 4 批 6 审计详情弹窗：TVBox 明细', () => {
  it('审计详情弹窗：resource.tvbox_* 走扁平明细，kind 显示「资源类型」与版本记录；布尔 false 原值', () => {
    renderWithProviders(
      <AuditLogDetail
        log={log({
          detail: {
            kind: 'tvbox_json',
            revision: 4,
            versionRecorded: false,
            addedSites: 2,
            addedLives: 1,
            skippedSites: 1,
            remainingSites: 8,
            nameOnly: true,
          },
        })}
        onOpenChange={() => {}}
      />,
    );
    expect(screen.getByTestId('audit-tvbox-detail')).toBeInTheDocument();
    expect(screen.getByText('资源类型')).toBeInTheDocument();
    expect(screen.getByText('tvbox_json')).toBeInTheDocument();
    expect(screen.getByText('资源版本')).toBeInTheDocument();
    expect(screen.getByText('版本记录')).toBeInTheDocument();
    expect(screen.getByText('false')).toBeInTheDocument();
    expect(screen.getByText('新增站点')).toBeInTheDocument();
    expect(screen.getByText('仅按名称')).toBeInTheDocument();
    expect(screen.getByText('true')).toBeInTheDocument();
  });
});

describe('Phase 4 批 6 审计详情弹窗：计划与采用字段', () => {
  it('审计详情弹窗：ai.plan.approved 与 ai.output.updated adopt 字段中文标签', () => {
    const { unmount } = renderWithProviders(
      <AuditLogDetail
        log={log({
          action: 'ai.plan.approved',
          targetType: 'ai_run',
          targetName: '运行 #9',
          detail: {
            stepCount: 3,
            executedCount: 1,
            stoppedAtStep: 2,
            stoppedReason: 'validation_failed',
          },
        })}
        onOpenChange={() => {}}
      />,
    );
    expect(screen.getByTestId('audit-ai-detail')).toBeInTheDocument();
    for (const label of ['步骤数', '执行数', '停于步骤', '停止原因']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    unmount();
    renderWithProviders(
      <AuditLogDetail
        log={log({
          action: 'ai.output.updated',
          targetType: 'ai_workbench_output',
          targetName: '复盘',
          detail: {
            outputId: 5,
            title: '复盘',
            type: 'postmortem',
            changedFields: ['definition.markdown'],
            draftAdopted: true,
            draftChars: 3200,
            previousChars: 4120,
            previousHash: 'abcdef0123456789',
          },
        })}
        onOpenChange={() => {}}
      />,
    );
    expect(screen.getByTestId('audit-output-detail')).toBeInTheDocument();
    for (const label of ['采用草稿', '草稿字数', '原正文字数', '原正文指纹']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByText('abcdef0123456789')).toBeInTheDocument();
  });
});
