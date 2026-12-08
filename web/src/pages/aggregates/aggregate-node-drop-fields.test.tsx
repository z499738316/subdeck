import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createAggregateForm, type AggregateFormState } from './aggregate-model';
import { AggregateNodeDropFields } from './aggregate-node-drop-fields';
import { defaultNodeDrop, type NodeDropForm } from './aggregate-node-drop-model';

function NodeDropHarness({ initial }: { initial?: Partial<NodeDropForm> }) {
  const [form, setForm] = useState<AggregateFormState>(() => ({
    ...createAggregateForm(null, 'substore'),
    nodeDrop: { ...defaultNodeDrop(), ...initial },
  }));
  return (
    <AggregateNodeDropFields
      form={form}
      patch={(next) => setForm((prev) => ({ ...prev, ...next }))}
    />
  );
}

function renderEditor(initial?: Partial<NodeDropForm>) {
  return render(<NodeDropHarness initial={initial} />);
}

function toggle(): HTMLElement {
  return screen.getByRole('switch', { name: '节点骤降通知' });
}

function input(label: string): HTMLInputElement {
  return screen.getByLabelText(label) as HTMLInputElement;
}

function openEditor() {
  renderEditor();
  fireEvent.click(toggle());
}

describe('节点骤降通知 · 默认态', () => {
  it('默认关闭，隐藏三个字段与摘要，保留标题与说明', () => {
    renderEditor();
    expect(screen.getByTestId('node-drop-fields')).not.toBeNull();
    expect(screen.getByRole('heading', { name: '节点骤降通知' })).not.toBeNull();
    expect(screen.getByText('默认关闭；渠道需勾选「订阅节点骤降」。')).not.toBeNull();
    expect(toggle()).not.toBeChecked();
    expect(screen.queryByLabelText('最少减少节点数（个）')).toBeNull();
    expect(screen.queryByLabelText('最少减少比例（%）')).toBeNull();
    expect(screen.queryByLabelText('通知冷却（小时）')).toBeNull();
    expect(screen.queryByTestId('node-drop-summary')).toBeNull();
  });
});

describe('节点骤降通知 · 开启态', () => {
  it('显示默认 5/20/6、约束提示与动态摘要', () => {
    openEditor();
    expect(toggle()).toBeChecked();
    const count = input('最少减少节点数（个）');
    expect(count.value).toBe('5');
    expect(count.type).toBe('text');
    expect(count.inputMode).toBe('numeric');
    expect(count.getAttribute('autocomplete')).toBe('off');
    expect(input('最少减少比例（%）').value).toBe('20');
    expect(input('通知冷却（小时）').value).toBe('6');
    expect(screen.getByText('1–10000，整数。')).not.toBeNull();
    expect(screen.getByText('1–100，整数。')).not.toBeNull();
    expect(screen.getByText('1–168，整数。')).not.toBeNull();
    expect(screen.getByTestId('node-drop-summary').textContent).toBe(
      '减少 ≥5 个且 ≥20% 时通知；6 小时内最多 1 条。',
    );
    expect(screen.getByText('只比较同格式、同成员序列的相邻统计点。')).not.toBeNull();
  });

  it('非法值显示对应字段错误，摘要降级为两项同时满足', () => {
    openEditor();
    fireEvent.change(input('最少减少节点数（个）'), { target: { value: '0' } });
    expect(screen.getByText('最少减少节点数需为 1–10000 的整数。')).not.toBeNull();
    expect(screen.getByTestId('node-drop-summary').textContent).toBe('两项同时满足才通知。');

    fireEvent.change(input('最少减少比例（%）'), { target: { value: '10001' } });
    expect(screen.getByText('最少减少比例需为 1–100% 的整数。')).not.toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(2);

    fireEvent.change(input('通知冷却（小时）'), { target: { value: '1.5' } });
    expect(screen.getByText('通知冷却需为 1–168 小时的整数。')).not.toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(3);
    expect(screen.getByTestId('node-drop-summary').textContent).toBe('两项同时满足才通知。');
  });

  it('关闭后隐藏字段并保留输入，再次开启恢复', () => {
    openEditor();
    fireEvent.change(input('最少减少节点数（个）'), { target: { value: '9' } });
    fireEvent.click(toggle());
    expect(toggle()).not.toBeChecked();
    expect(screen.queryByLabelText('最少减少节点数（个）')).toBeNull();
    expect(screen.queryByTestId('node-drop-summary')).toBeNull();
    fireEvent.click(toggle());
    expect(input('最少减少节点数（个）').value).toBe('9');
  });
});

describe('节点骤降通知 · 摘要与敏感信息', () => {
  it('合法自定义值摘要使用当前阈值', () => {
    renderEditor({ enabled: true, minCount: '10', minPercent: '25', cooldownHours: '12' });
    expect(screen.getByTestId('node-drop-summary').textContent).toBe(
      '减少 ≥10 个且 ≥25% 时通知；12 小时内最多 1 条。',
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('不渲染访问密钥等敏感信息', () => {
    renderEditor({ enabled: true });
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/sk-[A-Za-z0-9]{48}/);
    expect(text.toLowerCase()).not.toContain('secret');
    expect(text.toLowerCase()).not.toContain('token');
  });
});
