import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText } from './copy';

const PROTECTED = 'https://example.com/raw/demo.txt?token=secret-token';

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
});

function stubClipboard(writeText: () => Promise<void>): void {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
}

function stubExecCommand(result: boolean) {
  const exec = vi.fn(() => result);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
  return exec;
}

describe('copyText 公开内容与兜底', () => {
  it('空内容直接失败', async () => {
    expect(await copyText('')).toEqual({ ok: false, reason: '没有可复制的内容' });
  });

  it('Clipboard API 可用时写入并成功', async () => {
    const writeText = vi.fn(async () => undefined);
    stubClipboard(writeText);

    expect(await copyText('https://example.com/raw/demo.txt')).toEqual({ ok: true });
    expect(writeText).toHaveBeenCalledWith('https://example.com/raw/demo.txt');
  });

  it('公开内容在 Clipboard 不可用时走 textarea 兜底', async () => {
    stubClipboard(async () => {
      throw new Error('denied');
    });
    const exec = stubExecCommand(true);

    expect(await copyText('https://example.com/raw/demo.txt')).toEqual({ ok: true });
    expect(exec).toHaveBeenCalledWith('copy');
  });

  it('兜底失败时返回权限失败原因', async () => {
    stubExecCommand(false);

    expect(await copyText('https://example.com/raw/demo.txt')).toEqual({
      ok: false,
      reason: '复制失败，请检查浏览器剪贴板权限',
    });
  });
});

describe('copyText 敏感复制成功与空值', () => {
  it('受保护内容 Clipboard API 可用时写入并成功', async () => {
    const writeText = vi.fn(async () => undefined);
    stubClipboard(writeText);

    expect(await copyText(PROTECTED, { sensitive: true })).toEqual({ ok: true });
    expect(writeText).toHaveBeenCalledWith(PROTECTED);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('受保护内容空值直接失败且不触碰剪贴板/DOM', async () => {
    const writeText = vi.fn(async () => undefined);
    stubClipboard(writeText);

    expect(await copyText('', { sensitive: true })).toEqual({
      ok: false,
      reason: '没有可复制的内容',
    });
    expect(writeText).not.toHaveBeenCalled();
    expect(document.querySelector('textarea')).toBeNull();
  });
});

describe('copyText 敏感复制禁止 DOM 兜底', () => {
  it('受保护内容 Clipboard 不可用时即使 execCommand 可用也不落 DOM', async () => {
    const exec = stubExecCommand(true);

    expect(await copyText(PROTECTED, { sensitive: true })).toEqual({
      ok: false,
      reason: '复制失败，请检查浏览器剪贴板权限',
    });
    expect(exec).not.toHaveBeenCalled();
    expect(document.querySelector('textarea')).toBeNull();
    expect(document.body.innerHTML).not.toContain('secret-token');
  });

  it('受保护内容不写入 DOM 兜底，直接报权限失败', async () => {
    stubClipboard(async () => {
      throw new Error('denied');
    });
    const exec = stubExecCommand(true);

    expect(await copyText(PROTECTED, { sensitive: true })).toEqual({
      ok: false,
      reason: '复制失败，请检查浏览器剪贴板权限',
    });
    expect(exec).not.toHaveBeenCalled();
    expect(document.body.innerHTML).not.toContain(PROTECTED);
    expect(document.body.innerHTML).not.toContain('secret-token');
  });
});
