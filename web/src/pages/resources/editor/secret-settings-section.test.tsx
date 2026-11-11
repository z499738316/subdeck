import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecretSettingsSection } from './secret-settings-section';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STORED_TOKEN = 'stored-secret-value';

type Props = Parameters<typeof SecretSettingsSection>[0];

function sectionProps(overrides: Partial<Props> = {}): Props {
  return {
    enabled: true,
    hasStoredToken: true,
    newToken: '',
    rotating: false,
    tokenError: null,
    onEnabledChange: vi.fn(),
    onNewTokenChange: vi.fn(),
    onRotate: vi.fn(),
    onCancelRotate: vi.fn(),
    onClear: vi.fn(),
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function findButton(text: string) {
  return [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes(text),
  );
}

function render(element: ReactElement) {
  act(() => root.render(element));
}

describe('SecretSettingsSection', () => {
  it('已存密钥不回显到 DOM/属性，且密钥区只提供轮换/清除', () => {
    render(<SecretSettingsSection {...sectionProps()} />);
    expect(container.textContent).toContain('已设置');
    expect(findButton('轮换')).toBeTruthy();
    expect(findButton('清除')).toBeTruthy();
    // 02 §2.3.2：复制入口只在只读公开地址区，密钥区不提供持久复制。
    expect(findButton('复制受保护链接')).toBeUndefined();
    expect(container.innerHTML).not.toContain(STORED_TOKEN);
    for (const element of Array.from(container.querySelectorAll('*'))) {
      for (const { name, value } of Array.from(element.attributes)) {
        expect(value).not.toContain(STORED_TOKEN);
        expect(name).not.toContain(STORED_TOKEN);
      }
    }
  });

  it('关闭密钥时提示会清除已存值', () => {
    render(<SecretSettingsSection {...sectionProps({ enabled: false })} />);
    expect(container.textContent).toContain('点击保存会清除服务端已存密钥');
    expect(container.textContent).not.toContain('已设置');
  });

  it('无已存密钥时提示未设置，并展示校验错误', () => {
    render(
      <SecretSettingsSection
        {...sectionProps({
          enabled: false,
          hasStoredToken: false,
          tokenError: '访问密钥至少需要 6 个字符',
        })}
      />,
    );
    expect(container.textContent).toContain('访问密钥当前未设置。打开开关可设置新的密钥。');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      '访问密钥至少需要 6 个字符',
    );
  });
});
