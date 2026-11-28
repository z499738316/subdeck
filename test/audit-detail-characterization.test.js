/*
 * S4-16 C1：全审计对象完整 JSON、键序、AI Key 状态与安全投影。
 * 只调用 src/audit-detail.js 的 base 公共入口，不导入未来私有实现。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregate,
  aiConfig,
  aiResource,
  assertSnapshotsComplete,
  audit,
  captureDetail,
  captureValue,
  closeAuditWorld,
  collectSecrets,
  isSyntheticSecret,
  notification,
  resource,
  secret,
  seedResource,
  sensitiveUrl,
  subscription,
  version,
} from './helpers/s416-audit-detail.js';

const {
  aggregateCreateAudit,
  aggregateDeleteAudit,
  aggregateToggleAudit,
  aggregateUpdateAudit,
  buildAuditDetail,
  credentialsUpdateAudit,
  maskHost,
  maskHostList,
  maskUrl,
  notificationCreateAudit,
  notificationDeleteAudit,
  notificationToggleAudit,
  notificationUpdateAudit,
  resourceCreateAudit,
  resourceDeleteAudit,
  resourceDuplicateAudit,
  resourceImportAudit,
  resourceRestoreAudit,
  resourceSyncAudit,
  resourceUpdateAudit,
  settingsUpdateAudit,
  setupAudit,
  subscriptionCreateAudit,
  subscriptionDeleteAudit,
  subscriptionToggleAudit,
  subscriptionUpdateAudit,
} = audit;

const kinds = ['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw', 'ai_model'];

function configRedactor(_path, text) {
  if (_path.includes('typeConfig') || _path.includes('limits')) {
    return `[s416-base-config:${text.length}]`;
  }
  return '[s416-base-text]';
}

function resourceKind(kind, index = 0, overrides = {}) {
  return resource({
    id: 100 + index,
    name: `s416-${kind}-${index}`,
    slug: `s416-${kind}-${index}`,
    kind,
    ruleType: kind === 'rules' ? (index % 2 ? 'replacerule' : 'proxy') : '',
    behavior: kind === 'rules' ? 'classical' : '',
    format: kind === 'rules' ? 'text' : '',
    description: `s416-${kind}-description`,
    sourceUrl: `https://s416-${kind}.example.test/source/${secret(`${kind}-${index}`)}`,
    accessToken: secret(`${kind}-access-${index}`),
    content: kind === 'ai_model' ? '' : `s416-${kind}-content-${index}`,
    ai: kind === 'ai_model' ? aiConfig({ hasKey: index % 2 === 0 }) : null,
    ...overrides,
  });
}

function aggregateKind(kind, index = 0, overrides = {}) {
  return aggregate({
    id: 200 + index,
    name: `s416-${kind}-${index}`,
    slug: `s416-${kind}-${index}`,
    kind,
    collection: kind === 'substore' ? 's416-collection' : '',
    accessToken: secret(`${kind}-aggregate-${index}`),
    config: kind === 'substore' ? { subscriptions: ['s416-sub-a', 's416-sub-b'] } : {},
    options:
      kind === 'substore' ? { mixedPort: 7890, allowLan: false, ipv6: true, dns: 'system' } : {},
    ...overrides,
  });
}

test.after(() => {
  assertSnapshotsComplete(['c0', 'r', 'a', 'g', 's', 'n', 'x']);
  closeAuditWorld();
});

test('C0 公共导出、常量、空输入和非法清洗形状', () => {
  captureValue(
    'c0/exports',
    Object.entries(audit)
      .map(([name, value]) => ({
        name,
        type: typeof value,
        arity: typeof value === 'function' ? value.length : null,
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  );
  captureValue('c0/constants', {
    version: audit.AUDIT_DETAIL_VERSION,
    max: audit.AUDIT_DETAIL_MAX,
    budget: audit.AUDIT_DETAIL_BUDGET,
  });
  const empty = [
    ['c0/empty-default', buildAuditDetail()],
    ['c0/empty-invalid', buildAuditDetail({ changes: {}, content: 'invalid', extra: [] })],
    [
      'c0/invalid-entries',
      buildAuditDetail({
        summary: 's416-summary',
        snapshot: true,
        changes: [
          null,
          [],
          {},
          { field: 's416-field', from: null, to: {} },
          { field: 's416-secret-field', secret: true, from: secret('c0'), change: 'invalid' },
        ],
        extra: {
          'invalid-key': secret('extra'),
          validString: 's416-extra',
          validArray: ['s416-array-a', null, {}],
          validNull: null,
        },
      }),
    ],
    ['c0/empty-settings', settingsUpdateAudit()],
    ['c0/empty-credentials', credentialsUpdateAudit()],
    ['c0/empty-setup', setupAudit()],
  ];
  for (const [id, detail] of empty)
    captureDetail(id, detail, [], { redact: () => '[s416-redacted-input]' });
});

test('R1 六类资源创建/删除完整快照', () => {
  for (const [index, kind] of kinds.entries()) {
    const item = resourceKind(kind, index);
    captureDetail(
      `r1/${kind}-create`,
      resourceCreateAudit(item, { version: version({ versionNo: 1 }) }),
      [item],
    );
    captureDetail(
      `r1/${kind}-delete`,
      resourceDeleteAudit(item, {
        versionMeta: { versionNo: 3, contentBytes: 42, contentHash: 'deadbeef01234567' },
      }),
      [item],
    );
    const empty = resource({ id: index + 1, kind, ai: kind === 'ai_model' ? aiConfig() : null });
    captureDetail(`r1/${kind}-create-empty`, resourceCreateAudit(empty), [empty]);
    captureDetail(`r1/${kind}-delete-empty`, resourceDeleteAudit(empty), [empty]);
  }
  const legado = resource({ kind: 'rules', ruleType: 'tocrule', name: 's416-legado-rule' });
  captureDetail('r1/rules-legado-create', resourceCreateAudit(legado), [legado]);
});

test('R2 六类资源无变化/典型更新与非法资源归一', () => {
  for (const [index, kind] of kinds.entries()) {
    const before = resourceKind(kind, index);
    captureDetail(`r2/${kind}-unchanged`, resourceUpdateAudit(before, { ...before }), [before]);
    const after = {
      ...before,
      name: `s416-${kind}-${index}-new`,
      slug: `s416-${kind}-${index}-new`,
      description: `s416-${kind}-description-new`,
      interval: 3600,
      enabled: false,
      sourceUrl: `https://s416-${kind}-new.example.test/path/${secret(`${kind}-${index}-new`)}`,
      sourceAutoUpdate: false,
      sourceInterval: 60,
      accessToken: '',
      content: kind === 'ai_model' ? '' : `s416-${kind}-content-${index}-new`,
      behavior: kind === 'rules' ? 'domain' : '',
      format: kind === 'rules' ? 'yaml' : '',
      ai: kind === 'ai_model' ? { ...before.ai, model: 's416-model-new', hasKey: true } : null,
    };
    captureDetail(
      `r2/${kind}-changed`,
      resourceUpdateAudit(before, after, {
        version: version(),
        aiKeyStatus: 'updated',
        aiKeyChanged: true,
      }),
      [before, after],
    );
    captureDetail(
      `r2/${kind}-content-unchanged`,
      resourceUpdateAudit(before, {
        ...after,
        content: before.content,
        sourceUrl: before.sourceUrl,
      }),
      [before, after],
    );
  }
  captureDetail('r2/null-resources', resourceUpdateAudit(null, {}));
  captureDetail(
    'r2/non-string-content',
    resourceUpdateAudit(
      resource({ content: { invalid: true } }),
      resource({ content: ['changed'] }),
    ),
  );
  captureDetail(
    'r2/abnormal-version',
    resourceUpdateAudit(resource({ content: 'a' }), resource({ content: 'bb' }), {
      version: {
        versionNo: 0,
        contentBytes: -1,
        contentHash: 'not-a-hash',
        summary: { changedFields: 'invalid', bytesDelta: 'invalid' },
      },
    }),
  );
});

function captureResourceLifecycle(kind) {
  const source = resourceKind(kind, 1);
  const created = {
    ...source,
    id: 88,
    name: `s416-${kind}-copy`,
    accessToken: kind === 'raw' ? secret('copy-raw') : '',
  };
  captureDetail(
    `r3/${kind}-duplicate`,
    resourceDuplicateAudit(created, source, { version: version() }),
    [created, source],
  );
  const noToken = {
    ...created,
    accessToken: '',
    ai: created.ai ? { ...created.ai, hasKey: false } : null,
  };
  captureDetail(
    `r3/${kind}-duplicate-empty`,
    resourceDuplicateAudit(noToken, {
      ...source,
      accessToken: '',
      ai: source.ai ? { ...source.ai, hasKey: false } : null,
    }),
    [noToken],
  );
  const restored = {
    ...source,
    enabled: false,
    content: kind === 'ai_model' ? '' : 's416-restored',
    ai: source.ai
      ? { ...source.ai, model: 's416-restored-model', hasKey: !source.ai.hasKey }
      : null,
  };
  captureDetail(
    `r3/${kind}-restore`,
    resourceRestoreAudit(source, restored, {
      version: version({ versionNo: 3, restoredFromVersionNo: 1 }),
    }),
    [source],
  );
  captureDetail(
    `r3/${kind}-sync`,
    resourceSyncAudit(
      source,
      { ...source, content: kind === 'ai_model' ? '' : 's416-synced' },
      { version: version({ versionNo: 4 }) },
    ),
    [source],
  );
  captureDetail(`r3/${kind}-sync-no-version`, resourceSyncAudit(source, source), [source]);
}

test('R3 复制/导入/恢复/同步的来源、版本与空内容', () => {
  for (const kind of ['rules', 'raw', 'ai_model']) captureResourceLifecycle(kind);
  for (const [id, result, sourceUrl] of [
    ['rules-proxy', { kind: 'rules', ruleType: 'proxy', bytes: 1234 }, sensitiveUrl('import')],
    ['rules-none', { kind: 'rules', bytes: 0 }, 'not-a-url'],
    ['raw', { kind: 'raw', bytes: 32 }, 'https://s416-import.example.test/path'],
    ['invalid', null, ''],
  ]) {
    captureDetail(`r3/import-${id}`, resourceImportAudit(result, { sourceUrl }), [{ sourceUrl }]);
  }
});

test('R4 公共 URL 掩码与同掩码/非法 URL 降级', () => {
  const urls = [
    ['https-userinfo', sensitiveUrl('url', 's416-url-host.example.test')],
    [
      'http-uppercase',
      'HTTP://s416-user:s416-password@s416-upper.example.test/path?secret=1#fragment',
    ],
    ['long-path', `https://s416-long.example.test/a/${'A'.repeat(24)}/b/${'b'.repeat(23)}`],
    ['file', 'file:///s416-private-file'],
    ['invalid', 'https://s416-invalid host/path?secret=1'],
    ['empty', ''],
  ];
  captureValue(
    'r4/url-masks',
    urls.map(([id, value]) => ({
      id,
      mask: maskUrl(value),
      host: maskHost(value),
      hosts: maskHostList(value),
    })),
    { safeUrls: true },
  );
  captureValue(
    'r4/host-list',
    maskHostList(
      [
        'https://s416-a.example.test/one?secret=1',
        'https://s416-b.example.test:8443/two#secret',
        'https://s416-a.example.test/three',
        'not-a-url',
        'https://s416-c.example.test/four',
        'https://s416-d.example.test/five',
        'https://s416-e.example.test/six',
        'https://s416-f.example.test/seven',
      ].join('\n'),
    ),
  );
  const before = resource({ sourceUrl: sensitiveUrl('same-a') });
  const after = resource({ sourceUrl: sensitiveUrl('same-b') });
  captureDetail('r4/same-mask', resourceUpdateAudit(before, after), [before, after]);
  captureDetail(
    'r4/unmaskable',
    resourceUpdateAudit(before, { ...before, sourceUrl: 'file:///s416-private' }),
    [before],
  );
});

test('R5 书源 JSON/对象/raw/非法请求头仅记录键或状态', () => {
  const sources = {
    json: JSON.stringify([
      {
        name: 's416-book',
        header: JSON.stringify({
          Authorization: secret('header-one'),
          'X-s416': secret('header-two'),
        }),
      },
    ]),
    object: JSON.stringify([
      {
        name: 's416-book',
        header: { Authorization: secret('header-three'), 'X-s416': secret('header-two') },
      },
    ]),
    changed: JSON.stringify([
      {
        name: 's416-book',
        header: { Authorization: secret('header-new'), 'X-s416': secret('header-two') },
      },
    ]),
    renamed: JSON.stringify([
      { name: 's416-book', header: { 'X-s416-new': secret('header-new') } },
    ]),
    multiple: JSON.stringify([
      { header: { 'X-s416-b': secret('header-b') } },
      { header: { 'X-s416-a': secret('header-a') } },
    ]),
    raw: JSON.stringify([{ header: `Authorization: ${secret('header-raw')}` }]),
    badHeader: JSON.stringify([{ header: '{invalid' }]),
    notArray: JSON.stringify({ header: { Authorization: secret('header-object') } }),
    badJson: '{s416-invalid',
  };
  for (const [id, from, to] of [
    ['json-to-object', 'json', 'object'],
    ['value-only', 'object', 'changed'],
    ['renamed', 'object', 'renamed'],
    ['raw-to-bad', 'raw', 'badHeader'],
    ['multiple-to-changed', 'multiple', 'changed'],
    ['bad-to-not-array', 'badJson', 'notArray'],
  ]) {
    const before = resource({ kind: 'legado_book_source', content: sources[from] });
    const after = resource({ kind: 'legado_book_source', content: sources[to] });
    captureDetail(`r5/${id}`, resourceUpdateAudit(before, after, { version: version() }), [
      before,
      after,
    ]);
  }
  captureDetail(
    'r5/same-signature',
    resourceUpdateAudit(
      resource({ kind: 'legado_book_source', content: sources.json }),
      resource({ kind: 'legado_book_source', content: sources.object }),
    ),
    [sources],
  );
});

test('A1 AI 全字段、六计费单位与空状态', () => {
  for (const [index, unit] of [
    'tokens',
    'characters',
    'audio_seconds',
    'images',
    'video_seconds',
    'requests',
  ].entries()) {
    const item = aiResource({
      id: 300 + index,
      name: `s416-ai-${unit}`,
      ai: aiConfig({
        modelType: 'tts',
        capabilities: ['text', 'audio_out', 'voice_clone', 's416-custom'],
        typeConfig: {
          voices: ['s416-voice-a', 's416-voice-b'],
          strictVoices: false,
          nested: { safe: 's416-nested' },
          nullValue: null,
        },
        limits: { contextWindow: 8192, unknownLimit: ['s416-limit'] },
        pricing: {
          ...aiConfig().pricing,
          mode: 'per_unit',
          unit,
          unitSize: index + 1,
          unitPrice: 0.25,
          expression: '',
        },
        hasKey: index % 2 === 0,
      }),
    });
    captureDetail(`a1/${unit}`, resourceCreateAudit(item), [item], {
      allowedMarkers: [...collectSecrets(item)].filter(
        (marker) => isSyntheticSecret(marker) && !marker.includes('private'),
      ),
      redact: configRedactor,
    });
  }
  for (const [id, ai] of [
    ['null', null],
    [
      'no-key',
      aiConfig({ pricing: { mode: 'per_request', request: 1, multiplier: 1, configured: false } }),
    ],
    [
      'with-key',
      aiConfig({
        hasKey: true,
        pricing: { mode: 'expression', expression: 'fixed(0.01)', multiplier: 1 },
      }),
    ],
  ]) {
    const item = aiResource({ ai });
    captureDetail(`a1/${id}-create`, resourceCreateAudit(item), [item]);
    captureDetail(`a1/${id}-delete`, resourceDeleteAudit(item), [item]);
  }
});

test('A1b 单行多映射展示「上游名 → 对外名」，不含行能力/typeConfig/upstream', () => {
  const item = aiResource({
    id: 340,
    name: 's416-ai-multi-mapping',
    ai: aiConfig({
      model: 'up-embed',
      models: [
        {
          model: 'up-embed',
          mappings: ['alias-a', 'alias-b'],
          enabled: true,
          type: 'embedding',
          endpoints: [
            { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
          ],
          pricing: {
            mode: 'per_unit',
            unit: 'tokens',
            unitSize: 1000000,
            unitPrice: 0.02,
            multiplier: 1,
            configured: true,
          },
        },
      ],
    }),
  });
  const detail = captureDetail('a1/multi-mapping-row-price', resourceCreateAudit(item), [item]);
  const modelsChange = detail.changes.find((change) => change.field === 'ai.models');
  assert.ok(modelsChange, '有模型行即展示模型列表');
  assert.equal(modelsChange.to, '1 个：up-embed → alias-a/alias-b（Embeddings）（行价）');
  const modelsText = JSON.stringify(modelsChange);
  assert.equal(modelsText.includes('upstream'), false);
  assert.equal(modelsText.includes('capabilities'), false);
  assert.equal(modelsText.includes('typeConfig'), false);
  assert.equal(modelsText.includes('0.02'), false, '审计只标行价状态，不输出价格明细');
});

test('A2 aiKeyStatus 与 aiKeyChanged 独立组合及位置', () => {
  const before = aiResource({ ai: aiConfig({ hasKey: false }) });
  const after = aiResource({ ai: aiConfig({ hasKey: true }) });
  for (const hasBefore of [false, true]) {
    for (const hasAfter of [false, true]) {
      for (const status of ['', 'invalid', 'set', 'updated', 'cleared', 'copied']) {
        for (const requested of [false, true]) {
          const id = `a2/${Number(hasBefore)}${Number(hasAfter)}-${status || 'empty'}-${Number(requested)}`;
          const first = aiResource({ ai: aiConfig({ hasKey: hasBefore }) });
          const second = aiResource({ ai: aiConfig({ hasKey: hasAfter }) });
          captureDetail(
            id,
            resourceUpdateAudit(first, second, { aiKeyStatus: status, aiKeyChanged: requested }),
            [first, second],
          );
        }
      }
    }
  }
  captureDetail(
    'a2/retain-empty',
    resourceUpdateAudit(before, after, { aiKeyStatus: '', aiKeyChanged: false }),
    [before, after],
  );
});

test('A3 创建/复制/恢复 Key 状态不凭 hasKey 猜测', () => {
  for (const hasKey of [false, true]) {
    const source = aiResource({ ai: aiConfig({ hasKey }) });
    const created = aiResource({
      id: 333,
      name: `s416-ai-copy-${hasKey}`,
      ai: aiConfig({ hasKey }),
    });
    captureDetail(`a3/create-${hasKey}`, resourceCreateAudit(source), [source]);
    captureDetail(`a3/duplicate-${hasKey}`, resourceDuplicateAudit(created, source), [
      source,
      created,
    ]);
    captureDetail(
      `a3/restore-${hasKey}`,
      resourceRestoreAudit(
        source,
        aiResource({ ai: aiConfig({ hasKey: !hasKey, model: 's416-ai-restored' }) }),
        { version: version() },
      ),
      [source],
    );
  }
});

function aiFullUpdateResource() {
  return aiResource({
    ai: aiConfig({
      protocol: 'anthropic',
      baseUrl: 'https://s416-ai-new.example.test/v2',
      model: 's416-model-new',
      modelType: 'embedding',
      capabilities: ['text'],
      typeConfig: { dimensions: 32 },
      limits: { maxOutputTokens: 1024 },
      auth: 'none',
      thinkingPolicy: 'disabled',
      allowPrivate: true,
      endpoints: ['embeddings'],
      hasKey: false,
      pricing: {
        mode: 'per_request',
        expression: '',
        input: 10,
        output: 20,
        cacheWrite: 30,
        cacheRead: 40,
        request: 50,
        multiplier: 2,
        unit: 'requests',
        unitSize: 2,
        unitPrice: 0.5,
        configured: false,
      },
    }),
  });
}

test('A4 AI 全字段更新、重排集合及同掩码 URL', () => {
  const before = aiResource({ ai: aiConfig({ hasKey: true }) });
  const after = aiFullUpdateResource();
  captureDetail(
    'a4/all-fields',
    resourceUpdateAudit(before, after, { aiKeyStatus: 'cleared', aiKeyChanged: true }),
    [before, after],
  );
  captureDetail('a4/unchanged', resourceUpdateAudit(before, { ...before, ai: { ...before.ai } }), [
    before,
  ]);
  captureDetail(
    'a4/reordered',
    resourceUpdateAudit(
      before,
      aiResource({
        ai: {
          ...before.ai,
          capabilities: [...before.ai.capabilities].reverse(),
          endpoints: [...before.ai.endpoints].reverse(),
        },
      }),
    ),
    [before],
  );
  const maskedAfter = aiResource({
    ai: { ...before.ai, baseUrl: sensitiveUrl('ai-url', 's416-ai.example.test') },
  });
  captureDetail('a4/same-mask', resourceUpdateAudit(before, maskedAfter), [before, maskedAfter]);
  captureDetail(
    'a4/missing-ai-pricing',
    resourceUpdateAudit(aiResource(), aiResource({ ai: { ...aiConfig(), pricing: undefined } })),
  );
  captureDetail('a4/missing-ai', resourceUpdateAudit(aiResource(), aiResource({ ai: null })));
});

test('A4b 单行多映射变化展示模型列表（不新增能力/typeConfig/upstream 行）', () => {
  const row = (mappings) => ({
    model: 'up-base',
    mappings,
    enabled: true,
    type: 'chat',
    endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
  });
  const before = aiResource({ ai: aiConfig({ models: [row(['alias-a'])] }) });
  const after = aiResource({ ai: aiConfig({ models: [row(['alias-a', 'alias-b'])] }) });
  const detail = captureDetail('a4/mappings-only', resourceUpdateAudit(before, after), [
    before,
    after,
  ]);
  const modelsChange = detail.changes.find((change) => change.field === 'ai.models');
  assert.ok(modelsChange, '单行多映射变化也必须展示');
  assert.equal(modelsChange.from, '1 个：up-base → alias-a（Chat）（未计费）');
  assert.equal(modelsChange.to, '1 个：up-base → alias-a/alias-b（Chat）（未计费）');
  assert.equal(
    detail.changes.some((change) => change.field === 'ai.capabilities'),
    false,
  );
  assert.equal(
    detail.changes.some((change) => change.field === 'ai.typeConfig'),
    false,
  );
  const payload = JSON.stringify(detail);
  assert.equal(payload.includes('"upstream"'), false);
});

test('A5 typeConfig/limits 通用对象只刻画 base 文本序列化', () => {
  const shapes = [
    [
      'plain',
      {
        typeConfig: { dimensions: 512, customFlag: true },
        limits: { contextWindow: 1024, nested: { safe: 's416-safe' } },
      },
    ],
    ['array', { typeConfig: ['s416-array'], limits: ['s416-limit-array'] }],
    ['string', { typeConfig: secret('type-string'), limits: 42 }],
    ['null', { typeConfig: null, limits: null }],
    [
      'nested-sensitive',
      {
        typeConfig: {
          customSecret: secret('type-sensitive'),
          nested: { apiKey: secret('type-nested') },
          list: [secret('type-list'), true, null],
        },
        limits: {
          password: secret('limits-sensitive'),
          nested: [{ authorization: secret('limits-nested') }],
        },
      },
    ],
  ];
  for (const [id, config] of shapes) {
    const before = aiResource({ ai: aiConfig({ typeConfig: {}, limits: {} }) });
    const after = aiResource({ ai: aiConfig(config) });
    captureDetail(`a5/${id}-create`, resourceCreateAudit(after), [after], {
      allowedMarkers: Object.keys(collectAllowed(config)),
      redact: configRedactor,
    });
    captureDetail(`a5/${id}-update`, resourceUpdateAudit(before, after), [before, after], {
      allowedMarkers: Object.keys(collectAllowed(config)),
      redact: configRedactor,
    });
  }
  const circular = {};
  circular.self = circular;
  const bigint = { typeConfig: { bad: 1n }, limits: { bad: 1n } };
  captureDetail(
    'a5/circular',
    resourceCreateAudit(aiResource({ ai: aiConfig({ typeConfig: circular, limits: circular }) })),
  );
  captureDetail('a5/unserializable', resourceCreateAudit(aiResource({ ai: aiConfig(bigint) })));
});

function collectAllowed(value, found = {}) {
  if (Array.isArray(value)) {
    for (const item of value) collectAllowed(item, found);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectAllowed(item, found);
  } else if (typeof value === 'string' && value.includes('s416-')) {
    found[value] = true;
  }
  return found;
}

test('A6 AI 聚合场景、模型成员、默认/非法权重和缺失名称', () => {
  const first = seedResource({ kind: 'ai_model', ai: aiConfig() });
  const second = seedResource({ kind: 'ai_model', ai: aiConfig() });
  const base = aggregateKind('ai', 0, {
    config: {
      scene: 'chat',
      modelIds: [first.id, second.id, 99999, first.id, 'bad'],
      strategy: 'first',
      failover: true,
      modelWeights: { [first.id]: 30, [second.id]: 0 },
      apiKey: secret('aggregate-ai-key'),
      baseUrl: sensitiveUrl('aggregate-ai-url'),
    },
  });
  captureDetail('a6/create', aggregateCreateAudit(base), [base]);
  const changed = aggregateKind('ai', 1, {
    config: {
      scene: 'embedding',
      modelIds: [second.id, 99998],
      strategy: 'weighted',
      failover: false,
      modelWeights: { [second.id]: 50, 99998: 101 },
    },
  });
  captureDetail('a6/update', aggregateUpdateAudit(base, changed), [base, changed]);
  captureDetail(
    'a6/legacy',
    aggregateCreateAudit(aggregateKind('ai', 2, { config: { modelIds: [first.id] } })),
  );
  captureDetail(
    'a6/empty-invalid',
    aggregateCreateAudit(
      aggregateKind('ai', 3, { config: { modelIds: 'invalid', modelWeights: [] } }),
    ),
  );
});

test('G1 六类聚合创建/删除完整安全快照', () => {
  const member = seedResource();
  const tvMember = seedResource({ kind: 'tvbox_json' });
  const cases = [
    aggregateKind('substore', 0),
    aggregateKind('rules', 1, {
      ruleIds: [member.id, 99999],
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    }),
    aggregateKind('tvbox', 2, {
      config: {
        sources: [{ name: 's416-tv-name' }, { url: sensitiveUrl('tvbox') }],
        customResourceIds: [tvMember.id, 'bad', 99998],
      },
    }),
    aggregateKind('ai', 3, {
      config: {
        scene: 'chat',
        strategy: 'weighted',
        failover: true,
        modelIds: [member.id],
        modelWeights: { [member.id]: 10 },
      },
    }),
    aggregateKind('book_source', 4, {
      config: { mode: 'selected', healthFilter: 'reachable', resourceIds: [member.id] },
    }),
    aggregateKind('profile', 5),
  ];
  for (const item of cases) {
    captureDetail(`g1/${item.kind}-create`, aggregateCreateAudit(item), [item]);
    captureDetail(`g1/${item.kind}-delete`, aggregateDeleteAudit(item), [item]);
    const empty = aggregate({ id: item.id, kind: item.kind });
    captureDetail(`g1/${item.kind}-empty`, aggregateCreateAudit(empty), [empty]);
  }
});

test('G2 六类聚合更新/启停与未知类型', () => {
  const member = seedResource();
  const other = seedResource();
  const beforeCases = [
    aggregateKind('substore', 0),
    aggregateKind('rules', 1, {
      ruleIds: [member.id],
      config: { behavior: 'classical', format: 'text' },
    }),
    aggregateKind('tvbox', 2, {
      config: { sources: [{ name: 's416-tv-name' }], customResourceIds: [member.id] },
    }),
    aggregateKind('ai', 3, {
      config: {
        scene: 'chat',
        strategy: 'first',
        failover: true,
        modelIds: [member.id],
        modelWeights: { [member.id]: 10 },
      },
    }),
    aggregateKind('book_source', 4, {
      config: { mode: 'all', healthFilter: 'all', resourceIds: [member.id] },
    }),
    aggregateKind('profile', 5),
  ];
  for (const before of beforeCases) {
    const after = {
      ...before,
      name: `${before.name}-new`,
      slug: `${before.slug}-new`,
      enabled: false,
      collection: before.kind === 'substore' ? 's416-collection-new' : '',
      accessToken: '',
      ruleIds: [other.id],
      config: updatedAggregateConfig(before, other.id),
      options:
        before.kind === 'substore'
          ? { mixedPort: 7891, allowLan: true, ipv6: false, dns: 'fake' }
          : {},
    };
    captureDetail(`g2/${before.kind}-update`, aggregateUpdateAudit(before, after), [before, after]);
    captureDetail(`g2/${before.kind}-unchanged`, aggregateUpdateAudit(before, { ...before }), [
      before,
    ]);
    captureDetail(`g2/${before.kind}-toggle`, aggregateToggleAudit(before, after), [before, after]);
  }
  captureDetail(
    'g2/unknown',
    aggregateUpdateAudit(
      aggregate({ kind: 'unknown' }),
      aggregate({ kind: 'unknown', config: { subscriptions: ['s416-hidden'] } }),
    ),
  );
});

function updatedAggregateConfig(before, memberId) {
  if (before.kind === 'substore') return { subscriptions: ['s416-sub-b', 's416-sub-c'] };
  if (before.kind === 'rules') return { behavior: 'domain', format: 'yaml' };
  if (before.kind === 'tvbox')
    return {
      sources: [{ url: 'https://s416-tv-new.example.test/path?secret=1' }],
      customResourceIds: [memberId],
    };
  if (before.kind === 'ai')
    return {
      scene: 'embedding',
      strategy: 'weighted',
      failover: false,
      modelIds: [memberId],
      modelWeights: { [memberId]: 20 },
    };
  if (before.kind === 'book_source')
    return { mode: 'selected', healthFilter: 'reachable', resourceIds: [memberId] };
  return { hidden: secret('unknown-aggregate') };
}

function captureLargeMemberBatch() {
  const members = Array.from({ length: 401 }, () => seedResource());
  const ids = members.map((item) => item.id);
  captureDetail(
    'g3/401-members',
    aggregateCreateAudit(aggregateKind('rules', 1, { ruleIds: ids, config: {} })),
    [],
    { redact: () => '[s416-member]' },
  );
}

test('G3 缺失/非法/重复/400+ 成员名称和 20 项截断', () => {
  captureLargeMemberBatch();
  const names = Array.from({ length: 24 }, (_, index) => `s416-sub-${index}`);
  const before = aggregateKind('substore', 0, { config: { subscriptions: names.slice(0, 22) } });
  const after = aggregateKind('substore', 0, { config: { subscriptions: names.slice(2) } });
  captureDetail('g3/truncated-diff', aggregateUpdateAudit(before, after));
  for (const [id, value] of [
    ['missing', undefined],
    ['null', null],
    ['object', {}],
    ['duplicates', [1, '1', 0, -1, 'bad', null, { name: 's416-object-name' }]],
  ]) {
    const item = aggregateKind('rules', 1, { ruleIds: value });
    captureDetail(`g3/${id}`, aggregateCreateAudit(item), [item]);
  }
  const missing = aggregateKind('rules', 1, { ruleIds: [99997, 'bad', 0, -1, 99997] });
  captureDetail('g3/missing-name-fallback', aggregateCreateAudit(missing), [missing]);
  const invalidTv = aggregateKind('tvbox', 1, {
    config: {
      sources: [{ url: 'not-a-url' }, 's416-string-source', { name: '' }],
      customResourceIds: 'bad',
    },
  });
  captureDetail('g3/tv-invalid', aggregateCreateAudit(invalidTv), [invalidTv]);
});

function subscriptionLifecycle(id, source) {
  const item = subscription({
    source,
    url:
      source === 'local' || (source === undefined && id === 'inferred-local')
        ? ''
        : `https://s416-${id}.example.test/a?token=${secret(`sub-${id}`)}\nhttps://s416-${id}-b.example.test/b#fragment`,
    'display-name': 's416-display-alias',
    displayName: undefined,
    ua: secret(`sub-ua-${id}`),
    subUserinfo: secret(`sub-info-${id}`),
    content: secret(`sub-content-${id}`),
    tag: Array.from({ length: 12 }, (_, index) => `s416-tag-${index}`),
    process: [{ type: 'script', body: secret(`sub-process-${id}`) }],
  });
  captureDetail(
    `s1/${id}-create`,
    subscriptionCreateAudit(item, { enabled: true, hasAccessToken: true }),
    [item],
  );
  captureDetail(
    `s1/${id}-delete`,
    subscriptionDeleteAudit(item, { enabled: false, hasAccessToken: true }),
    [item],
  );
}

function changedSubscription() {
  return subscription({
    name: 's416-subscription-new',
    displayName: 's416-display-new',
    remark: 's416-remark-new',
    source: 'local',
    url: '',
    ua: '',
    subUserinfo: secret('sub-info-after'),
    noCache: true,
    noFlow: true,
    mergeSources: 'localFirst',
    tag: ['s416-tag-new'],
    process: [{ type: 'script' }],
    content: secret('sub-body-after'),
  });
}

test('S1/S2 订阅全域创建/删除/更新/启停及秘密状态', () => {
  for (const [id, source] of [
    ['remote', 'remote'],
    ['local', 'local'],
    ['inferred-remote', ''],
    ['inferred-local', undefined],
  ]) {
    subscriptionLifecycle(id, source);
  }
  const before = subscription({
    ua: secret('sub-ua-before'),
    subUserinfo: secret('sub-info-before'),
    content: secret('sub-body-before'),
  });
  const after = changedSubscription();
  captureDetail(
    's2/all-fields',
    subscriptionUpdateAudit(before, after, {
      accessTokenChange: 'set',
      accessTokenRequested: true,
    }),
    [before, after],
  );
  captureDetail('s2/unchanged', subscriptionUpdateAudit(before, { ...before }), [before]);
  for (const [id, beforeUrl, afterUrl] of [
    [
      'same-host',
      'https://s416-same.example.test/a?secret=1',
      'https://s416-same.example.test/b?secret=2',
    ],
    [
      'different-host',
      'https://s416-old.example.test/a?secret=1',
      'https://s416-new.example.test/b?secret=2',
    ],
    ['cleared', 'https://s416-old.example.test/a?secret=1', ''],
    ['invalid', 'not-a-url', 'https://s416-new.example.test/b?secret=2'],
  ]) {
    const first = subscription({ url: beforeUrl });
    const second = subscription({ url: afterUrl });
    captureDetail(`s2/${id}`, subscriptionUpdateAudit(first, second), [first, second]);
  }
  for (const [id, status] of [
    ['set', 'set'],
    ['updated', 'updated'],
    ['cleared', 'cleared'],
    ['empty', ''],
    ['invalid', 'copied'],
  ]) {
    captureDetail(
      `s2/token-${id}`,
      subscriptionUpdateAudit(before, before, {
        accessTokenChange: status,
        accessTokenRequested: true,
      }),
      [before],
    );
  }
  captureDetail('s2/toggle', subscriptionToggleAudit('s416-name-not-in-detail', true, false));
});

function changedNotification(secrets) {
  return notification({
    name: 's416-notification-new',
    type: 'pushplus',
    enabled: false,
    events: ['source_sync_failed', 'subscription_threshold'],
    allowPrivate: true,
    configAvailable: false,
    targetMask: 'https://s416-hooks-new.example.test/****',
    targetRaw: sensitiveUrl('notify-new'),
    headerName: 'X-s416-new',
    tokenRaw: '',
    headerValueRaw: secret('notify-header-new'),
    signingSecretRaw: secrets.signingSecretRaw,
    ntfyTokenRaw: secret('notify-ntfy-new'),
    barkKeyRaw: secret('notify-bark-new'),
    gotifyTokenRaw: secret('notify-gotify-new'),
  });
}

test('N1/N2 通知六种秘密、target 四分支及启停', () => {
  const secrets = {
    tokenRaw: secret('notify-token'),
    headerValueRaw: secret('notify-header'),
    signingSecretRaw: secret('notify-sign'),
    ntfyTokenRaw: secret('notify-ntfy'),
    barkKeyRaw: secret('notify-bark'),
    gotifyTokenRaw: secret('notify-gotify'),
  };
  const full = notification({ ...secrets });
  captureDetail('n1/create-all-secrets', notificationCreateAudit(full), [full]);
  captureDetail(
    'n1/create-empty',
    notificationCreateAudit(notification({ targetMask: '', targetRaw: '', headerName: '' })),
  );
  captureDetail('n1/delete-all-secrets', notificationDeleteAudit(full), [full]);
  const changed = changedNotification(secrets);
  captureDetail('n2/all-fields', notificationUpdateAudit(full, changed), [full, changed]);
  captureDetail('n2/unchanged', notificationUpdateAudit(full, { ...full }), [full]);
  for (const [id, targetMask, targetRaw] of [
    ['same-mask', full.targetMask, sensitiveUrl('notify-same-mask')],
    ['missing-after-mask', '', sensitiveUrl('notify-missing-mask')],
    ['cleared', '', ''],
    ['mask-only-change', 'https://s416-mask-new.example.test/****', full.targetRaw],
  ]) {
    const after = notification({ ...full, targetMask, targetRaw });
    captureDetail(`n2/target-${id}`, notificationUpdateAudit(full, after), [full, after]);
  }
  captureDetail('n2/toggle', notificationToggleAudit(full, changed), [full, changed]);
  captureDetail('n2/null', notificationUpdateAudit(null, {}));
});

function settingsPair() {
  const fields = {
    aiBaseUrl: 'https://s416-ai-old.example.test/v1',
    aiModel: 's416-model-old',
    publicBaseUrl: 'https://s416-public-old.example.test',
    icpNumber: 's416-icp-old',
    policeNumber: 's416-police-old',
    aiThinkingOverride: 'auto',
    aiThinkingMode: 'enabled',
    aiThinkingMinMaxTokens: 100,
    logRetentionDays: 90,
    autoEnabled: true,
    intervalHours: 6,
    flowThreshold: 80,
    expireDays: 7,
    bookSourceCheckAutoEnabled: false,
    bookSourceCheckIntervalHours: 24,
    notificationDedupeMinutes: 10,
    versionRetentionCount: 20,
    versionRetentionDays: 30,
  };
  const after = {
    aiBaseUrl: sensitiveUrl('settings-ai'),
    aiModel: 's416-model-new',
    publicBaseUrl: sensitiveUrl('settings-public'),
    icpNumber: 's416-icp-new',
    policeNumber: 's416-police-new',
    aiThinkingOverride: 'disabled',
    aiThinkingMode: 'disabled',
    aiThinkingMinMaxTokens: 200,
    logRetentionDays: 30,
    autoEnabled: false,
    intervalHours: 12,
    flowThreshold: 90,
    expireDays: 5,
    bookSourceCheckAutoEnabled: true,
    bookSourceCheckIntervalHours: 48,
    notificationDedupeMinutes: 20,
    versionRetentionCount: 30,
    versionRetentionDays: 60,
  };
  const input = {
    versionRetentionDays: 60,
    checkAutoEnabled: false,
    aiApiKey: secret('settings-key'),
    publicBaseUrl: after.publicBaseUrl,
    unknownField: secret('settings-unknown'),
  };
  return { fields, after, input };
}

test('X1 设置全字段、输入字段顺序和 AI Key 状态', () => {
  const { fields, after, input } = settingsPair();
  captureDetail(
    'x1/all-fields',
    settingsUpdateAudit(fields, after, {
      input,
      beforeApiKey: secret('settings-key-old'),
      afterApiKey: secret('settings-key'),
    }),
    [fields, after, input],
  );
  captureDetail('x1/unchanged', settingsUpdateAudit(fields, { ...fields }, { input: {} }), [
    fields,
  ]);
  captureDetail(
    'x1/canonical-priority',
    settingsUpdateAudit(
      { ...fields, checkIntervalHours: 6 },
      { ...fields, checkIntervalHours: 24, intervalHours: 48 },
      { input: { checkIntervalHours: 24, intervalHours: 48 } },
    ),
  );
  for (const [id, beforeKey, afterKey, inputKey] of [
    ['missing', '', '', undefined],
    ['same', secret('settings-same'), secret('settings-same'), secret('settings-same')],
    ['set', '', secret('settings-set'), secret('settings-set')],
    ['updated', secret('settings-old'), secret('settings-new'), secret('settings-new')],
    ['cleared', secret('settings-clear'), '', ''],
    ['retain', secret('settings-retain'), secret('settings-retain'), ''],
  ]) {
    captureDetail(
      `x1/key-${id}`,
      settingsUpdateAudit(
        {},
        {},
        {
          input: inputKey === undefined ? {} : { aiApiKey: inputKey },
          beforeApiKey: beforeKey,
          afterApiKey: afterKey,
        },
      ),
      [{ beforeKey, afterKey, inputKey }],
    );
  }
});

test('X2 凭据与初始化仅固定安全摘要', () => {
  for (const [id, value] of [
    [
      'changed',
      { oldUsername: 's416-admin-old', newUsername: 's416-admin-new', passwordChanged: true },
    ],
    ['same', { oldUsername: 's416-admin', newUsername: 's416-admin', passwordChanged: false }],
    ['empty', { oldUsername: '', newUsername: '', passwordChanged: true }],
  ])
    captureDetail(`x2/credentials-${id}`, credentialsUpdateAudit(value));
  captureDetail('x2/setup', setupAudit({ username: 's416-admin' }));
  captureDetail('x2/setup-controls', setupAudit({ username: 's416-\u0000admin\r\nname' }));
});
