import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  assertCapturesComplete,
  capture,
  captureThrow,
  closeWorld,
  dataDir,
  ioAttempts,
  mcp,
  normalizeProjection,
  redactSecrets,
  relation,
  secret,
} from './helpers/s418-mcp.js';

/* S4-18 C1 / AC-01：public normalize + resource/member CRUD；不执行命令、不解析 DNS。 */
const { normalizeMcpServerInput: normalize } = mcp;
const oldEnv = secret('existing-env');
const oldHeader = secret('existing-header');
const replacedEnv = secret('replacement-env');
const whitespaceSecret = secret('whitespace-env');
const oldMemberSecret = secret('member-existing');

function existing(overrides = {}) {
  return {
    row: {
      name: 's418-existing',
      transport: 'http',
      host: 'old.example.test',
      enabled: 0,
      direct_enabled: 1,
      ...overrides.row,
    },
    config: {
      ...mcp.decodeMcpConfig(''),
      command: 'node',
      args: ['--old'],
      url: 'https://old.example.test/mcp',
      env: [{ key: 'OLD_KEY', value: oldEnv }],
      headers: [{ key: 'X-Old', value: oldHeader }],
      allowPrivate: true,
      cwd: '',
      timeout: 42,
      ...overrides.config,
    },
  };
}

function normalizeCapture(id, input, previous = null, options = {}) {
  return capture(id, normalizeProjection(normalize(input, previous, options)));
}

test.after(() => {
  closeWorld();
});

test('A0 公共导出名、typeof 与默认参数决定的真实 arity', () => {
  assert.equal(normalize.name, 'normalizeMcpServerInput');
  assert.equal(typeof normalize, 'function');
  assert.equal(normalize.length, 1);
  assert.equal(mcp.exportMcpConfig.name, 'exportMcpConfig');
  assert.equal(typeof mcp.exportMcpConfig, 'function');
  assert.equal(mcp.exportMcpConfig.length, 0);
});

test('A1 options.kind 缺省/未知回退 resource，仅 member 字面量切换跨层字段', () => {
  for (const [id, options] of [
    ['omitted', undefined],
    ['empty', {}],
    ['resource', { kind: 'resource' }],
    ['unknown', { kind: 'MEMBER' }],
  ]) {
    const result =
      options === undefined
        ? normalize({ name: 's418-kind', command: 'node' })
        : normalize({ name: 's418-kind', command: 'node', directEnabled: true }, null, options);
    capture(`a1/${id}`, result);
  }
  capture(
    'a1/member',
    normalize({ name: 's418-member', command: 'node' }, null, { kind: 'member' }),
  );
});

test('A1 resource/member 完整跨层字段及首个拒绝顺序逐项锁定', () => {
  const cases = {
    resource: [
      'aggregationId',
      'aggregation_id',
      'aggregationServerId',
      'aggregation_server_id',
      'serverId',
      'server_id',
      'memberId',
      'member_id',
    ],
    member: [
      'resourceId',
      'resource_id',
      'aggregationId',
      'aggregation_id',
      'directEnabled',
      'direct_enabled',
    ],
  };
  for (const [kind, fields] of Object.entries(cases)) {
    for (const field of fields) {
      captureThrow(`a1/${kind}/${field}`, () =>
        normalize({ name: 's418-cross', [field]: 1, command: 'node' }, null, { kind }),
      );
    }
    captureThrow(`a1/${kind}/first-field`, () =>
      normalize(Object.fromEntries(fields.toReversed().map((field) => [field, 1])), null, { kind }),
    );
  }
});

test('A2 空 patch 继承全部字段，且不修改 existing 或其数组', () => {
  const old = existing({ row: { transport: 'stdio' }, config: { cwd: dataDir, url: '' } });
  const before = redactSecrets(old);
  const result = normalize({}, old);
  capture('a2/empty-patch', result);
  assert.deepEqual(redactSecrets(old), before, 'a2/existing-not-mutated');
  assert.equal(JSON.stringify(redactSecrets(old)), JSON.stringify(before), 'a2/existing-key-order');
  relation('a2/empty-inherits-env', result.value.config.env[0].value === oldEnv);
  relation('a2/empty-inherits-header', result.value.config.headers[0].value === oldHeader);
  normalizeCapture('a2/null-input', null, old);
  captureThrow('a2/null-options', () =>
    normalize({ name: 's418-null-options', command: 'node' }, null, null),
  );
});

test('A2 enabled/directEnabled 布尔转换、继承与 resource 默认开关', () => {
  const old = existing();
  for (const [id, input] of [
    ['defaults', { name: 's418-flags', command: 'node' }],
    ['false', { name: 's418-flags', command: 'node', enabled: 0, directEnabled: '' }],
    [
      'truthy-strings',
      { name: 's418-flags', command: 'node', enabled: 'false', directEnabled: 'false' },
    ],
    ['inherit', {}],
  ])
    normalizeCapture(`a2/flags-${id}`, input, id === 'inherit' ? old : null);
});

test('A2 nested config 优先于平铺字段，config 数组/标量回退 source', () => {
  normalizeCapture('a2/nested-precedence', {
    name: 's418-nested',
    transport: 'stdio',
    command: 'outer-command',
    args: ['--outer'],
    config: { command: 'node', args: ['--inner'], cwd: '', timeout: '2' },
    enabled: false,
    directEnabled: true,
  });
  for (const [id, config] of [
    ['array', []],
    ['null', null],
    ['text', 'invalid'],
  ]) {
    normalizeCapture(`a2/config-${id}`, {
      name: 's418-config-fallback',
      config,
      command: 'node',
      args: [],
      cwd: '',
      timeout: 3,
    });
  }
});

test('A3 env/header raw undefined 复制 existing，对象映射与显式空数组清空', () => {
  const old = existing();
  normalizeCapture(
    'a3/object-map',
    {
      name: 's418-object-map',
      transport: 'http',
      url: 'https://public.example.test/mcp',
      env: { NUMBER: 12, BOOLEAN: false, OLD_KEY: '' },
      headers: { 'x-old': null, NEW_HEADER: true },
    },
    old,
  );
  normalizeCapture(
    'a3/empty-arrays',
    {
      name: 's418-clear',
      transport: 'http',
      url: 'https://public.example.test/mcp',
      env: [],
      headers: [],
    },
    old,
  );
  normalizeCapture(
    'a3/raw-null',
    {
      name: 's418-raw-null',
      transport: 'http',
      url: 'https://public.example.test/mcp',
      env: null,
    },
    old,
  );
  normalizeCapture(
    'a3/raw-string',
    {
      name: 's418-raw-string',
      transport: 'http',
      url: 'https://public.example.test/mcp',
      headers: 'bad',
    },
    old,
  );
});

test('A3 空值保留/无旧值报错、空白替换、类型转换与对象拒绝', () => {
  for (const empty of [undefined, null, '']) {
    const id = empty === undefined ? 'undefined' : empty === null ? 'null' : 'empty';
    const old = existing();
    const result = normalize(
      {
        name: 's418-secret-preserve',
        transport: 'http',
        url: 'https://public.example.test/mcp',
        env: [
          { key: 'OLD_KEY', value: empty },
          { key: 'NEW_KEY', value: empty },
        ],
        headers: [
          { key: 'X-OLD', value: empty },
          { key: 'NEW-HEADER', value: empty },
        ],
      },
      old,
    );
    capture(`a3/preserve-${id}`, result);
    relation(`a3/${id}-env-kept`, result.value.config.env[0]?.value === oldEnv);
    relation(`a3/${id}-header-kept`, result.value.config.headers[0]?.value === oldHeader);
  }
  const changed = normalize(
    {
      name: 's418-secret-replaced',
      transport: 'http',
      url: 'https://public.example.test/mcp',
      env: [
        { key: 'OLD_KEY', value: replacedEnv },
        { key: 'SPACE', value: whitespaceSecret },
      ],
      headers: [{ key: 'X-OLD', value: '  ' }],
    },
    existing(),
  );
  capture('a3/replaced-and-whitespace', changed);
  relation('a3/env-replaced', changed.value.config.env[0].value === replacedEnv);
  relation('a3/whitespace-is-value', changed.value.config.env[1].value === whitespaceSecret);
  normalizeCapture('a3/value-types', {
    name: 's418-value-types',
    transport: 'http',
    url: 'https://public.example.test/mcp',
    env: [
      { key: 'OBJECT', value: { private: oldEnv } },
      { key: 'ARRAY', value: [] },
    ],
    headers: [{ key: 'X-OBJECT', value: {} }],
  });
});

test('A4 member existing 秘密保留、remove 与 header 大小写删除', () => {
  const memberOld = existing({
    row: { transport: 'http' },
    config: {
      env: [
        { key: 'MEMBER', value: oldMemberSecret },
        { key: 'REMOVE', value: replacedEnv },
      ],
      headers: [
        { key: 'X-Remove', value: oldHeader },
        { key: 'X-Keep', value: oldHeader },
      ],
    },
  });
  const member = normalize(
    {
      env: [
        { key: 'MEMBER', value: '' },
        { key: 'REMOVE', remove: true },
      ],
      headers: [
        { key: 'x-remove', remove: true },
        { key: 'x-keep', value: null },
      ],
    },
    memberOld,
    { kind: 'member' },
  );
  capture('a4/member-existing', member);
  relation('a4/member-secret-preserved', member.value.config.env[0].value === oldMemberSecret);
  relation('a4/member-env-removed', member.value.config.env.length === 1);
  relation('a4/member-header-case-remove', member.value.config.headers.length === 1);
  relation('a4/member-header-preserved', member.value.config.headers[0].value === oldHeader);
});

test('A4 resource remove 在 key 校验前生效；非严格 true 仍走普通键校验', () => {
  const old = existing();
  const result = normalize(
    {
      name: 's418-remove',
      transport: 'http',
      url: 'https://public.example.test/mcp',
      env: [
        { remove: true, key: 'invalid key', value: { unexpected: oldEnv } },
        { remove: true, key: 'OLD_KEY' },
        { remove: true, key: 'NEW_KEY', value: replacedEnv },
        { key: 'KEEP', value: 1 },
        { key: 'OLD_KEY', value: '' },
      ],
      headers: [
        { remove: true, key: 'X-OLD' },
        { remove: 1, key: '' },
        { remove: 'true', key: 'invalid header' },
      ],
    },
    old,
  );
  capture('a4/remove-matrix', result);
  relation(
    'a4/remove-new-key-not-filter',
    result.value.config.env.some(({ key }) => key === 'NEW_KEY') === false,
  );
  normalizeCapture(
    'a4/object-cannot-remove',
    {
      name: 's418-object-remove',
      transport: 'http',
      url: 'https://public.example.test/mcp',
      env: { remove: true, OLD_KEY: '' },
    },
    old,
  );
});

test('A5 env 大小写敏感，headers 大小写不敏感且保留本次 key 写法', () => {
  const old = existing({
    config: {
      env: [
        { key: 'KEY', value: oldEnv },
        { key: 'key', value: replacedEnv },
      ],
      headers: [{ key: 'X-Key', value: oldHeader }],
    },
  });
  const result = normalize(
    {
      name: 's418-case',
      transport: 'http',
      url: 'https://public.example.test/mcp',
      env: [
        { key: 'KEY', value: '' },
        { key: 'key', value: null },
        { key: 'KEY', value: 'duplicate' },
      ],
      headers: [
        { key: ' x-key ', value: '' },
        { key: 'X-KEY', value: 'duplicate' },
      ],
    },
    old,
  );
  capture('a5/case-and-duplicates', result);
  relation('a5/env-uppercase-kept', result.value.config.env[0].value === oldEnv);
  relation('a5/env-lowercase-kept', result.value.config.env[1].value === replacedEnv);
  relation('a5/header-case-kept', result.value.config.headers[0].value === oldHeader);
});

test('A6 pair 项目、键、数量、值长度及多错误累积顺序完整锁定', () => {
  const manyEnv = Array.from({ length: 31 }, (_, index) => ({ key: `KEY_${index}`, value: index }));
  const manyHeaders = Array.from({ length: 21 }, (_, index) => ({
    key: `X-${index}`,
    value: false,
  }));
  normalizeCapture('a6/limits-and-order', {
    name: 's418-pair-errors',
    transport: 'http',
    url: 'https://public.example.test/mcp',
    env: [
      ...manyEnv,
      null,
      [],
      { key: '' },
      { key: 'bad key' },
      { key: 'KEY_0' },
      { key: 'LONG', value: 'x'.repeat(4097) },
    ],
    headers: manyHeaders,
  });
  normalizeCapture('a6/item-and-key-errors', {
    name: 's418-item-errors',
    transport: 'http',
    url: 'https://public.example.test/mcp',
    env: [
      null,
      [],
      'text',
      { key: '  ' },
      { key: '1BAD' },
      { key: 'GOOD', value: 'ok' },
      { key: 'GOOD', value: 'ok' },
    ],
    headers: [{ key: '_BAD' }, { key: 'X-GOOD', value: 'x'.repeat(4096) }],
  });
  const boundary = normalize({
    name: 's418-value-boundary',
    transport: 'http',
    url: 'https://public.example.test/mcp',
    env: Array.from({ length: 30 }, (_, index) => ({ key: `K${index}`, value: 'x'.repeat(4096) })),
  });
  capture('a6/exact-value-boundary', boundary);
});

test('B1 shell basename/path/大小写、间接 shell、-c / /c 与反斜杠路径现状', () => {
  for (const [id, command, args] of [
    ['sh', 'sh', []],
    ['bash-path', '/usr/bin/BASH', []],
    ['cmd-exe', 'CMD.EXE', []],
    ['windows-shell-boundary', 'C:\\Tools\\CMD.EXE', []],
    ['powershell', 'powershell', []],
    ['indirect', 'node', ['safe', '/bin/sh']],
    ['indirect-backslash', 'node', ['C:\\tools\\sh']],
    ['dash-c', 'node', ['-c']],
    ['slash-c', 'node', ['/c']],
    ['case-sensitive-flag', 'node', ['-C']],
  ]) {
    if (['case-sensitive-flag', 'windows-shell-boundary', 'indirect-backslash'].includes(id))
      normalizeCapture(`b1/${id}`, { name: 's418-command', command, args });
    else captureThrow(`b1/${id}`, () => normalize({ name: 's418-command', command, args }));
  }
  captureThrow('b1/unsafe-after-other-errors', () =>
    normalize({
      name: '',
      command: 'sh',
      args: 'bad',
      cwd: 'relative',
      env: 'bad',
      timeout: 0,
    }),
  );
});

test('B1/B2 命令与 args 长度、类型、控制字符、总量及合法边界', () => {
  normalizeCapture('b1/command-boundaries', {
    name: 's418-command-limits',
    command: 'x'.repeat(512),
    args: [],
    cwd: '',
  });
  normalizeCapture('b1/command-too-long', {
    name: 's418-command-limits',
    command: 'x'.repeat(513),
    args: [],
  });
  for (const [id, args] of [
    ['not-array', 'node'],
    ['too-many', Array.from({ length: 51 }, () => 'x')],
    ['non-string', ['first', 1, null, true, {}, [], 'last']],
    ['arg-2048', ['x'.repeat(2048)]],
    ['arg-2049', ['x'.repeat(2049)]],
    ['control-c0', ['a\u0000b']],
    ['control-del', ['a\u007fb']],
    ['total-8192', ['x'.repeat(4096), 'y'.repeat(4096)]],
    ['total-8193', ['x'.repeat(4096), 'y'.repeat(4097)]],
  ])
    normalizeCapture(`b2/${id}`, { name: 's418-args', command: 'node', args, cwd: '' });
});

test('B3 cwd 空值、realpath、相对/.. /NUL/不存在/文件与 DATA_DIR 边界', () => {
  const inner = path.join(dataDir, 'inner');
  const outside = fs.mkdtempSync(path.join(path.dirname(dataDir), 'subdeck-s418-outside-'), {
    mode: 0o700,
  });
  const file = path.join(dataDir, 'ordinary-file');
  fs.mkdirSync(inner);
  fs.writeFileSync(file, 's418-non-secret');
  const innerLink = path.join(dataDir, 'inner-link');
  const outsideLink = path.join(dataDir, 'outside-link');
  fs.symlinkSync(inner, innerLink, 'dir');
  fs.symlinkSync(outside, outsideLink, 'dir');
  const cases = [
    ['empty', ''],
    ['whitespace', '  '],
    ['root', dataDir],
    ['inner', ` ${inner} `],
    ['inner-symlink', innerLink],
    ['outside', outside],
    ['outside-symlink', outsideLink],
    ['relative', 'inner'],
    ['parent', `${inner}/../inner`],
    ['nul', `${inner}\0suffix`],
    ['missing', path.join(dataDir, 'missing')],
    ['file', file],
  ];
  for (const [id, cwd] of cases) {
    normalizeCapture(`b3/${id}`, { name: 's418-cwd', command: 'node', args: [], cwd });
  }
  fs.rmSync(outside, { recursive: true, force: true });
});

test('B4 URL 空/长度/空白/C0/DEL/解析/协议/userinfo 与 host 计算', () => {
  const cases = [
    ['empty', 'http', ''],
    ['blank', 'http', '   '],
    [
      'max-2048',
      'http',
      `https://example.test/${'x'.repeat(2048 - 'https://example.test/'.length)}`,
    ],
    [
      'over-2048',
      'http',
      `https://example.test/${'x'.repeat(2049 - 'https://example.test/'.length)}`,
    ],
    ['space', 'http', 'https://example.test/a b'],
    ['c0', 'http', 'https://example.test/a\u0000b'],
    ['del', 'http', 'https://example.test/a\u007fb'],
    ['malformed', 'http', 'not a url'],
    ['http-ws', 'http', 'ws://example.test/mcp'],
    ['http-ftp', 'http', 'ftp://example.test/mcp'],
    ['sse-http', 'sse', 'http://example.test:8080/mcp'],
    ['ws-http', 'ws', 'http://example.test/mcp'],
    ['ws-wss', 'ws', 'wss://EXAMPLE.test:8443/mcp'],
    ['ws-ftp', 'ws', 'ftp://example.test/mcp'],
    ['userinfo', 'http', 'https://user:password@example.test/mcp'],
    ['protocol-user-private', 'sse', 'ftp://user:password@127.0.0.1:80/mcp'],
  ];
  for (const [id, transport, url] of cases) {
    normalizeCapture(`b4/${id}`, { name: 's418-url', transport, url });
  }
});

test('B5 localhost/IPv4/IPv6/link-local/CGNAT/公网/域名与显式 allowPrivate', () => {
  const hosts = [
    'localhost',
    'LOCALHOST',
    '127.0.0.1',
    '[::1]',
    '[fd00::1]',
    '[fe80::1]',
    '[::ffff:127.0.0.1]',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.1.1',
    '100.64.0.1',
    '8.8.8.8',
    'example.test',
  ];
  for (const host of hosts) {
    normalizeCapture(`b5/${host}`, {
      name: 's418-private',
      transport: 'http',
      url: `http://${host}/mcp`,
    });
  }
  const old = existing({ config: { allowPrivate: true } });
  normalizeCapture('b5/allow-inherited', { transport: 'http', url: 'http://127.0.0.1/mcp' }, old);
  normalizeCapture('b5/allow-explicit', {
    name: 's418-allow',
    transport: 'http',
    url: 'http://10.0.0.1/mcp',
    allowPrivate: true,
  });
  normalizeCapture(
    'b5/allow-inherit-disabled',
    {
      transport: 'http',
      url: 'http://10.0.0.1/mcp',
      allowPrivate: false,
    },
    old,
  );
  normalizeCapture('b5/userinfo-even-allowed', {
    name: 's418-userinfo',
    transport: 'http',
    url: 'http://u:p@127.0.0.1/mcp',
    allowPrivate: true,
  });
  normalizeCapture('b5/stdio-always-false', {
    name: 's418-stdio-private',
    command: 'node',
    args: [],
    allowPrivate: true,
    cwd: '',
  });
});

test('B6 resource/member transport 缺省、非法值与双向切换', () => {
  for (const transport of [undefined, 'STDIO', ' http ', 'invalid']) {
    normalizeCapture(`b6/default-${String(transport)}`, {
      name: 's418-transport',
      transport,
      command: 'node',
      url: 'https://public.example.test/mcp',
    });
  }
  const stdio = existing({ row: { transport: 'stdio' }, config: { url: '', cwd: dataDir } });
  const http = existing();
  for (const [id, old, transport] of [
    ['resource-to-http', stdio, 'http'],
    ['resource-to-sse', stdio, 'sse'],
    ['resource-to-ws', stdio, 'ws'],
    ['resource-to-stdio', http, 'stdio'],
    ['member-to-http', stdio, 'http'],
    ['member-to-stdio', http, 'stdio'],
  ]) {
    normalizeCapture(
      `b6/${id}`,
      {
        transport,
        url: 'https://public.example.test/mcp',
        command: 'node',
        args: [],
        cwd: '',
      },
      old,
      { kind: id.startsWith('member') ? 'member' : 'resource' },
    );
  }
});

test('B7 timeout 默认/继承/字符串/边界/非法类型均锁错误与 60 回落', () => {
  for (const timeout of [
    undefined,
    '42',
    1,
    300,
    0,
    301,
    1.5,
    NaN,
    Infinity,
    'invalid',
    null,
    '',
    true,
  ]) {
    const id =
      timeout === undefined
        ? 'default'
        : typeof timeout === 'string'
          ? `text-${timeout || 'empty'}`
          : String(timeout);
    normalizeCapture(`b7/${id}`, { name: 's418-timeout', command: 'node', args: [], timeout });
  }
  normalizeCapture('b7/existing-inherit', {}, existing());
});

test('B8 空输入与 name/transport/URL/env/headers/timeout 多错误完整次序', () => {
  for (const [id, input] of [
    ['empty', {}],
    ['null', null],
    ['array', []],
    ['text', 'invalid'],
  ]) {
    normalizeCapture(`b8/${id}`, input);
  }
  normalizeCapture('b8/multi-error', {
    name: '',
    transport: 'HTTP',
    url: 'ftp://u:p@127.0.0.1/mcp',
    env: [{ key: '' }, null, { key: 'VALID', value: {} }],
    headers: 'invalid',
    timeout: 0,
  });
  captureThrow('b8/fail-input-first-error', () =>
    mcp.createMcpServer({
      name: '',
      command: '',
      args: 'invalid',
      env: 'invalid',
      headers: 'invalid',
      timeout: 0,
    }),
  );
});

test('公共 resource CRUD 接线：保存形状、空 patch 继承、开关与秘密保留', () => {
  const created = mcp.createMcpServer({
    name: 's418-crud-resource',
    command: 'node',
    args: [],
    cwd: '',
    env: [{ key: 'KEEP', value: oldEnv }],
    headers: [{ key: 'X-Keep', value: oldHeader }],
    enabled: false,
    directEnabled: true,
  });
  const before = mcp.decodeMcpConfig(mcp.getMcpResourceRow(created.id).config_cipher);
  capture('crud/resource-created', mcp.getMcpResource(created.id));
  const updated = mcp.updateMcpServer(created.id, {
    env: [{ key: 'KEEP', value: '' }],
    enabled: true,
  });
  const after = mcp.decodeMcpConfig(mcp.getMcpResourceRow(created.id).config_cipher);
  capture('crud/resource-updated', updated);
  relation('crud/resource-env-kept', after.env[0].value === oldEnv);
  relation('crud/resource-header-kept', after.headers[0].value === oldHeader);
  relation(
    'crud/resource-empty-patch',
    before.command === after.command && before.timeout === after.timeout,
  );
  const alias = mcp.createMcpServer({
    name: 's418-direct-alias',
    command: 'node',
    direct_enabled: true,
  });
  capture('crud/resource-direct-alias', alias);
});

test('公共 member CRUD 接线：directEnabled 强制 false、继承和 transport 切换', () => {
  const aggregation = mcp.createMcpAggregation({ name: 's418-crud-aggregation' });
  captureThrow('crud/member-direct-rejected', () =>
    mcp.createAggregationServer(aggregation.id, {
      name: 's418-crud-member-rejected',
      command: 'node',
      directEnabled: true,
    }),
  );
  const member = mcp.createAggregationServer(aggregation.id, {
    name: 's418-crud-member',
    command: 'node',
    args: [],
    cwd: '',
    env: [{ key: 'MEMBER', value: oldMemberSecret }],
    headers: [{ key: 'X-Member', value: oldHeader }],
  });
  capture('crud/member-created', member);
  const row = mcp.getAggregationServerRow(aggregation.id, member.id);
  const before = mcp.decodeMcpConfig(row.config_cipher);
  const updated = mcp.updateAggregationServer(aggregation.id, member.id, {
    transport: 'http',
    url: 'https://member.example.test/mcp',
    env: [{ key: 'MEMBER', value: null }],
  });
  const after = mcp.decodeMcpConfig(
    mcp.getAggregationServerRow(aggregation.id, member.id).config_cipher,
  );
  capture('crud/member-updated', updated);
  relation('crud/member-secret-kept', after.env[0].value === oldMemberSecret);
  relation('crud/member-header-kept', after.headers[0].value === oldHeader);
  relation(
    'crud/member-switched',
    before.command === 'node' && after.command === '' && after.cwd === '',
  );
  relation(
    'crud/member-direct-disabled',
    Object.hasOwn(member, 'directEnabled') === false &&
      Object.hasOwn(updated, 'directEnabled') === false,
  );
  relation(
    'crud/member-normalized-direct-disabled',
    normalize(
      {},
      {
        row: mcp.getAggregationServerRow(aggregation.id, member.id),
        config: after,
      },
      { kind: 'member' },
    ).value.directEnabled === false,
  );
});

test('纯函数与临时库 CRUD 零 fetch/DNS/spawn；公共列表不暴露秘密值', () => {
  assert.deepEqual(ioAttempts, { fetch: 0, dns: 0, spawn: 0 });
  for (const row of mcp.listMcpResources()) {
    relation('hygiene/public-resource-shape', !Object.hasOwn(row, 'config_cipher'));
    relation('hygiene/public-env-count', row.envCount === row.envKeys.length);
    relation('hygiene/public-header-count', row.headerCount === row.headerKeys.length);
  }
});

test('AC-01 使用的安全快照 ID 与 fixture 一一对应', () => {
  assertCapturesComplete('a');
  assertCapturesComplete('b');
  assertCapturesComplete('crud/');
});
