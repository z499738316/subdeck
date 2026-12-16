import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AiModelFormValues, AiModelRowValues } from '../ai-model/schema';
import { ModelBudgetFields } from './model-budget-fields';
import type { DrawerTarget } from './types';
import type { ClusterEditor } from './use-cluster-editor';
import { useModelDrawer } from './use-model-drawer';

const OPEN_TARGET: DrawerTarget = { index: 0, mode: 'edit' };

function row(partial: Partial<AiModelRowValues> = {}): AiModelRowValues {
  return {
    model: 'up-a',
    mappings: ['alias-a'],
    enabled: true,
    type: 'chat',
    endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    pricing: {
      configured: false,
      stored: false,
      mode: 'usage',
      expression: '',
      input: '',
      output: '',
      cacheWrite: '',
      cacheRead: '',
      request: '',
      multiplier: '1',
      unit: 'tokens',
      unitSize: '1000000',
      unitPrice: '',
    },
    budget: {
      enabled: false,
      dailyTokens: '',
      monthlyTokens: '',
      dailyCost: '',
      monthlyCost: '',
      softPercent: '80',
      hardAction: 'reject',
    },
    ...partial,
  };
}

function formValues(budget: Partial<AiModelRowValues['budget']>): AiModelFormValues {
  const base = row();
  return {
    name: '演示集群',
    description: '',
    enabled: true,
    modelType: 'chat',
    baseUrl: 'https://api.example.com',
    models: [row({ budget: { ...base.budget, ...budget } })],
    auth: 'auto',
    thinkingPolicy: 'auto',
  };
}

function Harness({ values }: { values: AiModelFormValues }) {
  const drawer = useModelDrawer({ form: {} as never, values, resourceType: 'chat' });
  const editor = { drawer } as unknown as ClusterEditor;
  return (
    <>
      <button type="button" data-testid="open-drawer" onClick={() => drawer.open(OPEN_TARGET)}>
        打开
      </button>
      <ModelBudgetFields editor={editor} />
      <output data-testid="draft-budget">{JSON.stringify(drawer.draft?.budget ?? null)}</output>
      <output data-testid="budget-errors">{JSON.stringify(drawer.errors.budgetFields)}</output>
    </>
  );
}

function open(): void {
  fireEvent.click(screen.getByTestId('open-drawer'));
}

function input(testId: string): HTMLInputElement {
  return screen.getByTestId(testId) as HTMLInputElement;
}

describe('ModelBudgetFields · 字段与文案', () => {
  it('启用时显示全部字段与「仅保存，暂不执行」', () => {
    render(<Harness values={formValues({ enabled: true })} />);
    open();
    expect(screen.getByTestId('drawer-budget').textContent).toContain('仅保存，暂不执行');
    expect(screen.getByTestId('drawer-budget-enabled').getAttribute('aria-checked')).toBe('true');
    expect(input('drawer-budget-field-dailyTokens')).toBeTruthy();
    expect(input('drawer-budget-field-monthlyTokens')).toBeTruthy();
    expect(input('drawer-budget-field-dailyCost')).toBeTruthy();
    expect(input('drawer-budget-field-monthlyCost')).toBeTruthy();
    expect(input('drawer-budget-field-softPercent').value).toBe('80');
    const hardAction = screen.getByTestId('drawer-budget-field-hardAction') as HTMLSelectElement;
    expect(hardAction.value).toBe('reject');
    expect(hardAction.textContent).toContain('拒绝（429）');
    expect(hardAction.textContent).toContain('仅告警');
  });
});

describe('ModelBudgetFields · 关闭保留值', () => {
  it('关闭时显示未启用且保留已填值，开启后可继续编辑', async () => {
    render(<Harness values={formValues({ enabled: false, dailyTokens: '500' })} />);
    open();
    expect(screen.getByTestId('drawer-budget').textContent).toContain('未启用');
    expect(screen.queryByTestId('drawer-budget-field-dailyTokens')).toBeNull();
    fireEvent.click(screen.getByTestId('drawer-budget-enabled'));
    await waitFor(() => expect(input('drawer-budget-field-dailyTokens').value).toBe('500'));
  });

  it('修改字段即时写入草稿', () => {
    render(<Harness values={formValues({ enabled: true })} />);
    open();
    fireEvent.change(input('drawer-budget-field-dailyTokens'), { target: { value: '1000' } });
    fireEvent.change(input('drawer-budget-field-softPercent'), { target: { value: '90' } });
    const draft = JSON.parse(screen.getByTestId('draft-budget').textContent ?? '{}');
    expect(draft.dailyTokens).toBe('1000');
    expect(draft.softPercent).toBe('90');
  });
});

describe('ModelBudgetFields · 错误', () => {
  it('非法 Token 限额显示字段错误与 aria-invalid', () => {
    render(<Harness values={formValues({ enabled: true, dailyTokens: 'abc' })} />);
    open();
    expect(input('drawer-budget-field-dailyTokens').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByTestId('drawer-budget').textContent).toContain(
      'Token 限额必须是 0–1000000000000 的整数',
    );
    expect(screen.getByTestId('budget-errors').textContent).toContain('dailyTokens');
  });
});
