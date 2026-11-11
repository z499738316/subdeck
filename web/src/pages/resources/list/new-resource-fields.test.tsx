import { useForm } from 'react-hook-form';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NewResourceFields } from './new-resource-fields';
import { NEW_RESOURCE_DEFAULTS, type NewResourceValues } from './new-resource-schema';

function Harness({
  kind,
  ruleType = 'proxy',
  name = '',
}: {
  kind: NewResourceValues['kind'];
  ruleType?: 'proxy' | 'replace' | 'toc';
  name?: string;
}) {
  const form = useForm<NewResourceValues>({
    defaultValues: { ...NEW_RESOURCE_DEFAULTS, kind, ruleType, name },
  });
  return <NewResourceFields form={form} kind={kind} />;
}

describe('NewResourceFields 公开地址预览', () => {
  it('不再按名称预测 slug，只展示前缀模式与创建后生成', () => {
    render(<Harness kind="rules" name="My Rules" />);
    const preview = screen.getByTestId('field-slugPreview');
    expect(preview.textContent).toContain('公开地址');
    expect(preview.textContent).toContain('创建后自动生成（形如 /rules/proxy/rules-7k2m9q1x）');
    expect(preview.textContent).toContain('随机 8 位字符，创建后固定；名称修改不会改变地址。');
    expect(preview.textContent).not.toContain('my-rules');
    expect(preview.textContent).not.toContain('-2…-999');
    expect(preview.textContent).not.toContain('<编号>');
    expect(preview.textContent).not.toContain('预计公开地址');
  });

  it('规则子类型切换示例前缀，但仍不读取名称', () => {
    render(<Harness kind="rules" ruleType="replace" name="My Rules" />);
    const preview = screen.getByTestId('field-slugPreview');
    expect(preview.textContent).toContain('/rules/replacerule/rules-replace-7k2m9q1x');
    expect(preview.textContent).not.toContain('/rules/proxy/');
    expect(preview.textContent).not.toContain('my-rules');
  });

  it('AI 模型说明不生成公开文件', () => {
    render(<Harness kind="ai_model" />);
    const preview = screen.getByTestId('field-slugPreview');
    expect(preview.textContent).toContain('AI 模型不生成公开文件');
    expect(preview.textContent).toContain('网关地址');
    expect(preview.textContent).not.toContain('创建后自动生成');
  });

  it('390px 可换行：提示使用 break-all 且不使用 nowrap/truncate', () => {
    render(<Harness kind="raw" name="Config" />);
    const preview = screen.getByTestId('field-slugPreview');
    expect(preview.className).toContain('flex-col');
    const hint = preview.querySelector('.break-all');
    expect(hint).not.toBeNull();
    expect(hint?.className).not.toContain('truncate');
    expect(hint?.className).not.toContain('whitespace-nowrap');
  });
});
