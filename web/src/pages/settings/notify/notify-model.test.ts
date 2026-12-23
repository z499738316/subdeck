import { describe, expect, it } from 'vitest';
import type { NotificationChannelView } from '@/lib/contracts/generated';
import { makeChannel } from '../settings-fixtures';
import {
  EMPTY_CLEAR_FLAGS,
  WEBHOOK_BODY_FORMATS,
  buildChannelPayload,
  channelFormDefaults,
  missingWebhookUrl,
  readTestResult,
  toChannelView,
} from './notify-model';
import { buildChannelSchema, type ChannelSchemaOptions } from './notify-validation';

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

describe('通知渠道模型 · 飞书卡片格式', () => {
  it('格式枚举恰为四种且 feishu-card 居第三位', () => {
    expect([...WEBHOOK_BODY_FORMATS]).toEqual(['standard', 'feishu', 'feishu-card', 'custom']);
  });

  it('飞书卡片：提交 bodyFormat 且不含 bodyTemplate；回显 feishu-card；校验不要求模板', () => {
    const values = { ...makeWebhookFormValues(), bodyFormat: 'feishu-card' as const };
    const payload = buildChannelPayload(values, EMPTY_CLEAR_FLAGS);
    expect(payload.bodyFormat).toBe('feishu-card');
    expect(payload).not.toHaveProperty('bodyTemplate');

    const defaults = channelFormDefaults(
      makeChannel({ type: 'webhook', meta: { bodyFormat: 'feishu-card' } }),
    );
    expect(defaults.bodyFormat).toBe('feishu-card');
    expect(defaults.bodyTemplate).toBe('');

    expect(
      channelSchemaMessage(
        { ...values, url: 'https://hooks.example.test/card' },
        { savedSameType: true, hasSavedUrl: false },
      ),
    ).toBeUndefined();
  });
});

const ORIGINAL_TEN_EVENTS = [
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
];

const NEW_TEN_EVENTS = [
  'host_offline',
  'host_recovered',
  'host_threshold_alert',
  'service_cert_expiring',
  'aggregate_expiring',
  'aggregate_expired',
  'backup_succeeded',
  'backup_failed',
  'subscription_nodes_dropped',
  'resource_changed',
];

const EVENT_LABEL_EXPECTATIONS = {
  host_offline: '主机离线',
  host_recovered: '主机恢复',
  host_threshold_alert: '主机资源告警',
  service_cert_expiring: '服务证书即将到期',
  aggregate_expiring: '聚合即将到期',
  aggregate_expired: '聚合到期',
  backup_succeeded: '备份成功',
  backup_failed: '备份失败',
  subscription_nodes_dropped: '订阅节点骤降',
  resource_changed: '资源内容变更',
};

function makeWebhookValues() {
  return channelFormDefaults(
    makeChannel({
      type: 'webhook',
      maskedTarget: 'https://hooks.example.com/****',
      meta: { headerName: 'Authorization', hasHeaderValue: true },
    }),
  );
}

describe('通知渠道模型 · clearHeaderName payload', () => {
  it('EMPTY_CLEAR_FLAGS 包含 headerName=false', () => {
    expect(EMPTY_CLEAR_FLAGS.headerName).toBe(false);
  });

  it('clearHeaderName 且无新名称/值时只提交 clearHeaderName', () => {
    const payload = buildChannelPayload(
      { ...makeWebhookValues(), headerName: '', headerValue: '' },
      { ...EMPTY_CLEAR_FLAGS, headerName: true },
    );
    expect(payload).toMatchObject({ clearHeaderName: true });
    expect(Object.keys(payload).sort()).toEqual([
      'bodyFormat',
      'clearHeaderName',
      'enabled',
      'events',
      'name',
      'type',
    ]);
  });

  it('同时提供新 name+value 时以新值提交；单独清除头值仍兼容', () => {
    const payload = buildChannelPayload(
      { ...makeWebhookValues(), headerName: 'X-New', headerValue: 'secret' },
      { ...EMPTY_CLEAR_FLAGS, headerName: true },
    );
    expect(payload).toMatchObject({
      clearHeaderName: true,
      headerName: 'X-New',
      headerValue: 'secret',
    });
    expect(payload).not.toHaveProperty('clearHeaderValue');

    const replacing = buildChannelPayload(
      { ...makeWebhookValues(), headerName: 'X-New', headerValue: 'secret' },
      { ...EMPTY_CLEAR_FLAGS, headerValue: true },
    );
    expect(replacing).toMatchObject({ headerName: 'X-New', headerValue: 'secret' });
    expect(replacing).not.toHaveProperty('clearHeaderName');
  });
});

describe('通知渠道模型 · clearUrl payload', () => {
  it('clearUrl 允许不带 url 提交；同时提供新 URL 时两者都提交', () => {
    const cleared = buildChannelPayload(
      { ...makeWebhookValues(), url: '', headerName: '', headerValue: '' },
      { ...EMPTY_CLEAR_FLAGS, url: true },
    );
    expect(cleared).toMatchObject({ clearUrl: true });
    expect(cleared).not.toHaveProperty('url');

    const replaced = buildChannelPayload(
      {
        ...makeWebhookValues(),
        url: 'https://hooks.example.com/new',
        headerName: '',
        headerValue: '',
      },
      { ...EMPTY_CLEAR_FLAGS, url: true },
    );
    expect(replaced).toMatchObject({
      url: 'https://hooks.example.com/new',
      clearUrl: true,
    });
  });
});

describe('通知渠道模型 · missingWebhookUrl', () => {
  it('仅 Webhook 且配置可用且无掩码地址时为 true', () => {
    expect(
      missingWebhookUrl(makeChannel({ type: 'webhook', configAvailable: true, maskedTarget: '' })),
    ).toBe(true);
    expect(missingWebhookUrl(toChannelView(makeChannel({ maskedTarget: '' })))).toBe(true);
    expect(missingWebhookUrl(makeChannel({ maskedTarget: 'https://hooks.example.com/****' }))).toBe(
      false,
    );
    expect(missingWebhookUrl(makeChannel({ configAvailable: false, maskedTarget: '' }))).toBe(
      false,
    );
    expect(missingWebhookUrl(makeChannel({ type: 'email', maskedTarget: '' }))).toBe(false);
    expect(missingWebhookUrl(makeChannel({ type: 'legacy', maskedTarget: '' }))).toBe(false);
  });
});

function makeWebhookFormValues() {
  return {
    ...channelFormDefaults(makeChannel({ type: 'webhook', meta: {} })),
    name: '新 Webhook',
  };
}

function buildTestChannelSchema(overrides: Partial<ChannelSchemaOptions> = {}) {
  return buildChannelSchema({
    savedSameType: false,
    hasSavedUrl: false,
    existingNames: [],
    clear: EMPTY_CLEAR_FLAGS,
    ...overrides,
  });
}

function channelSchemaMessage(
  values: ReturnType<typeof makeWebhookFormValues>,
  options: Partial<ChannelSchemaOptions> = {},
): string | undefined {
  const result = buildTestChannelSchema(options).safeParse(values);
  return result.success ? undefined : result.error.issues[0]?.message;
}

describe('通知渠道模型 · Webhook URL 校验', () => {
  it('新建必须填合法 URL；编辑有保存 URL 时留空可保存', () => {
    const values = makeWebhookFormValues();
    expect(channelSchemaMessage(values)).toBe('Webhook URL 不能为空');
    expect(channelSchemaMessage({ ...values, url: 'ftp://example.com/hook' })).toBe(
      'Webhook URL 必须是 http/https 地址，且不能包含账号密码',
    );
    expect(
      channelSchemaMessage(values, { savedSameType: true, hasSavedUrl: true }),
    ).toBeUndefined();
    expect(channelSchemaMessage(values, { savedSameType: true, hasSavedUrl: false })).toBe(
      'Webhook URL 不能为空',
    );
    expect(
      channelSchemaMessage(values, { clear: { ...EMPTY_CLEAR_FLAGS, url: true } }),
    ).toBeUndefined();
  });

  it('清空后再次编辑缺 URL 时拦截，填入合法 URL 可保存', () => {
    const values = makeWebhookFormValues();
    expect(channelSchemaMessage(values, { savedSameType: true, hasSavedUrl: false })).toBe(
      'Webhook URL 不能为空',
    );
    expect(
      channelSchemaMessage(
        { ...values, url: 'https://hooks.example.com/recover' },
        { savedSameType: true, hasSavedUrl: false },
      ),
    ).toBeUndefined();
  });
});

describe('通知渠道模型 · 鉴权头校验', () => {
  it('clearHeaderName 无新名称允许保存且不要求头值', () => {
    const values = makeWebhookFormValues();
    const options: Partial<ChannelSchemaOptions> = {
      savedSameType: true,
      hasSavedUrl: true,
      clear: { ...EMPTY_CLEAR_FLAGS, headerName: true },
    };
    expect(channelSchemaMessage(values, options)).toBeUndefined();
    expect(
      channelSchemaMessage({ ...values, headerName: 'X-Custom', headerValue: 'secret' }, options),
    ).toBeUndefined();
  });

  it('保留头大小写不敏感拒绝；非法字符报错；新填名称缺头值仍拦截', () => {
    const values = makeWebhookFormValues();
    const savedUrl = { savedSameType: true, hasSavedUrl: true };
    for (const headerName of ['X-SubDeck-Signature', 'x-subdeck-timestamp']) {
      expect(channelSchemaMessage({ ...values, headerName, headerValue: 'secret' }, savedUrl)).toBe(
        '鉴权头名称不能使用保留头 X-SubDeck-Signature 或 X-SubDeck-Timestamp',
      );
    }
    expect(
      channelSchemaMessage(
        { ...values, headerName: 'Bad Header', headerValue: 'secret' },
        savedUrl,
      ),
    ).toBe('鉴权头名称包含非法字符');
    expect(
      channelSchemaMessage({
        ...values,
        url: 'https://hooks.example.com/hook',
        headerName: 'X-Custom',
      }),
    ).toBe('请填写鉴权头值，或清空鉴权头名称');
  });
});

describe('通知事件 · 20 项与默认集合', () => {
  it('共 20 项；原 10 项顺序不变，新 10 项追加在后且都有中文标签', async () => {
    const { DEFAULT_CHANNEL_EVENTS, NOTIFICATION_EVENTS, NOTIFICATION_EVENT_LABELS } =
      await import('./notify-model');
    expect(NOTIFICATION_EVENTS).toHaveLength(20);
    expect(NOTIFICATION_EVENTS.slice(0, 10)).toEqual(ORIGINAL_TEN_EVENTS);
    expect(NOTIFICATION_EVENTS.slice(10)).toEqual(NEW_TEN_EVENTS);
    expect(DEFAULT_CHANNEL_EVENTS).toEqual(NOTIFICATION_EVENTS.slice(0, 10));
    expect(NOTIFICATION_EVENT_LABELS).toMatchObject(EVENT_LABEL_EXPECTATIONS);
  });

  it('新建渠道默认只勾选原有 10 项，10 个新事件不自动订阅', async () => {
    const { channelFormDefaults, DEFAULT_CHANNEL_EVENTS } = await import('./notify-model');
    const defaults = channelFormDefaults(null);
    expect(defaults.events).toEqual([...DEFAULT_CHANNEL_EVENTS]);
    for (const event of NEW_TEN_EVENTS) {
      expect(defaults.events).not.toContain(event);
    }
  });
});

describe('通知事件 · 分组与默认集合', () => {
  it('分组展开覆盖全部 20 项且无重复/遗漏', async () => {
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
