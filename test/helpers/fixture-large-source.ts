// 真实规模合成源库：迁移全链 68 表 / 全链列 / 137,291 行（列数随矩阵派生）。
// 行数比例来自 P2-DATA 真实失败快照的计数（access_logs 133,256、audit_logs 2,531 等），
// 所有值仍是固定假哨兵，不读取任何生产数据。
import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { createSyntheticSource } from './fixture-source.ts';

const TOTAL_ROWS = 137291;
const NOW = '2026-11-01T00:00:00.000Z';

interface Pools {
  names: string[];
  slugs: string[];
  paths: string[];
  hosts: string[];
  uas: string[];
}

function hex32(seed: number): string {
  const parts = [];
  let value = (seed + 1) >>> 0;
  for (let index = 0; index < 4; index += 1) {
    value = (Math.imul(value, 2654435761) + 0x9e3779b9) >>> 0;
    parts.push(value.toString(16).padStart(8, '0'));
  }
  return parts.join('');
}

function makePools(): Pools {
  return {
    names: Array.from({ length: 152 }, (_, i) => `fixture-name-${hex32(i).slice(0, 10)}`),
    slugs: Array.from({ length: 185 }, (_, i) => `fixture-slug-${hex32(i + 500).slice(0, 10)}`),
    paths: Array.from({ length: 361 }, (_, i) => `/sub/fixture-${hex32(i + 900).slice(0, 10)}`),
    hosts: Array.from({ length: 41 }, (_, i) => `fixture-node-${i.toString(16)}.example.test`),
    uas: Array.from({ length: 60 }, (_, i) => `Mozilla/5.0 FixtureBrowser/${i}`),
  };
}

function accessDetail(pools: Pools, index: number): string {
  return JSON.stringify({
    resource_name: pools.names[index % pools.names.length],
    host: pools.hosts[index % pools.hosts.length],
    request_id: hex32(index),
    model: `fixture-model-${(index % 142).toString(16)}`,
  });
}

function auditDetail(index: number): string {
  const pad = index % 5 === 0 ? 'x'.repeat(1600) : 'x'.repeat(80);
  return JSON.stringify({
    summary: {
      url: `https://fixture.example.test/audit/${hex32(index + 20000)}`,
      query: { token: `fixture-token-${index}` },
    },
    secret: 'set',
    token_prefix: `sdk_${hex32(index + 40000).slice(0, 8)}`,
    note: pad,
  });
}

function insertAccessLogs(db: Database, pools: Pools): void {
  const statement = db.prepare(
    'INSERT INTO access_logs (created_at,kind,target_type,target_id,target_name,slug,variant,method,path,status,bytes,duration_ms,ip,user_agent,detail) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  );
  for (let index = 0; index < 133256 - 1; index += 1) {
    statement.run(
      NOW,
      'subscription',
      'aggregate',
      1,
      pools.names[index % pools.names.length],
      pools.slugs[index % pools.slugs.length],
      '',
      index % 2 ? 'GET' : 'POST',
      pools.paths[index % pools.paths.length],
      200,
      1024,
      12,
      `198.51.100.${(index % 41) + 1}`,
      pools.uas[index % pools.uas.length],
      accessDetail(pools, index),
    );
  }
}

function insertAuditLogs(db: Database, pools: Pools): void {
  const statement = db.prepare(
    'INSERT INTO audit_logs (created_at,action,target_type,target_id,target_name,detail,username,ip,user_agent) VALUES (?,?,?,?,?,?,?,?,?)',
  );
  for (let index = 0; index < 2531 - 2; index += 1) {
    statement.run(
      NOW,
      'settings.update',
      'settings',
      1,
      pools.names[index % pools.names.length],
      auditDetail(index),
      `fixture-user-${index % 19}`,
      `203.0.113.${(index % 19) + 1}`,
      pools.uas[index % pools.uas.length],
    );
  }
}

function insertTvboxChecks(db: Database, pools: Pools): void {
  const live = db.prepare(
    'INSERT INTO tvbox_live_channels (resource_id,target_hash,run_id,channel_index,channel_name,group_name,tvg_id,host,reachable,checked_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  );
  for (let index = 0; index < 800 - 1; index += 1) {
    live.run(
      1,
      'a'.repeat(64),
      'fixture-tv-run',
      index,
      `fixture-channel-${index}`,
      `fixture-group-${index % 20}`,
      `fixture-tvg-${index % 50}`,
      `fixture-live-${index % 40}.example.test`,
      'ok',
      NOW,
      NOW,
    );
  }
  const tv = db.prepare(
    'INSERT INTO tvbox_checks (run_id,resource_id,resource_name,target_hash,target_name,host,status,checked_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  );
  for (let index = 0; index < 263 - 1; index += 1) {
    tv.run(
      'fixture-tv-run',
      1,
      pools.names[index % pools.names.length],
      'a'.repeat(64),
      pools.names[index % pools.names.length],
      pools.hosts[index % pools.hosts.length],
      'pass',
      NOW,
      NOW,
    );
  }
}

function insertCheckRuns(db: Database, pools: Pools): void {
  const book = db.prepare(
    'INSERT INTO book_source_checks (run_id,source_hash,source_name,source_group,host,l2_host,status,checked_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  );
  for (let index = 0; index < 190 - 1; index += 1) {
    book.run(
      'fixture-book-run',
      'f'.repeat(64),
      pools.names[index % pools.names.length],
      `fixture-group-${index % 20}`,
      pools.hosts[index % pools.hosts.length],
      `l2-${pools.hosts[index % pools.hosts.length]}`,
      'ok',
      NOW,
      NOW,
    );
  }
  const subscription = db.prepare(
    'INSERT INTO subscription_checks (subscription_name,display_name,status,host,config_signature,checked_at,created_at) VALUES (?,?,?,?,?,?,?)',
  );
  for (let index = 0; index < 49 - 1; index += 1) {
    subscription.run(
      `fixture-sub-${index % 30}`,
      `fixture-sub-alias-${index % 30}`,
      'ok',
      pools.hosts[index % pools.hosts.length],
      'e'.repeat(40),
      NOW,
      NOW,
    );
  }
}

function insertUsageCounters(db: Database): void {
  const usage = db.prepare(
    'INSERT INTO ai_usage_counters (scope_type,scope_id,period_type,period_key,tokens_in,updated_at) VALUES (?,?,?,?,?,?)',
  );
  for (let index = 0; index < 39 - 1; index += 1) {
    usage.run(
      'aggregate',
      index + 100,
      'day',
      `2026-11-${String((index % 28) + 1).padStart(2, '0')}`,
      index * 10,
      NOW,
    );
  }
}

function insertSecondaryTables(db: Database, pools: Pools): void {
  insertTvboxChecks(db, pools);
  insertCheckRuns(db, pools);
  insertUsageCounters(db);
}

function insertMcpTools(db: Database): void {
  const statement = db.prepare(
    'INSERT INTO mcp_profile_tools (profile_key, tool_name, enabled) VALUES (?,?,?)',
  );
  const profiles = ['readonly', 'builder', 'full', 'admin'];
  const toolNames = Array.from(
    { length: 22 },
    (_, i) => `fixture_tool_${i.toString(16).padStart(2, '0')}`,
  );
  let remaining = 78 - 1;
  for (const profile of profiles) {
    for (const name of toolNames) {
      if (remaining <= 0) break;
      statement.run(profile, name, 1);
      remaining -= 1;
    }
  }
}

function countRows(db: Database): number {
  let total = 0;
  for (const { name } of db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get();
    if (row === undefined) throw new Error('COUNT 查询无返回行');
    total += Number(row.n);
  }
  return total;
}

function fillRemainingRows(db: Database, targetTotal: number): void {
  const remaining = targetTotal - countRows(db);
  if (remaining <= 0) return;
  const statement = db.prepare(
    'INSERT INTO ai_usage_counters (scope_type,scope_id,period_type,period_key,tokens_in,updated_at) VALUES (?,?,?,?,?,?)',
  );
  db.exec('BEGIN');
  try {
    for (let index = 0; index < remaining; index += 1) {
      statement.run('model', 1000 + index, 'day', '2026-12-01', index, NOW);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function tableColumnCount(db: Database): number {
  let columns = 0;
  for (const { name } of db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()) {
    columns += db.prepare(`PRAGMA table_info("${name}")`).all().length;
  }
  return columns;
}

export async function createLargeSyntheticSource() {
  const ctx = await createSyntheticSource();
  const largePath = path.join(ctx.root, 'large-source.db');
  const db = new Database(ctx.source);
  const pools = makePools();
  db.exec('BEGIN');
  try {
    insertAccessLogs(db, pools);
    insertAuditLogs(db, pools);
    insertSecondaryTables(db, pools);
    insertMcpTools(db);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    db.close();
    ctx.cleanup();
    throw err;
  }
  fillRemainingRows(db, TOTAL_ROWS);
  const rows = countRows(db);
  const columns = tableColumnCount(db);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.exec('PRAGMA journal_mode=DELETE');
  db.close();
  fs.copyFileSync(ctx.source, largePath);
  fs.chmodSync(largePath, 0o600);
  for (const suffix of ['-wal', '-shm']) fs.rmSync(`${largePath}${suffix}`, { force: true });
  return { ...ctx, source: largePath, rows, columns };
}
