/* B4 资源类型映射：迁移残留 mihomo_rules 与 rules 统计/列表同口径（AC-03）。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { seedAiResource, seedResource } from './helpers/b3b-seed.ts';

type Context = Awaited<ReturnType<typeof createB3bApp>>;

interface ResourceItem {
  id: number;
  slug: string;
  kind: string;
  ruleType: string;
}

interface ListPayload {
  data: ResourceItem[];
  pagination: { total: number };
  meta: {
    stats: {
      total: number;
      kinds: Record<string, number>;
      ruleTypes: Record<string, number>;
      byKind: Record<
        string,
        { total: number; enabled: number; disabled: number; thirdParty: number }
      >;
      byRuleType: Record<
        string,
        { total: number; enabled: number; disabled: number; thirdParty: number }
      >;
      aiEnabled: { all: number; on: number; off: number };
    };
  };
}

/** 规则 2 条（proxy 启用 / replace 停用）+ TVBox 1 + AI 模型 1 + 直接写库的迁移残留行。 */
function seedKindFixture(context: Context): void {
  seedResource(context.db, {
    slug: 'rules-proxy',
    name: 'Proxy Rules',
    kind: 'rules',
    rule_type: 'proxy',
    enabled: 1,
  });
  seedResource(context.db, {
    slug: 'rules-replace',
    name: 'Replace Rules',
    kind: 'rules',
    rule_type: 'replace',
    enabled: 0,
  });
  seedResource(context.db, {
    slug: 'tvbox-one',
    name: 'TVBox One',
    kind: 'tvbox_json',
    enabled: 1,
  });
  seedAiResource(context.db, {
    slug: 'ai-one',
    name: 'AI One',
    ai_model_type: 'chat',
    enabled: 1,
  });
  // 迁移残留行：2.x 库遗留的旧类型值，3.0 不再写入；直接写库、rule_type 为空。
  seedResource(context.db, {
    slug: 'residual-mihomo',
    name: 'Residual Mihomo Rules',
    kind: 'mihomo_rules',
    rule_type: '',
    enabled: 0,
  });
}

test('B4 统计分桶：残留行归入 rules，kinds 之和等于全部且无 mihomo_rules 键', async (t: TestContext) => {
  const context = await createB3bApp();
  t.after(() => closeB3b(context));
  seedKindFixture(context);

  const payload = json(await context.request('GET', '/api/v1/resources')) as ListPayload;
  const stats = payload.meta.stats;
  assert.equal(stats.total, 5);
  assert.equal(stats.kinds.rules, 3);
  assert.equal(stats.kinds.tvbox_json, 1);
  assert.equal(stats.kinds.ai_model, 1);
  assert.equal('mihomo_rules' in stats.kinds, false, 'kinds 不出现 mihomo_rules 键');
  assert.equal(
    Object.values(stats.kinds).reduce((sum, count) => sum + count, 0),
    stats.total,
    '各 tab 之和等于全部',
  );
  // 子类型计数同口径：残留行按默认子类型 proxy 计入。
  assert.equal(stats.ruleTypes.proxy, 2);
  assert.equal(stats.ruleTypes.replace, 1);
  assert.deepEqual(stats.byRuleType.proxy, { total: 2, enabled: 1, disabled: 1, thirdParty: 0 });
  assert.deepEqual(stats.byKind.rules, { total: 3, enabled: 1, disabled: 2, thirdParty: 0 });
  assert.equal(stats.aiEnabled.all, 1);
});

test('B4 列表筛选：kind=rules 命中残留行且与 tab 计数一致', async (t: TestContext) => {
  const context = await createB3bApp();
  t.after(() => closeB3b(context));
  seedKindFixture(context);

  const rules = json(await context.request('GET', '/api/v1/resources?kind=rules')) as ListPayload;
  assert.equal(rules.pagination.total, 3, '规则 tab 列表数与计数一致');
  const residual = rules.data.find((item) => item.slug === 'residual-mihomo');
  assert.ok(residual, '列表包含迁移残留行');
  assert.equal(residual.kind, 'rules', '输出类型与现状一致显示为规则');

  const proxy = json(
    await context.request('GET', '/api/v1/resources?kind=rules&ruleType=proxy'),
  ) as ListPayload;
  assert.equal(proxy.pagination.total, 2, '按子类型筛选命中残留行');
  assert.ok(proxy.data.some((item) => item.slug === 'residual-mihomo'));

  const all = json(await context.request('GET', '/api/v1/resources')) as ListPayload;
  assert.equal(all.pagination.total, 5);
  assert.equal(all.data.length, 5, '全部 tab 结果数 5');
});

test('B4 对外参数白名单不变：kind=mihomo_rules 仍 422', async (t: TestContext) => {
  const context = await createB3bApp();
  t.after(() => closeB3b(context));
  seedKindFixture(context);

  const res = await context.request('GET', '/api/v1/resources?kind=mihomo_rules');
  assert.equal(res.statusCode, 422);
  assert.equal(json(res).error.code, 'validation_failed');
});
