import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';
import { realtestDirFromEnv, startRealCopyInstance } from './helpers/realtest-instance.js';

/*
 * P2-C/D 迁移前后 deepEqual。
 *
 * 基线从 git worktree 83690f4 启动，当前工作区再起一个实例；两边用同一
 * 请求序列和同一 seed 生成合成 DB，逐路由比较状态/body/响应头/审计。
 * 时间戳、耗时类字段归一化；合成实例的 accessToken 由服务随机生成，只比较
 * 存在性/类型；真库副本来自同一 master，accessToken 按原值比较。路径、错误码、
 * 文案不归一化。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '83690f4';

const VOLATILE_KEYS = new Set([
  'lastModified',
  'since',
  'labels',
  'bucket',
  'label',
  'resetAtMs',
  'resetAt',
  'cooldownUntil',
  'expiresAt',
  'lastUsedAt',
  'lastSeenAt',
  'periodKey',
]);

function accessTokenShape(value) {
  if (value === undefined) return '[absent]';
  if (value === null) return '[null]';
  return { type: typeof value, empty: typeof value === 'string' ? value.length === 0 : false };
}

/*
 * P6 有意收紧公开链接输入：基线允许大写/点/下划线/64 字符，当前只允许
 * 小写/数字/连字符/56 字符。错误文案差异是唯一允许的响应差异；统一归一化
 * 为占位符后，其余字段仍逐项比较。
 */
const SLUG_RULE_MESSAGE_BASELINE =
  '公开链接只能包含字母、数字、点、下划线和短横线，且不超过 64 个字符';
const SLUG_RULE_MESSAGE_CURRENT = '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符';
const SLUG_RULE_MESSAGE_PLACEHOLDER = '[slug-rule-message]';

function normalizeKeyItemView(value) {
  const isKey =
    Object.hasOwn(value, 'name') &&
    Object.hasOwn(value, 'mask') &&
    Object.hasOwn(value, 'enabled') &&
    (Object.hasOwn(value, 'isDefault') || Object.hasOwn(value, 'sort'));
  return isKey ? { name: value.name, enabled: value.enabled } : null;
}

function isUpstreamKeysView(value) {
  return (
    Object.hasOwn(value, 'items') &&
    Object.hasOwn(value, 'max') &&
    !Object.hasOwn(value, 'usage') &&
    (Object.hasOwn(value, 'strategy') ||
      Object.hasOwn(value, 'defaultKey') ||
      Object.hasOwn(value, 'enabledCount'))
  );
}

function normalizeKeysView(value, { maskAccessToken, normalize }) {
  if (value.key || Object.hasOwn(value, 'ok')) {
    return {
      ...(Object.hasOwn(value, 'ok') ? { ok: value.ok } : {}),
      ...(value.key ? { key: normalize(value.key, { maskAccessToken }) } : {}),
    };
  }
  return { max: value.max, count: value.count, resource: value.resource ?? null };
}

function normalizeAuditFieldView(value, field, placeholder, options) {
  if (value.field !== field) return null;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = key === 'from' || key === 'to' ? placeholder : options.normalize(item, options);
  }
  return out;
}

function skipAiKey(key, value) {
  if (key === 'models' && isAiConfigView(value)) return true;
  if (key === 'endpoints' && isAiConfigView(value)) return true;
  if (key === 'sort' && isUpstreamKeyView(value)) return true;
  if (key === 'allowPrivate' && isAiConfigView(value)) return true;
  if (key === 'keyStrategy' && isAiConfigView(value)) return true;
  return (
    (key === 'keyStrategy' || key === 'readOnly') &&
    Object.hasOwn(value, 'budget') &&
    Object.hasOwn(value, 'usage')
  );
}

/*
 * 本任务有意变更：profile 的 rule-provider 改为 profile 自有路径/token。
 * parity 只比较 provider 段以外的内容；provider 路径/可用性由
 * aggregate-provider-paths 等专项测试覆盖。
 */
function stripRuleProviderText(text) {
  if (!text.includes('rule-providers:') && !text.includes('RULE-SET,')) return text;
  const withoutSection = text.replace(/\nrule-providers:\n(?: {2}[^\n]*\n)*/g, '\n');
  return withoutSection
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('- "RULE-SET,'))
    .join('\n');
}

/* 资源不再下发公开路径/访问密钥：这些字段在 before/after 对比中按“已下线”处理。 */
const RESOURCE_PUBLIC_FIELDS = new Set([
  'publicPath',
  'accessToken',
  'hasAccessToken',
  'maskedUrl',
]);

/*
 * 本任务有意变更：shadowrocket 输出由 Clash YAML 改为 Base64 URI 列表，
 * formats 元数据 ext/contentType/description 随之改变；只保留 id/label/aggregate
 * 参与 parity，其余格式仍逐字段比较。
 */
function normalizeFormats(value, options) {
  return value.map((format) =>
    format && typeof format === 'object' && format.id === 'shadowrocket'
      ? { id: format.id, label: format.label, aggregate: format.aggregate }
      : normalize(format, options),
  );
}
function isResourceView(value) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.hasOwn(value, 'sourceAutoUpdate') &&
    Object.hasOwn(value, 'kind')
  );
}

function normalizeProfileStats(value, options) {
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (['providers', 'ruleProviders', 'enabledRules', 'bytes'].includes(key)) {
      out[key] = '[provider-stats]';
    } else {
      out[key] = normalize(item, options);
    }
  }
  return out;
}

function isAiAggregateView(value) {
  return (
    value &&
    typeof value === 'object' &&
    value.kind === 'ai' &&
    value.config &&
    typeof value.config === 'object' &&
    !Array.isArray(value.config)
  );
}

/** 2.6.0 AI 聚合 config/统计有意改版：只比较可迁移等价形态；scene 已移除。 */
function aiComparableConfig(config) {
  const targets =
    Array.isArray(config.targets) && config.targets.length
      ? config.targets
      : Array.isArray(config.modelIds)
        ? config.modelIds.map((resourceId) => ({ resourceId }))
        : [];
  return {
    mode: config.mode || (config.strategy === 'first' ? 'primary_backup' : 'regular'),
    targetResourceIds: targets
      .map((target) => Number(typeof target === 'object' ? target?.resourceId : target))
      .filter((id) => Number.isInteger(id))
      .sort(),
    budget: config.budget || null,
  };
}

function aiComparableStats(stats, config) {
  if (!stats) return stats;
  const baseTargets = Array.isArray(config.targets) ? config.targets : config.modelIds || [];
  const targets = Object.hasOwn(stats, 'targets') ? stats.targets : stats.models;
  return {
    targets,
    names: Object.hasOwn(stats, 'names') ? stats.names : targets,
    healthy: Object.hasOwn(stats, 'healthy') ? stats.healthy : stats.readyModels,
    enabledTargets: Object.hasOwn(stats, 'enabledTargets')
      ? stats.enabledTargets
      : stats.enabledModels,
    mode: stats.mode || (config.strategy === 'first' ? 'primary_backup' : 'regular'),
    targetResourceIds: baseTargets
      .map((target) => Number(typeof target === 'object' ? target?.resourceId : target))
      .filter((id) => Number.isInteger(id))
      .sort(),
  };
}

function normalizeAiAggregateView(value, options) {
  const { config, stats, ...rest } = value;
  const out = normalize(rest, options);
  out.config = aiComparableConfig(config);
  if (stats) out.stats = aiComparableStats(stats, config);
  return out;
}

function normalize(value, { maskAccessToken = true } = {}) {
  if (typeof value === 'string') {
    const text = stripRuleProviderText(
      value.replace(/http:\/\/127\.0\.0\.1:\d+/g, 'http://127.0.0.1:[port]'),
    );
    return text === SLUG_RULE_MESSAGE_BASELINE || text === SLUG_RULE_MESSAGE_CURRENT
      ? SLUG_RULE_MESSAGE_PLACEHOLDER
      : text;
  }
  if (Array.isArray(value)) return value.map((item) => normalize(item, { maskAccessToken }));
  if (!value || typeof value !== 'object') return value;
  if (isAiAggregateView(value)) return normalizeAiAggregateView(value, { maskAccessToken });
  if (Object.hasOwn(value, 'ruleProviders') && Object.hasOwn(value, 'enabledRules')) {
    return normalizeProfileStats(value, { maskAccessToken });
  }
  const resourceView = isResourceView(value);
  const keyItem = normalizeKeyItemView(value);
  if (keyItem) return keyItem;
  if (isUpstreamKeysView(value)) return normalizeKeysView(value, { maskAccessToken, normalize });
  const endpointView = normalizeAuditFieldView(value, 'ai.endpoints', '[ai-endpoints]', {
    maskAccessToken,
    normalize,
  });
  if (endpointView) return endpointView;
  const allowPrivateView = normalizeAuditFieldView(value, 'ai.allowPrivate', '[ai-allow-private]', {
    maskAccessToken,
    normalize,
  });
  if (allowPrivateView) return allowPrivateView;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (skipAiKey(key, value)) continue;
    if (resourceView && RESOURCE_PUBLIC_FIELDS.has(key)) continue;
    // 2.6.6 功能批：聚合对象新增 expiresAt；base 没有该字段，按新增契约跳过逐字比较，
    // 有效期行为由 test/aggregate-expiry.test.js 与前端单测单独覆盖。
    if (key === 'expiresAt') continue;
    if (key === 'formats' && Array.isArray(item)) {
      out[key] = normalizeFormats(item, { maskAccessToken });
    } else if (key === 'accessToken' && maskAccessToken) {
      out[key] = accessTokenShape(item);
    } else if (VOLATILE_KEYS.has(key) || /(?:At|_at)$/.test(key)) {
      out[key] = '[volatile]';
    } else {
      out[key] = normalize(item, { maskAccessToken });
    }
  }
  return out;
}

function isAiConfigView(value) {
  return (
    Object.hasOwn(value, 'modelType') &&
    Object.hasOwn(value, 'model') &&
    Object.hasOwn(value, 'protocol')
  );
}

/* 上游密钥项（默认密钥或额外密钥）：P1a 第二轮新增 sort 属公开契约扩展。 */
function isUpstreamKeyView(value) {
  return Object.hasOwn(value, 'isDefault') && Object.hasOwn(value, 'mask');
}

/* 复制资源自本轮起随机 slug：只归一化新对象的 slug/publicPath，其余字段仍严格比较。 */
function maskDuplicateSlug(value, slug) {
  if (!slug) return value;
  if (typeof value === 'string') return value.replaceAll(slug, '[duplicate-slug]');
  if (Array.isArray(value)) return value.map((item) => maskDuplicateSlug(item, slug));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = maskDuplicateSlug(item, slug);
  return out;
}

function compareHeaders(left, right, label) {
  for (const name of [left, right]) {
    assert.equal(
      Number(name.headers['content-length']),
      name.buffer.length,
      `${label} content-length 与响应体字节数一致`,
    );
  }
  for (const header of [
    'content-type',
    'cache-control',
    'content-disposition',
    'pragma',
    'x-content-type-options',
    'expires',
  ]) {
    assert.equal(right.headers[header], left.headers[header], `${label} 响应头 ${header}`);
  }
}

async function compareRequest(label, pathname, options, current, baseline) {
  const a = await baseline.request(pathname, options);
  const b = await current.request(pathname, options);
  assert.equal(b.status, a.status, `${label} 状态码`);
  compareHeaders(a, b, label);
  if (label === '资源复制') {
    assert.match(b.body.resource.slug, /^rules-[a-z0-9]{8}$/);
    // 资源复制仍是管理端能力，但响应不再包含公开路径/访问密钥。
    assert.equal(Object.hasOwn(b.body.resource, 'publicPath'), false);
    assert.equal(Object.hasOwn(b.body.resource, 'accessToken'), false);
    assert.equal(a.body.resource.publicPath, `/rules/proxy/${a.body.resource.slug}.list`);
    assert.deepEqual(
      maskDuplicateSlug(normalize(b.body), b.body.resource.slug),
      maskDuplicateSlug(normalize(a.body), a.body.resource.slug),
      `${label} 响应 body（随机 slug 归一）`,
    );
    return {
      baseline: a,
      current: b,
      baselineDuplicateSlug: a.body.resource.slug,
      currentDuplicateSlug: b.body.resource.slug,
    };
  }
  assert.deepEqual(normalize(b.body), normalize(a.body), `${label} 响应 body`);
  if (label === '错误-资源创建非法' || label === '错误-聚合非法') {
    assert.ok(JSON.stringify(a.body).includes(SLUG_RULE_MESSAGE_BASELINE), `${label} 基线文案`);
    assert.ok(JSON.stringify(b.body).includes(SLUG_RULE_MESSAGE_CURRENT), `${label} 新文案`);
  }
  if (a.body === null || b.body === null) {
    assert.equal(normalize(b.text), normalize(a.text), `${label} 非 JSON 响应正文`);
  }
  return { baseline: a, current: b };
}

async function createResource(instance, body) {
  const result = await instance.request('/api/resources', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  return result.body.resource;
}

async function createAggregate(instance, body) {
  const result = await instance.request('/api/aggregates', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  return result.body.aggregate;
}

async function seedRuleResources(instance) {
  const rules = await createResource(instance, {
    name: '合成规则资源',
    slug: 'p2cd-rules',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN,one.example,REJECT\n',
  });
  const updatedRules = await instance.request(`/api/resources/${rules.id}`, {
    method: 'PUT',
    body: { content: 'DOMAIN,two.example,REJECT\n', revision: rules.revision },
  });
  assert.equal(updatedRules.status, 200, updatedRules.text);

  const sync = await createResource(instance, {
    name: '合成同步资源',
    slug: 'p2cd-sync',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    sourceUrl: 'https://11.11.11.204/feed/rules.txt',
    content: 'DOMAIN,old.example,REJECT\n',
  });
  const crud = await createResource(instance, {
    name: '合成临时资源',
    slug: 'p2cd-crud',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN,crud.example,REJECT\n',
  });
  const crud2 = await createResource(instance, {
    name: '合成复制源',
    slug: 'p2cd-duplicate',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN,dup.example,REJECT\n',
  });
  return {
    rules,
    rulesRevision: updatedRules.body.resource.revision,
    sync,
    crud,
    crud2,
  };
}

async function seedMediaResources(instance) {
  const ai = await createResource(instance, {
    name: '合成 AI 模型',
    slug: 'p2cd-ai',
    kind: 'ai_model',
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://11.11.11.204',
      model: 'p2cd-model',
      auth: 'auto',
      apiKey: 'sk-test-p2cd',
    },
  });
  const tvbox = await createResource(instance, {
    name: '合成 TVBox 源',
    slug: 'p2cd-tvbox',
    kind: 'tvbox_json',
    format: 'json',
    content: JSON.stringify({
      sites: [],
      lives: [{ name: '频道一', url: 'https://11.11.11.204/live.m3u' }],
    }),
  });
  return { ai, tvbox };
}

async function seedRuleAndAiAggregates(instance, rules, ai) {
  const aggRules = await createAggregate(instance, {
    name: '合成规则聚合',
    slug: 'p2cd-agg-rules',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [rules.id],
  });
  const aggAi = await createAggregate(instance, {
    name: '合成 AI 聚合',
    slug: 'p2cd-agg-ai',
    kind: 'ai',
    config: { modelIds: [ai.id], scene: 'chat', strategy: 'weighted' },
  });
  return { aggRules, aggAi };
}

async function seedProfileAggregate(instance, rules) {
  const profile = await createAggregate(instance, {
    name: '合成整包配置',
    slug: 'p2cd-profile',
    kind: 'profile',
    config: {
      subscriptions: [],
      rules: [{ type: 'resource', id: rules.id, interval: 86400 }],
      groups: [
        {
          name: 'PROXY',
          type: 'select',
          members: [{ type: 'builtin', name: 'DIRECT' }],
        },
      ],
      final: 'PROXY',
    },
  });
  const profileUpdate = await instance.request(`/api/aggregates/${profile.id}`, {
    method: 'PUT',
    body: {
      revision: profile.revision,
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: rules.id, interval: 86400 }],
        groups: [
          {
            name: 'PROXY',
            type: 'select',
            members: [{ type: 'builtin', name: 'DIRECT' }],
          },
        ],
        final: 'DIRECT',
      },
    },
  });
  assert.equal(profileUpdate.status, 200, profileUpdate.text);
  return profileUpdate.body.aggregate;
}

async function seedThrowawayAggregate(instance, rules) {
  return createAggregate(instance, {
    name: '合成待删聚合',
    slug: 'p2cd-agg-delete',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [rules.id],
  });
}

async function seed(instance) {
  await instance.login();
  const base = await seedRuleResources(instance);
  const media = await seedMediaResources(instance);
  const { aggRules, aggAi } = await seedRuleAndAiAggregates(instance, base.rules, media.ai);
  const profile = await seedProfileAggregate(instance, base.rules);
  const aggThrowaway = await seedThrowawayAggregate(instance, base.rules);
  return {
    rules: base.rules,
    rulesRevision: base.rulesRevision,
    ai: media.ai,
    tvbox: media.tvbox,
    sync: base.sync,
    crud: base.crud,
    crud2: base.crud2,
    aggRules,
    aggAi,
    profile,
    aggThrowaway,
  };
}

const body = (value) => ({ body: value });

function sequenceResourceBasics(ids) {
  return [
    ['资源列表', 'GET', '/api/resources'],
    ['资源校验', 'GET', '/api/resources/validation'],
    [
      '资源创建',
      'POST',
      '/api/resources',
      body({
        name: '序列创建资源',
        slug: 'p2cd-seq-create',
        kind: 'rules',
        ruleType: 'proxy',
        behavior: 'classical',
        format: 'text',
        content: 'DOMAIN,seq.example,REJECT\n',
      }),
    ],
    [
      '资源导入',
      'POST',
      '/api/resources/import',
      body({
        url: 'https://11.11.11.204/feed/rules.txt',
        kind: 'rules',
        ruleType: 'proxy',
      }),
    ],
    [
      '规则格式预览-资源',
      'GET',
      `/api/rule-formats/preview?format=mihomo-text&resourceId=${ids.rules.id}`,
    ],
    [
      '规则格式预览-聚合',
      'GET',
      `/api/rule-formats/preview?format=mihomo-text&aggregateId=${ids.aggRules.id}`,
    ],
    ['版本列表', 'GET', `/api/resources/${ids.rules.id}/versions?pageSize=2`],
    ['版本 diff', 'GET', `/api/resources/${ids.rules.id}/versions/diff?from=1&to=2`],
    [
      '版本恢复',
      'POST',
      `/api/resources/${ids.rules.id}/versions/1/restore`,
      body({
        revision: ids.rulesRevision,
      }),
    ],
  ];
}

function sequenceResourceAi(ids) {
  return [
    ['来源同步', 'POST', `/api/resources/${ids.sync.id}/sync`, body({})],
    ['AI Key', 'GET', `/api/resources/${ids.ai.id}/ai-key`],
    ['资源预算读取', 'GET', `/api/resources/${ids.ai.id}/ai-budget`],
    // 1a：资源级预算停止配置（PUT 400），该路由由资源预算专项测试覆盖。
    ['上游密钥列表', 'GET', `/api/resources/${ids.ai.id}/ai-upstream-keys`],
    [
      '上游密钥创建',
      'POST',
      `/api/resources/${ids.ai.id}/ai-upstream-keys`,
      body({
        name: '备份密钥',
        key: 'sk-backup-p2cd',
      }),
    ],
    [
      '上游密钥更新',
      'PUT',
      `/api/resources/${ids.ai.id}/ai-upstream-keys/1`,
      body({
        name: '备份密钥二',
        enabled: false,
      }),
    ],
    ['上游密钥删除', 'DELETE', `/api/resources/${ids.ai.id}/ai-upstream-keys/1`],
  ];
}

function sequenceResourceLifecycle(ids) {
  return [
    ['资源详情', 'GET', `/api/resources/${ids.rules.id}`],
    [
      '资源更新',
      'PUT',
      `/api/resources/${ids.crud.id}`,
      body({
        name: '合成临时资源改',
        revision: ids.crud.revision,
      }),
    ],
    ['资源复制', 'POST', `/api/resources/${ids.crud2.id}/duplicate`],
    ['资源删除', 'DELETE', `/api/resources/${ids.crud.id}`],
    ['资源可用性', 'GET', `/api/resources/${ids.ai.id}/availability?range=24h&tz=480`],
  ];
}

function sequenceAggregateCrud(ids) {
  return [
    ['聚合列表', 'GET', '/api/aggregates'],
    [
      '聚合创建',
      'POST',
      '/api/aggregates',
      body({
        name: '序列创建聚合',
        slug: 'p2cd-seq-agg',
        kind: 'rules',
        config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
        ruleIds: [ids.rules.id],
      }),
    ],
    [
      '聚合预览',
      'POST',
      '/api/aggregates/preview',
      body({
        name: '序列预览聚合',
        slug: 'p2cd-seq-preview',
        kind: 'rules',
        config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
        ruleIds: [ids.rules.id],
      }),
    ],
    ['聚合详情', 'GET', `/api/aggregates/${ids.aggRules.id}`],
  ];
}

function sequenceProfile(ids) {
  return [
    ['profile 预览', 'GET', `/api/aggregates/${ids.profile.id}/profile/preview`],
    ['profile 下载', 'GET', `/api/aggregates/${ids.profile.id}/profile/download`],
    ['profile 版本', 'GET', `/api/aggregates/${ids.profile.id}/profile/versions`],
    ['profile diff', 'GET', `/api/aggregates/${ids.profile.id}/profile/versions/diff?from=1&to=2`],
    [
      'profile 恢复',
      'POST',
      `/api/aggregates/${ids.profile.id}/profile/versions/1/restore`,
      body({
        revision: ids.profile.revision,
      }),
    ],
  ];
}

function sequenceAggregateAi(ids) {
  return [
    ['聚合预算读取', 'GET', `/api/aggregates/${ids.aggAi.id}/ai-budget`],
    [
      '聚合预算更新',
      'PUT',
      `/api/aggregates/${ids.aggAi.id}/ai-budget`,
      body({
        budget: { enabled: true, monthlyTokens: 2000 },
      }),
    ],
    [
      '聚合更新',
      'PUT',
      `/api/aggregates/${ids.aggRules.id}`,
      body({
        name: '合成规则聚合改',
        revision: ids.aggRules.revision,
      }),
    ],
    [
      '聚合启停',
      'PATCH',
      `/api/aggregates/${ids.aggRules.id}/enabled`,
      body({
        enabled: false,
        revision: ids.aggRules.revision + 1,
      }),
    ],
    ['聚合删除', 'DELETE', `/api/aggregates/${ids.aggThrowaway.id}`],
  ];
}

function sequenceTvbox(ids) {
  return [
    [
      'TVBox 模板更新',
      'PUT',
      `/api/resources/${ids.tvbox.id}/tvbox-templates`,
      body({
        epgTemplate: 'https://epg.example/{name}.xml?token=secret',
        logoTemplate: 'https://logo.example/{name}.png',
      }),
    ],
    [
      'TVBox 模板预览',
      'POST',
      `/api/resources/${ids.tvbox.id}/tvbox-templates/preview`,
      body({
        epgTemplate: 'https://epg.example/{name}.xml',
      }),
    ],
  ];
}

function sequenceResourceErrors(ids) {
  return [
    ['错误-资源不存在', 'GET', '/api/resources/999999'],
    [
      '错误-资源创建非法',
      'POST',
      '/api/resources',
      body({ name: '', slug: 'bad slug', kind: 'rules' }),
    ],
    ['错误-版本资源不存在', 'GET', '/api/resources/999999/versions'],
    ['错误-版本分页', 'GET', `/api/resources/${ids.rules.id}/versions?page=0`],
    [
      '错误-版本恢复缺失',
      'POST',
      `/api/resources/${ids.rules.id}/versions/999999/restore`,
      body({
        revision: ids.rulesRevision,
      }),
    ],
    ['错误-同步无来源', 'POST', `/api/resources/${ids.rules.id}/sync`, body({})],
    ['错误-AI Key 非 AI', 'GET', `/api/resources/${ids.rules.id}/ai-key`],
    ['错误-密钥不存在', 'DELETE', `/api/resources/${ids.ai.id}/ai-upstream-keys/999999`],
    ['错误-可用性非 AI', 'GET', `/api/resources/${ids.rules.id}/availability`],
    ['错误-导入非法', 'POST', '/api/resources/import', body({ url: '', kind: 'rules' })],
    ['错误-预览格式', 'GET', `/api/rule-formats/preview?format=unknown&resourceId=${ids.rules.id}`],
  ];
}

function sequenceAggregateErrors(ids) {
  return [
    ['错误-聚合不存在', 'GET', '/api/aggregates/999999'],
    [
      '错误-聚合非法',
      'POST',
      '/api/aggregates',
      body({ name: '', slug: 'bad slug', kind: 'rules' }),
    ],
    [
      '错误-聚合预览非法',
      'POST',
      '/api/aggregates/preview',
      body({ name: 'x', slug: 'p2cd-x', kind: 'rules', ruleIds: [] }),
    ],
    ['错误-profile 类型', 'GET', `/api/aggregates/${ids.aggRules.id}/profile/preview`],
    ['错误-profile 版本类型', 'GET', `/api/aggregates/${ids.aggRules.id}/profile/versions`],
    ['错误-聚合更新冲突', 'PUT', `/api/aggregates/${ids.aggRules.id}`, body({ revision: 999 })],
    [
      '错误-聚合启停冲突',
      'PATCH',
      `/api/aggregates/${ids.aggRules.id}/enabled`,
      body({ revision: 999 }),
    ],
    ['错误-资源更新冲突', 'PUT', `/api/resources/${ids.rules.id}`, body({ revision: 999 })],
    ['错误-聚合删除不存在', 'DELETE', '/api/aggregates/999999'],
    [
      '错误-TVBox 非资源',
      'PUT',
      `/api/resources/${ids.rules.id}/tvbox-templates`,
      body({
        epgTemplate: 'https://epg.example/{name}.xml',
      }),
    ],
  ];
}

function buildSequence(ids) {
  return [
    ...sequenceResourceBasics(ids),
    ...sequenceResourceAi(ids),
    ...sequenceResourceLifecycle(ids),
    ...sequenceAggregateCrud(ids),
    ...sequenceProfile(ids),
    ...sequenceAggregateAi(ids),
    ...sequenceTvbox(ids),
    ...sequenceResourceErrors(ids),
    ...sequenceAggregateErrors(ids),
  ];
}

/*
 * AI 多模型 P1a（2026-11-26）：审计新增「模型列表」行，属于公开契约扩展；
 * P2c/d 拆分等价性只比较既有字段，模型列表由 AI 模型/审计专项测试覆盖。
 */
function stripNewAiModelAuditFields(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!Array.isArray(value.changes)) return value;
  return {
    ...value,
    changes: value.changes.filter((entry) => entry?.field !== 'ai.models'),
  };
}

const AI_AGGREGATE_AUDIT_FIELDS = new Set([
  'config.modelIds',
  'config.targets',
  'config.mode',
  'config.strategy',
  'config.failover',
  'config.scene',
  'config.modelWeights',
]);

/** 2.6.0 AI 聚合审计字段有意改版（modelIds/strategy → mode/targets），由专项测试覆盖。 */
function stripAiAggregateAuditChanges(detail) {
  if (!detail || detail.kind !== 'ai' || !Array.isArray(detail.changes)) return detail;
  return {
    ...detail,
    summary: '[ai-aggregate-summary]',
    changes: detail.changes.filter((change) => !AI_AGGREGATE_AUDIT_FIELDS.has(change.field)),
  };
}

function domainAuditRows(instance, { slugReplacements = [] } = {}) {
  return instance.query
    .all(
      `SELECT action, target_type, target_id, target_name, detail
         FROM audit_logs
        WHERE action LIKE 'resource.%'
           OR action LIKE 'ai.%'
           OR action LIKE 'tvbox.%'
           OR action LIKE 'aggregate.%'
        ORDER BY id`,
    )
    .map((row) => {
      const detail = stripAiAggregateAuditChanges(
        stripNewAiModelAuditFields(normalize(JSON.parse(row.detail || '{}'))),
      );
      // profile 下载审计的 bytes 随 provider 段落变化，属于有意差异；只比较其余字段。
      if (row.action === 'aggregate.profile_download' && detail && typeof detail === 'object') {
        detail.bytes = '[profile-bytes]';
      }
      return {
        action: row.action,
        targetType: row.target_type,
        targetId: row.target_id,
        targetName: row.target_name,
        detail: slugReplacements.reduce((value, slug) => maskDuplicateSlug(value, slug), detail),
      };
    });
}

/* 真库已有审计行不能拿来和 [] 做 deepEqual（1042 行 diff 会超时）；只比较前后摘要。 */
function auditDigest(instance) {
  const rows = domainAuditRows(instance);
  return {
    count: rows.length,
    sha256: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
  };
}

test('基线 83690f4 与当前工作区：37 条路由合成矩阵 0 差异', async (t) => {
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p2cd-base-'));
  fs.rmdirSync(worktree);
  execFileSync('git', ['worktree', 'add', '--detach', worktree, BASE_COMMIT], {
    cwd: root,
    stdio: 'ignore',
  });
  const baseline = await startSyntheticInstance({ cwd: worktree });
  const current = await startSyntheticInstance({ cwd: root });
  t.after(async () => {
    await current.dispose();
    await baseline.dispose();
    try {
      execFileSync('git', ['worktree', 'remove', '--force', worktree], {
        cwd: root,
        stdio: 'ignore',
      });
    } catch {
      fs.rmSync(worktree, { recursive: true, force: true });
      execFileSync('git', ['worktree', 'prune'], { cwd: root, stdio: 'ignore' });
    }
  });

  const baselineIds = await seed(baseline);
  const currentIds = await seed(current);

  let compared = 0;
  let baselineDuplicateSlug = '';
  let currentDuplicateSlug = '';
  for (const [label, method, pathname, options = {}] of buildSequence(baselineIds)) {
    const currentPath = pathnameForCurrent(pathname, baselineIds, currentIds);
    const result = await compareRequest(
      label,
      currentPath,
      { method, ...options },
      current,
      baseline,
    );
    if (result.baselineDuplicateSlug) baselineDuplicateSlug = result.baselineDuplicateSlug;
    if (result.currentDuplicateSlug) currentDuplicateSlug = result.currentDuplicateSlug;
    compared += 1;
  }
  assert.equal(compared, buildSequence(baselineIds).length);
  assert.equal(compared >= 37, true, '合成矩阵至少覆盖 37 条路由');

  assert.deepEqual(
    domainAuditRows(current, { slugReplacements: [currentDuplicateSlug] }),
    domainAuditRows(baseline, { slugReplacements: [baselineDuplicateSlug] }),
    '审计行 0 差异',
  );
});

/* 两边自增 ID 从同一 seed 顺序生成；路径里只有 seed 对象 ID 需要按实例替换。 */
function pathnameForCurrent(pathname, baselineIds, currentIds) {
  let result = pathname;
  for (const key of Object.keys(baselineIds)) {
    const before = baselineIds[key];
    const after = currentIds[key];
    if (!before || !after || typeof before !== 'object' || typeof after !== 'object') continue;
    if (!before.id || !after.id || before.id === after.id) continue;
    result = result.replaceAll(`/${before.id}`, `/${after.id}`);
  }
  return result;
}

function addWorktree() {
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p2cd-base-'));
  fs.rmdirSync(worktree);
  execFileSync('git', ['worktree', 'add', '--detach', worktree, BASE_COMMIT], {
    cwd: root,
    stdio: 'ignore',
  });
  return worktree;
}

function removeWorktree(worktree) {
  try {
    execFileSync('git', ['worktree', 'remove', '--force', worktree], {
      cwd: root,
      stdio: 'ignore',
    });
  } catch {
    fs.rmSync(worktree, { recursive: true, force: true });
    execFileSync('git', ['worktree', 'prune'], { cwd: root, stdio: 'ignore' });
  }
}

const realMasterDir = realtestDirFromEnv();

/*
 * 真库只读子集：同一 master 各复制一份，基线/当前逐路由比较状态、响应头
 * 和 body 哈希。真实值不进入断言消息；失败只报路由、状态和哈希不一致。
 */
function buildRealRequests(current, resourceRows) {
  // 2.6.0 有意变更（资源 API 去公开字段、AI 聚合 config/自动聚合、同 base URL AI
  // 资源合并）使资源校验/列表/详情/聚合 body 不再跨版本逐字节相等；这些移出
  // parity 子集，由 AC-02/AC-10 与合并专项测试覆盖，这里只保留非 AI 资源版本端点。
  const requests = [];
  for (const row of resourceRows) {
    requests.push([`资源版本#${row.id}`, `/api/resources/${row.id}/versions?pageSize=2`]);
    const versions = current.instance.query.all(
      'SELECT id FROM resource_versions WHERE resource_id = ? ORDER BY version_no DESC',
      [row.id],
    );
    if (versions.length >= 2) {
      requests.push([
        `资源版本 diff#${row.id}`,
        `/api/resources/${row.id}/versions/diff?from=${versions[1].id}&to=${versions[0].id}`,
      ]);
    }
  }
  return requests;
}

function digestValue(value, { maskAccessToken = true } = {}) {
  const normalized = JSON.stringify(normalize(value, { maskAccessToken }));
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

/*
 * 真库仍是迁移前数据：2 条旧 slug 含下划线，按 P6 新规则会新增 slug 错误。
 * 只允许这组“新增 slug 错误”差异；剥离后其余条目、摘要计数和顺序继续哈希比较。
 * 迁移后新增数为 0 时退化为普通全量比较，不写死真库条数。
 */
function stripAddedSlugIssues(body) {
  let removed = 0;
  const items = [];
  for (const item of body.items || []) {
    const issues = item.issues || [];
    const kept = issues.filter((issue) => {
      const isSlugIssue = issue.level === 'error' && issue.message === SLUG_RULE_MESSAGE_CURRENT;
      if (isSlugIssue) removed += 1;
      return !isSlugIssue;
    });
    if (!kept.length) continue;
    items.push({ ...item, errors: item.errors - (issues.length - kept.length), issues: kept });
  }
  items.sort(
    (a, b) =>
      b.errors - a.errors ||
      b.warnings - a.warnings ||
      String(a.name).localeCompare(String(b.name), 'zh-CN'),
  );
  return { items, removed };
}

function assertValidationParity(label, baseline, current) {
  const left = baseline.body;
  const right = current.body;
  const { items, removed } = stripAddedSlugIssues(right);

  assert.equal(
    removed,
    right.summary.errors - left.summary.errors,
    `${label} 新增错误只能来自 slug 规则收紧`,
  );
  assert.equal(right.summary.warnings, left.summary.warnings, `${label} 警告数`);
  assert.equal(
    digestValue(items, { maskAccessToken: false }),
    digestValue(left.items || [], { maskAccessToken: false }),
    `${label} 剥离新增 slug 错误后条目 hash 不一致`,
  );
  assert.deepEqual(
    {
      ...right.summary,
      clean: left.summary.clean,
      withIssues: left.summary.withIssues,
      errors: left.summary.errors,
    },
    left.summary,
    `${label} 摘要归一化后不一致`,
  );
}

async function compareRealRequests(baseline, current, requests) {
  for (const [label, pathname] of requests) {
    const left = await baseline.instance.request(pathname);
    const right = await current.instance.request(pathname);
    assert.equal(right.status, left.status, `${label} status`);
    for (const header of ['content-type', 'cache-control']) {
      assert.equal(right.headers[header], left.headers[header], `${label} ${header}`);
    }
    if (pathname === '/api/resources/validation') {
      assertValidationParity(label, left, right);
      continue;
    }
    // 两侧来自同一 master 副本，accessToken 必须按原值比较（只生成哈希，不输出值）。
    assert.equal(
      digestResult(right, { maskAccessToken: false }),
      digestResult(left, { maskAccessToken: false }),
      `${label} status=${left.status} body-hash 不一致`,
    );
  }
}

/*
 * 2.6.0 启动迁移为未被启用聚合覆盖的可发布资源各建 1 个单资源聚合（本 fixture 9 个）：
 * 断言旧聚合不丢失、新增聚合命名/kind 正确、总数 = 基线 + 新增。
 */
function assertMigrationAggregateDelta(baseline, current) {
  const baselineAggregateRows = baseline.instance.query.all(
    'SELECT id, kind FROM aggregates ORDER BY id',
  );
  const aggregateRows = current.instance.query.all('SELECT id, kind FROM aggregates ORDER BY id');
  assert.equal(baselineAggregateRows.length, 8, '基线 83690f4 的旧聚合数');
  const baselineIds = new Set(baselineAggregateRows.map((row) => row.id));
  const extras = aggregateRows.filter((row) => !baselineIds.has(row.id));
  assert.equal(extras.length, 9, '迁移新增单资源聚合数（fixture 来源）');
  assert.equal(
    aggregateRows.length,
    baselineAggregateRows.length + extras.length,
    '聚合总数 = 基线聚合 + 迁移新增',
  );
  for (const row of extras) {
    const detail = current.instance.query.get('SELECT name, kind FROM aggregates WHERE id = ?', [
      row.id,
    ]);
    assert.match(String(detail.name), / · 单资源$/, '迁移新增聚合命名必须以「 · 单资源」结尾');
    assert.equal(
      ['rules', 'tvbox', 'book_source', 'file', 'ai'].includes(detail.kind),
      true,
      '迁移新增聚合 kind 必须是可发布资源类型',
    );
  }
  for (const row of baselineAggregateRows) {
    assert.equal(
      aggregateRows.some((currentRow) => currentRow.id === row.id),
      true,
      `基线聚合 #${row.id} 不得在迁移中丢失`,
    );
  }
}

test(
  '真库只读子集：基线 83690f4 vs 当前工作区',
  { skip: realMasterDir ? false : 'SUBDECK_REALTEST_DIR 未设置' },
  async (t) => {
    const worktree = addWorktree();
    let baseline = null;
    let current = null;
    t.after(async () => {
      try {
        if (current) {
          const evidence = await current.dispose();
          assert.equal(evidence.netAttempts, 0, '真库副本（当前）netAttempts 必须为 0');
        }
      } finally {
        try {
          if (baseline) {
            const evidence = await baseline.dispose();
            assert.equal(evidence.netAttempts, 0, '真库副本（基线）netAttempts 必须为 0');
          }
        } finally {
          removeWorktree(worktree);
        }
      }
    });
    baseline = await startRealCopyInstance({ cwd: worktree });
    current = await startRealCopyInstance();
    assert.ok(baseline && current, '设置环境变量后必须启动两份真库副本');

    const resourceRows = current.instance.query.all('SELECT id, kind FROM resources ORDER BY id');
    // 20 个旧资源 + 1 个 AI 集群（9 个同 base URL 的 AI 资源归档）。
    assert.equal(resourceRows.length, 21);
    assertMigrationAggregateDelta(baseline, current);

    const auditBefore = {
      baseline: auditDigest(baseline.instance),
      current: auditDigest(current.instance),
    };
    // 2.6.0 AI 模型/聚合迁移会改写 ai_model 行的 models/mappings，旧版本 payload
    // 的 currentVersion 标记随之变化；版本端点 parity 只保留非 AI 资源。
    const versionRows = resourceRows.filter((row) => row.kind !== 'ai_model');
    const requests = buildRealRequests(current, versionRows);
    await compareRealRequests(baseline, current, requests);
    assert.equal(requests.length >= 4, true, '真库只读子集至少 4 个请求');
    assert.deepEqual(
      auditDigest(current.instance),
      auditBefore.current,
      '只读子集不得新增域审计（当前）',
    );
    assert.deepEqual(
      auditDigest(baseline.instance),
      auditBefore.baseline,
      '只读子集不得新增域审计（基线）',
    );
  },
);

function digestResult(result, { maskAccessToken = true } = {}) {
  return digestValue(result.body !== null ? result.body : result.text, { maskAccessToken });
}
