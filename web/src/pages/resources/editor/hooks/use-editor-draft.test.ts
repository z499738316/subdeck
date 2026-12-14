import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { readMemoryDraft, saveMemoryDraft } from '@/lib/editor-draft';
import { useEditorDraft } from './use-editor-draft';

describe('编辑器内存草稿', () => {
  it('AI autoApply 草稿进入编辑器后立即回填并清除', () => {
    saveMemoryDraft(7, 'content from ai', { autoApply: true });
    const setContent = vi.fn();
    const { result } = renderHook(() => useEditorDraft(7, false, 'old content', setContent));
    expect(setContent).toHaveBeenCalledWith('content from ai');
    expect(readMemoryDraft(7)).toBeNull();
    expect(result.current.draft).toBeNull();
  });

  it('普通草稿只提供恢复，不自动覆盖当前内容', () => {
    saveMemoryDraft(8, 'manual draft');
    const setContent = vi.fn();
    const { result } = renderHook(() => useEditorDraft(8, false, 'current', setContent));
    expect(setContent).not.toHaveBeenCalled();
    expect(result.current.draft?.content).toBe('manual draft');
  });
});
