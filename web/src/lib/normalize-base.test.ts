import { describe, expect, it } from 'vitest';
import { normalizeBasePath } from './normalize-base';

describe('normalizeBasePath', () => {
  it('空值与根路径回退 /', () => {
    expect(normalizeBasePath('')).toBe('/');
    expect(normalizeBasePath(undefined)).toBe('/');
    expect(normalizeBasePath('  ')).toBe('/');
    expect(normalizeBasePath('/')).toBe('/');
  });

  it('补首尾斜杠并合并重复斜杠', () => {
    expect(normalizeBasePath('deck')).toBe('/deck/');
    expect(normalizeBasePath('/deck')).toBe('/deck/');
    expect(normalizeBasePath('/deck/')).toBe('/deck/');
    expect(normalizeBasePath('//deck//sub//')).toBe('/deck/sub/');
  });
});
