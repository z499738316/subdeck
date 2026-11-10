import * as React from 'react';
import type { ResourceDetail } from '@/lib/api-types';
import { useDirtyGuard } from '@/hooks/use-dirty-guard';
import { useResourceEditor } from './use-resource-editor';
import { computeContentStats } from '../editor-stats';
import { formFromResource, isEditorDirty } from '../editor-schema';
import { useEditorContentActions } from './use-editor-content-actions';
import { useEditorDraft } from './use-editor-draft';
import { useEditorNavigation } from './use-editor-navigation';

export function useEditorPage(resource: ResourceDetail, reload: () => Promise<unknown>) {
  const editor = useResourceEditor(resource, reload);
  const dirty = isEditorDirty(editor.form, resource, editor.content);
  const guard = useDirtyGuard(dirty);
  const stats = React.useMemo(
    () => computeContentStats(editor.content, resource.kind),
    [editor.content, resource.kind],
  );
  const resetLocal = React.useCallback(() => {
    editor.patch(formFromResource(resource));
    editor.setContent(resource.content ?? '');
  }, [editor, resource]);
  const draft = useEditorDraft(resource.id, dirty, editor.content, editor.setContent);
  const actions = useEditorContentActions({
    resource,
    content: editor.content,
    setContent: editor.setContent,
  });
  const nav = useEditorNavigation({ resource, dirty, resetLocal });
  return {
    ...editor,
    dirty,
    guard,
    stats,
    draft,
    actions,
    nav,
    dialogs: useDialogState(),
  };
}

function useDialogState() {
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [versionsOpen, setVersionsOpen] = React.useState(false);
  const [ruleFormatOpen, setRuleFormatOpen] = React.useState(false);
  const [tvboxOpen, setTvboxOpen] = React.useState(true);
  const [bookSourceOpen, setBookSourceOpen] = React.useState(true);
  return {
    settingsOpen,
    setSettingsOpen,
    versionsOpen,
    setVersionsOpen,
    ruleFormatOpen,
    setRuleFormatOpen,
    tvboxOpen,
    setTvboxOpen,
    bookSourceOpen,
    setBookSourceOpen,
  };
}

export function useSaveShortcut(save: () => Promise<boolean>, enabled = true) {
  React.useEffect(() => {
    if (!enabled) return;
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      void save();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [save, enabled]);
}
