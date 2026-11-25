import { describe, expect, it, vi } from 'vitest';
import { Compartment, EditorState } from '@codemirror/state';
import { buildEditorExtensions, languageLoader, loadLanguageExtension } from './code-editor-setup';

const counters = vi.hoisted(() => ({ json: 0, xml: 0, yaml: 0 }));

vi.mock('@codemirror/lang-json', () => ({
  json: () => {
    counters.json += 1;
    return [];
  },
}));
vi.mock('@codemirror/lang-xml', () => ({
  xml: () => {
    counters.xml += 1;
    return [];
  },
}));
vi.mock('@codemirror/lang-yaml', () => ({
  yaml: () => {
    counters.yaml += 1;
    return [];
  },
}));

/*
 * S6-Opt-3 C2：语言包按需加载。text 不注册/不触发任何语言包；
 * 语言包到达前编辑器可编辑，Compartment 注入扩展不改变已输入内容。
 */
describe('code-editor-setup 语言包按需加载', () => {
  it('text 不注册语言包加载器，也不触发任何 import', async () => {
    expect(languageLoader('text')).toBeNull();
    await expect(loadLanguageExtension('text')).resolves.toEqual([]);
    expect(counters).toEqual({ json: 0, xml: 0, yaml: 0 });
  });

  it('json/yaml/xml 只加载各自语言包', async () => {
    await loadLanguageExtension('json');
    expect(counters).toEqual({ json: 1, xml: 0, yaml: 0 });
    await loadLanguageExtension('yaml');
    expect(counters).toEqual({ json: 1, xml: 0, yaml: 1 });
    await loadLanguageExtension('xml');
    expect(counters).toEqual({ json: 1, xml: 1, yaml: 1 });
  });

  it('语言包到达前可编辑，注入扩展不改变文档与可编辑状态', () => {
    const compartment = new Compartment();
    const extensions = buildEditorExtensions({
      readOnly: false,
      ariaLabel: '测试编辑器',
      languageCompartment: compartment,
      onSave: () => {},
      onChange: () => {},
    });
    const state = EditorState.create({ doc: 'key: value', extensions });
    expect(state.doc.toString()).toBe('key: value');
    expect(state.readOnly).toBe(false);
    const next = state.update({ effects: compartment.reconfigure([]) }).state;
    expect(next.doc.toString()).toBe('key: value');
    expect(next.readOnly).toBe(false);
  });
});
