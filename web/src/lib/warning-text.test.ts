import { describe, expect, it } from 'vitest';
import { warningText } from './warning-text';

describe('warningText', () => {
  it('returns trimmed strings as-is', () => {
    expect(warningText('  对外地址未配置  ')).toBe('对外地址未配置');
    expect(warningText('')).toBe('');
  });

  it('prefers the message of a backend warning object', () => {
    expect(
      warningText({
        code: 'public_url_unavailable',
        message: '无法生成绝对地址，请使用相对路径或配置对外地址',
      }),
    ).toBe('无法生成绝对地址，请使用相对路径或配置对外地址');
  });

  it('falls back to the code when the message is missing', () => {
    expect(warningText({ code: 'public_url_unavailable' })).toBe('public_url_unavailable');
    expect(warningText({ code: 'public_url_unavailable', message: '   ' })).toBe(
      'public_url_unavailable',
    );
  });

  it('returns an empty string for null, undefined and non-warning values', () => {
    expect(warningText(null)).toBe('');
    expect(warningText(undefined)).toBe('');
    expect(warningText(0)).toBe('');
    expect(warningText({})).toBe('');
    expect(warningText({ message: 42, code: 7 })).toBe('');
  });
});
