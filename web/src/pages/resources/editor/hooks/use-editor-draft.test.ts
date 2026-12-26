import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { saveMemoryDraft } from '@/lib/editor-draft';
import { useEditorDraft } from './use-editor-draft';

describe('编辑器内存草稿', () => {
  it('普通草稿只提供恢复，不自动覆盖当前内容', () => {
    saveMemoryDraft(8, 'manual draft');
    const setContent = vi.fn();
    const { result } = renderHook(() => useEditorDraft(8, false, 'current', setContent));
    expect(setContent).not.toHaveBeenCalled();
    expect(result.current.draft?.content).toBe('manual draft');
  });
});
