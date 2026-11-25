// S6-Opt-3 查询基准的合成数据集生成器（只给 scripts/perf-query-bench.mjs 与单测使用）。
// 确定性：固定 seed、固定 kind 分布、固定 21.2 天时间窗口；只用 node: 内置模块，不 import src。
// 数据值只用保留/示例标识（TEST-NET IP、synthetic-* slug/名称），不含生产 slug/域名/IP/UA。
// 写库只允许落在调用方用 mkdtempSync 建出的临时 DATA_DIR。

export const SYNTHETIC_ROWS = 245_088;
export const SYNTHETIC_SEED = 20_261_125;
export const SYNTHETIC_WRITE_ROWS = 10_000;
export const SYNTHETIC_WINDOW_DAYS = 21.2;
export const SYNTHETIC_NOW = Date.parse('2026-11-25T00:00:00.000Z');
const DAY_MS = 86_400_000;
const WINDOW_MS = Math.round(SYNTHETIC_WINDOW_DAYS * DAY_MS);
const DEFAULT_ROWS = SYNTHETIC_ROWS;

export const SYNTHETIC_KIND_DISTRIBUTION = Object.freeze([
  Object.freeze({ kind: 'ai', count: 240_338 }),
  Object.freeze({ kind: 'subscription', count: 2_392 }),
  Object.freeze({ kind: 'rules', count: 950 }),
  Object.freeze({ kind: 'tvbox', count: 647 }),
  Object.freeze({ kind: 'booksource', count: 437 }),
  Object.freeze({ kind: 'raw', count: 114 }),
  Object.freeze({ kind: 'opml', count: 79 }),
  Object.freeze({ kind: 'family', count: 54 }),
  Object.freeze({ kind: 'tocrule', count: 39 }),
  Object.freeze({ kind: 'replacerule', count: 38 }),
]);

export const ACCESS_LOG_SORT_INDEX_NAMES = Object.freeze([
  'idx_access_logs_created',
  'idx_access_logs_kind_created',
  'idx_access_logs_target_created',
]);

export const ACCESS_LOG_COLUMNS = Object.freeze([
  'created_at',
  'kind',
  'target_type',
  'target_id',
  'target_name',
  'slug',
  'variant',
  'method',
  'path',
  'status',
  'bytes',
  'duration_ms',
  'ip',
  'user_agent',
  'detail',
  'model',
  'upstream_model',
  'input_tokens',
  'output_tokens',
  'is_stream',
  'first_byte_ms',
]);

const INSERT_SQL = `INSERT INTO access_logs (${ACCESS_LOG_COLUMNS.join(', ')})
  VALUES (${ACCESS_LOG_COLUMNS.map(() => '?').join(', ')})`;

const KIND_META = Object.freeze({
  ai: {
    targetType: 'ai_model',
    targetId: 1,
    method: 'POST',
    path: '/cc/synthetic-channel-a/v1/messages',
  },
  subscription: { targetType: 'aggregate', targetId: 1, method: 'GET', path: '/sub/synthetic-sub' },
  rules: {
    targetType: 'aggregate',
    targetId: 2,
    method: 'GET',
    path: '/rules/proxy/synthetic-rules.list',
  },
  tvbox: { targetType: 'tvbox', targetId: 1, method: 'GET', path: '/tvbox/synthetic-tvbox.json' },
  booksource: {
    targetType: 'booksource',
    targetId: 1,
    method: 'GET',
    path: '/booksource/synthetic-book.json',
  },
  raw: { targetType: 'aggregate', targetId: 3, method: 'GET', path: '/raw/synthetic-raw.txt' },
  opml: { targetType: 'aggregate', targetId: 4, method: 'GET', path: '/opml/synthetic-opml.xml' },
  family: {
    targetType: 'family',
    targetId: 1,
    method: 'GET',
    path: '/family/synthetic-family.json',
  },
  tocrule: {
    targetType: 'aggregate',
    targetId: 5,
    method: 'GET',
    path: '/rules/tocrule/synthetic-toc.json',
  },
  replacerule: {
    targetType: 'aggregate',
    targetId: 5,
    method: 'GET',
    path: '/rules/replacerule/synthetic-replacer.json',
  },
});

// 按行数等比缩放生产分布；最大余数法保证各 kind 计数之和精确等于 rows。
export function scaledDistribution(rows = DEFAULT_ROWS) {
  const baseTotal = SYNTHETIC_KIND_DISTRIBUTION.reduce((sum, item) => sum + item.count, 0);
  const raw = SYNTHETIC_KIND_DISTRIBUTION.map((item) => (item.count * rows) / baseTotal);
  const counts = raw.map(Math.floor);
  let remainder = rows - counts.reduce((sum, value) => sum + value, 0);
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let cursor = 0; remainder > 0; cursor += 1, remainder -= 1) {
    counts[order[cursor % order.length].index] += 1;
  }
  return SYNTHETIC_KIND_DISTRIBUTION.map((item, index) => ({
    kind: item.kind,
    count: counts[index],
  })).filter((item) => item.count > 0);
}

// kind 不按插入顺序成块：用与 rows 互素的乘数把行号映射成 0..rows-1 的排列，
// 保证每个 rank 恰好出现一次（分布精确）且各种 kind 在时间轴上交错。
export function buildKindPlan(rows = DEFAULT_ROWS, seed = SYNTHETIC_SEED) {
  const distribution = scaledDistribution(rows);
  let upTo = 0;
  const cumulative = distribution.map(({ kind, count }) => {
    upTo += count;
    return { kind, upTo };
  });
  return { rows, seed, distribution, cumulative };
}

export function kindAtIndex(index, plan) {
  const rank = (index * 7919 + 104_729 + plan.seed) % plan.rows;
  return plan.cumulative.find((item) => rank < item.upTo).kind;
}

function syntheticDetail(kind, index) {
  if (kind !== 'ai') return '{}';
  if (index % 5 === 0) return '{"resource_slug":"synthetic-channel-b"}';
  if (index % 5 === 1)
    return '{"upstream_resource":"synthetic-upstream","modelName":"synthetic-model-b"}';
  const cache = index % 7 === 0 ? ',"cache":{"read_tokens":10,"creation_tokens":5}' : '';
  return `{"resource_id":${index % 13 === 0 ? 2 : 1}${cache}}`;
}

function syntheticRow(index, kind, plan, { startAt, spreadMs }) {
  const meta = KIND_META[kind];
  const isAi = kind === 'ai';
  const createdAt = new Date(startAt - Math.floor((index * spreadMs) / plan.rows)).toISOString();
  const status = index % 97 === 0 ? 500 : index % 89 === 0 ? 429 : 200;
  return [
    createdAt,
    kind,
    meta.targetType,
    meta.targetId,
    `synthetic-target-${kind}`,
    isAi ? 'synthetic-channel-a' : `synthetic-${kind}`,
    '',
    meta.method,
    meta.path,
    status,
    100 + (index % 5000),
    10 + (index % 2900),
    `192.0.2.${(index % 254) + 1}`,
    'synthetic-agent/1.0',
    syntheticDetail(kind, index),
    isAi ? (index % 5 === 0 ? 'synthetic-model-b' : 'synthetic-model-a') : '',
    isAi ? 'synthetic-upstream-model' : '',
    isAi ? index % 1000 : 0,
    isAi ? index % 500 : 0,
    isAi && index % 10 < 7 ? 1 : 0,
    isAi ? (index % 20 === 0 ? 0 : 5 + (index % 495)) : 0,
  ];
}

// 一个事务批量插入；返回本次实际使用的 kind 分布（供调用方校验）。
export function insertSyntheticAccessLogs(
  db,
  {
    rows = SYNTHETIC_ROWS,
    now = SYNTHETIC_NOW,
    seed = SYNTHETIC_SEED,
    spreadMs = WINDOW_MS,
    startAt = now,
  } = {},
) {
  const plan = buildKindPlan(rows, seed);
  const statement = db.prepare(INSERT_SQL);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (let index = 0; index < rows; index += 1) {
      const kind = kindAtIndex(index, plan);
      statement.run(...syntheticRow(index, kind, plan, { startAt, spreadMs }));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return plan.distribution;
}

export function readKindDistribution(db) {
  return db
    .prepare('SELECT kind, COUNT(*) AS n FROM access_logs GROUP BY kind ORDER BY kind')
    .all()
    .map((row) => ({ kind: row.kind, count: Number(row.n) }));
}

export function sortableDistribution(distribution) {
  return [...distribution].sort((a, b) => a.kind.localeCompare(b.kind));
}

export function verifyKindDistribution(db, expected) {
  const actual = readKindDistribution(db);
  if (JSON.stringify(actual) !== JSON.stringify(sortableDistribution(expected))) {
    throw new Error('synthetic_distribution_mismatch');
  }
  return actual;
}

// 旧库的 3 个排序索引定义（S6-Opt-3 迁移前）；kind_model 索引不参与本次变更。
const LEGACY_INDEX_DDL = Object.freeze([
  'DROP INDEX IF EXISTS idx_access_logs_created',
  'DROP INDEX IF EXISTS idx_access_logs_kind_created',
  'DROP INDEX IF EXISTS idx_access_logs_target_created',
  'CREATE INDEX idx_access_logs_created ON access_logs(created_at DESC)',
  'CREATE INDEX idx_access_logs_kind_created ON access_logs(kind, created_at DESC)',
  'CREATE INDEX idx_access_logs_target_created ON access_logs(target_type, target_id, created_at DESC)',
]);

export function installLegacyAccessLogIndexes(db) {
  db.exec(LEGACY_INDEX_DDL.join(';\n'));
}

export function assertSortIndexName(name) {
  if (!ACCESS_LOG_SORT_INDEX_NAMES.includes(name)) throw new Error('unknown_index_name');
  return name;
}

export function accessLogSortIndexes(db) {
  return db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'access_logs' ORDER BY name",
    )
    .all()
    .filter((row) => ACCESS_LOG_SORT_INDEX_NAMES.includes(row.name))
    .map((row) => ({ name: row.name, sql: String(row.sql || '') }));
}

export function accessLogIndexXInfo(db, name) {
  assertSortIndexName(name);
  return db
    .prepare(`PRAGMA index_xinfo(${name})`)
    .all()
    .filter((row) => Number(row.key) === 1)
    .map((row) => ({ name: String(row.name || ''), desc: Number(row.desc) === 1 }));
}

export function sortIndexesUpgraded(db) {
  return ACCESS_LOG_SORT_INDEX_NAMES.every((name) => {
    const columns = accessLogIndexXInfo(db, name);
    return columns.length > 0 && columns[columns.length - 1].name === 'id' && columns.at(-1).desc;
  });
}

export function percentileNearestRank(sortedValues, p) {
  if (!sortedValues.length) return null;
  const rank = Math.ceil((p / 100) * sortedValues.length);
  return sortedValues[Math.min(sortedValues.length, Math.max(1, rank)) - 1];
}
