import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveTargetsFromLegacyConfig,
  normalizeTarget,
  resolveTargetRow,
  targetKeyOf,
} from '../src/shared/ai/aggregate-targets.js';
import { normalizeAi } from '../src/modules/b3b/aggregates/normalize/ai.js';
import {
  buildChatCandidates,
  buildNonChatCandidates,
} from '../src/modules/ai-gateway/routing/target-candidates.js';
import type { NormalizeContext } from '../src/modules/b3b/aggregates/normalize/common.js';

/*
 * 聚合 AI 模型目标按对外名（方案 B）契约：
 * - mapping 必填、trim 后非空、四元组身份键、resolveTargetRow 校验命中行 mappings；
 * - 旧格式（无 mapping）保存请求 422，不自动展开；读取路径判失效；
 * - 旧键派生按 mappings 逐个展开（priority/weight 同值）；
 * - 网关常规按 clientModel === target.mapping 精确匹配；主备每目标一跳。
 */

function aiResource(id: number, models: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    kind: 'ai_model',
    id,
    name: `资源${id}`,
    enabled: true,
    ai: {
      protocol: 'anthropic',
      baseUrl: 'http://127.0.0.1:1',
      model: 'fallback-model',
      auth: 'none',
      modelType: 'chat',
      models,
      ...overrides,
    },
  };
}

function row(
  model: string,
  mappings: string[],
  type = 'chat',
  extra: Record<string, unknown> = {},
) {
  return { model, mappings, type, enabled: true, ...extra };
}

const LOOKUP = (registry: unknown[]) => (id: number) =>
  registry.find((item) => (item as { id: number }).id === id) || null;

test('normalizeTarget：mapping 必填、trim 后非空，缺失记原因不丢弃目标', () => {
  const missing = normalizeTarget({
    resourceId: 1,
    model: 'm1',
    type: 'chat',
    priority: 3,
    weight: 4,
  });
  assert.ok(missing.reasons.includes('缺少对外名'));
  assert.equal(missing.target.mapping, '');
  assert.equal(missing.target.priority, 3);

  const trimmed = normalizeTarget({ resourceId: 1, model: 'm1', type: 'chat', mapping: '  N1  ' });
  assert.equal(trimmed.target.mapping, 'N1');
  assert.deepEqual(trimmed.reasons, []);

  const nonString = normalizeTarget({ resourceId: 1, model: 'm1', type: 'chat', mapping: 5 });
  assert.ok(nonString.reasons.includes('缺少对外名'));
});

test('targetKeyOf：四元组身份键，mapping 区分大小写', () => {
  const base = { resourceId: 7, model: 'up-1', type: 'Chat', mapping: 'N1' };
  assert.equal(targetKeyOf(base), `7\u0000up-1\u0000chat\u0000N1`);
  assert.notEqual(targetKeyOf(base), targetKeyOf({ ...base, mapping: 'n1' }));
  assert.notEqual(targetKeyOf(base), targetKeyOf({ ...base, mapping: '' }));
});

test('resolveTargetRow：mapping 失配判失效，两种新原因', () => {
  const resource = aiResource(1, [row('up-1', ['N1', 'N2'])]);
  const ok = resolveTargetRow(
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N2' },
    resource,
  );
  assert.ok(ok.ok);

  const invalid = resolveTargetRow(
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'nope' },
    resource,
  );
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, 'mapping-invalid');

  const missing = resolveTargetRow(
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: '' },
    resource,
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'mapping-missing');

  // 大小写敏感：n1 不命中
  const caseMismatch = resolveTargetRow(
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'n1' },
    resource,
  );
  assert.equal(caseMismatch.reason, 'mapping-invalid');
});

test('resolveTargetRow：资源/行/ambiguous 原因沿用且优先于 mapping', () => {
  assert.equal(
    resolveTargetRow({ resourceId: 1, model: 'm', type: 'chat', mapping: '' }, null).reason,
    'resource-missing',
  );
  const empty = aiResource(2, []);
  assert.equal(
    resolveTargetRow({ resourceId: 2, model: 'm', type: 'chat', mapping: 'N' }, empty).reason,
    'row-missing',
  );
  const ambiguous = aiResource(3, [row('dup', ['N1']), row('dup', ['N2'])]);
  assert.equal(
    resolveTargetRow({ resourceId: 3, model: 'dup', type: 'chat', mapping: 'N1' }, ambiguous)
      .reason,
    'ambiguous',
  );
});

test('deriveTargetsFromLegacyConfig：一行 mappings=N 派生 N 条，priority/weight 同值', () => {
  const resource = aiResource(5, [row('up-x', ['N1', 'N2']), row('up-y', [], 'embedding')]);
  const derived = deriveTargetsFromLegacyConfig(
    { modelIds: [5], strategy: 'weighted' },
    LOOKUP([resource]),
  );
  assert.equal(derived.mode, 'regular');
  assert.equal(derived.targets.length, 3);
  const first = derived.targets[0];
  assert.deepEqual(
    { resourceId: first.resourceId, model: first.model, type: first.type, mapping: first.mapping },
    { resourceId: 5, model: 'up-x', type: 'chat', mapping: 'N1' },
  );
  assert.equal(derived.targets[1].mapping, 'N2');
  assert.equal(derived.targets[1].priority, first.priority);
  assert.equal(derived.targets[1].weight, first.weight);
  // 行缺 mappings 回退 [model]
  assert.equal(derived.targets[2].mapping, 'up-y');
});

function makeCtx(
  deps: Partial<NormalizeContext['deps']> & Pick<NormalizeContext['deps'], 'findResourceById'>,
): NormalizeContext {
  return {
    deps: deps as NormalizeContext['deps'],
    errors: [],
    warnings: [],
    fieldErrors: [],
    slug: 'agg',
    name: '聚合',
    kind: 'ai',
    enabled: true,
    hidden: false,
    accessToken: 'token-token-token-32',
    collectionInput: '',
    expiresAt: null,
    subscriptions: null,
    collection: '',
    ruleIds: [],
    rulePolicies: {},
    options: {},
    config: {},
  };
}

function saveDeps() {
  const registry = [aiResource(1, [row('up-1', ['N1', 'N2'])])];
  return { findResourceById: LOOKUP(registry), generateAccessToken: () => 'x'.repeat(20) };
}

function saveTargets(deps: ReturnType<typeof saveDeps>, targets: unknown[]) {
  const ctx = makeCtx(deps);
  normalizeAi({ kind: 'ai', config: { mode: 'regular', targets } }, null, ctx);
  return ctx;
}

test('保存归一：旧格式（无 mapping）422 拒绝，不自动展开', () => {
  const ctx = saveTargets(saveDeps(), [
    { resourceId: 1, model: 'up-1', type: 'chat', priority: 10, weight: 10 },
  ]);
  assert.ok(
    ctx.errors.some((message) => message.includes('目标 #1') && message.includes('缺少对外名')),
  );
  assert.deepEqual(ctx.config.targets, []);
});

test('保存归一：mapping 失配 422 指明目标序号与原因', () => {
  const ctx = saveTargets(saveDeps(), [
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'ghost' },
  ]);
  assert.ok(
    ctx.errors.some(
      (message) => message.includes('目标 #1') && message.includes('对外名不存在于该模型行'),
    ),
  );
});

test('保存归一：合法新格式保存成功且每条含 mapping', () => {
  const ctx = saveTargets(saveDeps(), [
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N1', priority: 10, weight: 10 },
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N2', priority: 5, weight: 6 },
  ]);
  assert.deepEqual(ctx.errors, []);
  const savedTargets = ctx.config.targets as Array<{ mapping: string }>;
  assert.equal(savedTargets.length, 2);
  assert.deepEqual(
    savedTargets.map((target) => target.mapping),
    ['N1', 'N2'],
  );
});

test('保存归一：四元组重复 422，不同 mapping 可并存', () => {
  const duplicate = saveTargets(saveDeps(), [
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N1' },
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N1' },
  ]);
  assert.ok(duplicate.errors.some((message) => message.includes('同一目标不能重复添加')));
  const ctxD = saveTargets(saveDeps(), [
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N1', priority: 10, weight: 10 },
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N2', priority: 10, weight: 10 },
  ]);
  assert.deepEqual(ctxD.errors, []);
});

test('保存归一：未知字段仍拒绝', () => {
  const unknown = saveTargets(saveDeps(), [
    { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N1', rogue: 1 },
  ]);
  assert.ok(unknown.errors.includes('AI 目标包含不支持的字段'));
});

test('常规路由：clientModel 与 target.mapping 精确匹配，各自命中', () => {
  const resources = [
    aiResource(1, [row('up-1', ['N1', 'N2'])], {
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    }),
    aiResource(2, [row('up-2', ['N3'])], {
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    }),
  ];
  const lookup = LOOKUP(resources);
  const aggregate = {
    config: {
      mode: 'regular',
      targets: [
        { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N1', priority: 10, weight: 10 },
        { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N2', priority: 10, weight: 10 },
        { resourceId: 2, model: 'up-2', type: 'chat', mapping: 'N3', priority: 1, weight: 10 },
      ],
    },
  };
  const hitN1 = buildChatCandidates(aggregate, { clientModel: 'N1', lookupResource: lookup });
  assert.equal(hitN1.length, 1);
  assert.equal(hitN1[0].target.mapping, 'N1');
  const hitN2 = buildChatCandidates(aggregate, { clientModel: 'N2', lookupResource: lookup });
  assert.equal(hitN2[0].target.mapping, 'N2');
  // 未添加的对外名 404
  assert.throws(
    () => buildChatCandidates(aggregate, { clientModel: 'ghost', lookupResource: lookup }),
    (err: { status?: number }) => err.status === 404,
  );
  // 大小写不命中
  assert.throws(
    () => buildChatCandidates(aggregate, { clientModel: 'n1', lookupResource: lookup }),
    (err: { status?: number }) => err.status === 404,
  );
});

test('常规路由：trim 命中，独立 priority 排序只影响同 mapping 组', () => {
  const resources = [
    aiResource(1, [row('up-a', ['N1'])], {
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    }),
    aiResource(2, [row('up-b', ['N1'])], {
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    }),
    aiResource(3, [row('up-c', ['N2'])], {
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    }),
  ];
  const lookup = LOOKUP(resources);
  const aggregate = {
    config: {
      mode: 'regular',
      targets: [
        { resourceId: 1, model: 'up-a', type: 'chat', mapping: 'N1', priority: 20, weight: 10 },
        { resourceId: 2, model: 'up-b', type: 'chat', mapping: 'N1', priority: 10, weight: 90 },
        { resourceId: 3, model: 'up-c', type: 'chat', mapping: 'N2', priority: 1, weight: 10 },
      ],
    },
  };
  const ordered = buildChatCandidates(aggregate, { clientModel: ' N1 ', lookupResource: lookup });
  assert.equal(ordered.length, 2);
  assert.deepEqual(
    ordered.map((candidate: { target: { resourceId: number } }) => candidate.target.resourceId),
    [1, 2],
  );
  // N2 组排序不变：唯一目标
  const orderedN2 = buildChatCandidates(aggregate, { clientModel: 'N2', lookupResource: lookup });
  assert.equal(orderedN2.length, 1);
  assert.equal(orderedN2[0].target.mapping, 'N2');
});

test('主备路由：客户端 model 不参与筛选，每个对外名目标各占一跳', () => {
  const resources = [
    aiResource(1, [row('up-1', ['N1', 'N2'])], {
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    }),
    aiResource(2, [row('up-2', ['N3'])], {
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    }),
  ];
  const lookup = LOOKUP(resources);
  const aggregate = {
    config: {
      mode: 'primary_backup',
      targets: [
        { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N1', priority: 10, weight: 10 },
        { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N2', priority: 10, weight: 10 },
        { resourceId: 2, model: 'up-2', type: 'chat', mapping: 'N3', priority: 5, weight: 10 },
      ],
    },
  };
  for (const clientModel of ['', 'anything', 'N2', ' N1 ']) {
    const ordered = buildChatCandidates(aggregate, { clientModel, lookupResource: lookup });
    assert.deepEqual(
      ordered.map((candidate: { target: { mapping: string } }) => candidate.target.mapping),
      ['N1', 'N2', 'N3'],
      `clientModel=${clientModel}`,
    );
  }
});

test('主备路由：mapping 失配目标跳过取下一个', () => {
  const healthy = aiResource(1, [row('up-1', ['N1', 'N2'])], {
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
  });
  const lookup = LOOKUP([healthy]);
  // 失配目标被 resolveTargetRow 判失效，不进入候选；剩余 N1 仍可用。
  const aggregate = {
    config: {
      mode: 'primary_backup',
      targets: [
        { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'GHOST', priority: 10, weight: 10 },
        { resourceId: 1, model: 'up-1', type: 'chat', mapping: 'N1', priority: 5, weight: 10 },
      ],
    },
  };
  const ordered = buildChatCandidates(aggregate, {
    clientModel: 'whatever',
    lookupResource: lookup,
  });
  assert.deepEqual(
    ordered.map((candidate: { target: { mapping: string } }) => candidate.target.mapping),
    ['N1'],
  );
});

function nonChatAggregate() {
  return {
    config: {
      mode: 'regular',
      targets: [
        {
          resourceId: 1,
          model: 'emb-1',
          type: 'embedding',
          mapping: 'E1',
          priority: 10,
          weight: 10,
        },
        {
          resourceId: 1,
          model: 'emb-1',
          type: 'embedding',
          mapping: 'E2',
          priority: 10,
          weight: 10,
        },
      ],
    },
  };
}

function nonChatOptions(
  aggregate: unknown,
  lookup: unknown,
  model: string,
): Parameters<typeof buildNonChatCandidates>[1] {
  return {
    model,
    types: ['embedding'],
    endpointTypes: ['embeddings'],
    entryLabel: '向量',
    lookupResource: lookup,
  };
}

test('非对话入口：常规按 mapping 过滤，未命中 404，不带 model 用全部目标', () => {
  const endpoints = [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }];
  const resources = [
    aiResource(1, [row('emb-1', ['E1', 'E2'], 'embedding', { endpoints })], {
      modelType: 'embedding',
    }),
  ];
  const lookup = LOOKUP(resources);
  const aggregate = nonChatAggregate();
  const hit = buildNonChatCandidates(aggregate, nonChatOptions(aggregate, lookup, 'E2'));
  assert.equal(hit.length, 1);
  assert.equal(hit[0].target.mapping, 'E2');
  assert.throws(
    () => buildNonChatCandidates(aggregate, nonChatOptions(aggregate, lookup, 'ghost')),
    (err: { status?: number }) => err.status === 404,
  );
  // 不带 model（非对话入口协议允许）使用该类型全部兼容目标；同层同权重抽样顺序不固定，按集合断言。
  const all = buildNonChatCandidates(aggregate, nonChatOptions(aggregate, lookup, ''));
  assert.deepEqual(
    all.map((candidate: { target: { mapping: string } }) => candidate.target.mapping).sort(),
    ['E1', 'E2'],
  );
});
