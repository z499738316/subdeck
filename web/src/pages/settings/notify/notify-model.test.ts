import { describe, expect, it } from 'vitest';
import type { NotificationChannelView } from '@/lib/contracts/generated';
import { makeChannel } from '../settings-fixtures';
import {
  EMPTY_CLEAR_FLAGS,
  buildChannelPayload,
  channelFormDefaults,
  readTestResult,
  toChannelView,
} from './notify-model';

describe('通知渠道模型 · 不再有允许内网开关', () => {
  it('旧渠道保存过的 allowPrivate 不再读入视图或表单', () => {
    const legacy = {
      ...makeChannel({ type: 'webhook' }),
      allowPrivate: true,
    } as NotificationChannelView;

    expect('allowPrivate' in toChannelView(legacy)).toBe(false);
    expect('allowPrivate' in channelFormDefaults(legacy)).toBe(false);
  });

  it('新建/编辑 payload 不含 allowPrivate，内网地址照常提交', () => {
    const defaults = channelFormDefaults(makeChannel({ type: 'webhook' }));
    const payload = buildChannelPayload(
      { ...defaults, name: '本机接收端', url: 'http://127.0.0.1:18999/hook' },
      EMPTY_CLEAR_FLAGS,
    );

    expect(payload).toMatchObject({
      type: 'webhook',
      name: '本机接收端',
      url: 'http://127.0.0.1:18999/hook',
    });
    expect(Object.keys(payload).sort()).toEqual(['enabled', 'events', 'name', 'type', 'url']);
  });

  it('编辑已保存渠道的 payload 不带 id（id 只在路径）', () => {
    const defaults = channelFormDefaults(makeChannel({ type: 'feishu' }));
    const payload = buildChannelPayload({ ...defaults, name: '运维飞书群' }, EMPTY_CLEAR_FLAGS);

    expect(payload).not.toHaveProperty('id');
    expect(payload).toMatchObject({ type: 'feishu', name: '运维飞书群' });
  });
});

describe('通知渠道模型 · 测试结果', () => {
  it('失败只保留服务端可读消息，hint 恒为空', () => {
    const result = readTestResult({
      data: {
        ok: false,
        errorKind: 'blocked_private',
        message: '目标地址在内网/本机，已阻断。',
      },
    });

    expect(result).toEqual({
      ok: false,
      message: '目标地址在内网/本机，已阻断。',
      hint: '',
    });
    expect(result.hint).not.toMatch(/允许内网/);
  });

  it('官方域名指向内网被拦时只显示服务端消息', () => {
    const result = readTestResult({
      data: { ok: false, message: '官方域名不允许指向内网地址' },
    });

    expect(result.ok).toBe(false);
    expect(result.message).toBe('官方域名不允许指向内网地址');
    expect(result.hint).toBe('');
  });

  it('成功与缺省消息沿用既有文案', () => {
    expect(readTestResult({ data: { ok: true } })).toEqual({
      ok: true,
      message: '测试通知已发送',
      hint: '',
    });
    expect(readTestResult({ data: { ok: false } })).toEqual({
      ok: false,
      message: '测试通知发送失败',
      hint: '',
    });
  });
});
