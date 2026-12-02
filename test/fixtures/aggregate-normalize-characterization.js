/*
 * normalizeAggregateInput 特征测试的数据集与执行器（S4-3）。
 *
 * - 本模块不 import src/**：insertResource / normalizeAggregateInput 由测试文件在设置
 *   DATA_DIR 之后注入，保证同一文件在拆分前（57edaed）与拆分后都能跑。
 * - 资源按固定顺序插入全新库，id 由自增得到并在 seed 时断言（RID）；书源合集最后插入，
 *   「还没有书源合集」用例在插入书源之前执行。
 * - 随机值：新建且未提交 slug 时校验 `<前缀>-[a-z0-9]{8}` 后替换为 `<slug:前缀>`；
 *   不在 KNOWN_TOKENS 里的非空访问密钥校验 randomToken(24) 形状后替换为 `<token>`。
 * - token、上游 key、baseUrl、上游 model 都是带 s43 前缀的假值，只用于断言不外带。
 */

export const BOOK_SOURCE_KIND = 'legado_book_source';
export const FAKE_CIPHER = 'v1.s43.fake-cipher';
export const FAKE_BASE_URL = 'https://api.example.test';
export const FAKE_UPSTREAM_MODEL = 's43c-upstream-model';
export const RES_TOKEN = 's43c-restok-secret';

export const TOKENS = {
  old: 'oldtok1',
  explicit: 'abcdef',
  five: 'abcde',
  link: 's43c-linktok',
  ai: 's43c-aitok1',
};
export const KNOWN_TOKENS = new Set([...Object.values(TOKENS), ' abcdef ', '  ']);

export const RID = {
  ruleOn: 1,
  ruleOff: 2,
  ruleDomain: 3,
  ruleLegado: 4,
  tvOn: 5,
  tvOff: 6,
  aiKey: 7,
  aiNoKey: 8,
  aiNone: 9,
  aiOff: 10,
  aiTts: 11,
  aiAsr: 12,
  aiImage: 13,
  aiEmbed: 14,
  bookOn: 15,
  bookOff: 16,
};

const BASE_RESOURCE = {
  behavior: 'classical',
  format: 'text',
  interval: 86400,
  description: '',
  content: '',
  accessToken: RES_TOKEN,
  enabled: true,
};

/* [key, kind, ruleType, behavior, enabled] */
const PLAIN_RESOURCES = [
  ['ruleOn', 'rules', 'proxy', 'classical', true],
  ['ruleOff', 'rules', 'proxy', 'classical', false],
  ['ruleDomain', 'rules', 'proxy', 'domain', true],
  ['ruleLegado', 'rules', 'replace', 'classical', true],
  ['tvOn', 'tvbox_json', '', 'classical', true],
  ['tvOff', 'tvbox_json', '', 'classical', false],
];

/* [key, enabled, aiKeyCipher, auth, modelType] */
const AI_RESOURCES = [
  ['aiKey', true, FAKE_CIPHER, 'x-api-key', 'chat'],
  ['aiNoKey', true, '', 'x-api-key', 'chat'],
  ['aiNone', true, '', 'none', 'chat'],
  ['aiOff', false, FAKE_CIPHER, 'x-api-key', 'chat'],
  ['aiTts', true, FAKE_CIPHER, 'x-api-key', 'tts'],
  ['aiAsr', true, FAKE_CIPHER, 'x-api-key', 'asr'],
  ['aiImage', true, FAKE_CIPHER, 'x-api-key', 'image'],
  ['aiEmbed', true, FAKE_CIPHER, 'x-api-key', 'embedding'],
];

function insertChecked(insertResource, key, resource) {
  const created = insertResource({
    ...BASE_RESOURCE,
    slug: `s43c-${key.toLowerCase()}`,
    name: `s43c-${key}`,
    ...resource,
  });
  if (Number(created.id) !== RID[key]) {
    throw new Error(`资源 ${key} 的 id 应为 ${RID[key]}，实际 ${created.id}`);
  }
}

/** 第一阶段：规则、TVBox 源、AI 模型（不含书源合集）。 */
export function seedBase(insertResource) {
  for (const [key, kind, ruleType, behavior, enabled] of PLAIN_RESOURCES) {
    insertChecked(insertResource, key, { kind, ruleType, behavior, enabled });
  }
  for (const [key, enabled, aiKeyCipher, auth, modelType] of AI_RESOURCES) {
    insertChecked(insertResource, key, {
      kind: 'ai_model',
      enabled,
      aiKeyCipher,
      ai: {
        protocol: 'anthropic',
        endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
        baseUrl: FAKE_BASE_URL,
        model: FAKE_UPSTREAM_MODEL,
        auth,
        allowPrivate: false,
        modelType,
      },
    });
  }
}

/** 第二阶段：书源合集（启用 + 停用）。 */
export function seedBookSources(insertResource) {
  insertChecked(insertResource, 'bookOn', { kind: BOOK_SOURCE_KIND, content: '[]' });
  insertChecked(insertResource, 'bookOff', {
    kind: BOOK_SOURCE_KIND,
    content: '[]',
    enabled: false,
  });
}

/** 与 rowToAggregate 返回形状一致的 existing（不落库）。 */
export function ex(kind, extra = {}) {
  return {
    slug: `s43c-ex-${kind}`,
    name: `s43c-旧${kind}`,
    kind,
    collection: '',
    config: {},
    ruleIds: [],
    rulePolicies: {},
    options: {},
    accessToken: TOKENS.old,
    enabled: false,
    hidden: true,
    ...extra,
  };
}

const SLUG_SUFFIX = /^(.+)-([a-z0-9]{8})$/;
const TOKEN_SHAPE = /^sk-[A-Za-z0-9]{48}$/;

function slugSubmitted(input = {}) {
  return input.slug !== undefined && input.slug !== null && String(input.slug).trim() !== '';
}

function maskSlug(value, testCase) {
  if (testCase.existing || slugSubmitted(testCase.input) || !value.slug) return value.slug;
  const match = SLUG_SUFFIX.exec(value.slug);
  if (!match) throw new Error(`${testCase.id}: 随机 slug 形状不符：${value.slug}`);
  return `<slug:${match[1]}>`;
}

function maskToken(value, testCase, generated) {
  const token = value.accessToken;
  if (!token || KNOWN_TOKENS.has(token)) return token;
  if (token === String(testCase.input?.accessToken ?? '').trim()) return token;
  if (token === testCase.existing?.accessToken) return token;
  if (!TOKEN_SHAPE.test(token)) throw new Error(`${testCase.id}: 生成的访问密钥形状不符`);
  if (generated.has(token)) throw new Error(`${testCase.id}: 生成的访问密钥重复`);
  generated.add(token);
  return '<token>';
}

/**
 * 执行一个用例：existing 先 structuredClone，调用后断言未被修改；
 * 返回 { result, existingMutated } 中 result 的随机字段已替换为占位。
 */
export function runCase(normalize, testCase, generated) {
  const existing = testCase.existing ? structuredClone(testCase.existing) : null;
  const before = existing ? JSON.stringify(existing) : '';
  const input = structuredClone(testCase.input ?? {});
  const raw =
    testCase.noArgs === true
      ? normalize()
      : existing
        ? normalize(input, existing)
        : normalize(input);
  const existingMutated = existing ? JSON.stringify(existing) !== before : false;
  const value = { ...raw.value };
  value.slug = maskSlug(raw.value, testCase);
  value.accessToken = maskToken(raw.value, testCase, generated);
  return { result: { ...raw, value }, rawResult: raw, existingMutated };
}

/** 访问密钥矩阵分类：保留 / 清除 / 生成 / 显式。 */
export function classifyToken(token, testCase) {
  if (token === '<token>') return 'generated';
  if (token === '') return 'cleared';
  if (testCase.existing && token === testCase.existing.accessToken) return 'kept';
  return 'explicit';
}
