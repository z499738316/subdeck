#!/usr/bin/env node
// S6-Opt-3 查询/写入/迁移耗时基准（可复现，改前改后同脚本同参数）。
// 只在 mkdtemp 临时 DATA_DIR 里建合成库（真实 src/db.js schema），不写仓库 data/，不碰生产。
// 输出 JSON 只含 SQL 模板、耗时统计、行数、分布、EXPLAIN detail 文本；不含任何日志行内容/IP/UA/slug/detail/真实路径。
// 关键顺序：先设 DATA_DIR 再动态 import src/**（src/infra/paths.js 在 import 期创建目录）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Database } from 'node:sqlite';
import { summarize } from './perf-baseline.mjs';
import { TZ_MINUTES, buildQueryDefinitions } from './lib/perf-query-sql.js';
import {
  ACCESS_LOG_SORT_INDEX_NAMES,
  SYNTHETIC_NOW,
  SYNTHETIC_SEED,
  SYNTHETIC_WINDOW_DAYS,
  accessLogIndexXInfo,
  accessLogSortIndexes,
  insertSyntheticAccessLogs,
  installLegacyAccessLogIndexes,
  sortIndexesUpgraded,
  verifyKindDistribution,
} from './lib/perf-synthetic-data.js';

export { buildQueryDefinitions };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const USAGE =
  '用法：perf-query-bench [--rows 1000-300000] [--runs 10-200] [--warmup 1-20] [--seed N] [--write-runs 1-10] [--write-rows 1000-50000]';
const IS_MAIN =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
const LIMITS = Object.freeze({
  rows: [1_000, 300_000, 245_088],
  runs: [10, 200, 30],
  warmup: [1, 20, 3],
  'write-runs': [1, 10, 3],
  'write-rows': [1_000, 50_000, 10_000],
});

function failUsage(message) {
  throw new Error(`${message}。${USAGE}`);
}

export function parseBenchArgs(argv = []) {
  const options = {
    rows: 245_088,
    runs: 30,
    warmup: 3,
    seed: SYNTHETIC_SEED,
    writeRuns: 3,
    writeRows: 10_000,
  };
  if (argv.length % 2 !== 0) failUsage('参数必须成对出现');
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const key = String(flag).replace(/^--/, '');
    if (!flag.startsWith('--') || !LIMITS[key]) failUsage(`未知参数 ${flag}`);
    const value = Number.parseInt(argv[index + 1], 10);
    const [min, max] = LIMITS[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      failUsage(`${flag} 必须是 ${min}-${max} 的整数`);
    }
    const optionKey = key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    options[optionKey] = value;
  }
  return options;
}

function roundMs(value) {
  return value == null ? null : Math.round(value * 1000) / 1000;
}

function summaryOf(values) {
  const summary = summarize(values);
  return Object.fromEntries(
    Object.entries(summary).map(([key, value]) => [
      key,
      typeof value === 'number' ? roundMs(value) : value,
    ]),
  );
}

function timeSync(fn) {
  const startedAt = process.hrtime.bigint();
  const value = fn();
  return { ms: Number(process.hrtime.bigint() - startedAt) / 1e6, value };
}

function benchSync(fn, warmup, runs) {
  for (let index = 0; index < warmup; index += 1) fn();
  const samples = [];
  for (let index = 0; index < runs; index += 1) samples.push(timeSync(fn).ms);
  return summaryOf(samples);
}

function benchValue(fn, warmup, runs) {
  for (let index = 0; index < warmup; index += 1) fn();
  const samples = [];
  let last = null;
  for (let index = 0; index < runs; index += 1) {
    const measured = timeSync(fn);
    samples.push(measured.ms);
    last = measured.value;
  }
  return { ...summaryOf(samples), hash: hashJson(last) };
}

function hashJson(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

function explainPlan(db, sql, params) {
  return db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((row) => String(row.detail || ''));
}

function measureQueries(db, options) {
  return buildQueryDefinitions().map((definition) => {
    const statement = db.prepare(definition.sql);
    return {
      id: definition.id,
      label: definition.label,
      sql: definition.sql,
      params: definition.params,
      plan: explainPlan(db, definition.sql, definition.params),
      ...benchSync(() => statement.all(...definition.params), options.warmup, options.runs),
    };
  });
}

async function seedResources() {
  const { insertResource } = await import(srcUrl('src/db.js'));
  const { normalizeResourceInput } = await import(srcUrl('src/resources.js'));
  const seeds = [
    ['synthetic-channel-a', 'Synthetic Channel A', 'synthetic-model-a'],
    ['synthetic-channel-b', 'Synthetic Channel B', 'synthetic-model-b'],
  ];
  for (const [slug, name, model] of seeds) {
    const normalized = normalizeResourceInput({
      slug,
      name,
      kind: 'ai_model',
      ai: { model, baseUrl: 'https://example.invalid/v1', auth: 'none' },
    });
    if (normalized.errors.length) throw new Error('synthetic_resource_invalid');
    insertResource(normalized.value);
  }
}

function srcUrl(relative) {
  return pathToFileURL(path.join(ROOT, relative)).href;
}

async function measureLists(options) {
  const { listAccessLogs } = await import(srcUrl('src/logs.js'));
  const base = { page: 1, pageSize: 50, range: '7d', now: SYNTHETIC_NOW };
  const run = (extra) =>
    benchValue(() => listAccessLogs({ ...base, ...extra }), options.warmup, options.runs);
  return {
    ai: run({ kind: 'ai' }),
    nonAi: run({ kind: 'subscription' }),
    deep: run({ kind: 'ai', page: 3 }),
  };
}

async function measureStats(options) {
  const { getTrafficStats } = await import(srcUrl('src/logs.js'));
  const cacheModule = await import(srcUrl('src/modules/logs/traffic-stats/index.js'));
  const args = { range: '24h', now: SYNTHETIC_NOW, tzMinutes: TZ_MINUTES };
  process.env.SUB_DECK_STATS_CACHE = '0';
  const cold = benchSync(() => getTrafficStats(args), options.warmup, options.runs);
  const coldValue = JSON.stringify(getTrafficStats(args));
  delete process.env.SUB_DECK_STATS_CACHE;
  const first = timeSync(() => getTrafficStats(args));
  const hits = [];
  let lastValue = null;
  for (let index = 0; index < options.runs; index += 1) {
    const measured = timeSync(() => getTrafficStats(args));
    hits.push(measured.ms);
    lastValue = JSON.stringify(measured.value);
  }
  const cacheInfo =
    typeof cacheModule.trafficStatsCacheInfo === 'function'
      ? cacheModule.trafficStatsCacheInfo()
      : null;
  return {
    range: args.range,
    tzMinutes: TZ_MINUTES,
    ttlMs: cacheInfo?.ttlMs ?? null,
    maxEntries: cacheInfo?.maxEntries ?? null,
    cold,
    firstCallMs: roundMs(first.ms),
    hot: summaryOf(hits),
    equal: coldValue === JSON.stringify(first.value) && lastValue === JSON.stringify(first.value),
  };
}

function readDbMeta(dbPath) {
  const db = new Database(dbPath, { readOnly: true });
  try {
    return {
      schemaVersion: Number(db.prepare('PRAGMA schema_version').get().schema_version),
      indexes: accessLogSortIndexes(db),
      upgraded: sortIndexesUpgraded(db),
      indexXInfo: Object.fromEntries(
        ACCESS_LOG_SORT_INDEX_NAMES.map((name) => [name, accessLogIndexXInfo(db, name)]),
      ),
      rows: Number(db.prepare('SELECT COUNT(*) AS n FROM access_logs').get().n),
      integrity: db
        .prepare('PRAGMA integrity_check')
        .all()
        .map((row) => row.integrity_check),
      foreignKeyViolations: db.prepare('PRAGMA foreign_key_check').all().length,
    };
  } finally {
    db.close();
  }
}

function migrationChildSource(dbUrl) {
  return `const startedAt = process.hrtime.bigint();
await import(${JSON.stringify(dbUrl)});
const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
process.stdout.write('MIGRATION_BENCH=' + JSON.stringify({ ms: Math.round(ms * 100) / 100 }) + '\\n');`;
}

function runImportChild(dbUrl, dataDir) {
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR || os.tmpdir(),
    LANG: process.env.LANG || 'C',
    DATA_DIR: dataDir,
    SUB_DECK_HOLIDAY_SCHEDULER: '0',
  };
  const result = spawnSync(
    process.execPath,
    ['--no-warnings', '--input-type=module', '-e', migrationChildSource(dbUrl)],
    { env, encoding: 'utf8', timeout: 120_000, maxBuffer: 1 << 20 },
  );
  if (result.status !== 0) {
    const tail = String(result.stderr || '')
      .replaceAll(dataDir, '[tmp]')
      .slice(-400);
    throw new Error(`migration_child_failed ${tail}`);
  }
  const line = String(result.stdout || '')
    .split('\n')
    .find((item) => item.startsWith('MIGRATION_BENCH='));
  if (!line) throw new Error('migration_child_output_missing');
  return JSON.parse(line.slice('MIGRATION_BENCH='.length));
}

function measureMigration(db, { dataDir, dbPath }) {
  const reset = timeSync(() => installLegacyAccessLogIndexes(db));
  const before = readDbMeta(dbPath);
  const first = runImportChild(srcUrl('src/db.js'), dataDir);
  const afterFirst = readDbMeta(dbPath);
  const second = runImportChild(srcUrl('src/db.js'), dataDir);
  const afterSecond = readDbMeta(dbPath);
  return {
    legacyResetMs: roundMs(reset.ms),
    firstImportMs: first.ms,
    secondImportMs: second.ms,
    legacyIndexes: before.indexes.map((row) => row.sql),
    upgraded: afterFirst.upgraded,
    schemaVersion: {
      before: before.schemaVersion,
      afterFirst: afterFirst.schemaVersion,
      afterSecond: afterSecond.schemaVersion,
    },
    noOpSecond:
      afterSecond.schemaVersion === afterFirst.schemaVersion &&
      JSON.stringify(afterSecond.indexes) === JSON.stringify(afterFirst.indexes),
    indexXInfo: afterFirst.indexXInfo,
    rows: afterSecond.rows,
    integrity: afterSecond.integrity,
    foreignKeyViolations: afterSecond.foreignKeyViolations,
  };
}

function measureWrites(db, options) {
  const samples = [];
  for (let run = 0; run < options.writeRuns; run += 1) {
    const measured = timeSync(() =>
      insertSyntheticAccessLogs(db, {
        rows: options.writeRows,
        now: SYNTHETIC_NOW,
        spreadMs: 3_600_000,
      }),
    );
    samples.push(measured.ms);
  }
  return { rows: options.writeRows, runs: options.writeRuns, ...summaryOf(samples) };
}

function buildMeta(db, options, distribution) {
  return {
    node: process.version,
    sqlite: String(db.prepare('SELECT sqlite_version() AS v').get().v),
    rows: options.rows,
    kindDistribution: distribution,
    seed: options.seed,
    now: new Date(SYNTHETIC_NOW).toISOString(),
    windowDays: SYNTHETIC_WINDOW_DAYS,
    tzMinutes: TZ_MINUTES,
    sampleRuns: options.runs,
    warmup: options.warmup,
  };
}

function closeQuietly(db) {
  try {
    db?.close();
  } catch {
    /* already closed */
  }
}

export async function runBenchmark(options = parseBenchArgs([])) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-query-bench-'));
  process.env.DATA_DIR = dataDir;
  process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
  const dbPath = path.join(dataDir, 'subdeck.db');
  let db = null;
  try {
    const databaseModule = await import(srcUrl('src/db.js'));
    db = databaseModule.db;
    await seedResources();
    const distribution = insertSyntheticAccessLogs(db, {
      rows: options.rows,
      now: SYNTHETIC_NOW,
      seed: options.seed,
    });
    verifyKindDistribution(db, distribution);
    const meta = buildMeta(db, options, distribution);
    const queries = measureQueries(db, options);
    const lists = await measureLists(options);
    const stats = await measureStats(options);
    const migration = measureMigration(db, { dataDir, dbPath });
    const writes = measureWrites(db, options);
    return { meta, queries, lists, stats, migration, writes };
  } finally {
    closeQuietly(db);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

if (IS_MAIN) {
  (async () => {
    const report = await runBenchmark(parseBenchArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  })().catch((err) => {
    const text = String(err?.message || 'unexpected_error')
      .replace(/(?:\/[\w.-]+){2,}/g, '[path]')
      .slice(0, 400);
    process.stderr.write(`${JSON.stringify({ ok: false, error: text })}\n`);
    process.exitCode = 1;
  });
}
