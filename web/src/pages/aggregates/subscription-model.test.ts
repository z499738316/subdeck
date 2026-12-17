import { describe, expect, it } from 'vitest';
import type { JsonObject } from '@/pages/aggregates/aggregate-types';
import {
  asCheckItem,
  asSubscriptionSummary,
  buildSubscriptionPayload,
  checkTone,
  generateSubscriptionAccessToken,
  generateSubscriptionInternalName,
  newSubscriptionForm,
  sourceKindLabel,
  sourceKindTitle,
  subscriptionEngineError,
  subscriptionForm,
  subscriptionLinkName,
  subscriptionSourceKind,
  summaryTitle,
  switchSubscriptionSource,
  validateSubscriptionForm,
  validateSubscriptionFormFields,
  type SubscriptionDetail,
  type SubscriptionFormState,
} from './subscription-model';

function remoteForm() {
  const form = newSubscriptionForm();
  form.displayName = '团队 A';
  form.sourceKind = 'remote';
  form.url = 'https://example.com/sub';
  return form;
}

function validForm() {
  const form = remoteForm();
  form.name = 'sub-validname0123';
  form.tokenEnabled = true;
  form.tokenKind = 'set';
  form.tokenValue = 'secret-token-1234';
  return form;
}

describe('新建代理订阅内部标识', () => {
  it('随机生成 URL 安全的内部标识，不含 /', () => {
    const first = generateSubscriptionInternalName();
    const second = generateSubscriptionInternalName();
    expect(first).toMatch(/^sub-[A-Za-z0-9_-]{16}$/);
    expect(first).toHaveLength(20);
    expect(first).not.toContain('/');
    expect(second).not.toBe(first);
    expect(newSubscriptionForm().name).toMatch(/^sub-[A-Za-z0-9_-]{16}$/);
    expect(newSubscriptionForm().displayName).toBe('');
  });
});

describe('新建代理订阅访问密钥默认', () => {
  it('默认启用并生成统一 sk- 格式访问密钥', () => {
    const form = newSubscriptionForm();
    expect(form.tokenEnabled).toBe(true);
    expect(form.tokenKind).toBe('set');
    expect(form.tokenValue).toMatch(/^sk-[A-Za-z0-9]{48}$/);
    expect(form.tokenValue).toHaveLength(51);
    expect(buildSubscriptionPayload(form)).toHaveProperty('accessToken');
  });

  it('generateSubscriptionAccessToken 返回 51 位 sk- 密钥', () => {
    const token = generateSubscriptionAccessToken();
    expect(token).toMatch(/^sk-[A-Za-z0-9]{48}$/);
    expect(token).toHaveLength(51);
  });
});

describe('subscription form validation', () => {
  it('requires a visible name and a valid remote URL', () => {
    const form = remoteForm();
    form.displayName = ' ';
    expect(validateSubscriptionForm(form, false)).toContain('名称不能为空');
    form.displayName = '团队 A';
    form.url = 'ftp://example.com';
    expect(validateSubscriptionForm(form, false)).toEqual(
      expect.arrayContaining([expect.stringContaining('http/https')]),
    );
  });

  it('rejects control chars in the visible name and a broken internal id', () => {
    const form = remoteForm();
    form.displayName = 'a\nb';
    form.process = '{bad json';
    const errors = validateSubscriptionForm(form, false);
    expect(errors).toContain('名称不能包含控制字符');
    expect(errors).toContain('处理流程不是合法 JSON');
    form.displayName = '合法名称';
    form.name = 'a/b';
    expect(validateSubscriptionForm(form, false)).toContain('订阅标识生成失败，请刷新重试');
  });

  it('enforces token length and clear/enable combination', () => {
    const form = remoteForm();
    form.tokenEnabled = true;
    form.tokenKind = 'set';
    form.tokenValue = '123';
    expect(validateSubscriptionForm(form, true)).toContain('访问密钥需为 16–128 个字符');
    form.tokenKind = 'clear';
    expect(validateSubscriptionForm(form, true)).toContain('清除密钥时请同时关闭访问密钥开关');
  });

  it('D-1：开关开启但无已存密钥且未填新密钥时阻止保存', () => {
    const form = remoteForm();
    form.tokenEnabled = true;
    form.tokenKind = 'keep';
    const missing = '访问密钥已开启，请填写密钥或关闭开关';
    expect(validateSubscriptionForm(form, false)).toContain(missing);
    expect(validateSubscriptionForm(form, true, true)).not.toContain(missing);
    form.tokenKind = 'set';
    form.tokenValue = 'new-secret-token-1';
    expect(validateSubscriptionForm(form, false)).not.toContain(missing);
  });
});

function mergedForm(overrides: Partial<SubscriptionFormState> = {}): SubscriptionFormState {
  const form = validForm();
  form.sourceKind = 'merge';
  form.url = 'https://example.com/sub';
  form.content = 'proxies: []';
  form.mergeSources = 'localFirst';
  return { ...form, ...overrides };
}

type ValidationCase = {
  name: string;
  mutate?: (form: SubscriptionFormState) => void;
  editing?: boolean;
  hasStored?: boolean;
  expected: string[];
};

const validationCases: ValidationCase[] = [
  {
    name: '内部标识为空',
    mutate: (form) => {
      form.name = '';
    },
    expected: ['订阅标识生成失败，请刷新重试'],
  },
  {
    name: '内部标识超长',
    mutate: (form) => {
      form.name = 'a'.repeat(129);
    },
    expected: ['订阅标识生成失败，请刷新重试'],
  },
  {
    name: '内部标识含 /',
    mutate: (form) => {
      form.name = 'a/b';
    },
    expected: ['订阅标识生成失败，请刷新重试'],
  },
  {
    name: '空名称',
    mutate: (form) => {
      form.displayName = ' ';
    },
    expected: ['名称不能为空'],
  },
  {
    name: '名称超过 200',
    mutate: (form) => {
      form.displayName = '名'.repeat(201);
    },
    expected: ['名称不能超过 200 个字符'],
  },
  {
    name: '名称包含控制字符',
    mutate: (form) => {
      form.displayName = 'a\tb';
    },
    expected: ['名称不能包含控制字符'],
  },
  {
    name: '备注超过 2000',
    mutate: (form) => {
      form.remark = '备'.repeat(2001);
    },
    expected: ['备注不能超过 2000 个字符'],
  },
  {
    name: '远程订阅无地址',
    mutate: (form) => {
      form.url = '';
    },
    expected: ['远程订阅必须填写订阅地址'],
  },
  {
    name: '非法 URL',
    mutate: (form) => {
      form.url = 'not a url';
    },
    expected: ['订阅地址第 1 行不是合法的 URL'],
  },
  {
    name: '非 http/https',
    mutate: (form) => {
      form.url = 'ftp://example.com/sub';
    },
    expected: ['订阅地址第 1 行只支持 http/https'],
  },
  {
    name: 'URL 超过 64KB',
    mutate: (form) => {
      form.url = `https://example.com/${'a'.repeat(64 * 1024)}`;
    },
    expected: ['订阅地址过长'],
  },
  {
    name: '多行 URL 逐行报错',
    mutate: (form) => {
      form.url = 'https://ok.example.com\nnot a url\nftp://x.example.com';
    },
    expected: ['订阅地址第 2 行不是合法的 URL', '订阅地址第 3 行只支持 http/https'],
  },
  {
    name: '处理流程非 JSON',
    mutate: (form) => {
      form.process = '{bad';
    },
    expected: ['处理流程不是合法 JSON'],
  },
  {
    name: '处理流程非数组',
    mutate: (form) => {
      form.process = '{}';
    },
    expected: ['处理流程必须是 JSON 数组'],
  },
  {
    name: '密钥 5 个字符',
    hasStored: true,
    mutate: (form) => {
      form.tokenValue = 'a'.repeat(5);
    },
    expected: ['访问密钥需为 16–128 个字符'],
  },
  {
    name: '密钥 15 个字符',
    hasStored: true,
    mutate: (form) => {
      form.tokenValue = 'a'.repeat(15);
    },
    expected: ['访问密钥需为 16–128 个字符'],
  },
  {
    name: '密钥 16 个字符',
    hasStored: true,
    mutate: (form) => {
      form.tokenValue = 'a'.repeat(16);
    },
    expected: [],
  },
  {
    name: '密钥 128 个字符',
    hasStored: true,
    mutate: (form) => {
      form.tokenValue = 'a'.repeat(128);
    },
    expected: [],
  },
  {
    name: '密钥 129 个字符',
    hasStored: true,
    mutate: (form) => {
      form.tokenValue = 'a'.repeat(129);
    },
    expected: ['访问密钥需为 16–128 个字符'],
  },
  {
    name: '清除密钥且开关开启（编辑态）',
    editing: true,
    hasStored: true,
    mutate: (form) => {
      form.tokenKind = 'clear';
    },
    expected: ['清除密钥时请同时关闭访问密钥开关'],
  },
  {
    name: '清除密钥且开关开启（新建态不报）',
    hasStored: true,
    mutate: (form) => {
      form.tokenKind = 'clear';
    },
    expected: [],
  },
  {
    name: '开关开启且无已存密钥（hasStored=false）',
    mutate: (form) => {
      form.tokenKind = 'keep';
    },
    expected: ['访问密钥已开启，请填写密钥或关闭开关'],
  },
  {
    name: '开关开启且有已存密钥（hasStored=true）',
    hasStored: true,
    mutate: (form) => {
      form.tokenKind = 'keep';
    },
    expected: [],
  },
];

describe('subscription form validation：错误内容与顺序', () => {
  it.each(validationCases)('$name', ({ mutate, editing = false, hasStored = false, expected }) => {
    const form = validForm();
    mutate?.(form);
    expect(validateSubscriptionForm(form, editing, hasStored)).toEqual(expected);
  });

  it('多类错误按固定顺序返回', () => {
    const form = validForm();
    form.name = '';
    form.displayName = `${'x'.repeat(201)}\n`;
    form.remark = 'r'.repeat(2001);
    form.url = `https://example.com/${'a'.repeat(64 * 1024)}`;
    form.process = '{bad';
    form.tokenKind = 'keep';
    expect(validateSubscriptionForm(form, false, false)).toEqual([
      '订阅标识生成失败，请刷新重试',
      '名称不能超过 200 个字符',
      '名称不能包含控制字符',
      '备注不能超过 2000 个字符',
      '订阅地址过长',
      '处理流程不是合法 JSON',
      '访问密钥已开启，请填写密钥或关闭开关',
    ]);
  });

  it('URL 与密钥错误位于名称/备注之后、清除密钥之前', () => {
    const form = validForm();
    form.name = '';
    form.displayName = '';
    form.remark = 'r'.repeat(2001);
    form.url = 'ftp://example.com';
    form.process = '{}';
    form.tokenValue = 'a'.repeat(5);
    expect(validateSubscriptionForm(form, false, false)).toEqual([
      '订阅标识生成失败，请刷新重试',
      '名称不能为空',
      '备注不能超过 2000 个字符',
      '订阅地址第 1 行只支持 http/https',
      '处理流程必须是 JSON 数组',
      '访问密钥需为 16–128 个字符',
    ]);
  });
});

describe('buildSubscriptionPayload', () => {
  it('sends remote fields, tags and a default generated token', () => {
    const form = remoteForm();
    form.tags = '团队, 香港，备用\n第二个';
    const payload = buildSubscriptionPayload(form);
    expect(payload.name).toBe(form.name);
    expect(String(payload.name)).toMatch(/^sub-[A-Za-z0-9_-]{16}$/);
    expect(payload.displayName).toBe('团队 A');
    expect(payload.url).toBe('https://example.com/sub');
    expect(payload.content).toBe('');
    expect(payload.source).toBe('remote');
    expect(payload.mergeSources).toBe('');
    expect(payload.tag).toEqual(['团队', '香港', '备用', '第二个']);
    expect(typeof payload.accessToken).toBe('string');
    expect(String(payload.accessToken).length).toBeGreaterThanOrEqual(16);
    expect(payload).not.toHaveProperty('clearAccessToken');
  });

  it('sets accessToken only when token kind is set and enabled', () => {
    const form = remoteForm();
    form.tokenEnabled = true;
    form.tokenKind = 'set';
    form.tokenValue = '  secret-token-1234  ';
    expect(buildSubscriptionPayload(form).accessToken).toBe('secret-token-1234');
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
});

describe('buildSubscriptionPayload 三态映射', () => {
  it('保留两侧字段：本地上报保留的 URL 与本地内容，mergeSources 置空', () => {
    // 旧口径 local 会把 url 清空为 ''；三态模型改为保留两侧字段一起提交。
    const form = remoteForm();
    form.sourceKind = 'local';
    form.url = 'https://ignored.example.com';
    form.content = 'proxies: []';
    form.mergeSources = 'localFirst';
    form.process = '[{"type":"rename","value":"x"}]';
    const payload = buildSubscriptionPayload(form);
    expect(payload.source).toBe('local');
    expect(payload.url).toBe('https://ignored.example.com');
    expect(payload.content).toBe('proxies: []');
    expect(payload.mergeSources).toBe('');
    expect(payload.process).toEqual([{ type: 'rename', value: 'x' }]);
  });

  it('远程保留本地内容但提交空 mergeSources；合并映射 remote + 优先级', () => {
    const remote = remoteForm();
    remote.url = '  https://example.com/sub  ';
    remote.content = 'proxies: []';
    remote.mergeSources = 'localFirst';
    expect(buildSubscriptionPayload(remote)).toMatchObject({
      source: 'remote',
      url: 'https://example.com/sub',
      content: 'proxies: []',
      mergeSources: '',
    });
    const merged = remoteForm();
    merged.sourceKind = 'merge';
    merged.url = '  https://example.com/sub  ';
    merged.content = 'proxies:\n  - x';
    merged.mergeSources = 'remoteFirst';
    expect(buildSubscriptionPayload(merged)).toMatchObject({
      source: 'remote',
      url: 'https://example.com/sub',
      content: 'proxies:\n  - x',
      mergeSources: 'remoteFirst',
    });
  });
});

describe('subscription form hydration', () => {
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
    expect(form.name).toBe('existing');
    expect(form.displayName).toBe('existing');
    expect(form.tokenEnabled).toBe(true);
    expect(form.tokenKind).toBe('keep');
    expect(form.tokenValue).toBe('');
    expect(form.tags).toBe('a, b');
  });

  it('keeps the existing internal name when the visible name changes', () => {
    const detail = {
      name: 'existing',
      displayName: '旧名称',
      source: 'remote',
      url: 'https://example.com/a',
      enabled: true,
      tag: [],
      process: [],
    } as unknown as SubscriptionDetail;
    const form = subscriptionForm(detail);
    form.displayName = '新名称';
    expect(buildSubscriptionPayload(form).name).toBe('existing');
    expect(buildSubscriptionPayload(form).displayName).toBe('新名称');
  });
});

describe('来源三态模型与切换', () => {
  it('按 source 与 mergeSources 判定三态并生成标签/标题', () => {
    expect(subscriptionSourceKind({ source: 'remote', mergeSources: '' })).toBe('remote');
    expect(subscriptionSourceKind({ source: 'remote', mergeSources: 'bad' })).toBe('remote');
    expect(subscriptionSourceKind({ source: 'local', mergeSources: 'localFirst' })).toBe('local');
    expect(subscriptionSourceKind({ source: 'remote', mergeSources: 'localFirst' })).toBe('merge');
    expect(subscriptionSourceKind({ source: 'remote', mergeSources: 'remoteFirst' })).toBe('merge');
    expect(sourceKindLabel('remote')).toBe('远程');
    expect(sourceKindLabel('local')).toBe('本地');
    expect(sourceKindLabel('merge')).toBe('合并');
    expect(sourceKindTitle('remote')).toBe('远程订阅');
    expect(sourceKindTitle('local')).toBe('本地内容');
    expect(sourceKindTitle('merge', 'localFirst')).toBe('合并来源（本地优先）');
    expect(sourceKindTitle('merge', 'remoteFirst')).toBe('合并来源（远程优先）');
  });

  it('切换来源往返不清空 url/content/mergeSources，合并默认本地优先', () => {
    let form = remoteForm();
    form.content = 'proxies: []';
    form = switchSubscriptionSource(form, 'merge');
    expect(form).toMatchObject({
      sourceKind: 'merge',
      mergeSources: 'localFirst',
      url: 'https://example.com/sub',
      content: 'proxies: []',
    });
    form = switchSubscriptionSource(form, 'local');
    expect(form).toMatchObject({
      sourceKind: 'local',
      mergeSources: 'localFirst',
      url: 'https://example.com/sub',
      content: 'proxies: []',
    });
    form = switchSubscriptionSource(form, 'remote');
    expect(form).toMatchObject({
      sourceKind: 'remote',
      mergeSources: 'localFirst',
      url: 'https://example.com/sub',
      content: 'proxies: []',
    });
  });
});

describe('来源三态回读', () => {
  it('切到合并保留已有合法优先级，回读非法优先级归空', () => {
    const remote = remoteForm();
    remote.mergeSources = 'remoteFirst';
    expect(switchSubscriptionSource(remote, 'merge').mergeSources).toBe('remoteFirst');
    const broken = subscriptionForm({
      name: 'r',
      source: 'remote',
      mergeSources: 'invalid',
      url: '',
      content: '',
      tag: [],
      process: [],
    } as unknown as SubscriptionDetail);
    expect(broken.sourceKind).toBe('remote');
    expect(broken.mergeSources).toBe('');
  });

  it('新建默认远程且 mergeSources 为空；回读合并/本地保留两侧字段', () => {
    const fresh = newSubscriptionForm();
    expect(fresh.sourceKind).toBe('remote');
    expect(fresh.mergeSources).toBe('');
    const merged = subscriptionForm({
      name: 'm',
      source: 'remote',
      mergeSources: 'localFirst',
      url: 'https://example.com/a',
      content: 'proxies: []',
      tag: [],
      process: [],
    } as unknown as SubscriptionDetail);
    expect(merged).toMatchObject({
      sourceKind: 'merge',
      mergeSources: 'localFirst',
      url: 'https://example.com/a',
      content: 'proxies: []',
    });
    const local = subscriptionForm({
      name: 'l',
      source: 'local',
      mergeSources: '',
      url: 'https://preserved.example.com/a',
      content: 'proxies: []',
      tag: [],
      process: [],
    } as unknown as SubscriptionDetail);
    expect(local).toMatchObject({
      sourceKind: 'local',
      url: 'https://preserved.example.com/a',
      content: 'proxies: []',
    });
  });
});

describe('结构化字段校验', () => {
  it('远程缺地址与非法行定位 url 字段', () => {
    const form = validForm();
    form.url = '';
    const missing = validateSubscriptionFormFields(form, false);
    expect(missing.fieldErrors.url).toBe('远程订阅必须填写订阅地址');
    form.url = 'not a url';
    const invalid = validateSubscriptionFormFields(form, false);
    expect(invalid.errors).toContain('订阅地址第 1 行不是合法的 URL');
    expect(invalid.fieldErrors.url).toBe('订阅地址第 1 行不是合法的 URL');
  });

  it('合并缺地址/缺本地内容/缺优先级分别定位字段，非法行保持提示', () => {
    const result = validateSubscriptionFormFields(
      mergedForm({ url: '   ', content: '  ', mergeSources: '' }),
      false,
    );
    expect(result.errors).toEqual([
      '合并来源必须填写订阅地址',
      '合并来源必须填写本地内容',
      '合并来源需选择本地优先或远程优先',
    ]);
    expect(result.fieldErrors).toEqual({
      url: '合并来源必须填写订阅地址',
      content: '合并来源必须填写本地内容',
      mergeSources: '合并来源需选择本地优先或远程优先',
    });
    const badUrl = validateSubscriptionFormFields(
      mergedForm({ url: 'ftp://example.com/sub' }),
      false,
    );
    expect(badUrl.fieldErrors.url).toBe('订阅地址第 1 行只支持 http/https');
    expect(badUrl.fieldErrors.content).toBeUndefined();
  });
});

it('合并填写完整时通过；本地不要求 URL/内容但保留原值提交', () => {
  expect(validateSubscriptionFormFields(mergedForm(), false).errors).toEqual([]);
  const local = validForm();
  local.sourceKind = 'local';
  local.url = '';
  local.content = '';
  expect(validateSubscriptionFormFields(local, false).errors).toEqual([]);
  local.url = 'https://preserved.example.com/sub';
  local.content = 'proxies: []';
  expect(validateSubscriptionFormFields(local, false).errors).toEqual([]);
  expect(buildSubscriptionPayload(local)).toMatchObject({
    source: 'local',
    url: 'https://preserved.example.com/sub',
    content: 'proxies: []',
    mergeSources: '',
  });
});

describe('subscription summaries and checks', () => {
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

  it('explains engine readiness errors', () => {
    expect(
      subscriptionEngineError({ data: { configured: true, reachable: false, error: '' } }),
    ).toContain('订阅引擎不可达');
    expect(
      subscriptionEngineError({ data: { configured: true, reachable: true, error: '' } }),
    ).toBe('');
  });
});
