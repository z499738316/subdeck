import { describe, expect, it } from 'vitest';
import { warningText } from './warning-text';

describe('warningText', () => {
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

  it('returns an empty string for null and empty warnings', () => {
    expect(warningText(null)).toBe('');
    expect(warningText(undefined)).toBe('');
    expect(warningText({})).toBe('');
  });
});
