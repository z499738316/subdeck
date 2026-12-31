import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { OutputContentSection } from './output-content-section';
import { applyPrefill } from './use-composer-draft';
import type { OutputDetail } from './use-outputs';

function detail(overrides: Partial<OutputDetail> = {}): OutputDetail {
  return {
    id: 104,
    title: '事故复盘',
    type: 'postmortem',
    schedule: null,
    enabled: true,
    lastGeneratedAt: 1000,
    createdAt: 1,
    updatedAt: 2,
    scheduleDescription: null,
    definition: { markdown: '旧正文', sourceEventId: 7 },
    delivery: {},
    channelNames: [],
    content: '草稿正文',
    sourceEventLabel: null,
    ...overrides,
  } as OutputDetail;
}

describe('采用草稿入口三态：空态与可用态', () => {
  it('草稿为空：不显示按钮与说明', () => {
    renderWithProviders(
      <OutputContentSection
        detail={detail({ content: '' })}
        schedulerEnabled={true}
        initialTab="draft"
      />,
    );
    expect(screen.queryByTestId('output-adopt-draft')).toBeNull();
    expect(screen.queryByTestId('output-adopt-draft-note')).toBeNull();
    expect(screen.getByTestId('output-draft-empty')).toBeInTheDocument();
  });

  it('可用态：可访问名逐字、点击回调携带详情、不自动发送', async () => {
    const user = userEvent.setup();
    const onAdoptDraft = vi.fn();
    renderWithProviders(
      <OutputContentSection
        detail={detail()}
        schedulerEnabled={true}
        initialTab="draft"
        onAdoptDraft={onAdoptDraft}
      />,
    );
    expect(screen.getByTestId('output-draft-banner')).toBeInTheDocument();
    const button = screen.getByRole('button', {
      name: '采用产出「事故复盘」的取证草稿为正文 · 采用为正文',
    });
    expect(button).toHaveTextContent('采用为正文');
    expect(button).not.toBeDisabled();
    expect(button).not.toHaveAttribute('title');
    await user.click(button);
    expect(onAdoptDraft).toHaveBeenCalledTimes(1);
    expect(onAdoptDraft.mock.calls[0][0]).toMatchObject({ id: 104, title: '事故复盘' });
  });
});

describe('采用草稿入口三态：超限与初始页签', () => {
  it('超限态：disabled + title + aria-describedby 可见说明行（逐字）', async () => {
    const user = userEvent.setup();
    const onAdoptDraft = vi.fn();
    const draft = '字'.repeat(20_001);
    renderWithProviders(
      <OutputContentSection
        detail={detail({ content: draft })}
        schedulerEnabled={true}
        initialTab="draft"
        onAdoptDraft={onAdoptDraft}
      />,
    );
    const button = screen.getByTestId('output-adopt-draft');
    expect(button).toBeDisabled();
    const note = screen.getByTestId('output-adopt-draft-note');
    expect(note).toHaveTextContent('草稿超过 20000 字，无法直接采用；可导出后手动整理');
    expect(button).toHaveAttribute('title', '草稿超过 20000 字，无法直接采用；可导出后手动整理');
    expect(button).toHaveAttribute('aria-describedby', note.id);
    await user.click(button);
    expect(onAdoptDraft).not.toHaveBeenCalled();
  });

  it('初始页签默认正文；initialTab=draft 直接展示草稿页签', () => {
    const { unmount } = renderWithProviders(
      <OutputContentSection detail={detail()} schedulerEnabled={true} />,
    );
    expect(screen.queryByTestId('output-adopt-draft')).toBeNull();
    unmount();
    renderWithProviders(
      <OutputContentSection detail={detail()} schedulerEnabled={true} initialTab="draft" />,
    );
    expect(screen.getByTestId('output-adopt-draft')).toBeInTheDocument();
  });
});

describe('预填前缀族：采用产出草稿', () => {
  it('同前缀去重、命中修改产出前缀时替换、已有文字保留在后', () => {
    const prefix = '采用产出「事故复盘」的取证草稿为正文：';
    expect(applyPrefill('', prefix)).toBe(prefix);
    expect(applyPrefill(prefix, prefix)).toBe(prefix);
    expect(applyPrefill(`${prefix}补充说明`, prefix)).toBe(`${prefix}补充说明`);
    expect(applyPrefill(`修改产出「事故复盘」：补充说明`, prefix)).toBe(`${prefix}补充说明`);
    expect(applyPrefill('已有文字', prefix)).toBe(`${prefix}已有文字`);
  });
});
