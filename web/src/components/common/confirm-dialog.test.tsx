import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import { ConfirmDialog } from './confirm-dialog';

function renderDialog(tone: 'default' | 'danger' = 'default') {
  return renderWithProviders(
    <ConfirmDialog
      open
      onOpenChange={() => {}}
      title="确认操作？"
      description="这是一个确认说明。"
      tone={tone}
      onConfirm={vi.fn()}
    />,
  );
}

describe('ConfirmDialog 语义', () => {
  it.each(['default', 'danger'] as const)('%s 语气都输出 alertdialog role', (tone) => {
    renderDialog(tone);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toHaveAccessibleName('确认操作？');
  });
});
