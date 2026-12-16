// B7-M2：ai-assistant/result.js 旧 slug 懒加载兜底已删除；未注入 3.0 slug seam
// 必须 fail-closed，注入后保持原有显式/自动 slug 与 400/409 语义。
import assert from 'node:assert/strict';
import test from 'node:test';

type AgentError = Error & { status?: number };
type SlugSeam = {
  resourceSlugTaken?: (slug: string) => boolean;
  assertSubmittedResourceSlug?: (value: string) => string;
};
type AgentResult = {
  newResource: { slug: string } | null;
  [key: string]: unknown;
};
type AgentResultInput = {
  finalText: string;
  ctx: { actions: unknown[] };
  resource: unknown;
  usage?: unknown;
  model?: unknown;
  steps?: unknown;
  budget?: unknown;
  data?: SlugSeam | null;
};
type LegacyResultInput = {
  resource: unknown;
  usage?: unknown;
  model?: unknown;
  steps?: unknown;
  data?: SlugSeam | null;
};
type AiResultModule = {
  normalizeNewResource: (raw: unknown, data?: SlugSeam | null) => { slug: string } | null;
  finalizeAgentResult: (input: AgentResultInput) => AgentResult;
  toLegacyResult: (parsed: unknown, raw: string, input: LegacyResultInput) => AgentResult;
};

const { finalizeAgentResult, normalizeNewResource, toLegacyResult } =
  (await import('../src/modules/ai-assistant/result.js')) as AiResultModule;

const SEAM_ERROR = /AI 结果数据未注入：3\.0 组合根必须提供 slug seam/;
const GENERATED_SLUG = /^raw-[a-z0-9]{8}$/;

function fullSeam(overrides: Partial<SlugSeam> = {}): SlugSeam {
  return {
    resourceSlugTaken: () => false,
    assertSubmittedResourceSlug: (value) => String(value).trim(),
    ...overrides,
  };
}

test('normalizeNewResource 未注入 data：带/不带 slug 都 fail-closed', () => {
  assert.throws(() => normalizeNewResource({ kind: 'raw', content: 'x' }, null), SEAM_ERROR);
  assert.throws(
    () => normalizeNewResource({ kind: 'raw', content: 'x', slug: 'ai-demo' }, null),
    SEAM_ERROR,
  );
  assert.throws(() => normalizeNewResource({ kind: 'raw', content: 'x' }, {}), SEAM_ERROR);
  assert.throws(
    () => normalizeNewResource({ kind: 'raw', content: 'x', slug: 'ai-demo' }, {}),
    SEAM_ERROR,
  );
  assert.equal(normalizeNewResource(null, null), null);
});

test('finalizeAgentResult / toLegacyResult：含 new_resource 且 data=null 抛错', () => {
  const parsed = { reply: '生成配置', new_resource: { kind: 'raw', name: '测试', content: 'x' } };
  const raw = JSON.stringify(parsed);
  assert.throws(
    () => finalizeAgentResult({ finalText: raw, ctx: { actions: [] }, resource: null, data: null }),
    SEAM_ERROR,
  );
  assert.throws(
    () =>
      toLegacyResult(parsed, raw, {
        resource: null,
        usage: null,
        model: 'm',
        steps: [],
        data: null,
      }),
    SEAM_ERROR,
  );
  const result = finalizeAgentResult({
    finalText: JSON.stringify({ reply: 'ok' }),
    ctx: { actions: [] },
    resource: null,
    data: null,
  });
  assert.equal(result.newResource, null);
});

test('注入完整 seam：显式 slug 原样保留，未提交时生成 <prefix>-<8 位> 随机 slug', () => {
  const taken: string[] = [];
  const submitted: string[] = [];
  const data = fullSeam({
    resourceSlugTaken: (slug) => {
      taken.push(slug);
      return false;
    },
    assertSubmittedResourceSlug: (value) => {
      submitted.push(value);
      return value.trim();
    },
  });
  const kept = normalizeNewResource({ kind: 'raw', content: 'x', slug: ' ai-demo ' }, data);
  assert.ok(kept, '显式 slug 必须归一化成功');
  assert.equal(kept.slug, 'ai-demo');
  assert.deepEqual(submitted, ['ai-demo']);
  const generated = normalizeNewResource({ kind: 'raw', content: 'x' }, data);
  assert.ok(generated, '未提交 slug 必须生成成功');
  assert.match(generated.slug, GENERATED_SLUG);
  assert.ok(taken.includes(generated.slug), '生成时必须经 resourceSlugTaken 判重');
});

test('仅注入 assertSubmittedResourceSlug：400/409 原样透传', () => {
  const bad = {
    assertSubmittedResourceSlug: () => {
      const err: AgentError = new Error('公开链接不合法');
      err.status = 400;
      throw err;
    },
  };
  assert.throws(
    () => normalizeNewResource({ kind: 'raw', content: 'x', slug: 'bad' }, bad),
    (err: AgentError) => err.status === 400 && err.message === '公开链接不合法',
  );
  const conflict = {
    assertSubmittedResourceSlug: () => {
      const err: AgentError = new Error('该公开链接已被使用');
      err.status = 409;
      throw err;
    },
  };
  assert.throws(
    () => normalizeNewResource({ kind: 'raw', content: 'x', slug: 'ai-demo' }, conflict),
    (err: AgentError) => err.status === 409 && err.message === '该公开链接已被使用',
  );
});

test('仅注入 resourceSlugTaken：语法/保留字/冲突校验与生成语义保持', () => {
  const data: SlugSeam = { resourceSlugTaken: (slug) => slug === 'ai-demo' };
  assert.throws(
    () => normalizeNewResource({ kind: 'raw', content: 'x', slug: 'Bad Slug' }, data),
    (err: AgentError) => err.status === 400 && /公开链接只能包含/.test(err.message),
  );
  assert.throws(
    () => normalizeNewResource({ kind: 'raw', content: 'x', slug: 'api' }, data),
    (err: AgentError) => err.status === 400,
  );
  assert.throws(
    () => normalizeNewResource({ kind: 'raw', content: 'x', slug: 'ai-demo' }, data),
    (err: AgentError) => err.status === 409 && err.message === '该公开链接已被使用',
  );
  const free = normalizeNewResource({ kind: 'raw', content: 'x', slug: 'ai-free' }, data);
  assert.ok(free, 'ai-free slug 必须通过');
  assert.equal(free.slug, 'ai-free');
  const generated = normalizeNewResource({ kind: 'raw', content: 'x' }, data);
  assert.ok(generated, '未提交 slug 必须生成成功');
  assert.match(generated.slug, GENERATED_SLUG);
});

test('SLUG_COLLISION_EXHAUSTED → 409 固定文案不变', () => {
  assert.throws(
    () =>
      normalizeNewResource({ kind: 'tvbox_json', content: 'x' }, { resourceSlugTaken: () => true }),
    (err: AgentError) => err.status === 409 && err.message === '公开链接生成冲突过多，请稍后重试',
  );
});

test('finalizeAgentResult 的 create 动作已校验 slug，不依赖 seam', () => {
  const result = finalizeAgentResult({
    finalText: JSON.stringify({ reply: 'done' }),
    ctx: {
      actions: [
        {
          type: 'create',
          name: 'N',
          slug: 'ai-x',
          kind: 'raw',
          ruleType: '',
          behavior: 'classical',
          format: 'text',
          content: 'c',
        },
      ],
    },
    resource: null,
    data: null,
  });
  assert.ok(result.newResource, '必须生成 newResource');
  assert.equal(result.newResource.slug, 'ai-x');
});

test('toLegacyResult 注入 seam 时正常生成 newResource', () => {
  const parsed = { reply: 'ok', new_resource: { kind: 'raw', name: 'n', content: 'c' } };
  const raw = JSON.stringify(parsed);
  const result = toLegacyResult(parsed, raw, { resource: null, data: fullSeam() });
  assert.ok(result.newResource, '必须生成 newResource');
  assert.match(result.newResource.slug, GENERATED_SLUG);
});
