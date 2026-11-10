import { beforeEach, describe, expect, it } from 'vitest';
import { readReturnHash, saveReturnHash, takeReturnHash } from './return-hash';

describe('return-hash 敏感参数清理', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('保存时剥离 query 与 fragment，只保留路径', () => {
    saveReturnHash('#/r/7?token=secret&tab=ai#section');
    expect(readReturnHash()).toBe('#/r/7');
    expect(sessionStorage.getItem('subdeck:return-hash')).not.toContain('secret');
    expect(sessionStorage.getItem('subdeck:return-hash')).not.toContain('?');
  });

  it('拒绝登录页与外部 hash', () => {
    saveReturnHash('#/login?next=%2Fr%2F1');
    expect(readReturnHash()).toBeNull();
    saveReturnHash('#/login');
    expect(readReturnHash()).toBeNull();
    saveReturnHash('https://example.com/?token=secret');
    expect(readReturnHash()).toBeNull();
  });

  it('读取旧值时会再次清理，并支持一次性取出', () => {
    sessionStorage.setItem('subdeck:return-hash', '#/stats?access_token=legacy');
    expect(readReturnHash()).toBe('#/stats');
    expect(takeReturnHash()).toBe('#/stats');
    expect(takeReturnHash()).toBeNull();
  });
});
