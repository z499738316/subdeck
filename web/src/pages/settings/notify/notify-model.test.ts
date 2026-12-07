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
    expect(Object.keys(payload).sort()).toEqual([
      'bodyFormat',
      'enabled',
      'events',
      'name',
      'type',
      'url',
    ]);
  });

  it('编辑已保存渠道的 payload 不带 id（id 只在路径）', () => {
    const defaults = channelFormDefaults(makeChannel({ type: 'webhook' }));
    const payload = buildChannelPayload({ ...defaults, name: '运维 Webhook' }, EMPTY_CLEAR_FLAGS);

    expect(payload).not.toHaveProperty('id');
    expect(payload).toMatchObject({ type: 'webhook', name: '运维 Webhook' });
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

  it('服务端失败消息原样展示，hint 恒为空', () => {
    const result = readTestResult({
      data: { ok: false, message: '目标地址被安全策略阻止' },
    });

    expect(result.ok).toBe(false);
    expect(result.message).toBe('目标地址被安全策略阻止');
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

describe('通知渠道模型 · 邮件（SMTP）', () => {
  const channel = makeChannel({
    type: 'email',
    hasSecret: true,
    maskedTarget: 'smtp.example.test:587',
    meta: {
      host: 'smtp.example.test',
      port: 587,
      secure: false,
      allowInsecureAuth: false,
      username: 'bot',
      from: 'subdeck@example.test',
      to: ['ops@example.test'],
    },
  });

  it('编辑回显非敏感字段，密码留空', () => {
    const defaults = channelFormDefaults(channel);
    expect(defaults).toMatchObject({
      type: 'email',
      host: 'smtp.example.test',
      port: '587',
      secure: false,
      allowInsecureAuth: false,
      username: 'bot',
      from: 'subdeck@example.test',
      to: 'ops@example.test',
      password: '',
    });
  });

  it('payload 提交邮箱数组、布尔开关与清除密码标记', () => {
    const defaults = channelFormDefaults(channel);
    const payload = buildChannelPayload(
      { ...defaults, to: 'ops@example.test, second@example.test' },
      { ...EMPTY_CLEAR_FLAGS, password: true },
    );
    expect(payload).toMatchObject({
      type: 'email',
      host: 'smtp.example.test',
      port: 587,
      secure: false,
      allowInsecureAuth: false,
      username: 'bot',
      from: 'subdeck@example.test',
      to: ['ops@example.test', 'second@example.test'],
      clearPassword: true,
    });
    expect(payload).not.toHaveProperty('password');
  });
});

describe('通知渠道模型 · Webhook 请求体格式', () => {
  const base = () =>
    channelFormDefaults(
      makeChannel({
        type: 'webhook',
        meta: { bodyFormat: 'standard' },
      }),
    );
  it('默认标准 JSON；飞书预设只改 bodyFormat', () => {
    const standard = buildChannelPayload(
      { ...base(), url: 'https://hooks.example.test/a' },
      EMPTY_CLEAR_FLAGS,
    );
    expect(standard.bodyFormat).toBe('standard');
    expect(standard).not.toHaveProperty('bodyTemplate');

    const feishu = buildChannelPayload(
      { ...base(), url: 'https://hooks.example.test/a', bodyFormat: 'feishu' },
      EMPTY_CLEAR_FLAGS,
    );
    expect(feishu.bodyFormat).toBe('feishu');
    expect(feishu).not.toHaveProperty('bodyTemplate');
  });

  it('自定义模板提交原文；清除标记与模板不并存', () => {
    const payload = buildChannelPayload(
      {
        ...base(),
        url: 'https://hooks.example.test/a',
        bodyFormat: 'custom',
        bodyTemplate: '{"text":"{{title}}"}',
      },
      EMPTY_CLEAR_FLAGS,
    );
    expect(payload.bodyFormat).toBe('custom');
    expect(payload.bodyTemplate).toBe('{"text":"{{title}}"}');

    const cleared = buildChannelPayload(
      {
        ...base(),
        url: 'https://hooks.example.test/a',
        bodyFormat: 'custom',
      },
      { ...EMPTY_CLEAR_FLAGS, bodyTemplate: true },
    );
    expect(cleared.clearBodyTemplate).toBe(true);
    expect(cleared).not.toHaveProperty('bodyTemplate');
  });

  it('已保存的自定义格式回显 bodyFormat，但不回显模板原文', () => {
    const defaults = channelFormDefaults(
      makeChannel({
        type: 'webhook',
        meta: { bodyFormat: 'custom', hasBodyTemplate: true },
      }),
    );
    expect(defaults.bodyFormat).toBe('custom');
    expect(defaults.bodyTemplate).toBe('');
  });
});
