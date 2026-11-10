import { EditorState, type Extension } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLineGutter,
  drawSelection,
  dropCursor,
  highlightActiveLine,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  foldGutter,
  indentOnInput,
  syntaxHighlighting,
  HighlightStyle,
} from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { json } from '@codemirror/lang-json';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { unifiedMergeView } from '@codemirror/merge';
import { tags } from '@lezer/highlight';

export type CodeLanguage = 'json' | 'yaml' | 'xml' | 'text';

function languageExtension(language: CodeLanguage): Extension {
  if (language === 'json') return json();
  if (language === 'yaml') return yaml();
  if (language === 'xml') return xml();
  return [];
}

const highlightStyle = HighlightStyle.define([
  { tag: [tags.propertyName, tags.attributeName], color: 'var(--color-syntax-key)' },
  { tag: [tags.string, tags.attributeValue], color: 'var(--color-syntax-string)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--color-syntax-number)' },
  { tag: [tags.keyword, tags.atom], color: 'var(--color-syntax-literal)' },
  { tag: [tags.comment, tags.meta], color: 'var(--color-syntax-comment)' },
  { tag: [tags.punctuation, tags.bracket, tags.separator], color: 'var(--color-syntax-punct)' },
  { tag: [tags.tagName], color: 'var(--color-syntax-key)' },
]);

const editorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--color-code-bg)',
    color: 'var(--color-code-text)',
    height: '100%',
  },
  '.cm-content': { caretColor: 'var(--color-accent)', padding: '10px 0' },
  '.cm-scroller': { overflow: 'auto' },
  '.cm-gutters': {
    backgroundColor: 'var(--color-code-bg)',
    color: 'var(--color-code-gutter)',
    borderRight: '1px solid var(--color-border)',
  },
  '.cm-activeLine': { backgroundColor: 'var(--color-code-active)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--color-code-active)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--color-accent-soft)' },
  '.cm-searchMatch': {
    backgroundColor: 'var(--color-accent-soft)',
    outline: '1px solid var(--color-accent-border)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-tooltip': {
    backgroundColor: 'var(--color-surface-raised)',
    border: '1px solid var(--color-border-strong)',
    color: 'var(--color-text)',
  },
  '.cm-panels': { backgroundColor: 'var(--color-surface)', color: 'var(--color-text)' },
  '.cm-panel button': { color: 'var(--color-text)' },
});

function saveKeymap(onSave: () => void): Extension {
  return keymap.of([
    {
      key: 'Mod-s',
      preventDefault: true,
      run: () => {
        onSave();
        return true;
      },
    },
    ...searchKeymap,
    ...historyKeymap,
    ...defaultKeymap,
    indentWithTab,
  ]);
}

function changeListener(onChange: (value: string) => void): Extension {
  return EditorView.updateListener.of((update) => {
    if (update.docChanged) onChange(update.state.doc.toString());
  });
}

function diffExtension(diff: string): Extension {
  return unifiedMergeView({
    original: diff,
    mergeControls: false,
    highlightChanges: true,
    gutter: true,
    syntaxHighlightDeletions: false,
  });
}

export function buildEditorExtensions({
  language,
  readOnly,
  diff,
  ariaLabel,
  onSave,
  onChange,
}: {
  language: CodeLanguage;
  readOnly: boolean;
  diff?: string;
  ariaLabel: string;
  onSave: () => void;
  onChange: (value: string) => void;
}): Extension[] {
  const extensions = [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    history(),
    drawSelection(),
    dropCursor(),
    indentOnInput(),
    bracketMatching(),
    foldGutter(),
    highlightSelectionMatches(),
    EditorState.allowMultipleSelections.of(true),
    EditorView.lineWrapping,
    languageExtension(language),
    syntaxHighlighting(highlightStyle),
    editorTheme,
    EditorState.readOnly.of(readOnly),
    saveKeymap(onSave),
    changeListener(onChange),
    EditorView.contentAttributes.of({ 'aria-label': ariaLabel }),
  ];
  if (diff !== undefined) extensions.push(diffExtension(diff));
  return extensions;
}
