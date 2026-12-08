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

describe('通知事件 · 18 项与默认集合', () => {
  it('共 18 项；原 10 项顺序不变，新 8 项追加在后且都有中文标签', async () => {
    const { DEFAULT_CHANNEL_EVENTS, NOTIFICATION_EVENTS, NOTIFICATION_EVENT_LABELS } =
      await import('./notify-model');
    expect(NOTIFICATION_EVENTS).toHaveLength(18);
    expect(NOTIFICATION_EVENTS.slice(0, 10)).toEqual([
      'source_sync_failed',
      'subscription_threshold',
      'book_source_check_failed',
      'ai_gateway_error_burst',
      'tvbox_check_failed',
      'mcp_check_failed',
      'mcp_tools_changed',
      'ai_budget_alert',
      'service_down',
      'service_recovered',
    ]);
    expect(NOTIFICATION_EVENTS.slice(10)).toEqual([
      'host_offline',
      'host_recovered',
      'host_threshold_alert',
      'service_cert_expiring',
      'aggregate_expiring',
      'aggregate_expired',
      'backup_succeeded',
      'backup_failed',
    ]);
    expect(DEFAULT_CHANNEL_EVENTS).toEqual(NOTIFICATION_EVENTS.slice(0, 10));
    expect(NOTIFICATION_EVENT_LABELS).toMatchObject({
      host_offline: '主机离线',
      host_recovered: '主机恢复',
      host_threshold_alert: '主机资源告警',
      service_cert_expiring: '服务证书即将到期',
      aggregate_expiring: '聚合即将到期',
      aggregate_expired: '聚合到期',
      backup_succeeded: '备份成功',
      backup_failed: '备份失败',
    });
  });

  it('新建渠道默认只勾选原有 10 项，8 个新事件不自动订阅', async () => {
    const { channelFormDefaults, DEFAULT_CHANNEL_EVENTS } = await import('./notify-model');
    const defaults = channelFormDefaults(null);
    expect(defaults.events).toEqual([...DEFAULT_CHANNEL_EVENTS]);
    for (const event of [
      'host_offline',
      'host_recovered',
      'host_threshold_alert',
      'service_cert_expiring',
      'aggregate_expiring',
      'aggregate_expired',
      'backup_succeeded',
      'backup_failed',
    ]) {
      expect(defaults.events).not.toContain(event);
    }
  });
});

describe('通知事件 · 分组与默认集合', () => {
  it('分组展开覆盖全部 18 项且无重复/遗漏', async () => {
    const { NOTIFICATION_EVENTS, NOTIFICATION_EVENT_GROUPS } = await import('./notify-model');
    const flat = NOTIFICATION_EVENT_GROUPS.flatMap((group) => group.events);
    expect(flat).toHaveLength(NOTIFICATION_EVENTS.length);
    expect([...flat].sort()).toEqual([...NOTIFICATION_EVENTS].sort());
    expect(new Set(flat).size).toBe(flat.length);
    expect(NOTIFICATION_EVENT_GROUPS.map((group) => group.title)).toEqual([
      '来源与订阅',
      'AI、MCP 与 TVBox',
      '服务、主机与到期',
      '备份',
    ]);
  });
});
