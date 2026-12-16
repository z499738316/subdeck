import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PricingPreviewPanel } from './pricing-preview-panel';
import { PricingFields } from './pricing-fields';
import type { PricingFieldValues } from './pricing-values';
import type { PricingPreviewState } from '../use-pricing-preview';

const values: PricingFieldValues = {
  mode: 'expression',
  expression: 'units * 0.01',
  input: '',
  output: '',
  cacheWrite: '',
  cacheRead: '',
  request: '',
  multiplier: '1',
  unit: 'characters',
  unitSize: '10000',
  unitPrice: '',
};

function previewState(): PricingPreviewState {
  return {
    sampleInput: '1000',
    setSampleInput: vi.fn(),
    sampleOutput: '1000',
    setSampleOutput: vi.fn(),
    time: '2026-01-01T09:00',
    setTime: vi.fn(),
    presets: [],
    unitSize: 10000,
    localCost: null,
    sampleText: '',
    result: { cost: 0.01, variables: { units: 1, requests: 1 } },
    error: null,
    loading: false,
    run: vi.fn(async () => undefined),
    clear: vi.fn(),
  };
}

describe('PricingPreviewPanel · 表达式提示', () => {
  it('表达式字段 hint 说明 units 为换算前用量', () => {
    render(
      <PricingFields
        values={values}
        modelType="chat"
        onChange={vi.fn()}
        testIdPrefix="demo-pricing"
      />,
    );
    expect(screen.getByText('变量/函数见下方试算区；units 为换算前用量')).toBeInTheDocument();
  });

  it('试算变量区在变量表之后追加说明行', () => {
    render(<PricingPreviewPanel editor={{ values }} preview={previewState()} />);
    expect(screen.getByText('试算变量')).toBeInTheDocument();
    const note = screen.getByText(
      '实际请求中，units 为命中行计费单位换算前用量；对话模型的新变量为 0。',
    );
    expect(note).toHaveClass('text-hint', 'text-dim', 'break-words');
    const list = screen.getByText('units').closest('dl');
    expect(list).not.toBeNull();
    if (!list) throw new Error('缺少试算变量列表');
    expect(list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
