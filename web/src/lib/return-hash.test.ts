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

  // 批次 3（R1 修订 / T-F-05）：仅 /ai 四键白名单保留并重新序列化；其余 query 继续剥离。
  it('工作台深链：四键白名单保留、非法值剔除、其余 query 剥离', () => {
    saveReturnHash('#/ai?trigger=5&run=7&token=abc#/x');
    // 重新序列化（键序按白名单固定：conversation/run/trigger/proposal）。
    expect(readReturnHash()).toBe('#/ai?run=7&trigger=5');
    expect(sessionStorage.getItem('subdeck:return-hash')).not.toContain('token');
    saveReturnHash('#/ai?trigger=1e3&proposal=12&conversation=3&evil=1');
    expect(readReturnHash()).toBe('#/ai?conversation=3&proposal=12');
    saveReturnHash('#/ai');
    expect(readReturnHash()).toBe('#/ai');
  });

  it('非 /ai 页面行为不变：query 全部剥离', () => {
    saveReturnHash('#/aggregates/1?token=abc');
    expect(readReturnHash()).toBe('#/aggregates/1');
  });
});
