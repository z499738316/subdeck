import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AI_ENDPOINT_NAME_MAX,
  AI_MODEL_CONTROL_RE,
  AI_MODEL_ENDPOINT_MAX,
  AI_MODEL_MAX,
  AI_MODEL_NAME_MAX,
  aiBillingScopeForRow,
  aiEffectivePricingForRow,
  aiEndpointCount,
  aiEndpointTypeUnion,
  aiEndpointUnion,
  aiFallbackEndpointsForType,
  aiMappingCount,
  aiModelCount,
  aiModelEnabledTypes,
  aiModelHitRows,
  aiModelMirror,
  aiModelMirrorEndpoints,
  aiModelRows,
  aiModelTypes,
  aiSceneState,
  aiWithRowOverrides,
  matchedMappingOf,
  normalizeAiModelEndpoint,
  normalizeAiModelEndpoints,
  normalizeAiModelEntry,
  parseAiModelsColumn,
  resolveAiModelRow,
} from '../src/shared/ai/models.js';

const aiBase = {
  model: 'glm-4.6',
  modelType: 'chat',
  pricing: { mode: 'usage', configured: true, unit: 'tokens', unitSize: 1000000 },
  endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
};

function aiWith(models: unknown, overrides: Record<string, unknown> = {}) {
  return { ...aiBase, models, ...overrides };
}

test('ai.models 读取：模型=上游名，映射=对外名，保留原始行', () => {
  const ai = aiWith([
    {
      model: ' up-a ',
      mappings: [' alias-a1 ', 'alias-a2'],
      enabled: true,
      type: '',
    },
    { model: 'up-b', mappings: ['alias-b'], enabled: false, type: 'embedding' },
  ]);
  const rows = aiModelRows(ai);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].model, 'up-a');
  assert.deepEqual(rows[0].mappings, ['alias-a1', 'alias-a2']);
  assert.equal(rows[0].mappingCount, 2);
  assert.equal(rows[0].type, '');
  assert.equal(rows[0].typeInherited, true);
  assert.equal(rows[0].effectiveType, 'chat');
  assert.equal(rows[0].pricingSource, 'none');
  // 行无端点：仅旧数据回退资源级兼容子集；不写回 raw
  assert.equal(rows[0].endpointsInherited, true);
  assert.deepEqual(rows[0].endpoints, []);
  assert.deepEqual(rows[0].effectiveEndpoints, [
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
  assert.equal(rows[1].type, 'embedding');
  assert.equal(rows[1].enabled, false);
  // embedding 行与资源级 openai 端点不兼容：回退该类型默认端点
  assert.deepEqual(rows[1].effectiveEndpoints, [
    { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
  ]);
  assert.equal(aiModelCount(ai), 2);
  assert.equal(aiMappingCount(ai), 3);
});

test('ai.models 缺失/损坏回退 ai.model 单行（mappings=[ai.model]）', () => {
  assert.equal(aiModelCount({ model: 'x', modelType: 'chat' }), 1);
  const fallback = aiModelRows({ model: 'x' })[0];
  assert.equal(fallback.model, 'x');
  assert.deepEqual(fallback.mappings, ['x']);
  assert.equal(aiModelMirror({ model: 'x' }), 'x');
  assert.equal(aiModelCount({ model: '', models: [] }), 0);
  assert.equal(aiModelCount({}), 0);
  assert.equal(parseAiModelsColumn('[]'), null);
  assert.equal(parseAiModelsColumn('{bad'), null);
  assert.equal(parseAiModelsColumn(''), null);
  const parsedRows = parseAiModelsColumn('[{"model":"m"}]');
  assert.ok(parsedRows);
  const parsed = parsedRows[0];
  assert.equal(parsed.enabled, true);
  assert.deepEqual(parsed.mappings, ['m']);
});

test('normalizeAiModelEntry：丢弃未知字段、默认映射、旧 upstream 转换', () => {
  assert.deepEqual(normalizeAiModelEntry({ model: ' x ', note: 'n' }), {
    model: 'x',
    mappings: ['x'],
    enabled: true,
    type: '',
    endpoints: [],
  });
  assert.deepEqual(
    normalizeAiModelEntry({ model: 'old-name', upstream: 'up-name', capabilities: ['text'] }),
    {
      model: 'up-name',
      mappings: ['old-name'],
      enabled: true,
      type: '',
      endpoints: [],
    },
  );
  assert.deepEqual(
    normalizeAiModelEntry({ model: 'up', mappings: [' a ', 'a', '', 'b'] }).mappings,
    ['a', 'b'],
  );
  assert.equal(normalizeAiModelEntry({ model: 'x', enabled: false }).enabled, false);
  assert.equal(Object.hasOwn(normalizeAiModelEntry({ model: 'x' }), 'upstream'), false);
  assert.equal(Object.hasOwn(normalizeAiModelEntry({ model: 'x' }), 'capabilities'), false);
  assert.equal(Object.hasOwn(normalizeAiModelEntry({ model: 'x' }), 'typeConfig'), false);
});

test('resolveAiModelRow：映射命中优先、跨类型不兼容、回退首个兼容条目', () => {
  const ai = aiWith([
    { model: 'up-a', mappings: ['alias-a1', 'alias-a2'], type: 'chat' },
    { model: 'up-e', mappings: ['alias-e'], type: 'embedding' },
    { model: 'up-off', mappings: ['alias-off'], type: 'chat', enabled: false },
  ]);
  const chat = resolveAiModelRow(ai, { clientModel: 'alias-a2', types: ['chat'] });
  assert.ok(chat);
  assert.equal(chat.row.model, 'up-a');
  assert.deepEqual(chat.row.mappings, ['alias-a1', 'alias-a2']);
  assert.equal(chat.matched, true);
  assert.equal(chat.compatible, true);

  // 上游名本身不参与客户端匹配
  const upstreamName = resolveAiModelRow(ai, { clientModel: 'up-a', types: ['chat'] });
  assert.ok(upstreamName);
  assert.equal(upstreamName.matched, false);
  assert.equal(upstreamName.row.model, 'up-a');

  const crossType = resolveAiModelRow(ai, { clientModel: 'alias-e', types: ['chat'] });
  assert.ok(crossType);
  assert.equal(crossType.row.model, 'up-e');
  assert.equal(crossType.matched, true);
  assert.equal(crossType.compatible, false);

  const fallback = resolveAiModelRow(ai, { clientModel: 'unknown', types: ['chat'] });
  assert.ok(fallback);
  assert.equal(fallback.row.model, 'up-a');
  assert.equal(fallback.matched, false);
  assert.equal(fallback.compatible, true);

  const disabledHit = resolveAiModelRow(ai, { clientModel: 'alias-off', types: ['chat'] });
  assert.ok(disabledHit);
  assert.equal(disabledHit.row.model, 'up-a');
  assert.equal(disabledHit.matched, false);

  assert.equal(resolveAiModelRow(ai, { clientModel: '', types: ['video'] }), null);
});

test('aiModelHitRows / 匹配名 / 类型与镜像', () => {
  const ai = aiWith([
    { model: 'up-a', mappings: ['a', 'a-alias'], type: 'chat' },
    { model: 'up-b', mappings: ['b'], type: 'embedding' },
    { model: 'up-c', mappings: ['a'], type: 'embedding', enabled: false },
  ]);
  assert.equal(aiModelHitRows(ai, 'a').length, 1);
  assert.equal(aiModelHitRows(ai, ' a ').length, 1);
  assert.equal(aiModelHitRows(ai, 'A').length, 0);
  assert.equal(aiModelHitRows(ai, 'up-a').length, 0);
  assert.deepEqual(aiModelTypes(ai), ['chat', 'embedding']);
  assert.deepEqual(aiModelEnabledTypes(ai), ['chat', 'embedding']);
  assert.equal(aiModelMirror(ai), 'a');
  const row = aiModelRows(ai)[0];
  assert.equal(matchedMappingOf(row, 'a-alias'), 'a-alias');
  assert.equal(matchedMappingOf(row, 'not-a-mapping'), 'a');
  assert.equal(matchedMappingOf(null, 'a'), '');
  const allDisabled = aiWith([{ model: 'up-z', mappings: ['z'], enabled: false }]);
  assert.equal(aiModelMirror(allDisabled), 'z');
});

test('aiSceneState：none / disabled / ready', () => {
  assert.equal(aiSceneState({ model: 'x', modelType: 'chat' }, 'chat'), 'ready');
  assert.equal(aiSceneState({ model: 'x', modelType: 'chat' }, 'embedding'), 'none');
  assert.equal(
    aiSceneState(
      aiWith([{ model: 'e', mappings: ['e'], type: 'embedding', enabled: false }]),
      'embedding',
    ),
    'disabled',
  );
  assert.equal(
    aiSceneState(
      aiWith([
        { model: 'e', mappings: ['e'], type: 'embedding', enabled: false },
        { model: 'e2', mappings: ['e2'], type: 'embedding', enabled: true },
      ]),
      'embedding',
    ),
    'ready',
  );
});

test('aiWithRowOverrides 覆盖上游名与行端点；typeConfig 取资源级旧值', () => {
  const ai = aiWith(
    [
      {
        model: 'row-up',
        mappings: ['row-alias'],
        endpoints: [{ name: 'Chat', type: 'openai', path: '/custom/chat', method: 'GET' }],
      },
    ],
    { modelType: 'chat', typeConfig: { provider: 'openai' } },
  );
  const row = aiModelRows(ai)[0];
  const effective = aiWithRowOverrides(ai, row);
  assert.equal(effective.model, 'row-up');
  assert.deepEqual(effective.typeConfig, { provider: 'openai' });
  assert.deepEqual(effective.endpoints, [
    { name: 'Chat', type: 'openai', path: '/custom/chat', method: 'GET' },
  ]);
  assert.equal(ai.model, 'glm-4.6');
  assert.deepEqual(ai.endpoints, [
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
});

test('端点归一：name 预填、type 去重、名称后缀', () => {
  assert.equal(AI_MODEL_ENDPOINT_MAX, 16);
  assert.deepEqual(
    normalizeAiModelEndpoint({ type: ' openai ', path: ' /v1/chat ', method: 'get' }),
    {
      name: 'Chat',
      type: 'openai',
      path: '/v1/chat',
      method: 'GET',
    },
  );
  assert.equal(normalizeAiModelEndpoint({ type: '', path: '/x' }), null);
  assert.deepEqual(
    normalizeAiModelEndpoints([
      { type: 'openai', path: '/v1/chat/completions' },
      { type: 'OPENAI', path: '/dup' },
      { type: 'anthropic', path: '/v1/messages', method: 'POST' },
    ]),
    [
      { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
      { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
    ],
  );
  // 名称重复自动加后缀，类型仍是去重键
  assert.deepEqual(
    normalizeAiModelEndpoints([
      { name: 'X', type: 'openai', path: '/v1/chat/completions' },
      { name: 'X', type: 'anthropic', path: '/v1/messages' },
    ]).map((item) => item.name),
    ['X', 'X-2'],
  );
});

test('端点默认/回退/镜像/并集', () => {
  const resourceEndpoints = [
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
  ];
  assert.deepEqual(
    aiFallbackEndpointsForType({ endpoints: resourceEndpoints, protocol: 'openai' }, 'embedding'),
    [resourceEndpoints[1]],
  );
  assert.deepEqual(aiFallbackEndpointsForType({ endpoints: [], protocol: 'openai' }, 'chat'), [
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
  assert.deepEqual(aiFallbackEndpointsForType({ endpoints: [], protocol: 'anthropic' }, 'tts'), [
    { name: 'Speech', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
  ]);

  const ai = aiWith([
    {
      model: 'a',
      mappings: ['a'],
      enabled: false,
      endpoints: [{ name: 'Responses', type: 'openai-response', path: '/v1/responses' }],
    },
    {
      model: 'b',
      mappings: ['b'],
      endpoints: [
        { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
        { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
      ],
    },
  ]);
  assert.deepEqual(aiModelMirrorEndpoints(ai), [
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);
  assert.equal(aiEndpointCount(ai), 3);
  assert.deepEqual(aiEndpointTypeUnion(ai), ['openai-response', 'openai', 'anthropic']);
  assert.equal(aiEndpointUnion(ai).length, 3);
  // 全部停用：镜像取第 1 行
  assert.deepEqual(
    aiModelMirrorEndpoints(aiWith([{ model: 'z', mappings: ['z'], enabled: false }])),
    [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
  );
});

test('计费作用域：行 configured=true 计费，未配置行不产生费用', () => {
  const ai = aiWith(
    [
      {
        model: 'chat-a',
        mappings: ['chat-a'],
        type: 'chat',
        pricing: { mode: 'usage', configured: true, unit: 'tokens', unitSize: 500000 },
      },
      { model: 'tts-a', mappings: ['tts-a'], type: 'tts' },
    ],
    {
      modelType: 'chat',
      pricing: { mode: 'per_unit', configured: true, unit: 'tokens', unitSize: 1000000 },
    },
  );
  const rows = aiModelRows(ai);
  const chatScope = aiBillingScopeForRow(ai, rows[0]);
  assert.equal(chatScope.unit, 'tokens');
  assert.equal(chatScope.unitSize, 500000);
  assert.equal(chatScope.usesRowUnit, true);
  assert.equal(chatScope.usesResourceUnit, false);
  const ttsScope = aiBillingScopeForRow(ai, rows[1]);
  assert.equal(ttsScope.unit, 'characters');
  assert.equal(ttsScope.unitSize, 10000);
  assert.equal(ttsScope.usesRowUnit, false);
  assert.equal(ttsScope.usesResourceUnit, false);
  // 未配置行不产生费用：即使资源级旧价 configured=true
  const ttsPricing = aiEffectivePricingForRow(ai, rows[1]);
  assert.equal(ttsPricing.configured, false);
  assert.equal(ttsPricing.unit, 'characters');
  assert.equal(ttsPricing.input, 0);
  assert.equal(ttsPricing.multiplier, 1);
  const chatPricing = aiEffectivePricingForRow(ai, rows[0]);
  assert.equal(chatPricing.configured, true);
  assert.equal(chatPricing.unit, 'tokens');
  assert.equal(chatPricing.unitSize, 500000);
});

test('计费单位：行 unit 为空/不兼容时回退类型默认', () => {
  const ai = aiWith([]);
  const incompatible = aiModelRows(
    aiWith([
      {
        model: 'x',
        mappings: ['x'],
        type: 'embedding',
        pricing: { mode: 'per_unit', configured: true, unit: 'characters', unitSize: 500 },
      },
    ]),
  )[0];
  const scope = aiBillingScopeForRow(ai, incompatible);
  assert.equal(scope.unit, 'tokens');
  assert.equal(scope.unitSize, 500);
  const missingSize = aiModelRows(
    aiWith([
      {
        model: 'y',
        mappings: ['y'],
        type: 'embedding',
        pricing: { mode: 'per_unit', configured: true },
      },
    ]),
  )[0];
  assert.equal(aiBillingScopeForRow(ai, missingSize).unitSize, 1000000);
});

test('上限与名称常量、控制字符正则', () => {
  assert.equal(AI_MODEL_MAX, 50);
  assert.equal(AI_MODEL_NAME_MAX, 200);
  assert.equal(AI_ENDPOINT_NAME_MAX, 200);
  assert.equal(AI_MODEL_CONTROL_RE.test('a\nb'), true);
  assert.equal(AI_MODEL_CONTROL_RE.test('正常-alias_1'), false);
});
