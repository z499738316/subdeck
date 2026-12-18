import { describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { CodeEditor } from '@/components/common/code-editor';

if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
}

describe('插件只读源码编辑器键盘', () => {
  it('readOnly 编辑器可获得焦点，Tab 不被吞掉也不修改内容', async () => {
    const { container } = render(
      <CodeEditor readOnly language="text" value={'line1\nline2'} ariaLabel="插件源码（只读）" />,
    );
    await waitFor(() => expect(container.querySelector('.cm-content')).not.toBeNull());
    const content = container.querySelector('.cm-content') as HTMLElement;
    expect(content.getAttribute('aria-label')).toBe('插件源码（只读）');
    content.focus();
    expect(document.activeElement).toBe(content);
    const event = new KeyboardEvent('keydown', {
      key: 'Tab',
      code: 'Tab',
      keyCode: 9,
      bubbles: true,
      cancelable: true,
    });
    content.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(content.textContent).toContain('line1');
    expect(content.textContent).not.toContain('\tline2');
  });
});
