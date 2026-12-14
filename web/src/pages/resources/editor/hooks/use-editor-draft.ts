import * as React from 'react';
import {
  clearMemoryDraft,
  readMemoryDraft,
  saveMemoryDraft,
  type MemoryDraft,
} from '../draft-store';

/** D-3：草稿只进内存；dirty 时写入，保存/放弃后清除。 */
export function useEditorDraft(
  resourceId: number,
  dirty: boolean,
  content: string,
  setContent: (value: string) => void,
) {
  const [draft, setDraft] = React.useState<MemoryDraft | null>(() => readMemoryDraft(resourceId));
  React.useEffect(() => {
    setDraft(readMemoryDraft(resourceId));
  }, [resourceId]);
  React.useEffect(() => {
    const pending = readMemoryDraft(resourceId);
    if (!pending?.autoApply) return;
    setContent(pending.content);
    clearMemoryDraft(resourceId);
    setDraft(null);
  }, [resourceId, setContent]);
  React.useEffect(() => {
    if (dirty) saveMemoryDraft(resourceId, content);
    else clearMemoryDraft(resourceId);
  }, [dirty, content, resourceId]);
  const restore = () => {
    if (!draft) return;
    setContent(draft.content);
    setDraft(null);
    clearMemoryDraft(resourceId);
  };
  const discard = () => {
    setDraft(null);
    clearMemoryDraft(resourceId);
  };
  return { draft, restore, discard };
}
