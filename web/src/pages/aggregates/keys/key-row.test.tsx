import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AggregateKeyView } from '@/lib/contracts/generated';
import { KeyRow } from './key-row';

function view(overrides: Partial<AggregateKeyView> = {}): AggregateKeyView {
  return {
    id: 7,
    name: '手机',
    remark: '客厅平板',
    mask: 'sk-…abcd',
    enabled: true,
    isLegacy: false,
    lastUsedAt: null,
    requestCount: 1234,
    createdAt: '2026-12-01T12:00:00Z',
    quota: null,
    budget: null,
    ...overrides,
  };
}

function renderRow(overrides: Partial<AggregateKeyView> = {}, props: Record<string, unknown> = {}) {
  const handlers = {
    onToggle: vi.fn(),
    onCopyLink: vi.fn(),
    onEdit: vi.fn(),
    onRotate: vi.fn(),
    onDelete: vi.fn(),
  };
  render(
    <ul>
      <KeyRow
        keyView={view(overrides)}
        isAi={false}
        isCardDefault={false}
        pending={false}
        aggregateEnabled
        aggregateExpired={false}
        {...handlers}
        {...props}
      />
    </ul>,
  );
  return handlers;
}

describe('KeyRow 内容', () => {
  it('显示状态、名称、旧密钥、卡片默认、掩码、备注与统计', () => {
    renderRow({ isLegacy: true }, { isCardDefault: true });
    const row = screen.getByTestId('key-row-7');
    expect(row.textContent).toContain('启用');
    expect(row.textContent).toContain('手机');
    expect(row.textContent).toContain('旧密钥');
    expect(row.textContent).toContain('卡片默认');
    expect(row.textContent).toContain('sk-…abcd');
    expect(row.textContent).toContain('客厅平板');
    expect(row.textContent).toContain('最后使用：未使用');
    expect(row.textContent).toContain('请求：1,234');
    expect(row.querySelector('[title^="创建：2026/12/01"]')).not.toBeNull();
    expect(row.textContent).toContain('创建：2026/12/01');
    expect(row.textContent).not.toContain('配额');
  });

  it('AI 密钥显示配额摘要，停用显示停用且无卡片默认', () => {
    renderRow(
      { enabled: false, quota: { enabled: true, rpm: 60, tpm: 200000, concurrency: 4 } },
      { isAi: true, isCardDefault: true },
    );
    const row = screen.getByTestId('key-row-7');
    expect(row.textContent).toContain('停用');
    expect(row.textContent).not.toContain('卡片默认');
    expect(row.textContent).toContain('配额：RPM 60 · TPM 200,000 · 并发 4');
  });

  it('无掩码显示 —，无备注不渲染空行', () => {
    renderRow({ mask: '', remark: '' });
    const row = screen.getByTestId('key-row-7');
    expect(row.textContent).toContain('—');
    expect(row.querySelectorAll('p')).toHaveLength(0);
  });
});

describe('KeyRow 内容 · AI 限额摘要', () => {
  it('AI 密钥在配额后展示限额摘要：未配置/关闭/启用与 title 软阈值', () => {
    renderRow({ budget: null }, { isAi: true });
    let row = screen.getByTestId('key-row-7');
    expect(row.textContent).toContain('配额：配额关');
    expect(row.textContent).toContain('限额：未配置');

    const disabled = renderRow({ budget: { enabled: false, dailyTokens: 100 } }, { isAi: true });
    row = screen.getAllByTestId('key-row-7')[1];
    expect(row.textContent).toContain('限额：关闭');
    const disabledBudget = row.querySelector('[title="限额：关闭 · 软阈值 80%"]');
    expect(disabledBudget).not.toBeNull();
    expect(disabledBudget?.className).toContain('truncate');
    expect(disabled).toBeTruthy();

    renderRow(
      {
        budget: {
          enabled: true,
          dailyTokens: 1200,
          monthlyTokens: 2_000_000,
          dailyCost: 0.5,
          monthlyCost: 10,
          softPercent: 90,
          hardAction: 'warn',
        },
      },
      { isAi: true },
    );
    row = screen.getAllByTestId('key-row-7')[2];
    expect(row.textContent).toContain('限额：日 ');
    expect(row.textContent).toContain('Token');
    expect(row.textContent).toContain('$0.50');
    expect(row.textContent).toContain('$10.00');
    expect(row.textContent).toContain('超限告警');
    expect(row.querySelector('[title*="软阈值 90%"]')?.textContent).toContain('超限告警');
  });

  it('非 AI 密钥不显示配额与限额摘要', () => {
    renderRow({ budget: { enabled: true, dailyTokens: 100 } }, { isAi: false });
    const row = screen.getByTestId('key-row-7');
    expect(row.textContent).not.toContain('配额');
    expect(row.textContent).not.toContain('限额');
  });
});

describe('KeyRow 操作', () => {
  it('操作有可访问名并回调对应密钥', () => {
    const handlers = renderRow();
    const row = screen.getByTestId('key-row-7');
    expect(row.querySelector('[aria-label="停用密钥「手机」"]')).not.toBeNull();
    fireEvent.click(screen.getByTestId('key-toggle-7'));
    expect(handlers.onToggle).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), false);
    fireEvent.click(screen.getByTestId('key-edit-7'));
    expect(handlers.onEdit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('key-rotate-7'));
    expect(handlers.onRotate).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('key-delete-7'));
    expect(handlers.onDelete).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('key-copy-7'));
    expect(handlers.onCopyLink).toHaveBeenCalledTimes(1);
  });

  it('停用密钥禁用复制并给出可读原因', () => {
    renderRow({ enabled: false });
    const copy = screen.getByTestId('key-copy-7');
    expect(copy).toBeDisabled();
    expect(copy).toHaveAttribute('title', '启用密钥后可复制');
    const reasonId = copy.getAttribute('aria-describedby')!;
    expect(document.getElementById(reasonId)?.textContent).toBe('启用密钥后可复制');
  });

  it('聚合停用/到期时复制禁用且原因不同', () => {
    renderRow({}, { aggregateEnabled: false });
    expect(screen.getByTestId('key-copy-7')).toHaveAttribute('title', '启用聚合后可复制');
    renderRow({}, { aggregateExpired: true });
    expect(screen.getAllByTestId('key-copy-7')[1]).toHaveAttribute('title', '聚合到期，链接不可用');
    renderRow({}, { aggregateEnabled: false, aggregateExpired: true });
    expect(screen.getAllByTestId('key-copy-7')[2]).toHaveAttribute('title', '聚合到期，链接不可用');
  });

  it('mutation 中行内操作与开关禁用并标记 aria-busy', () => {
    renderRow({}, { pending: true });
    const row = screen.getByTestId('key-row-7');
    expect(row.getAttribute('aria-busy')).toBe('true');
    for (const id of ['key-toggle-7', 'key-copy-7', 'key-edit-7', 'key-rotate-7', 'key-delete-7']) {
      expect(screen.getByTestId(id)).toBeDisabled();
    }
  });
});
