import * as React from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { buildEditorExtensions, type CodeLanguage } from '@/lib/code-editor-setup';

export function useCodeEditorView({
  language,
  value,
  readOnly,
  diff,
  ariaLabel,
  onChange,
  onSave,
}: {
  language: CodeLanguage;
  value: string;
  readOnly: boolean;
  diff?: string;
  ariaLabel: string;
  onChange: (value: string) => void;
  onSave: () => void;
}) {
  const host = React.useRef<HTMLDivElement>(null);
  const viewRef = React.useRef<EditorView | null>(null);
  const onChangeRef = React.useRef(onChange);
  const onSaveRef = React.useRef(onSave);

  React.useEffect(() => {
    onChangeRef.current = onChange;
    onSaveRef.current = onSave;
  }, [onChange, onSave]);

  React.useEffect(() => {
    if (!host.current) return;
    const extensions = buildEditorExtensions({
      language,
      readOnly,
      diff,
      ariaLabel,
      onSave: () => onSaveRef.current(),
      onChange: (next) => onChangeRef.current(next),
    });
    const state = EditorState.create({ doc: value, extensions });
    const view = new EditorView({ state, parent: host.current });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // 只在语言/只读/diff 变化时重建；value 变化走同步逻辑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, readOnly, diff, ariaLabel]);

  React.useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value !== current) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    }
  }, [value]);

  return host;
}
