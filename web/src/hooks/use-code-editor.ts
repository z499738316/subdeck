import * as React from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  buildEditorExtensions,
  loadLanguageExtension,
  type CodeLanguage,
} from '@/lib/code-editor-setup';

function syncLanguageExtension(
  view: EditorView,
  language: CodeLanguage,
  compartment: Compartment,
  isCurrent: () => boolean,
): void {
  if (language === 'text') return;
  // 语言包到达前编辑器已可编辑；到达后用 Compartment 注入高亮，不重建视图、不覆盖已输入内容。
  loadLanguageExtension(language)
    .then((extension) => {
      if (!isCurrent()) return;
      view.dispatch({ effects: compartment.reconfigure(extension) });
    })
    .catch(() => {
      /* 语言包加载失败：保持无高亮但可编辑，不向页面抛错 */
    });
}

function useLatestCallbacks(
  onChange: (value: string) => void,
  onSave: () => void,
  onChangeRef: React.RefObject<(value: string) => void>,
  onSaveRef: React.RefObject<() => void>,
): void {
  React.useEffect(() => {
    onChangeRef.current = onChange;
    onSaveRef.current = onSave;
  }, [onChange, onSave, onChangeRef, onSaveRef]);
}

function useValueSync(viewRef: React.RefObject<EditorView | null>, value: string): void {
  React.useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value !== current) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    }
  }, [viewRef, value]);
}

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
  useLatestCallbacks(onChange, onSave, onChangeRef, onSaveRef);

  React.useEffect(() => {
    if (!host.current) return;
    const languageCompartment = new Compartment();
    const extensions = buildEditorExtensions({
      readOnly,
      diff,
      ariaLabel,
      languageCompartment,
      onSave: () => onSaveRef.current(),
      onChange: (next) => onChangeRef.current(next),
    });
    const state = EditorState.create({ doc: value, extensions });
    const view = new EditorView({ state, parent: host.current });
    // 只读编辑器的滚动区域需可键盘聚焦（axe scrollable-region-focusable）。
    if (readOnly) view.scrollDOM.tabIndex = 0;
    viewRef.current = view;
    let cancelled = false;
    syncLanguageExtension(
      view,
      language,
      languageCompartment,
      () => !cancelled && viewRef.current === view,
    );
    return () => {
      cancelled = true;
      view.destroy();
      viewRef.current = null;
    };
    // 只在语言/只读/diff 变化时重建；value 变化走同步逻辑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, readOnly, diff, ariaLabel]);

  useValueSync(viewRef, value);

  return host;
}
