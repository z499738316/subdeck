// P2-DATA 真实生成失败回归：MCP 工具名跨表一致、唯一约束与碰撞兜底；4 profile/78 行。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { Database } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { insert } from './helpers/fixture-synthetic-insert.ts';
import { generateFixture } from '../tools/fixture-snapshot.ts';
import { createToolNameMapper } from '../tools/fixture/consistency.ts';
import { digest } from '../tools/fixture/deterministic.ts';
import { isStrictSentinel } from '../tools/fixture/sentinel.ts';

type SyntheticSource = {
  root: string;
  source: string;
  cleanup: () => void;
};
type GeneratedFixture = { out: string };
type ProfileSpec = {
  key: string;
  name: string;
  description: string;
  offset: number;
  count: number;
};
type ToolCacheRow = {
  name: string;
  originalName: string;
  title: string;
  description: string;
  annotations: { readOnlyHint: boolean };
  inputSchema: { type: string; properties: Record<string, unknown> };
};
type ProfileToolRow = { rid: number; profile_key: string; tool_name: string };
type PrefRow = { rid: number; server_id: number; tool_name: string };
type AggregationToolRow = {
  rid: number;
  aggregation_id: number;
  server_id: number;
  tool_name: string;
};
type CacheRow = { rid: number; tools_json: string };
type TokenRow = { rid: number; endpoint_type: string; tool_scope: string };

const TOOL_SENTINEL_RE = /^tool-[0-9a-f]{10}(?:-[0-9a-f]{12})?$/;
const TOOL_NAMES = Array.from(
  { length: 22 },
  (_, index) => `mcp_tool_${String(index + 1).padStart(2, '0')}`,
);
const NOW = '2026-11-10T00:00:00.000Z';
const PROFILE_SPEC_ROWS: Array<[string, string, string, number, number]> = [
  ['readonly', '只读', '只能读取本地数据，不发起外部网络请求。', 0, 22],
  ['builder', '构建', '读取数据，并允许抓取网页、搜索、探测与实测。', 2, 20],
  ['full', '完整', '全部非写工具（P0 与构建档相同，写操作仍走网页确认）。', 4, 20],
  ['admin', '管理', 'P0 与完整档相同；不会获得 propose_* 或任何写工具。', 6, 16],
];
const PROFILE_SPECS = PROFILE_SPEC_ROWS.map(
  ([key, name, description, offset, count]): ProfileSpec => ({
    key,
    name,
    description,
    offset,
    count,
  }),
);

let ctx: SyntheticSource;
let sourcePath: string;
let generated: GeneratedFixture;
function namesFor(offset: number, count: number) {
  return Array.from({ length: count }, (_, i) => TOOL_NAMES[(offset + i) % TOOL_NAMES.length]);
}

const PROFILE_TOOLS = Object.fromEntries(
  PROFILE_SPECS.map((spec) => [spec.key, namesFor(spec.offset, spec.count)]),
);

function copySource(name: string) {
  const target = path.join(ctx.root, `${name}.db`);
  fs.copyFileSync(ctx.source, target);
  fs.chmodSync(target, 0o600);
  return target;
}

function rows<T = unknown>(db: Database, sql: string, ...params: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

function one<T = unknown>(db: Database, sql: string, ...params: SQLInputValue[]): T {
  return db.prepare(sql).get(...params) as T;
}

function toolCacheRows(names: string[]): ToolCacheRow[] {
  return names.map((name) => ({
    name,
    originalName: name,
    title: `标题-${name}`,
    description: `描述-${name}`,
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {} },
  }));
}

function insertProfileTools(db: Database) {
  for (const spec of PROFILE_SPECS) {
    if (spec.key !== 'readonly') {
      insert(db, 'mcp_profiles', {
        key: spec.key,
        name: spec.name,
        description: spec.description,
        created_at: NOW,
        updated_at: NOW,
      });
    }
    for (const tool of PROFILE_TOOLS[spec.key]) {
      insert(db, 'mcp_profile_tools', { profile_key: spec.key, tool_name: tool, enabled: 1 });
    }
  }
}

function insertPrefsAndAggregationTools(db: Database) {
  for (const tool of TOOL_NAMES) {
    insert(db, 'mcp_tool_prefs', { server_id: 0, tool_name: tool, enabled: 1, updated_at: NOW });
    insert(db, 'mcp_aggregation_tools', {
      aggregation_id: 1,
      server_id: 1,
      tool_name: tool,
      enabled: 1,
    });
  }
  for (const tool of TOOL_NAMES.slice(0, 10)) {
    insert(db, 'mcp_tool_prefs', { server_id: 1, tool_name: tool, enabled: 1, updated_at: NOW });
    insert(db, 'mcp_aggregation_tools', {
      aggregation_id: 1,
      server_id: 2,
      tool_name: tool,
      enabled: 1,
    });
  }
}

function insertToolCaches(db: Database) {
  insert(db, 'mcp_tool_cache', {
    server_kind: 'server',
    server_id: 1,
    tools_json: JSON.stringify(toolCacheRows(TOOL_NAMES)),
    tool_count: TOOL_NAMES.length,
    last_seen_at: NOW,
  });
  insert(db, 'mcp_tool_cache', {
    server_kind: 'aggregation',
    server_id: 1,
    tools_json: JSON.stringify(toolCacheRows(TOOL_NAMES.slice(0, 10))),
    tool_count: 10,
    last_seen_at: NOW,
  });
}

function insertTokens(db: Database) {
  insert(db, 'mcp_tokens', {
    name: '资源Token',
    endpoint_type: 'resource',
    endpoint_id: 1,
    profile: 'readonly',
    token_hash: 'a'.repeat(64),
    token_prefix: 'sdk_aaaaaaaa',
    tool_scope: JSON.stringify([TOOL_NAMES[0], `${TOOL_NAMES[1]}__${TOOL_NAMES[2]}`]),
    created_at: NOW,
  });
  insert(db, 'mcp_tokens', {
    name: '聚合Token',
    endpoint_type: 'aggregation',
    endpoint_id: 1,
    profile: 'builder',
    token_hash: 'b'.repeat(64),
    token_prefix: 'sdk_bbbbbbbb',
    tool_scope: JSON.stringify([`real-mcp__${TOOL_NAMES[3]}`, TOOL_NAMES[4]]),
    created_at: NOW,
  });
}

function seedMcpRows(file: string) {
  const db = new Database(file);
  try {
    db.exec('BEGIN');
    db.exec(
      'DELETE FROM mcp_profile_tools; DELETE FROM mcp_tool_prefs; ' +
        'DELETE FROM mcp_aggregation_tools; DELETE FROM mcp_tool_cache; DELETE FROM mcp_tokens;',
    );
    insertProfileTools(db);
    insertPrefsAndAggregationTools(db);
    insertToolCaches(db);
    insertTokens(db);
    db.exec('COMMIT');
    db.exec('PRAGMA journal_mode=DELETE');
  } finally {
    db.close();
  }
  for (const suffix of ['-wal', '-shm', '-journal']) fs.rmSync(`${file}${suffix}`, { force: true });
}

before(async () => {
  ctx = await createSyntheticSource();
  sourcePath = copySource('mcp-tool-names-source');
  seedMcpRows(sourcePath);
  generated = generateFixture({
    source: sourcePath,
    out: path.join(ctx.root, 'mcp-tool-names-out'),
    quiet: true,
    logger: () => {},
  }) as GeneratedFixture;
});

after(() => ctx?.cleanup());

function outputDbPath() {
  return path.join(generated.out, 'subdeck.db');
}

function readMapping(sourceDb: Database, outputDb: Database) {
  const sourceRows = rows<ProfileToolRow>(
    sourceDb,
    'SELECT rowid AS rid, profile_key, tool_name FROM mcp_profile_tools ORDER BY rowid',
  );
  const outputByRid = new Map(
    rows<{ rid: number; tool_name: string }>(
      outputDb,
      'SELECT rowid AS rid, tool_name FROM mcp_profile_tools ORDER BY rowid',
    ).map((row): [number, string] => [row.rid, row.tool_name]),
  );
  const mapping = new Map<string, string>();
  for (const row of sourceRows) {
    const masked = outputByRid.get(row.rid);
    assert.ok(masked);
    assert.match(masked, TOOL_SENTINEL_RE, `profile_tools 哨兵形状异常：${row.tool_name}`);
    if (mapping.has(row.tool_name)) {
      assert.equal(
        masked,
        mapping.get(row.tool_name),
        `同名工具跨 profile 不一致：${row.tool_name}`,
      );
    } else {
      mapping.set(row.tool_name, masked);
    }
  }
  return mapping;
}

function expectedScopeItem(
  item: string,
  endpointType: string,
  mapping: Map<string, string>,
  memberSlug: string,
) {
  const sep = item.indexOf('__');
  if (sep <= 0) return mapping.get(item);
  const mappedPrefix =
    endpointType === 'aggregation' ? memberSlug : mapping.get(item.slice(0, sep));
  return `${mappedPrefix}__${mapping.get(item.slice(sep + 2))}`;
}

function assertNoDuplicateKeys(db: Database, table: string, keyExpression: string) {
  const row = one<{ total: number; distinct_total: number }>(
    db,
    `SELECT COUNT(*) AS total, COUNT(DISTINCT ${keyExpression}) AS distinct_total FROM ${table}`,
  );
  assert.equal(row.total, row.distinct_total, `${table} 出现重复唯一键`);
}

function assertProfileShape(sourceDb: Database, mapping: Map<string, string>) {
  assert.equal(one<{ n: number }>(sourceDb, 'SELECT COUNT(*) AS n FROM mcp_profile_tools').n, 78);
  assert.equal(
    one<{ n: number }>(sourceDb, 'SELECT COUNT(DISTINCT profile_key) AS n FROM mcp_profile_tools')
      .n,
    4,
  );
  for (const spec of PROFILE_SPECS) {
    const count = one<{ n: number }>(
      sourceDb,
      'SELECT COUNT(*) AS n FROM mcp_profile_tools WHERE profile_key = ?',
      spec.key,
    ).n;
    assert.equal(count, spec.count, spec.key);
  }
  assert.equal(mapping.size, TOOL_NAMES.length, '不同原始工具名必须全部出现');
  assert.equal(
    new Set(mapping.values()).size,
    TOOL_NAMES.length,
    '不同原始工具名不得映射成同一哨兵',
  );
  for (const name of TOOL_NAMES) {
    const mapped = mapping.get(name);
    assert.ok(mapped);
    assert.match(mapped, TOOL_SENTINEL_RE, name);
  }
}

function assertPrefsAndAggregationTools(
  sourceDb: Database,
  outputDb: Database,
  mapping: Map<string, string>,
) {
  assertNoDuplicateKeys(outputDb, 'mcp_profile_tools', "profile_key || ':' || tool_name");
  const sourcePrefs = rows<PrefRow>(
    sourceDb,
    'SELECT rowid AS rid, server_id, tool_name FROM mcp_tool_prefs ORDER BY rowid',
  );
  const outputPrefs = new Map(
    rows<PrefRow>(
      outputDb,
      'SELECT rowid AS rid, server_id, tool_name FROM mcp_tool_prefs ORDER BY rowid',
    ).map((row): [number, PrefRow] => [row.rid, row]),
  );
  for (const source of sourcePrefs) {
    const mapped = outputPrefs.get(source.rid);
    assert.ok(mapped);
    assert.equal(mapped.server_id, source.server_id);
    assert.equal(mapped.tool_name, mapping.get(source.tool_name));
  }
  assertNoDuplicateKeys(outputDb, 'mcp_tool_prefs', "server_id || ':' || tool_name");

  const sourceTools = rows<AggregationToolRow>(
    sourceDb,
    'SELECT rowid AS rid, aggregation_id, server_id, tool_name FROM mcp_aggregation_tools ORDER BY rowid',
  );
  const outputTools = new Map(
    rows<AggregationToolRow>(
      outputDb,
      'SELECT rowid AS rid, aggregation_id, server_id, tool_name FROM mcp_aggregation_tools ORDER BY rowid',
    ).map((row): [number, AggregationToolRow] => [row.rid, row]),
  );
  for (const source of sourceTools) {
    const mapped = outputTools.get(source.rid);
    assert.ok(mapped);
    assert.equal(mapped.aggregation_id, source.aggregation_id);
    assert.equal(mapped.server_id, source.server_id);
    assert.equal(mapped.tool_name, mapping.get(source.tool_name));
  }
  assertNoDuplicateKeys(
    outputDb,
    'mcp_aggregation_tools',
    "aggregation_id || ':' || server_id || ':' || tool_name",
  );
}

function assertToolCaches(sourceDb: Database, outputDb: Database, mapping: Map<string, string>) {
  const sourceCaches = rows<CacheRow>(
    sourceDb,
    'SELECT rowid AS rid, tools_json FROM mcp_tool_cache ORDER BY rowid',
  );
  const outputCaches = new Map(
    rows<CacheRow>(
      outputDb,
      'SELECT rowid AS rid, tools_json FROM mcp_tool_cache ORDER BY rowid',
    ).map((row): [number, string] => [row.rid, row.tools_json]),
  );
  for (const source of sourceCaches) {
    const sourceTools = JSON.parse(source.tools_json);
    const cachedTools = outputCaches.get(source.rid);
    assert.ok(cachedTools);
    const outputTools = JSON.parse(cachedTools);
    assert.equal(outputTools.length, sourceTools.length);
    for (let index = 0; index < sourceTools.length; index += 1) {
      assert.equal(outputTools[index].name, mapping.get(sourceTools[index].name));
      assert.equal(outputTools[index].originalName, mapping.get(sourceTools[index].originalName));
    }
  }
}

function assertTokenScopes(sourceDb: Database, outputDb: Database, mapping: Map<string, string>) {
  const memberSlug = one<{ slug: string }>(
    outputDb,
    'SELECT slug FROM mcp_aggregation_servers WHERE aggregation_id = 1',
  ).slug;
  assert.match(memberSlug, /^mcp-[0-9a-f]{10}$/);
  const sourceTokens = rows<TokenRow>(
    sourceDb,
    'SELECT rowid AS rid, endpoint_type, tool_scope FROM mcp_tokens ORDER BY rowid',
  );
  const outputTokens = new Map(
    rows<TokenRow>(
      outputDb,
      'SELECT rowid AS rid, endpoint_type, tool_scope FROM mcp_tokens ORDER BY rowid',
    ).map((row): [number, TokenRow] => [row.rid, row]),
  );
  for (const source of sourceTokens) {
    const mapped = outputTokens.get(source.rid);
    assert.ok(mapped);
    const expected = JSON.parse(source.tool_scope).map((item: string) =>
      expectedScopeItem(item, source.endpoint_type, mapping, memberSlug),
    );
    assert.deepEqual(JSON.parse(mapped.tool_scope), expected);
  }
}

test('真实形态：4 profile / 78 行同组多工具生成成功且跨表映射一致', () => {
  const sourceDb = new Database(sourcePath, { readOnly: true });
  const outputDb = new Database(outputDbPath(), { readOnly: true });
  try {
    const mapping = readMapping(sourceDb, outputDb);
    assertProfileShape(sourceDb, mapping);
    assertPrefsAndAggregationTools(sourceDb, outputDb, mapping);
    assertToolCaches(sourceDb, outputDb, mapping);
    assertTokenScopes(sourceDb, outputDb, mapping);
    assert.equal(
      one<{ integrity_check: string }>(outputDb, 'PRAGMA integrity_check').integrity_check,
      'ok',
    );
    assert.equal(rows(outputDb, 'PRAGMA foreign_key_check').length, 0);
  } finally {
    sourceDb.close();
    outputDb.close();
  }
});

test('工具名映射：由原始名派生、同名稳定、空值与严格哨兵保持原语义', () => {
  const mapper = createToolNameMapper();
  assert.equal(mapper(null), '');
  assert.equal(mapper(undefined), '');
  assert.equal(mapper(''), '');
  const first = mapper('read_file');
  assert.match(first, TOOL_SENTINEL_RE);
  assert.equal(mapper('read_file'), first);
  const second = mapper('write_file');
  assert.notEqual(first, second);
  assert.equal(mapper('read_file'), first);
  assert.equal(isStrictSentinel(first), true);
  assert.equal(isStrictSentinel(`tool-${'a'.repeat(10)}-${'b'.repeat(12)}`), true);
  assert.equal(isStrictSentinel(`tool-${'a'.repeat(10)}-`), false);
});

test('10 位碰撞兜底：强制同 hash 时按原始名加确定性后缀且 UNIQUE 不冲突', () => {
  const sameBase = 'a'.repeat(64);
  const forcedDigest = (seed: unknown) =>
    String(seed).includes(':collision:') ? digest(seed) : sameBase;
  const mapper = createToolNameMapper({ digestFn: forcedDigest });
  const first = mapper('read_file');
  const second = mapper('write_file');
  const third = mapper('list_dir');
  const secondSuffix = digest('mcp-tool-name:write_file:collision:1').slice(0, 12);
  assert.equal(first, `tool-${'a'.repeat(10)}`);
  assert.equal(second, `tool-${'a'.repeat(10)}-${secondSuffix}`);
  assert.notEqual(second, first);
  assert.notEqual(third, first);
  assert.notEqual(third, second);
  assert.match(third, new RegExp(`^tool-${'a'.repeat(10)}-[0-9a-f]{12}$`));
  assert.equal(mapper('read_file'), first);
  assert.equal(isStrictSentinel(second), true);

  const db = new Database(':memory:');
  try {
    db.exec(
      'CREATE TABLE mcp_profile_tools (profile_key TEXT NOT NULL, tool_name TEXT NOT NULL, ' +
        'enabled INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (profile_key, tool_name))',
    );
    const insertRow = db.prepare(
      'INSERT INTO mcp_profile_tools (profile_key, tool_name) VALUES (?, ?)',
    );
    for (const profile of ['readonly', 'builder']) {
      for (const name of [first, second, third]) insertRow.run(profile, name);
    }
    assert.throws(() => insertRow.run('readonly', first), /UNIQUE constraint failed/);
  } finally {
    db.close();
  }
});
