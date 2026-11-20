import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 's415-n-'));
process.env.DATA_DIR = dataDir;

const { NOTIFICATION_EVENTS, normalizeChannelInput } = await import('../src/notifications.js');
const { db } = await import('../src/db.js');

const FEISHU_URL = 'https://open.feishu.cn/open-apis/bot/v2/hook/s415-n-feishu';
const SECRET_KEYS = new Set(['url', 'token', 'key', 'headerValue', 'signingSecret']);
const SECRET_SHAPES = {
  feishu: { url: '<url>' },
  pushplus: { token: '<secret>' },
  webhook: { url: '<url>', headerValue: '<secret>', signingSecret: '<secret>' },
  ntfy: { url: '<url>', token: '<secret>' },
  bark: { url: '<url>', key: '<secret>' },
  gotify: { url: '<url>', token: '<secret>' },
};

test.after(() => {
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function normalize(input, existing = null) {
  return normalizeChannelInput(input, existing);
}

function safeConfig(config, type) {
  if (!config) return null;
  const result = {};
  const shape = SECRET_SHAPES[type] || {};
  for (const [key, value] of Object.entries(config)) {
    result[key] = SECRET_KEYS.has(key) && value ? shape[key] : value;
  }
  return result;
}

function safeProjection(result, id) {
  assert.ok(result && Array.isArray(result.errors), id);
  if (!result.value) {
    assert.equal(result.value, null, id);
    return { errors: result.errors, value: null, keys: null, configKeys: null };
  }
  const config = safeConfig(result.value.config, result.value.type);
  return {
    errors: result.errors,
    value: { ...result.value, config },
    keys: Object.keys(result.value),
    configKeys: Object.keys(result.value.config),
  };
}

function assertCase(id, input, expected, existing = null) {
  assert.deepEqual(safeProjection(normalize(input, existing), id), expected, id);
}

function successfulCase(id, type, input, config, overrides = {}, existing = null) {
  assertCase(
    id,
    { name: `s415-n-${id}`, type, ...input },
    {
      errors: [],
      value: {
        name: `s415-n-${id}`,
        type,
        enabled: true,
        events: NOTIFICATION_EVENTS,
        allowPrivate: false,
        config: { type, ...config },
        ...overrides,
      },
      keys: ['name', 'type', 'enabled', 'events', 'allowPrivate', 'config'],
      configKeys: Object.keys({ type, ...config }),
    },
    existing,
  );
}

function existingChannel(type, config, overrides = {}) {
  return {
    type,
    name: 's415-n-existing',
    enabled: true,
    events: ['source_sync_failed'],
    allowPrivate: false,
    config,
    ...overrides,
  };
}

function errorsCase(id, type, input, errors, config, overrides = {}, existing = null) {
  assertCase(
    id,
    { name: `s415-n-${id}`, type, ...input },
    {
      errors,
      value: {
        name: `s415-n-${id}`,
        type,
        enabled: true,
        events: NOTIFICATION_EVENTS,
        allowPrivate: false,
        config: { type, ...config },
        ...overrides,
      },
      keys: ['name', 'type', 'enabled', 'events', 'allowPrivate', 'config'],
      configKeys: Object.keys({ type, ...config }),
    },
    existing,
  );
}

test('N0：公共字段与类型早返的键顺序/默认错误', () => {
  assertCase(
    'N0-empty-type',
    { name: 's415-n-empty' },
    {
      errors: ['请选择通知渠道类型'],
      value: null,
      keys: null,
      configKeys: null,
    },
  );
  assertCase(
    'N0-legacy-type',
    {},
    {
      errors: ['请选择新的渠道类型'],
      value: null,
      keys: null,
      configKeys: null,
    },
    existingChannel('pushdeer', null),
  );
  assertCase(
    'N0-unknown-type',
    { type: 'teams' },
    {
      errors: ['该通知渠道类型已下线'],
      value: null,
      keys: null,
      configKeys: null,
    },
  );
  successfulCase('N0-feishu', 'feishu', { url: FEISHU_URL }, { url: '<url>' });
});

test('N0c：公共字段截断、事件过滤与非法事件输入', () => {
  assertCase(
    'N0-common',
    {
      name: `  ${'n'.repeat(70)}  `,
      type: 'webhook',
      url: 'https://example.test/hook/',
      events: ['source_sync_failed', 'unknown', 'mcp_check_failed'],
      enabled: 0,
      allowPrivate: 1,
    },
    {
      errors: [],
      value: {
        name: 'n'.repeat(64),
        type: 'webhook',
        enabled: false,
        events: ['source_sync_failed', 'mcp_check_failed'],
        allowPrivate: true,
        config: { type: 'webhook', url: '<url>', headerName: '', headerValue: '' },
      },
      keys: ['name', 'type', 'enabled', 'events', 'allowPrivate', 'config'],
      configKeys: ['type', 'url', 'headerName', 'headerValue'],
    },
  );
  assertCase(
    'N0-non-array-events',
    { type: 'feishu', events: 'source_sync_failed' },
    {
      errors: ['渠道名称不能为空', '事件订阅必须是数组', '飞书 Webhook 地址不能为空'],
      value: {
        name: '',
        type: 'feishu',
        enabled: true,
        events: [],
        allowPrivate: false,
        config: { type: 'feishu' },
      },
      keys: ['name', 'type', 'enabled', 'events', 'allowPrivate', 'config'],
      configKeys: ['type'],
    },
  );
});

test('N0b：旧类型显式转换默认停用且不继承旧配置', () => {
  const legacy = existingChannel('pushdeer', { url: '<not-inherited>' });
  const converted = normalize(
    {
      name: 's415-n-convert',
      type: 'feishu',
      enabled: true,
      url: FEISHU_URL,
    },
    legacy,
  );
  assertCase(
    'N0-convert-disabled',
    {
      name: 's415-n-convert',
      type: 'feishu',
      enabled: true,
      url: FEISHU_URL,
    },
    {
      errors: [],
      value: {
        name: 's415-n-convert',
        type: 'feishu',
        enabled: false,
        events: ['source_sync_failed'],
        allowPrivate: false,
        config: { type: 'feishu', url: '<url>' },
      },
      keys: ['name', 'type', 'enabled', 'events', 'allowPrivate', 'config'],
      configKeys: ['type', 'url'],
    },
    legacy,
  );
  assert.equal(converted.value.config.url, FEISHU_URL, 'N0 新 URL 仅在进程内比较');
});

test('N1：飞书 URL 保留/清除/切换及原校验优先级', () => {
  const existing = existingChannel('feishu', { type: 'feishu', url: FEISHU_URL });
  const kept = normalize({ name: 's415-n-feishu-kept' }, existing);
  assert.equal(kept.value.config.url, FEISHU_URL, 'N1 留空沿用');
  assert.deepEqual(Object.keys(kept.value.config), ['type', 'url'], 'N1 沿用键序');
  errorsCase('N1-clear', 'feishu', { clearUrl: true }, ['飞书 Webhook 地址不能为空'], {});
  const invalid = [
    ['N1-http', 'http://open.feishu.cn/open-apis/bot/v2/hook/t', '飞书 Webhook 地址必须使用 https'],
    [
      'N1-userinfo',
      'https://u:p@open.feishu.cn/open-apis/bot/v2/hook/t',
      '飞书 Webhook 地址不能包含账号密码',
    ],
    ['N1-query', `${FEISHU_URL}?s415=1`, '飞书 Webhook 地址不能包含查询参数或片段'],
    [
      'N1-port',
      'https://open.feishu.cn:8443/open-apis/bot/v2/hook/t',
      '飞书 Webhook 地址不能包含端口',
    ],
    [
      'N1-host',
      'https://example.test/open-apis/bot/v2/hook/t',
      '飞书 Webhook 地址必须为 open.feishu.cn 官方域名',
    ],
    [
      'N1-path',
      'https://open.feishu.cn/wrong/t',
      '飞书 Webhook 地址路径必须为 /open-apis/bot/v2/hook/<token>',
    ],
    [
      'N1-token',
      'https://open.feishu.cn/open-apis/bot/v2/hook/',
      '飞书 Webhook 地址缺少有效的 token',
    ],
    ['N1-extra', `${FEISHU_URL}/extra`, '飞书 Webhook 地址缺少有效的 token'],
    ['N1-long', `${FEISHU_URL}${'x'.repeat(2048)}`, '飞书 Webhook 地址不能超过 2048 个字符'],
  ];
  for (const [id, url, message] of invalid) errorsCase(id, 'feishu', { url }, [message], {});
  errorsCase(
    'N1-switch-not-inherit',
    'feishu',
    {},
    ['飞书 Webhook 地址不能为空'],
    {},
    { events: ['source_sync_failed'] },
    existingChannel('ntfy', { type: 'ntfy', url: 'https://ntfy.example', topic: 't' }),
  );
});

test('N2：PushPlus token 沿用、清除、长度与非法输入', () => {
  const pushplus = existingChannel('pushplus', { type: 'pushplus', token: 's415-n-old-token' });
  const kept = normalize({ name: 's415-n-push-kept' }, pushplus);
  assert.equal(kept.value.config.token, 's415-n-old-token', 'N2 token 沿用');
  errorsCase(
    'N2-seven',
    'pushplus',
    { token: '1234567' },
    ['PushPlus Token 长度需为 8–256 个字符'],
    {},
  );
  successfulCase('N2-eight', 'pushplus', { token: '12345678' }, { token: '<secret>' });
  successfulCase(
    'N2-256',
    'pushplus',
    { token: 'p'.repeat(256), url: 'https://ignored.example' },
    { token: '<secret>' },
  );
  errorsCase(
    'N2-257',
    'pushplus',
    { token: 'p'.repeat(257) },
    ['PushPlus Token 长度需为 8–256 个字符'],
    {},
  );
  errorsCase(
    'N2-whitespace',
    'pushplus',
    { token: '1234 5678' },
    ['PushPlus Token 不能包含空白或控制字符'],
    {},
  );
  errorsCase(
    'N2-clear',
    'pushplus',
    { clearToken: true },
    ['PushPlus Token 不能为空'],
    {},
    { events: ['source_sync_failed'] },
    pushplus,
  );
});

test('N3：Webhook URL/鉴权头沿用、必填与非法输入', () => {
  const webhook = existingChannel(
    'webhook',
    {
      type: 'webhook',
      url: 'https://example.test/hook/',
      headerName: 'X-S415-Auth',
      headerValue: 's415-n-header',
      signingSecret: 's415-n-signing-0123456789',
    },
    { allowPrivate: true },
  );
  const webhookKept = normalize({ name: 's415-n-webhook-kept' }, webhook);
  assert.equal(webhookKept.value.config.url, 'https://example.test/hook', 'N3 URL 沿用且去尾斜线');
  assert.equal(webhookKept.value.config.headerValue, 's415-n-header', 'N3 鉴权值沿用');
  assert.equal(webhookKept.value.config.signingSecret, 's415-n-signing-0123456789', 'N4 签名沿用');
  errorsCase('N3-required', 'webhook', {}, ['服务器地址不能为空'], {
    url: '',
    headerName: '',
    headerValue: '',
  });
  for (const [id, url, message] of [
    ['N3-scheme', 'ftp://example.test', '服务器地址只支持 http/https'],
    ['N3-userinfo', 'https://u:p@example.test/hook', '服务器地址不能包含账号密码'],
    ['N3-long', `https://example.test/${'u'.repeat(2048)}`, '服务器地址不能超过 2048 个字符'],
    ['N3-malformed', 'https://[', '服务器地址不是合法的 URL'],
  ])
    errorsCase(id, 'webhook', { url }, [message], { url: '', headerName: '', headerValue: '' });
});

test('N3b：Webhook 保留头、清除与多错误顺序', () => {
  const webhook = existingChannel(
    'webhook',
    {
      type: 'webhook',
      url: 'https://example.test/hook/',
      headerName: 'X-S415-Auth',
      headerValue: 's415-n-header',
      signingSecret: 's415-n-signing-0123456789',
    },
    { allowPrivate: true },
  );
  errorsCase(
    'N3-header',
    'webhook',
    {
      url: 'https://example.test/hook',
      headerName: 'X Bad',
    },
    ['鉴权头名称包含非法字符'],
    { url: '<url>', headerName: 'X Bad', headerValue: '' },
  );
  for (const headerName of ['x-subdeck-signature', 'X-SUBDECK-TIMESTAMP']) {
    errorsCase(
      `N3-reserved-${headerName}`,
      'webhook',
      {
        url: 'https://example.test/hook',
        headerName,
      },
      ['鉴权头名称不能使用保留头 X-SubDeck-Signature 或 X-SubDeck-Timestamp（不区分大小写）'],
      {
        url: '<url>',
        headerName,
        headerValue: '',
      },
    );
  }
  const cleared = normalize({ name: 's415-n-header-clear', clearHeaderValue: true }, webhook);
  assert.equal(cleared.value.config.headerValue, '', 'N3 headerValue 显式清除');
  errorsCase(
    'N3-multi-error',
    'webhook',
    {
      url: 'https://u:p@example.test',
      headerName: 'x-subdeck-signature',
      signingSecret: 'short',
    },
    [
      '服务器地址不能包含账号密码',
      '鉴权头名称不能使用保留头 X-SubDeck-Signature 或 X-SubDeck-Timestamp（不区分大小写）',
      '签名密钥需为 16–256 个字符',
    ],
    { url: '', headerName: 'x-subdeck-signature', headerValue: '' },
  );
});

test('N4：Webhook 签名新值优先于清除，非法新值保留旧秘密', () => {
  const existing = existingChannel('webhook', {
    type: 'webhook',
    url: 'https://example.test/hook',
    headerName: '',
    headerValue: 's415-n-old-header',
    signingSecret: 's415-n-old-signing',
  });
  const replaced = normalize(
    { name: 's415-n-sign-replace', signingSecret: 's'.repeat(16) },
    existing,
  );
  assert.equal(replaced.value.config.signingSecret, 's'.repeat(16), 'N4 最小长度替换');
  const max = normalize({ name: 's415-n-sign-max', signingSecret: 's'.repeat(256) }, existing);
  assert.equal(max.value.config.signingSecret, 's'.repeat(256), 'N4 最大长度替换');
  const invalid = normalize(
    { name: 's415-n-sign-invalid', signingSecret: 's'.repeat(15) },
    existing,
  );
  assert.equal(invalid.value.config.signingSecret, 's415-n-old-signing', 'N4 非法时保留旧值');
  assert.deepEqual(invalid.errors, ['签名密钥需为 16–256 个字符'], 'N4 短值错误');
  assert.deepEqual(
    normalize(
      {
        name: 's415-n-sign-257',
        signingSecret: 's'.repeat(257),
      },
      existing,
    ).errors,
    ['签名密钥需为 16–256 个字符'],
    'N4 超长错误',
  );
  const precedence = normalize(
    {
      name: 's415-n-sign-priority',
      signingSecret: 's415-n-new-signing',
      clearSigningSecret: true,
    },
    existing,
  );
  assert.equal(precedence.value.config.signingSecret, 's415-n-new-signing', 'N4 非空新值优先');
  const cleared = normalize({ name: 's415-n-sign-clear', clearSigningSecret: true }, existing);
  assert.equal('signingSecret' in cleared.value.config, false, 'N4 显式清除不落键');
});

test('N5：ntfy 默认服务器、自建配置与合法边界', () => {
  successfulCase(
    'N5-default',
    'ntfy',
    { topic: 's415_topic', allowPrivate: true },
    {
      url: '<url>',
      topic: 's415_topic',
      priority: 3,
      tags: [],
    },
  );
  const official = normalize({
    name: 's415-n-official',
    type: 'ntfy',
    topic: 't',
    allowPrivate: true,
  });
  assert.equal(official.value.config.url, 'https://ntfy.sh', 'N5 默认官方 URL');
  assert.equal(official.value.allowPrivate, false, 'N5 官方 host 强制 false');
  successfulCase(
    'N5-custom',
    'ntfy',
    {
      url: 'http://s415-ntfy.example:8080/',
      topic: 's415_topic',
      token: 's415-n-ntfy-token',
      priority: 1,
      tags: 'a, b，c',
      allowPrivate: true,
    },
    {
      url: '<url>',
      topic: 's415_topic',
      token: '<secret>',
      priority: 1,
      tags: ['a', 'b', 'c'],
    },
    { allowPrivate: true },
  );
  successfulCase(
    'N5-priority-five',
    'ntfy',
    { topic: 't', priority: 5 },
    {
      url: '<url>',
      topic: 't',
      priority: 5,
      tags: [],
    },
  );
});

test('N5b：ntfy URL/topic/token/优先级非法输入', () => {
  errorsCase(
    'N5-url-query',
    'ntfy',
    { url: 'https://ntfy.example/?x=1', topic: 't' },
    ['服务器地址不能包含查询参数或片段'],
    { topic: 't', priority: 3, tags: [] },
  );
  errorsCase(
    'N5-topic-65',
    'ntfy',
    { topic: 't'.repeat(65) },
    ['ntfy topic 长度需为 1–64 个字符'],
    { url: '<url>', priority: 3, tags: [] },
  );
  errorsCase(
    'N5-topic-char',
    'ntfy',
    { topic: 'bad/topic' },
    ['ntfy topic 只能包含字母、数字、下划线和短横线'],
    { url: '<url>', priority: 3, tags: [] },
  );
  errorsCase(
    'N5-token-513',
    'ntfy',
    { topic: 't', token: 't'.repeat(513) },
    ['ntfy Token长度需为 1–512 个字符'],
    { url: '<url>', topic: 't', priority: 3, tags: [] },
  );
  for (const priority of [0, 6, 1.5]) {
    errorsCase(
      `N5-priority-${priority}`,
      'ntfy',
      { topic: 't', priority },
      ['ntfy 优先级需为 1–5 的整数'],
      { url: '<url>', topic: 't', tags: [] },
    );
  }
});

test('N5c：ntfy tags 边界与多错误顺序', () => {
  errorsCase('N5-tags-object', 'ntfy', { topic: 't', tags: {} }, ['ntfy tags 必须是数组'], {
    url: '<url>',
    topic: 't',
    priority: 3,
  });
  errorsCase(
    'N5-tag-33',
    'ntfy',
    { topic: 't', tags: ['t'.repeat(33)] },
    ['ntfy 单个 tag 长度需为 1–32 个字符'],
    { url: '<url>', topic: 't', priority: 3 },
  );
  errorsCase(
    'N5-tags-11',
    'ntfy',
    { topic: 't', tags: Array.from({ length: 11 }, (_, i) => `t${i}`) },
    ['ntfy tags 最多 10 个'],
    { url: '<url>', topic: 't', priority: 3 },
  );
  errorsCase(
    'N5-multi-error',
    'ntfy',
    {
      url: 'ftp://ntfy.example',
      topic: '',
      token: 'bad token',
      priority: 0,
      tags: {},
    },
    [
      '服务器地址只支持 http/https',
      'ntfy topic 不能为空',
      'ntfy Token不能包含空白或控制字符',
      'ntfy 优先级需为 1–5 的整数',
      'ntfy tags 必须是数组',
    ],
    {},
  );
});

test('N5d：ntfy 留空沿用、显式清除与空值过滤', () => {
  const existing = existingChannel(
    'ntfy',
    {
      type: 'ntfy',
      url: 'https://ntfy.example/',
      topic: 'old-topic',
      token: 's415-n-old-ntfy',
      priority: 4,
      tags: ['old'],
    },
    { allowPrivate: true },
  );
  const kept = normalize({ name: 's415-n-ntfy-kept' }, existing);
  assert.equal(kept.value.config.url, 'https://ntfy.example', 'N5 服务器沿用');
  assert.equal(kept.value.config.token, 's415-n-old-ntfy', 'N5 token 沿用');
  assert.deepEqual(kept.value.config.tags, ['old'], 'N5 tags 沿用');
  const cleared = normalize(
    {
      name: 's415-n-ntfy-clear',
      token: '',
      clearToken: true,
      tags: [null, '', 'new'],
      priority: '',
    },
    existing,
  );
  assert.equal('token' in cleared.value.config, false, 'N5 token 清除');
  assert.deepEqual(cleared.value.config.tags, ['new'], 'N5 忽略 null 与空 tag');
  assert.equal(cleared.value.config.priority, 4, 'N5 空优先级沿用');
});

test('N6：Bark 默认服务器、全字段与空可选值', () => {
  successfulCase(
    'N6-default',
    'bark',
    { key: 's415-n-bark-key' },
    { url: '<url>', key: '<secret>', level: 'active' },
  );
  successfulCase(
    'N6-full',
    'bark',
    {
      url: 'http://s415-bark.example:8080/',
      key: 's415-n-bark-key',
      group: 's415-group',
      sound: 'alarm',
      level: 'passive',
      allowPrivate: true,
    },
    {
      url: '<url>',
      key: '<secret>',
      group: 's415-group',
      sound: 'alarm',
      level: 'passive',
    },
    { allowPrivate: true },
  );
  successfulCase(
    'N6-null-optionals',
    'bark',
    { key: 'k', group: null, sound: null, level: 'timeSensitive' },
    {
      url: '<url>',
      key: '<secret>',
      level: 'timeSensitive',
    },
  );
});

test('N6b：Bark key/group/sound/level 非法值与多错误顺序', () => {
  errorsCase('N6-key-empty', 'bark', { key: '' }, ['Bark device key 不能为空'], {
    url: '<url>',
    level: 'active',
  });
  errorsCase(
    'N6-key-257',
    'bark',
    { key: 'k'.repeat(257) },
    ['Bark device key长度需为 1–256 个字符'],
    { url: '<url>', level: 'active' },
  );
  errorsCase(
    'N6-group-65',
    'bark',
    { key: 'k', group: 'g'.repeat(65) },
    ['Bark group不能超过 64 个字符'],
    { url: '<url>', key: '<secret>', level: 'active' },
  );
  errorsCase(
    'N6-sound-65',
    'bark',
    { key: 'k', sound: 's'.repeat(65) },
    ['Bark sound不能超过 64 个字符'],
    { url: '<url>', key: '<secret>', level: 'active' },
  );
  errorsCase(
    'N6-level',
    'bark',
    { key: 'k', level: 'urgent' },
    ['Bark level 只能是 active、timeSensitive 或 passive'],
    { url: '<url>', key: '<secret>' },
  );
  errorsCase(
    'N6-multi-error',
    'bark',
    {
      url: 'ftp://bark.example',
      key: 'bad key',
      group: 'g'.repeat(65),
      sound: 's'.repeat(65),
      level: 'urgent',
    },
    [
      '服务器地址只支持 http/https',
      'Bark device key不能包含空白或控制字符',
      'Bark group不能超过 64 个字符',
      'Bark sound不能超过 64 个字符',
      'Bark level 只能是 active、timeSensitive 或 passive',
    ],
    {},
  );
});

test('N6c：Bark 留空沿用、清除可选字段与默认 level', () => {
  const existing = existingChannel('bark', {
    type: 'bark',
    url: 'https://bark.example/',
    key: 's415-n-old-bark',
    group: 'old',
    sound: 'old',
    level: 'passive',
  });
  const kept = normalize({ name: 's415-n-bark-kept' }, existing);
  assert.equal(kept.value.config.key, 's415-n-old-bark', 'N6 key 沿用');
  assert.equal(kept.value.config.level, 'passive', 'N6 level 沿用');
  const cleared = normalize(
    { name: 's415-n-bark-clear', group: '', sound: '', level: '' },
    existing,
  );
  assert.deepEqual(
    Object.keys(cleared.value.config),
    ['type', 'url', 'key', 'level'],
    'N6 空可选字段不落键',
  );
  assert.equal(cleared.value.config.level, 'active', 'N6 空 level 默认');
});

test('N7：Gotify 必填字段、默认优先级与合法边界', () => {
  successfulCase(
    'N7-default',
    'gotify',
    { url: 'https://s415-gotify.example/', token: 's415-n-gotify', allowPrivate: true },
    {
      url: '<url>',
      token: '<secret>',
      priority: 5,
    },
    { allowPrivate: true },
  );
  for (const priority of [0, 10])
    successfulCase(
      `N7-priority-${priority}`,
      'gotify',
      {
        url: 'https://gotify.example',
        token: 's415-n-gotify',
        priority,
      },
      { url: '<url>', token: '<secret>', priority },
    );
});

test('N7b：Gotify URL/token/优先级非法输入', () => {
  errorsCase('N7-required-url', 'gotify', { token: 't' }, ['服务器地址不能为空'], {
    token: '<secret>',
    priority: 5,
  });
  errorsCase(
    'N7-query',
    'gotify',
    { url: 'https://gotify.example?x=1', token: 't' },
    ['服务器地址不能包含查询参数或片段'],
    { token: '<secret>', priority: 5 },
  );
  errorsCase(
    'N7-token-513',
    'gotify',
    { url: 'https://gotify.example', token: 't'.repeat(513) },
    ['Gotify app token长度需为 1–512 个字符'],
    { url: '<url>', priority: 5 },
  );
  for (const priority of [-1, 11, 1.5])
    errorsCase(
      `N7-bad-priority-${priority}`,
      'gotify',
      {
        url: 'https://gotify.example',
        token: 't',
        priority,
      },
      ['Gotify 优先级需为 0–10 的整数'],
      { url: '<url>', token: '<secret>' },
    );
});

test('N7c：Gotify 沿用、清除 token 与类型切换不继承', () => {
  const existing = existingChannel('gotify', {
    type: 'gotify',
    url: 'https://gotify.example',
    token: 's415-n-old-gotify',
    priority: 7,
  });
  const kept = normalize({ name: 's415-n-gotify-kept', priority: '' }, existing);
  assert.equal(kept.value.config.token, 's415-n-old-gotify', 'N7 token 沿用');
  assert.equal(kept.value.config.priority, 7, 'N7 空优先级沿用');
  const cleared = normalize({ name: 's415-n-gotify-clear', clearToken: true }, existing);
  assert.deepEqual(cleared.errors, ['Gotify app token 不能为空'], 'N7 清除 token 错误');
  assert.deepEqual(Object.keys(cleared.value.config), ['type', 'url', 'priority'], 'N7 清除后键序');
  assert.equal(cleared.value.config.url, 'https://gotify.example', 'N7 URL 沿用');
  assert.equal(cleared.value.config.priority, 7, 'N7 优先级沿用');
  errorsCase(
    'N7-switch',
    'gotify',
    { url: 'https://gotify.example' },
    ['Gotify app token 不能为空'],
    { url: '<url>', priority: 5 },
    { events: ['source_sync_failed'] },
    existingChannel('ntfy', {
      type: 'ntfy',
      url: 'https://ntfy.example',
      topic: 't',
      token: 's415-n-other',
    }),
  );
});

test('N8：不可用配置尾检与重新填写恢复', () => {
  const inputs = {
    feishu: [{}, { url: FEISHU_URL }],
    pushplus: [{}, { token: 's415-n-recovered' }],
    webhook: [
      { headerName: 'X-Auth' },
      { url: 'https://example.test/hook', headerValue: 's415-n-old-header' },
    ],
    ntfy: [{ url: 'ftp://ntfy.example' }, { topic: 'recovered' }],
    bark: [
      { url: 'ftp://bark.example', clearKey: true },
      { url: 'https://bark.example', key: 's415-n-recovered' },
    ],
    gotify: [{}, { url: 'https://gotify.example', token: 's415-n-recovered' }],
  };
  for (const [type, [empty, valid]] of Object.entries(inputs)) {
    const existing = existingChannel(type, null);
    const result = normalize({ name: `s415-n-${type}-unavailable`, type, ...empty }, existing);
    assert.equal(result.errors.at(-1), '已保存的配置不可用，请重新填写', `N8 ${type} 尾检`);
    assert.deepEqual(
      Object.keys(result.value),
      ['name', 'type', 'enabled', 'events', 'allowPrivate', 'config'],
      `N8 ${type} 键序`,
    );
    const recovered = normalize({ name: `s415-n-${type}-recovered`, type, ...valid }, existing);
    assert.deepEqual(recovered.errors, [], `N8 ${type} 合法重填`);
  }
  const multi = normalize(
    { name: '', type: 'webhook', events: 'invalid', headerName: 'bad name' },
    existingChannel('webhook', null),
  );
  assert.deepEqual(
    multi.errors,
    [
      '渠道名称不能为空',
      '事件订阅必须是数组',
      '服务器地址不能为空',
      '鉴权头名称包含非法字符',
      '已保存的配置不可用，请重新填写',
    ],
    'N8 多错误严格顺序',
  );
});

test('N9：公共门面导出名称、类型与参数个数固定，不暴露内部 helper', async () => {
  const namespace = await import('../src/notifications.js');
  const shape = Object.entries(namespace)
    .map(([name, value]) => ({
      name,
      type: typeof value,
      arity: typeof value === 'function' ? value.length : null,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  assert.deepEqual(
    shape,
    [
      ['BARK_DEFAULT_SERVER', 'string', null],
      ['FEISHU_WEBHOOK_PREFIX', 'string', null],
      ['LEGACY_TYPE_LABEL', 'string', null],
      ['NOTIFICATION_EVENTS', 'object', null],
      ['NOTIFICATION_MAX_CHANNELS', 'number', null],
      ['NOTIFICATION_TYPES', 'object', null],
      ['NTFY_DEFAULT_SERVER', 'string', null],
      ['PUSHPLUS_ENDPOINT', 'string', null],
      ['SIGNATURE_HEADER', 'string', null],
      ['SIGNING_SECRET_MAX', 'number', null],
      ['SIGNING_SECRET_MIN', 'number', null],
      ['TEST_NOTIFICATION_PAYLOAD', 'object', null],
      ['TIMESTAMP_HEADER', 'string', null],
      ['buildChannelRequest', 'function', 2],
      ['cancelPendingNotifications', 'function', 2],
      ['channelAuditState', 'function', 1],
      ['clearNotificationEventState', 'function', 2],
      ['createChannel', 'function', 0],
      ['deleteChannel', 'function', 1],
      ['deliverOnce', 'function', 1],
      ['dispatchEvent', 'function', 0],
      ['errorReason', 'function', 1],
      ['getChannel', 'function', 1],
      ['isOfficialChannelHost', 'function', 2],
      ['isSupportedType', 'function', 1],
      ['listChannels', 'function', 0],
      ['listDeliveries', 'function', 0],
      ['maskChannelTarget', 'function', 1],
      ['normalizeChannelInput', 'function', 0],
      ['publicChannel', 'function', 1],
      ['renameNotificationEventState', 'function', 4],
      ['resetNotificationTimingForTest', 'function', 0],
      ['setChannelEnabled', 'function', 2],
      ['setNotificationTimingForTest', 'function', 0],
      ['testDraftChannel', 'function', 0],
      ['testSavedChannel', 'function', 1],
      ['updateChannel', 'function', 1],
      ['waitForNotificationsIdle', 'function', 0],
    ].map(([name, type, arity]) => ({ name, type, arity })),
  );
});
