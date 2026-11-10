import { describe, expect, it } from 'vitest';
import type { JsonObject } from '@/lib/api-types';
import {
  asCheckItem,
  asSubscriptionSummary,
  buildSubscriptionPayload,
  checkTone,
  newSubscriptionForm,
  subscriptionEngineError,
  subscriptionForm,
  subscriptionLinkName,
  summaryTitle,
  validateSubscriptionForm,
  type SubscriptionDetail,
} from './subscription-model';

function remoteForm() {
  const form = newSubscriptionForm();
  form.name = 'team-a';
  form.displayName = '团队 A';
  form.source = 'remote';
  form.url = 'https://example.com/sub';
  return form;
}

describe('subscription form validation', () => {
  it('requires a name and a valid remote URL', () => {
    const form = remoteForm();
    form.name = ' ';
    expect(validateSubscriptionForm(form, false)).toContain('订阅名称不能为空');
    form.name = 'team-a';
    form.url = 'ftp://example.com';
    expect(validateSubscriptionForm(form, false)).toEqual(
      expect.arrayContaining([expect.stringContaining('http/https')]),
    );
  });

  it('rejects slash in name and invalid process JSON', () => {
    const form = remoteForm();
    form.name = 'a/b';
    form.process = '{bad json';
    const errors = validateSubscriptionForm(form, false);
    expect(errors.some((item) => item.includes('名称'))).toBe(true);
    expect(errors).toContain('处理流程不是合法 JSON');
  });

  it('enforces token length and clear/enable combination', () => {
    const form = remoteForm();
    form.tokenEnabled = true;
    form.tokenKind = 'set';
    form.tokenValue = '123';
    expect(validateSubscriptionForm(form, true)).toContain('访问密钥需为 6–128 个字符');
    form.tokenKind = 'clear';
    expect(validateSubscriptionForm(form, true)).toContain('清除密钥时请同时关闭访问密钥开关');
  });

  it('D-1：开关开启但无已存密钥且未填新密钥时阻止保存', () => {
    const form = remoteForm();
    form.tokenEnabled = true;
    form.tokenKind = 'keep';
    const missing = '已启用访问密钥，请填写密钥或关闭开关';
    expect(validateSubscriptionForm(form, false)).toContain(missing);
    expect(validateSubscriptionForm(form, true, true)).not.toContain(missing);
    form.tokenKind = 'set';
    form.tokenValue = 'new-secret';
    expect(validateSubscriptionForm(form, false)).not.toContain(missing);
  });
});

describe('buildSubscriptionPayload', () => {
  it('sends remote fields and tags but no token by default', () => {
    const form = remoteForm();
    form.tags = '团队, 香港，备用\n第二个';
    const payload = buildSubscriptionPayload(form);
    expect(payload.name).toBe('team-a');
    expect(payload.url).toBe('https://example.com/sub');
    expect(payload.tag).toEqual(['团队', '香港', '备用', '第二个']);
    expect(payload).not.toHaveProperty('accessToken');
    expect(payload.clearAccessToken).toBe(true);
  });

  it('sets accessToken only when token kind is set and enabled', () => {
    const form = remoteForm();
    form.tokenEnabled = true;
    form.tokenKind = 'set';
    form.tokenValue = '  secret-token  ';
    expect(buildSubscriptionPayload(form).accessToken).toBe('secret-token');
    form.tokenEnabled = false;
    const disabled = buildSubscriptionPayload(form);
    expect(disabled).not.toHaveProperty('accessToken');
    expect(disabled.clearAccessToken).toBe(true);
  });

  it('clears the token explicitly', () => {
    const form = remoteForm();
    form.tokenKind = 'clear';
    expect(buildSubscriptionPayload(form).clearAccessToken).toBe(true);
  });

  it('sends local content and parses process JSON', () => {
    const form = remoteForm();
    form.source = 'local';
    form.url = 'https://ignored.example.com';
    form.content = 'proxies: []';
    form.process = '[{"type":"rename","value":"x"}]';
    const payload = buildSubscriptionPayload(form);
    expect(payload.url).toBe('');
    expect(payload.content).toBe('proxies: []');
    expect(payload.process).toEqual([{ type: 'rename', value: 'x' }]);
  });
});

describe('subscription summaries and checks', () => {
  it('hydrates an existing subscription form into tri-state token mode', () => {
    const detail = {
      name: 'existing',
      source: 'remote',
      url: 'https://example.com/a',
      enabled: true,
      hasAccessToken: true,
      tag: ['a', 'b'],
      process: [],
    } as unknown as SubscriptionDetail;
    const form = subscriptionForm(detail);
    expect(form.tokenEnabled).toBe(true);
    expect(form.tokenKind).toBe('keep');
    expect(form.tokenValue).toBe('');
    expect(form.tags).toBe('a, b');
  });

  it('normalizes list summaries and link names', () => {
    const summary = asSubscriptionSummary({
      name: 'one',
      displayName: '一号',
      enabled: true,
      tag: ['x'],
      link: { name: '公开链接', path: '/subscriptions/one' },
    } as JsonObject);
    expect(summaryTitle(summary)).toBe('一号');
    expect(subscriptionLinkName(summary)).toBe('公开链接');
    expect(subscriptionLinkName(asSubscriptionSummary({ name: 'two' } as JsonObject))).toBe(
      '尚未创建公开链接',
    );
  });

  it('maps check statuses to lamp tones and reads item fields', () => {
    expect(checkTone('ok')).toBe('ok');
    expect(checkTone('failed')).toBe('error');
    expect(checkTone('unknown')).toBe('warn');
    expect(checkTone('')).toBe('idle');
    const item = asCheckItem({
      name: 'a',
      status: 'failed',
      running: false,
      latest: { ttfbMs: 120 },
      attention: { any: true },
    } as JsonObject);
    expect(item.status).toBe('failed');
    expect(item.running).toBe(false);
    expect(item.latest.ttfbMs).toBe(120);
    expect(item.attention.any).toBe(true);
  });

  it('explains engine configuration errors', () => {
    expect(
      subscriptionEngineError({ configured: false, reachable: false, error: '' }),
    ).toBeTruthy();
    expect(
      subscriptionEngineError({ configured: true, reachable: false, error: '连接被拒绝' }),
    ).toContain('连接被拒绝');
  });
});
