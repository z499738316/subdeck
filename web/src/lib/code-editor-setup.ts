import { EditorState, type Compartment, type Extension } from '@codemirror/state';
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
import { unifiedMergeView } from '@codemirror/merge';
import { tags } from '@lezer/highlight';

export type CodeLanguage = 'json' | 'yaml' | 'xml' | 'text';

type LanguagePackage = Exclude<CodeLanguage, 'text'>;

/*
 * S6-Opt-3 C2：语言包改为按需动态 import（说明符必须是静态字面量，Vite 才能拆包；
 * 禁止拼接/外部 URL）。text 不注册任何 loader，调用方也不会触发语言包加载。
 */
const LANGUAGE_LOADERS: Record<LanguagePackage, () => Promise<Extension>> = {
  json: () => import('@codemirror/lang-json').then((module) => module.json()),
  xml: () => import('@codemirror/lang-xml').then((module) => module.xml()),
  yaml: () => import('@codemirror/lang-yaml').then((module) => module.yaml()),
};

export function languageLoader(language: CodeLanguage): (() => Promise<Extension>) | null {
  return language === 'text' ? null : LANGUAGE_LOADERS[language];
}

export function loadLanguageExtension(language: CodeLanguage): Promise<Extension> {
  const loader = languageLoader(language);
  return loader ? loader() : Promise.resolve([]);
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
  readOnly,
  diff,
  ariaLabel,
  languageCompartment,
  onSave,
  onChange,
}: {
  readOnly: boolean;
  diff?: string;
  ariaLabel: string;
  languageCompartment: Compartment;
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
    // 语言扩展由调用方在语言包到达后经 Compartment 注入，初始为空（可编辑、无高亮）。
    languageCompartment.of([]),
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
