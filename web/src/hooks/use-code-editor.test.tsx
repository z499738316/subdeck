import { describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { CodeEditor } from '@/components/common/code-editor';

/*
 * S6-Opt-3 C2 集成：真实 CodeMirror + 真实语言包动态 import。
 * text 不加载语言包（无语法高亮 span）；json 语言包到达后出现高亮 span，文档内容不丢、仍可编辑。
 */
describe('CodeEditor 语言包按需装配', () => {
  it('text：不加载语言包，编辑器可编辑且内容完整', async () => {
    const { container } = render(<CodeEditor language="text" value={'{"a":1}'} />);
    await waitFor(() => expect(container.querySelector('.cm-content')).not.toBeNull());
    const content = container.querySelector('.cm-content');
    expect(content?.getAttribute('contenteditable')).toBe('true');
    expect(content?.textContent).toContain('{"a":1}');
    // 基础扩展仍会生成括号匹配 span；这里只看语法高亮 token（CodeMirror 生成的 ͼ* 类）。
    expect(container.querySelectorAll('.cm-line span[class*="ͼ"]').length).toBe(0);
  });

  it('json：语言包到达后出现高亮 span，已输入内容不被覆盖', async () => {
    const { container } = render(<CodeEditor language="json" value={'{"a":1}'} />);
    await waitFor(() =>
      expect(container.querySelector('.cm-content')?.textContent).toContain('{"a":1}'),
    );
    expect(container.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('true');
    await waitFor(
      () =>
        expect(container.querySelectorAll('.cm-line span[class*="ͼ"]').length).toBeGreaterThan(0),
      { timeout: 3000 },
    );
    expect(container.querySelector('.cm-content')?.textContent).toContain('{"a":1}');
  });
});
