#!/usr/bin/env node
// S6-Opt-2 只读性能基线：startup / bundle / db 三模式，只用 node: 内置模块。db 只执行 SELECT /
// EXPLAIN QUERY PLAN，输出只含聚合数字与路由模板（不含 IP/UA/slug/target_name/detail/原始 path）；startup 清理继承的敏感环境变量、只绑 127.0.0.1 + 临时 DATA_DIR，结束时杀进程组并删临时目录。
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Database } from 'node:sqlite';

const CUT = '@cutoff';
const [RUNS_MIN, RUNS_MAX, DAYS_MIN, DAYS_MAX] = [1, 20, 1, 365];
const [HEALTH_TIMEOUT_MS, HEALTH_POLL_MS, STOP_TIMEOUT_MS] = [60_000, 20, 5_000];
const [BUNDLE_FILE_LIMIT, BUNDLE_FILE_BYTES_LIMIT] = [5_000, 20 * 1024 * 1024];
const [MAX_AGG_ROWS, MIN_ROUTE_SAMPLES, TOP_ROUTE_LIMIT, MODEL_TOP_LIMIT] = [200_000, 10, 20, 10];
const USAGE = '用法：startup --runs N | bundle [--dir DIR] | db [--db PATH] [--days N]';
// 缺省 HOST 监听 0.0.0.0 且空库 /api/auth/setup 无鉴权；继承 PROXY_SOCKET 会重绑真实代理 socket，ADMIN_PASSWORD 会改写临时库凭据，NODE_OPTIONS 可注入 --require，故子进程 env 必须显式重建。
const CLEAR_ENV_KEYS = new Set(
  'DATA_DIR,PORT,HOST,TRUST_PROXY,COOKIE_DOMAIN,PROXY_SOCKET,PROXY_SECRET,TRUSTED_PROXY_SOCKET,ADMIN_PASSWORD,ADMIN_USERNAME,NODE_OPTIONS,SUBSTORE_BUNDLE_PATH,SUBSTORE_DATA_DIR,SUBSTORE_EMBED_PORT,SUBSTORE_EMBEDDED'.split(
    ',',
  ),
);
const CLEAR_ENV_PREFIXES = ['SUBDECK_', 'SUBSTORE_', 'SUB_DECK_', 'FEISHU_'];
// 已知公开路径 → 路由模板（先模板化再聚合；模板键不含原始 slug），顺序即匹配优先级。
const KNOWN_ROUTES = [
  [/^\/status\/[^/]+$/, '/status/:slug'],
  [/^\/profile\/[^/]+\.ya?ml$/, '/profile/:slug.yaml'],
  [/^\/sub\/[^/]+\.ya?ml$/, '/sub/:slug.yaml'],
  [/^\/sub\/[^/]+$/, '/sub/:slug'],
  [/^\/rules\/proxy\/[^/]+\.(?:sing-box\.json|adguard\.txt|list)$/, '/rules/proxy/:slug.<fmt>'],
  [/^\/rules\/replacerule\/[^/]+\.json$/, '/rules/replacerule/:slug.json'],
  [/^\/rules\/tocrule\/[^/]+\.json$/, '/rules/tocrule/:slug.json'],
  [/^\/tvbox\/[^/]+\.json$/, '/tvbox/:slug.json'],
  [/^\/booksource\/[^/]+\.json$/, '/booksource/:slug.json'],
  [/^\/opml\/[^/]+\.xml$/, '/opml/:slug.xml'],
  [/^\/raw\/[^/]+\.txt$/, '/raw/:slug.txt'],
  [/^\/mcp\/[sg]\/[^/]+$/, '/mcp/:scope/:slug'],
];
const CC_ROUTE = /^\/cc\/([^/]+)(\/.*)?$/;
const VIDEOS_ROUTE = /^\/v1\/videos\/(?:\[signed\]|[^/]+)(\/content(?:\/.*)?)?$/;
const IS_STDIN = process.argv[1] === '-';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = IS_STDIN ? process.cwd() : path.resolve(HERE, '..');
const ENTRY_URL = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
const IS_MAIN = IS_STDIN || import.meta.url === ENTRY_URL;

function failUsage(message) {
  throw new Error(`${message}。${USAGE}`);
}
function readOption(argv, index, name) {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) failUsage(`${name} 缺少参数值`);
  return value;
}
function readInt(argv, index, name, min, max) {
  const value = Number.parseInt(readOption(argv, index, name), 10);
  if (!Number.isInteger(value) || value < min || value > max)
    failUsage(`${name} 必须是 ${min}-${max} 的整数`);
  return value;
}
export function parseArgs(argv, env = process.env) {
  const [mode, ...rest] = argv;
  if (!['startup', 'bundle', 'db'].includes(mode)) failUsage('缺少或未知模式');
  const options = { mode, runs: 5, dir: 'public/assets', dbPath: '', days: 30 };
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    if (flag === '--runs') options.runs = readInt(rest, index, flag, RUNS_MIN, RUNS_MAX);
    else if (flag === '--dir') options.dir = readOption(rest, index, flag);
    else if (flag === '--days') options.days = readInt(rest, index, flag, DAYS_MIN, DAYS_MAX);
    else if (flag === '--db') options.dbPath = readOption(rest, index, flag);
    else failUsage(`未知参数 ${flag}`);
  }
  if (mode === 'db')
    options.dbPath = path.resolve(
      options.dbPath || env.DB_PATH || path.join(env.DATA_DIR || '/data', 'subdeck.db'),
    );
  return options;
}
function isClearedEnv(key) {
  return CLEAR_ENV_KEYS.has(key) || CLEAR_ENV_PREFIXES.some((prefix) => key.startsWith(prefix));
}
export function buildStartupEnv(baseEnv, { port, dataDir }) {
  const env = Object.fromEntries(
    Object.entries(baseEnv || {}).filter(([key]) => !isClearedEnv(key)),
  );
  env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
  return Object.assign(env, { HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir });
}
// nearest-rank 百分位：与 prep/prod-baseline.md 的生产只读采集同口径。
export function percentile(sortedValues, p) {
  if (!sortedValues.length) return null;
  const rank = Math.ceil((p / 100) * sortedValues.length);
  return sortedValues[Math.min(sortedValues.length, Math.max(1, rank)) - 1];
}
export function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const result = { samples: sorted.length, p50: null, p95: null, p99: null, max: null, avg: null };
  if (!sorted.length) return result;
  for (const p of [50, 95, 99]) result[`p${p}`] = percentile(sorted, p);
  result.max = sorted[sorted.length - 1];
  result.avg =
    Math.round((sorted.reduce((sum, value) => sum + value, 0) / sorted.length) * 10) / 10;
  return result;
}
export function routeTemplate(rawPath) {
  let pathname = String(rawPath ?? '').split('?')[0];
  // 控制字符会伪造日志/模板键，先剥离 C0 与 DEL（与访问日志脱敏同口径）。
  pathname = pathname.replace(/[\u0000-\u001f\u007f]/g, ''); // eslint-disable-line no-control-regex -- 有意剥离 C0 控制字符和 DEL
  pathname = `/${pathname.replace(/^\/+/, '')}`.replace(/\/+$/, '') || '/';
  const cc = pathname.match(CC_ROUTE);
  if (cc) return `/cc/:slug${cc[2] || ''}`;
  if (VIDEOS_ROUTE.test(pathname)) return '/v1/videos/:signed';
  const known = KNOWN_ROUTES.find(([pattern]) => pattern.test(pathname));
  if (known) return known[1];
  return pathname.replace(/\/[^/]{25,}(?=\/|$)/g, '/:id');
}
export function aggregateRoutes(rows) {
  const groups = new Map();
  for (const row of rows || []) {
    const method = String(row.method || '').toUpperCase();
    const route = routeTemplate(row.path);
    const key = `${row.kind}|${method}|${route}`;
    const group = groups.get(key) || { kind: row.kind, method, route, durations: [], errors: 0 };
    group.durations.push(Math.max(0, Number(row.duration_ms) || 0));
    group.errors += Number(row.status) >= 400 ? 1 : 0;
    groups.set(key, group);
  }
  const all = [...groups.values()];
  const top = all
    .filter((group) => group.durations.length >= MIN_ROUTE_SAMPLES)
    .map((group) => ({
      kind: group.kind,
      method: group.method,
      route: group.route,
      count: group.durations.length,
      errors: group.errors,
      ...summarize(group.durations),
    }))
    .sort((a, b) => b.p95 - a.p95 || b.count - a.count || a.route.localeCompare(b.route))
    .slice(0, TOP_ROUTE_LIMIT);
  return { top, filtered: all.length - top.length };
}
export function aggregateAiFirstByte(rows) {
  const lists = { overall: [], stream: [], nonStream: [] };
  const byModel = new Map();
  let totalAiRows = 0;
  for (const row of rows || []) {
    if (row.kind !== 'ai') continue;
    totalAiRows += 1;
    const value = Math.max(0, Number(row.first_byte_ms) || 0);
    if (value === 0) continue;
    lists.overall.push(value);
    lists[Number(row.is_stream) === 1 ? 'stream' : 'nonStream'].push(value);
    const model = row.model || '(empty)';
    byModel.set(model, [...(byModel.get(model) || []), value]);
  }
  const modelTop = [...byModel.entries()]
    .map(([model, values]) => ({ model, ...summarize(values) }))
    .sort((a, b) => b.samples - a.samples || a.model.localeCompare(b.model))
    .slice(0, MODEL_TOP_LIMIT);
  return {
    totalAiRows,
    zeroFirstByteRows: totalAiRows - lists.overall.length,
    overall: summarize(lists.overall),
    stream: summarize(lists.stream),
    nonStream: summarize(lists.nonStream),
    modelTop,
  };
}
function statOrNull(target) {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}
function closeQuietly(db) {
  try {
    db?.close();
  } catch {
    /* 已关闭 */
  }
}
export function openReadOnlyDb(dbPath) {
  const stat = statOrNull(dbPath);
  if (!stat || (!stat.isSymbolicLink() && !stat.isFile())) throw new Error('db_unreadable');
  if (stat.isSymbolicLink()) throw new Error('db_symlink');
  let db = null;
  try {
    db = new Database(dbPath, { readOnly: true });
    db.exec('PRAGMA query_only = ON');
    const flag = Number(db.prepare('PRAGMA query_only').get()?.query_only);
    if (flag !== 1) throw new Error('query_only_not_enabled');
    return db;
  } catch (err) {
    closeQuietly(db);
    throw new Error(err.message === 'query_only_not_enabled' ? err.message : 'db_unreadable', {
      cause: err,
    });
  }
}
export function bundleStats(dir) {
  const stat = statOrNull(dir);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory())
    throw new Error('bundle_dir_unreadable');
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  if (entries.length > BUNDLE_FILE_LIMIT) throw new Error('bundle_too_many_files');
  const files = entries.flatMap((entry) => {
    if (entry.isSymbolicLink() || !entry.isFile() || !/\.(?:js|css)$/.test(entry.name)) return [];
    const full = path.join(dir, entry.name);
    const info = fs.lstatSync(full);
    if (info.isSymbolicLink() || !info.isFile()) return [];
    if (info.size > BUNDLE_FILE_BYTES_LIMIT) throw new Error('bundle_file_too_large');
    const content = fs.readFileSync(full);
    return [{ file: entry.name, raw: content.length, gzip: zlib.gzipSync(content).length }];
  });
  files.sort((a, b) => b.raw - a.raw || a.file.localeCompare(b.file));
  return {
    fileCount: files.length,
    rawBytes: files.reduce((sum, file) => sum + file.raw, 0),
    gzipBytes: files.reduce((sum, file) => sum + file.gzip, 0),
    top: files.slice(0, 10),
    entries: files.filter((file) => /^index-.*\.(?:js|css)$/.test(file.file)),
  };
}
async function waitForHealth(port, child, timeoutMs) {
  const startedAt = process.hrtime.bigint();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('server_exited');
    const health = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1_000),
    }).catch(() => null);
    if (health?.ok) return Math.round(Number(process.hrtime.bigint() - startedAt) / 1e6);
    await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_MS));
  }
  throw new Error('health_timeout');
}
function signalGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
    return true;
  } catch {
    return false;
  }
}
function stopChild(child, timeoutMs = STOP_TIMEOUT_MS) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve('exited');
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signalGroup(child, 'SIGKILL');
      resolve('sigkill');
    }, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve('exited');
    });
    if (!signalGroup(child, 'SIGTERM')) {
      clearTimeout(timer);
      resolve('exited');
    }
  });
}
async function measureOnce({ rootDir, baseEnv, timeoutMs }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-perf-'));
  let child = null;
  let tail = '';
  try {
    const port = await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const { port: free } = probe.address();
        probe.close(() => resolve(free));
      });
    });
    const env = buildStartupEnv(baseEnv, { port, dataDir });
    child = spawn(process.execPath, ['--no-warnings', path.join(rootDir, 'server.js')], {
      env,
      shell: false,
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    child.stderr.on('data', (chunk) => (tail += chunk));
    return { ms: await waitForHealth(port, child, timeoutMs), port };
  } catch (err) {
    // 只回显尾部用于诊断（T12），不整段转储；stdout 仍只输出聚合 JSON。
    if (tail) process.stderr.write(`[perf-baseline] 子进程 stderr 尾部：\n${tail.slice(-2_000)}\n`);
    throw err;
  } finally {
    if (child) await stopChild(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
export async function collectStartup({ runs, rootDir = ROOT_DIR, baseEnv = process.env }) {
  const results = [];
  for (let index = 0; index < runs; index += 1) {
    const measured = await measureOnce({ rootDir, baseEnv, timeoutMs: HEALTH_TIMEOUT_MS });
    results.push({ run: index + 1, ...measured });
  }
  return { runs: results, summary: summarize(results.map((item) => item.ms)) };
}
function all(db, sql, params = []) {
  return db.prepare(sql).all(...params);
}
function count(db, sql, params = []) {
  return Number(all(db, sql, params)[0]?.n || 0);
}
export function cutoffIso(days, now = Date.now()) {
  return new Date(now - days * 86_400_000).toISOString();
}
function collectStats(db, cutoff) {
  const [range] = all(db, 'SELECT MIN(created_at) a, MAX(created_at) b FROM access_logs');
  const kinds = all(
    db,
    'SELECT kind, COUNT(*) n FROM access_logs WHERE created_at>=? GROUP BY kind ORDER BY n DESC',
    [cutoff],
  );
  const indexes = all(
    db,
    "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='access_logs'",
  );
  return {
    cutoff,
    windowRows: count(db, 'SELECT COUNT(*) n FROM access_logs WHERE created_at>=?', [cutoff]),
    kindDistribution: kinds,
    totalRows: count(db, 'SELECT COUNT(*) n FROM access_logs'),
    minCreatedAt: range?.a ?? null,
    maxCreatedAt: range?.b ?? null,
    indexes: indexes.map((row) => ({ name: row.name, sql: String(row.sql || '') })),
  };
}
const PLAN_SQL = [
  'SELECT COUNT(*) n FROM access_logs WHERE created_at>=?',
  'SELECT id FROM access_logs WHERE kind=? AND created_at>=? ORDER BY created_at DESC, id DESC LIMIT 50',
  'SELECT kind, COUNT(*) n FROM access_logs WHERE created_at>=? GROUP BY kind',
  'SELECT id FROM access_logs WHERE target_type=? AND target_id=? ORDER BY created_at DESC LIMIT 10',
  "SELECT id FROM access_logs WHERE kind='ai' AND first_byte_ms>0 AND created_at>=?",
];
const PLAN_PARAMS = [[CUT], ['ai', CUT], [CUT], ['aggregate', 1], [CUT]];
function buildPlans(db, cutoff) {
  return PLAN_SQL.map((sql, index) => {
    const params = PLAN_PARAMS[index].map((value) => (value === CUT ? cutoff : value));
    try {
      return { sql, plan: all(db, `EXPLAIN QUERY PLAN ${sql}`, params).map((row) => row.detail) };
    } catch {
      return { sql, plan: [], unavailable: 'missing_columns' };
    }
  });
}
function buildDbReport(db, dbPath, { days, now }) {
  const cutoff = cutoffIso(days, now);
  const columns = all(db, 'PRAGMA table_info(access_logs)').map((row) => row.name);
  const hasAi = ['model', 'is_stream', 'first_byte_ms'].every((name) => columns.includes(name));
  const ai = hasAi ? 'model, is_stream, first_byte_ms' : '0 model,0 is_stream,0 first_byte_ms';
  const stats = collectStats(db, cutoff);
  const rows = all(
    db,
    `SELECT kind, method, path, status, duration_ms, ${ai} FROM access_logs WHERE created_at>=? LIMIT ?`,
    [cutoff, MAX_AGG_ROWS],
  );
  return {
    db: { file: path.basename(dbPath), bytes: fs.statSync(dbPath).size },
    ...stats,
    degraded: stats.windowRows > rows.length,
    queryPlans: buildPlans(db, cutoff),
    routes: aggregateRoutes(rows),
    aiFirstByte: hasAi
      ? aggregateAiFirstByte(rows)
      : { unavailable: true, reason: 'missing_columns' },
  };
}
export function collectDbBaseline(dbPath, { days = 30, now = Date.now() } = {}) {
  const db = openReadOnlyDb(dbPath);
  try {
    return buildDbReport(db, dbPath, { days, now });
  } catch {
    throw new Error('query_failed');
  } finally {
    closeQuietly(db);
  }
}
if (IS_MAIN) {
  (async () => {
    const options = parseArgs(process.argv.slice(2));
    if (options.mode === 'startup') return collectStartup({ runs: options.runs });
    if (options.mode === 'bundle') return bundleStats(path.resolve(options.dir));
    return collectDbBaseline(options.dbPath, { days: options.days });
  })()
    .then((report) => process.stdout.write(`${JSON.stringify(report, null, 2)}\n`))
    .catch((err) => {
      const text = String(err?.message || '');
      const error = /^[a-z][a-z0-9_]{2,40}$/.test(text) ? text : 'unexpected_error';
      process.stderr.write(`${JSON.stringify({ ok: false, error })}\n`);
      process.exitCode = 1;
    });
}
