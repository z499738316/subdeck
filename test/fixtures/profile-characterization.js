/*
 * normalizeProfileConfig / buildProfileContent 特征测试的数据集与用例矩阵（S4-2）。
 *
 * - 本模块不 import src/**：db 等依赖由测试文件在设置 DATA_DIR 之后注入。
 * - 资源/聚合一律显式指定 id 与固定 slug；启用订阅都预建固定 slug 的隐藏链接，
 *   保证 createLinks:false 也不会分配随机 slug。
 * - token 全部是带 char- 前缀的假值，含 & + / = # 空格 与中文，用于锁定 encodeURIComponent。
 */

export const TOKENS = {
  main: 'char-tok a+b/c=d&e 中',
  link: 'char-linktok#x&y',
  ruleDomain: 'char-rtok&1+/',
  ruleAgg: 'char-aggtok/=',
  noLink: 'char-nolinktok?&=',
};

export const SUB = {
  main: 'char-主订阅',
  backup: 'char-备用',
  free: 'char-free',
  off: 'char-off',
  off2: 'char-off2',
  cjkA: '甲订阅',
  cjkB: '乙订阅',
  dotA: 'a.b',
  dotB: 'a b',
  long: `char-${'L'.repeat(70)}`,
  inject: 'char-q"\\: #{{BASE}}',
  ctlOff: 'char-ctl\r\nz\u0000\u007f',
  noLink: 'char-nolink',
};

const LONG_RULE_SLUG = `r-${'s'.repeat(70)}`;

const HIDDEN_LINKS = [
  [9201, SUB.main, 'subchar00001', TOKENS.main],
  [9202, SUB.backup, 'subchar00002', TOKENS.link],
  [9203, SUB.free, 'subchar00003', null],
  [9204, SUB.cjkA, 'subchar00004', null],
  [9205, SUB.cjkB, 'subchar00005', null],
  [9206, SUB.dotA, 'subchar00006', null],
  [9207, SUB.dotB, 'subchar00007', null],
  [9208, SUB.long, 'subchar00008', null],
  [9209, SUB.inject, 'subchar00009', null],
];

/* [id, slug, name, kind, ruleType, behavior, format, enabled, accessToken] */
const RULE_RESOURCES = [
  [9001, 'r-domain', 'char-域名规则', 'rules', 'proxy', 'domain', 'yaml', 1, TOKENS.ruleDomain],
  [9002, 'r-classic', 'char-经典规则', 'rules', 'proxy', 'classical', 'text', 1, null],
  [9003, 'r-ip', 'char-IP规则', 'rules', 'proxy', 'ipcidr', 'text', 1, null],
  [9004, 'r-off', 'char-停用规则', 'rules', 'proxy', 'domain', 'text', 0, null],
  [9005, 'r-legado', 'char-书源规则', 'rules', 'replace', 'classical', 'text', 1, null],
  [9006, 'r-notrules', 'char-非规则', 'tvbox', '', 'classical', 'text', 1, null],
  [9007, 'r-weird', 'char-怪异规则', 'rules', 'proxy', 'weird', 'json', 1, null],
  [9008, 'r.x', 'char-rx点', 'rules', 'proxy', 'classical', 'text', 1, null],
  [9009, 'r_x', 'char-rx下划线', 'rules', 'proxy', 'classical', 'text', 1, null],
  [9010, 'r_x_2', 'char-rx2', 'rules', 'proxy', 'classical', 'text', 1, null],
  [9011, LONG_RULE_SLUG, 'char-长slug规则', 'rules', 'proxy', 'classical', 'text', 1, null],
  [9012, 'r-ctl', 'char-ctl规则\n#x', 'rules', 'proxy', 'domain', 'text', 0, null],
];

/* [id, slug, name, kind, config(text), enabled, accessToken] */
const RULE_AGGREGATES = [
  [
    9101,
    'ragg-a',
    'char-规则聚合',
    'rules',
    '{"ruleType":"proxy","behavior":"domain","format":"yaml"}',
    1,
    TOKENS.ruleAgg,
  ],
  [9102, 'ragg-off', 'char-停用聚合', 'rules', '{"ruleType":"proxy"}', 0, null],
  [9103, 'ragg-legado', 'char-书源聚合', 'rules', '{"ruleType":"replace"}', 1, null],
  [9104, 'ragg-sub', 'char-订阅聚合', 'substore', '{}', 1, null],
  [9105, 'ragg-bare', 'char-裸聚合', 'rules', '{}', 1, null],
  [9106, 'ragg-broken', 'char-损坏聚合', 'rules', 'not json', 1, null],
];

function insertAggregateRow(db, [id, slug, name, kind, config, enabled, token], hidden) {
  const now = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO aggregates
      (id, slug, name, kind, collection, config, access_token, enabled, hidden, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?)`,
  ).run(id, slug, name, kind, config, token, enabled, hidden, now, now);
}

function insertRuleResource(
  db,
  [id, slug, name, kind, ruleType, behavior, format, enabled, token],
) {
  const now = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO resources
      (id, slug, name, kind, rule_type, behavior, format, content, access_token, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'DOMAIN,example.com,REJECT', ?, ?, ?, ?)`,
  ).run(id, slug, name, kind, ruleType, behavior, format, token, enabled, now, now);
}

/** 写入全部固定数据；只在测试开头调用一次。 */
export function seedData({ db, setSubscriptionAccessToken, setSubscriptionEnabled }) {
  for (const row of RULE_RESOURCES) insertRuleResource(db, row);
  for (const row of RULE_AGGREGATES) insertAggregateRow(db, row, 0);
  for (const [id, name, slug, token] of HIDDEN_LINKS) {
    const config = JSON.stringify({ subscriptions: [name] });
    insertAggregateRow(db, [id, slug, `${name} · 订阅链接`, 'substore', config, 1, token], 1);
  }
  setSubscriptionAccessToken(SUB.main, TOKENS.main);
  setSubscriptionAccessToken(SUB.noLink, TOKENS.noLink);
  for (const name of [SUB.off, SUB.off2, SUB.ctlOff]) setSubscriptionEnabled(name, false);
}

/* ------------------------------------------------------------------ */
/* 执行器：把一次调用的全部可观察输出整理成可 JSON 化的对象              */
/* ------------------------------------------------------------------ */

export function runNormalize(normalizeProfileConfig, testCase) {
  const warnings = [];
  const errors = [];
  const fieldErrors = [];
  if (testCase.noArgs) {
    return { result: normalizeProfileConfig(), warnings, errors, fieldErrors };
  }
  const options = { ...(testCase.options || {}), warnings, errors, fieldErrors };
  const result = normalizeProfileConfig(testCase.raw, options);
  return { result, warnings, errors, fieldErrors };
}

export function runBuild(buildProfileContent, HttpError, testCase) {
  try {
    const out = buildProfileContent(testCase.aggregate, testCase.options);
    return {
      content: out.content,
      stats: out.stats,
      warnings: out.warnings,
      skipped: out.skipped,
    };
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    return {
      error: { name: err.name, status: err.status, message: err.message, extra: err.extra },
    };
  }
}

const SLUG_PATTERN = /\/sub\/sub-[a-z0-9]{8}\.yaml/g;

function countAggregates(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM aggregates').get().n;
}

/**
 * 无隐藏链接时的 createLinks 路径：slug 随机，替换为占位后比较；
 * 先 false（不得写库）再 true（写入 1 行隐藏链接）。
 */
export function runNoLink({ db }, buildProfileContent) {
  const aggregate = { name: 'nolink', config: { subscriptions: [SUB.noLink] } };
  const before = countAggregates(db);
  const preview = buildProfileContent(aggregate, { createLinks: false, maskTokens: true });
  const afterPreview = countAggregates(db);
  const created = buildProfileContent(aggregate, { createLinks: true });
  const afterCreate = countAggregates(db);
  const row = db
    .prepare(
      `SELECT name, kind, config, enabled, hidden, access_token FROM aggregates
        WHERE kind = 'substore' AND hidden = 1 AND name = ?`,
    )
    .get(`${SUB.noLink} · 订阅链接`);
  return {
    rowsAddedByPreview: afterPreview - before,
    rowsAddedByCreate: afterCreate - afterPreview,
    previewContent: preview.content.replace(SLUG_PATTERN, '/sub/<slug>.yaml'),
    createdContent: created.content.replace(SLUG_PATTERN, '/sub/<slug>.yaml'),
    row: {
      name: row.name,
      kind: row.kind,
      config: row.config,
      enabled: row.enabled,
      hidden: row.hidden,
      tokenMatches: row.access_token === TOKENS.noLink,
    },
  };
}
