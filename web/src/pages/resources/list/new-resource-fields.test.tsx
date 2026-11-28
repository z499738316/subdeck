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

describe('NewResourceFields 发布方式提示', () => {
  it('不展示资源公开地址，只提示公开链接在聚合页创建', () => {
    render(<Harness kind="rules" name="My Rules" />);
    const hint = screen.getByTestId('field-publishHint');
    expect(hint.textContent).toContain('发布方式');
    expect(hint.textContent).toContain('资源只作为聚合来源');
    expect(hint.textContent).toContain('公开链接在聚合页创建后生成');
    expect(hint.textContent).not.toContain('公开地址');
    expect(hint.textContent).not.toContain('/rules/proxy/');
    expect(screen.queryByTestId('field-slugPreview')).toBeNull();
  });

  it('各类型共用同一提示，不读取名称或规则子类型', () => {
    for (const kind of ['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw'] as const) {
      const view = render(<Harness kind={kind} name="My Rules" />);
      const hint = screen.getByTestId('field-publishHint');
      expect(hint.textContent).toContain('公开链接在聚合页创建后生成');
      expect(hint.textContent).not.toContain('my-rules');
      view.unmount();
    }
  });

  it('390px 可换行：提示使用 break-all 且不使用 nowrap/truncate', () => {
    render(<Harness kind="raw" name="Config" />);
    const hint = screen.getByTestId('field-publishHint');
    expect(hint.className).toContain('flex-col');
    const text = hint.querySelector('.break-all');
    expect(text).not.toBeNull();
    expect(text?.className).not.toContain('truncate');
    expect(text?.className).not.toContain('whitespace-nowrap');
  });
});
