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

// Phase 3 批 3：白名单四键 → 五键（+ output，追加在既有四键之后）。
describe('return-hash 工作台深链五键（Phase 3 批 3）', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('output 保留，其余 query 与 fragment 剥离；非法值剔除', () => {
    saveReturnHash('#/ai?output=5&foo=bar#frag');
    expect(readReturnHash()).toBe('#/ai?output=5');
    const stored = sessionStorage.getItem('subdeck:return-hash') ?? '';
    expect(stored).not.toContain('foo');
    expect(stored).not.toContain('frag');
    saveReturnHash('#/ai?output=abc');
    expect(readReturnHash()).toBe('#/ai');
    saveReturnHash('#/ai?output=0');
    expect(readReturnHash()).toBe('#/ai');
    saveReturnHash('#/ai?output=1e3');
    expect(readReturnHash()).toBe('#/ai');
  });

  it('五键序列化顺序固定：conversation / run / trigger / proposal / output', () => {
    saveReturnHash('#/ai?output=9&trigger=1&proposal=2&run=3&conversation=4');
    expect(readReturnHash()).toBe('#/ai?conversation=4&run=3&trigger=1&proposal=2&output=9');
  });

  it('会话存储不含 token 与标题', () => {
    const title = encodeURIComponent('周度 AI 费用报告');
    saveReturnHash(`#/ai?output=5&token=secret&title=${title}#frag`);
    const stored = sessionStorage.getItem('subdeck:return-hash') ?? '';
    expect(stored).toBe('#/ai?output=5');
    expect(stored).not.toContain('secret');
    expect(stored).not.toContain('token');
    expect(stored).not.toContain('title');
    expect(stored).not.toContain(title);
  });
});

// 4.38.0 遗留清尾（m7）：五键统一拒绝前导零（与 use-workbench-url / 后端契约同口径）。
describe('return-hash 前导零拒绝（m7）', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('前导零键（output/trigger/run/proposal/conversation）不保留', () => {
    saveReturnHash('#/ai?output=007&foo=bar');
    expect(readReturnHash()).toBe('#/ai');
    saveReturnHash('#/ai?trigger=01');
    expect(readReturnHash()).toBe('#/ai');
    saveReturnHash('#/ai?run=00&proposal=0&conversation=04');
    expect(readReturnHash()).toBe('#/ai');
    expect(sessionStorage.getItem('subdeck:return-hash')).not.toContain('output');
  });

  it('合法值与组合键序零回归；合法 + 非法混合只保留合法键', () => {
    saveReturnHash('#/ai?output=9&trigger=01&run=3&conversation=4');
    expect(readReturnHash()).toBe('#/ai?conversation=4&run=3&output=9');
    saveReturnHash('#/ai?output=123456789012');
    expect(readReturnHash()).toBe('#/ai?output=123456789012');
    saveReturnHash('#/ai?output=1234567890123');
    expect(readReturnHash()).toBe('#/ai');
  });

  it('非 /ai 页面行为不变：query 全部剥离', () => {
    saveReturnHash('#/monitor/services?event=0521');
    expect(readReturnHash()).toBe('#/monitor/services');
  });
});
