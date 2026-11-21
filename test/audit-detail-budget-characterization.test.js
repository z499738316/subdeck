/*
 * S4-16 C1：BUDGET 精确边界、优先级、清洗、值缩短与降级。
 * 长输入只存在于内存；fixture 保存长度、计数、短哨兵和安全结构。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregate,
  aiResource,
  assertSafeDetail,
  assertSnapshotsComplete,
  audit,
  captureValue,
  closeAuditWorld,
  collectSecrets,
  notification,
  resource,
  secret,
  subscription,
} from './helpers/s416-audit-detail.js';

const {
  AUDIT_DETAIL_BUDGET,
  AUDIT_DETAIL_MAX,
  aggregateCreateAudit,
  aggregateUpdateAudit,
  buildAuditDetail,
  notificationCreateAudit,
  notificationUpdateAudit,
  resourceCreateAudit,
  resourceUpdateAudit,
  settingsUpdateAudit,
  subscriptionCreateAudit,
  subscriptionUpdateAudit,
} = audit;

const used = new Set();

function safeBudgetValue(value, field = '') {
  if (typeof value === 'string') {
    if (field === 'ai.typeConfig' || field === 'ai.limits')
      return `[s416-base-config:${value.length}]`;
    if (/s416-.*(?:private|secret|token|password|user|query|fragment)/i.test(value))
      return '[s416-redacted-budget-text]';
    if (Array.from(value).length > 64) return `s416-long-text:${Array.from(value).length}`;
    if (/^[xA-Za-z0-9_. :+\-()[\]{}/\p{Script=Han}，、；]*$/u.test(value)) return value;
    return `s416-safe-text:${Array.from(value).length}`;
  }
  if (Array.isArray(value)) return value.map((item) => safeBudgetValue(item, field));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        safeBudgetValue(item, item?.field || field),
      ]),
    );
  }
  return value;
}

function captureBudget(id, detail, construction = {}) {
  assert.equal(used.has(id), false, `${id} 重复使用`);
  used.add(id);
  assertSafeDetail(detail);
  const json = JSON.stringify(detail);
  assert.equal(json.includes('s416-budget-private'), false, `${id} 秘密残留`);
  captureValue(id, {
    construction,
    jsonLength: json.length,
    utf8Bytes: Buffer.byteLength(json, 'utf8'),
    detail: safeBudgetValue(detail),
  });
  return detail;
}

function rawLength(changes, extra = {}) {
  return JSON.stringify(buildAuditDetail({ changes, budget: 1e9, ...extra })).length;
}

function exactDefaultBoundary() {
  const p0 = Array.from({ length: 19 }, (_, index) => ({
    field: 'name',
    label: `s416-name-${index}`,
    type: 'text',
    from: 'x'.repeat(160),
    to: 'y'.repeat(160),
  }));
  const lastEntry = (size, extra = false) => ({
    field: 'ai.pricing.expression',
    label: '计费表达式',
    type: 'code',
    from: 'x'.repeat(size),
    to: 'y'.repeat(size) + (extra ? 'z' : ''),
  });
  const total = rawLength([...p0, lastEntry(60)]);
  assert.equal(total, 7761, '默认预算未裁剪基准长度');
  return {
    below: { changes: [...p0, lastEntry(79)] },
    equal: { changes: [...p0, lastEntry(79, true)] },
    above: { changes: [...p0, lastEntry(80)] },
  };
}

function exactMaxBoundary() {
  const p0 = Array.from({ length: 19 }, (_, index) => ({
    field: 'name',
    label: `s416-name-${index}`,
    type: 'text',
    from: 'x'.repeat(160),
    to: 'y'.repeat(160),
  }));
  const lastEntry = (size, extra = false) => ({
    field: 's416-custom',
    label: 's416-custom',
    type: 'text',
    from: 'x'.repeat(size),
    to: 'y'.repeat(size) + (extra ? 'z' : ''),
  });
  const total = rawLength([...p0, lastEntry(181)]);
  assert.equal(total, 7999, 'MAX 未裁剪基准长度');
  const cases = {
    equal: { changes: [...p0, lastEntry(181, true)] },
    below: { changes: [...p0, lastEntry(181)] },
    above: { changes: [...p0, lastEntry(182)] },
  };
  return cases;
}

test.after(() => {
  assertSnapshotsComplete(['b']);
  closeAuditWorld();
});

test('B1 默认 BUDGET 与 MAX 恰差 1 边界及第一次裁剪', () => {
  for (const [group, cases, budget] of [
    ['budget', exactDefaultBoundary(), AUDIT_DETAIL_BUDGET],
    ['max', exactMaxBoundary(), 1e9],
  ]) {
    for (const [position, item] of Object.entries(cases)) {
      const raw = JSON.stringify(buildAuditDetail({ changes: item.changes, budget: 1e9 }));
      const detail = buildAuditDetail({ changes: item.changes, budget });
      if (group === 'budget' && position !== 'above') assert.equal(detail.truncated, false);
      captureBudget(`b1/${group}-${position}`, detail, {
        count: item.changes.length,
        rawLength: raw.length,
        budget,
      });
    }
  }
});

test('B2 小预算 P2→P1→P0 尾删、保留与 summary 拐点', () => {
  const changes = [
    { field: 'name', label: '名称', type: 'text', to: 's416-name' },
    { field: 'ai.pricing.mode', label: '计费方式', type: 'enum', to: '按量' },
    { field: 'customP1', label: 's416-p1-first', type: 'text', to: 's416-p1-first' },
    { field: 'tag', label: '标签', type: 'list', to: ['s416-tag'] },
    { field: 'options.mixedPort', label: '混合端口', type: 'number', to: 7890 },
    { field: 'ai.pricing.input', label: '输入价格', type: 'number', to: 1 },
    { field: 'customP2', label: 's416-p2-last', type: 'text', to: 's416-p2-last' },
    { field: 'customP1Last', label: 's416-p1-last', type: 'text', to: 's416-p1-last' },
  ];
  for (const budget of [600, 550, 500, 450, 400, 350, 300, 250, 200, 150, 100]) {
    captureBudget(`b2/mixed-${budget}`, buildAuditDetail({ changes, budget }), { budget });
  }
  const duplicateFields = Array.from({ length: 8 }, (_, index) => ({
    field: index % 2 ? 'tag' : 'customP1',
    label: `s416-duplicate-${index}`,
    type: 'text',
    to: `s416-value-${index}`,
  }));
  captureBudget('b2/duplicates', buildAuditDetail({ changes: duplicateFields, budget: 280 }), {
    budget: 280,
  });
});

test('B3 content changedFields、字段删除次序与 summary 缩帽', () => {
  const changes = [{ field: 'name', label: '名称', type: 'text', to: 's416-name' }];
  const content = {
    bytes: 999,
    bytesDelta: 8,
    added: 1,
    removed: 2,
    modified: 3,
    versionNo: 4,
    previousVersionNo: 3,
    hash: 'abcdef0123456789',
    changedFields: Array.from({ length: 12 }, (_, index) => `s416-field-${index}`),
    sourceHost: 's416-source.example.test',
  };
  for (const budget of [
    700, 620, 600, 580, 560, 540, 520, 500, 480, 460, 440, 420, 400, 380, 360, 340, 320, 300, 280,
    260, 240, 220, 200, 180, 160, 140, 120, 100,
  ]) {
    captureBudget(`b3/content-${budget}`, buildAuditDetail({ changes, content, budget }), {
      budget,
    });
  }
  for (const [id, changedFields] of [
    ['empty', []],
    ['one', ['s416-one']],
    ['three', ['s416-a', 's416-b', 's416-c']],
    ['six', Array.from({ length: 6 }, (_, index) => `s416-${index}`)],
    ['seven', Array.from({ length: 7 }, (_, index) => `s416-${index}`)],
  ]) {
    captureBudget(
      `b3/fields-${id}`,
      buildAuditDetail({ changes, content: { ...content, changedFields }, budget: 320 }),
      { changedFields: changedFields.length },
    );
  }
  captureBudget(
    'b3/derived-summary',
    buildAuditDetail({
      changes: Array.from({ length: 12 }, (_, index) => ({
        field: 'name',
        label: `s416-label-${index}`,
        type: 'text',
        to: 's416-value',
      })),
      budget: 700,
    }),
    { budget: 700 },
  );
  captureBudget(
    'b3/custom-summary',
    buildAuditDetail({ summary: 's416-summary '.repeat(80), changes, budget: 320 }),
    { budget: 320 },
  );
});

function valueShrinkChanges() {
  return [
    { field: 'name', label: '名称', type: 'text', from: 'x'.repeat(200), to: 'y'.repeat(200) },
    {
      field: 'ai.baseUrl',
      label: '接口地址',
      type: 'url',
      from: 'https://s416-a.example.test/' + 'a'.repeat(500),
      to: 'https://s416-b.example.test/' + 'b'.repeat(500),
    },
    {
      field: 'ai.pricing.expression',
      label: '计费表达式',
      type: 'code',
      from: 'fixed(0.01)' + '+0'.repeat(300),
      to: 'fixed(0.02)' + '+0'.repeat(300),
    },
    {
      field: 'ruleIds',
      label: '规则资源成员',
      type: 'members',
      from: 20,
      to: 20,
      added: Array.from({ length: 20 }, (_, index) => `s416-added-${index}`),
      removed: Array.from({ length: 20 }, (_, index) => `s416-removed-${index}`),
    },
    {
      field: 'tag',
      label: '标签',
      type: 'list',
      from: Array.from({ length: 20 }, (_, index) => `s416-from-${index}`),
      to: Array.from({ length: 20 }, (_, index) => `s416-to-${index}`),
    },
    {
      field: 'bookSourceHeaders',
      label: '书源请求头',
      type: 'headers',
      from: Array.from({ length: 20 }, (_, index) => `s416-h-from-${index}`),
      to: Array.from({ length: 20 }, (_, index) => `s416-h-to-${index}`),
    },
    {
      field: 'accessToken',
      label: '访问密钥',
      type: 'secret',
      secret: true,
      change: 'updated',
      from: 's416-budget-private-from',
      to: 's416-budget-private-to',
    },
  ];
}

test('B4 单值/列表四轮、码点边界与秘密永不生成 from/to', () => {
  const changes = valueShrinkChanges();
  for (const budget of [
    2200, 2000, 1800, 1600, 1400, 1200, 1000, 900, 800, 700, 600, 500, 400, 300, 200, 100,
  ]) {
    captureBudget(`b4/values-${budget}`, buildAuditDetail({ changes, budget }), { budget });
  }
  const unicode = '😀'.repeat(190) + '中'.repeat(190);
  captureBudget(
    'b4/unicode-codepoints',
    buildAuditDetail({
      changes: [{ field: 'name', label: '名称', type: 'text', from: unicode, to: unicode }],
      budget: 500,
    }),
    { inputCodePoints: Array.from(unicode).length },
  );
  const secretOnly = buildAuditDetail({
    changes: [
      {
        field: 'accessToken',
        label: '访问密钥',
        type: 'secret',
        from: 's416-budget-private',
        to: 's416-budget-private',
        change: 'set',
      },
    ],
    budget: 1,
  });
  captureBudget('b4/secret-minimum', secretOnly, { budget: 1 });
});

function sanitizeInput() {
  const changes = [
    { field: 'name', label: '名称', type: 'text', to: 'x'.repeat(201) },
    { field: 'ai.baseUrl', label: '接口地址', type: 'url', to: 'x'.repeat(501) },
    { field: 'ai.pricing.expression', label: '计费表达式', type: 'code', to: 'x'.repeat(2001) },
    {
      field: 'tag',
      label: '标签',
      type: 'list',
      to: [
        ...Array.from({ length: 21 }, (_, index) => `s416-${index}`),
        'x'.repeat(81),
        null,
        {},
        '',
      ],
    },
    {
      field: 'ruleIds',
      label: '规则资源成员',
      type: 'members',
      from: -1,
      to: '3.8',
      added: Array.from({ length: 22 }, (_, index) => `s416-${index}`),
      removed: [null, 's416-removed'],
    },
    { field: 'unknownType', label: '', type: 'invalid', from: NaN, to: Infinity },
  ];
  const content = {
    bytes: -4,
    bytesDelta: '4.9',
    added: '2.8',
    removed: -1,
    modified: 3,
    versionNo: 0,
    previousVersionNo: 1.9,
    hash: 'ABCDEF0123456789ABCDEF',
    changedFields: [...Array.from({ length: 21 }, (_, index) => `s416-${index}`), 'x'.repeat(41)],
    sourceHost: 's416-source.example.test',
    truncated: true,
  };
  const extra = {
    valid: 'x'.repeat(501),
    validNumber: 1.5,
    validBoolean: false,
    validArray: ['s416-array', null, {}],
    '1invalid': 's416-hidden',
    'bad-key': 's416-hidden',
    object: { secret: 's416-budget-private' },
    nullValue: null,
  };
  return { changes, content, extra };
}

test('B5 清洗期上限、非法键和完整 JSON 形状', () => {
  const { changes, content, extra } = sanitizeInput();
  captureBudget(
    'b5/sanitize',
    buildAuditDetail({
      summary: 's416\u0000 summary\r\n\r\nnext',
      changes,
      content,
      extra,
      budget: 1e9,
    }),
    { budget: 1e9 },
  );
  captureBudget(
    'b5/invalid-content',
    buildAuditDetail({ content: [], changes: null, extra: null }),
  );
  captureBudget('b5/invalid-hash', buildAuditDetail({ content: { hash: 'not-a-hash' } }));
});

function findEmergency() {
  for (let count = 1; count <= 160; count += 1) {
    const changes = Array.from({ length: count }, () => ({
      field: 'name',
      label: '名称',
      type: 'text',
      to: 'x'.repeat(200),
    }));
    const detail = buildAuditDetail({ changes, budget: Infinity });
    if (detail.summary === '明细过长，已省略') return { count, detail };
  }
  return null;
}

test('B6 病态全 P0、隐式 budget 转换与公共输入 emergency 可达性', () => {
  const p0 = Array.from({ length: 20 }, (_, index) => ({
    field: 'name',
    label: `s416-p0-${index}`,
    type: 'text',
    from: 'x'.repeat(190),
    to: 'y'.repeat(190),
  }));
  for (const [id, budget] of [
    ['7800', 7800],
    ['5000', 5000],
    ['3000', 3000],
    ['2000', 2000],
    ['1000', 1000],
    ['500', 500],
    ['100', 100],
    ['zero', 0],
    ['minus-one', -1],
    ['nan', NaN],
    ['infinity', Infinity],
    ['string-7800', '7800'],
    ['string-invalid', 'invalid'],
    ['null', null],
    ['undefined', undefined],
  ]) {
    captureBudget(`b6/p0-${id}`, buildAuditDetail({ changes: p0, budget }), {
      budget: String(budget),
    });
  }
  const reachable = findEmergency();
  captureValue(
    'b6/emergency',
    reachable
      ? { reachable: true, count: reachable.count, summary: reachable.detail.summary }
      : { reachable: false },
  );
  used.add('b6/emergency');
});

function smallBudgetObjects() {
  return {
    ai: aiResource({ name: 's416-budget-ai', ai: { ...aiResource().ai, hasKey: true } }),
    aggregateValue: aggregate({
      name: 's416-budget-aggregate',
      kind: 'substore',
      accessToken: secret('budget-aggregate'),
      config: { subscriptions: Array.from({ length: 12 }, (_, index) => `s416-sub-${index}`) },
      options: { mixedPort: 7890, allowLan: true, ipv6: true, dns: 'system' },
    }),
    subscriptionValue: subscription({
      name: 's416-budget-sub',
      ua: secret('budget-sub-ua'),
      subUserinfo: secret('budget-sub-info'),
      content: secret('budget-sub-content'),
    }),
    notificationValue: notification({
      name: 's416-budget-notification',
      tokenRaw: secret('budget-notify-token'),
      headerValueRaw: secret('budget-notify-header'),
    }),
    resourceValue: resource({
      name: 's416-budget-resource',
      accessToken: secret('budget-resource'),
      content: secret('budget-resource-content'),
    }),
  };
}

function smallBudgetDomainCases() {
  const { ai, aggregateValue, subscriptionValue, notificationValue, resourceValue } =
    smallBudgetObjects();
  return [
    ['resource-create', resourceCreateAudit(resourceValue), [resourceValue]],
    [
      'resource-update',
      resourceUpdateAudit(resourceValue, { ...resourceValue, name: 's416-budget-resource-new' }),
      [resourceValue],
    ],
    ['ai-create', resourceCreateAudit(ai), [ai]],
    ['ai-update', resourceUpdateAudit(ai, { ...ai, name: 's416-budget-ai-new' }), [ai]],
    ['aggregate-create', aggregateCreateAudit(aggregateValue), [aggregateValue]],
    [
      'aggregate-update',
      aggregateUpdateAudit(aggregateValue, { ...aggregateValue, enabled: false }),
      [aggregateValue],
    ],
    [
      'subscription-create',
      subscriptionCreateAudit(subscriptionValue, { hasAccessToken: true }),
      [subscriptionValue],
    ],
    [
      'subscription-update',
      subscriptionUpdateAudit(subscriptionValue, {
        ...subscriptionValue,
        name: 's416-budget-sub-new',
      }),
      [subscriptionValue],
    ],
    ['notification-create', notificationCreateAudit(notificationValue), [notificationValue]],
    [
      'notification-update',
      notificationUpdateAudit(notificationValue, {
        ...notificationValue,
        name: 's416-budget-notify-new',
      }),
      [notificationValue],
    ],
    [
      'settings',
      settingsUpdateAudit(
        { aiModel: 's416-model-old' },
        { aiModel: 's416-model-new' },
        {
          input: { aiApiKey: secret('budget-settings') },
          beforeApiKey: '',
          afterApiKey: secret('budget-settings'),
        },
      ),
    ],
  ];
}

test('B7 五域与留守对象小预算快照保持秘密形状', () => {
  const cases = smallBudgetDomainCases();
  for (const [id, detail, inputs = []] of cases) {
    const json = JSON.stringify(detail);
    assert.equal(json.length <= AUDIT_DETAIL_MAX, true, `b7/${id} MAX`);
    captureBudget(`b7/${id}`, detail, { source: id });
    for (const marker of collectSecrets(inputs)) {
      assert.equal(json.includes(marker), false, `b7/${id} 敏感残留`);
    }
  }
  const small = buildAuditDetail({
    snapshot: true,
    changes: [
      { field: 'name', label: '名称', type: 'text', to: 's416-name' },
      { field: 'accessToken', label: '访问密钥', type: 'secret', secret: true, change: 'set' },
      { field: 'tag', label: '标签', type: 'list', to: ['s416-tag'] },
      { field: 'custom', label: 's416-custom', type: 'text', to: 'x'.repeat(180) },
    ],
    content: { bytes: 999, changedFields: ['s416-a', 's416-b'], hash: 'abcdef0123456789' },
    budget: 300,
  });
  captureBudget('b7/shared-small', small, { budget: 300 });
});
