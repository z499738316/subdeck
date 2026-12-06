// S6-Opt-3：性能基线的纯函数与构建产物解析（自 scripts/perf-baseline.mjs 拆出，保持导出面不变）。
// 只用 node: 内置模块；不读真实数据目录、不联网、不启动服务。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const BUNDLE_FILE_LIMIT = 5_000;
export const BUNDLE_FILE_BYTES_LIMIT = 20 * 1024 * 1024;
export const CLOSURE_MAX_FILES = 5_000;
const STARTUP_TRACE_RE = /^\[startup-trace\] ([A-Za-z][A-Za-z0-9]*) ([0-9]+(?:\.[0-9]+)?)ms$/;
const [MIN_ROUTE_SAMPLES, TOP_ROUTE_LIMIT, MODEL_TOP_LIMIT] = [10, 20, 10];
// 已知公开路径 → 路由模板（先模板化再聚合；模板键不含原始 slug），顺序即匹配优先级。
// 4.1 起旧后缀与 /cc 已 404；历史日志仍可能含旧形态，统一归一到新模板后再聚合，
// 保证迁移前后的同一路由不会拆成两行。
const KNOWN_ROUTES = [
  [/^\/status\/[^/]+$/, '/status/:slug'],
  [/^\/profile\/[^/]+\.ya?ml$/, '/profile/:slug'],
  [/^\/profile\/[^/]+$/, '/profile/:slug'],
  [/^\/sub\/[^/]+$/, '/sub/:slug'],
  [/^\/rules\/proxy\/[^/]+\.(?:sing-box\.json|adguard\.txt|list)$/, '/rules/proxy/:slug.<fmt>'],
  [/^\/rules\/proxy\/[^/]+$/, '/rules/proxy/:slug'],
  [/^\/rules\/replacerule\/[^/]+\.json$/, '/rules/replacerule/:slug'],
  [/^\/rules\/replacerule\/[^/]+$/, '/rules/replacerule/:slug'],
  [/^\/rules\/tocrule\/[^/]+\.json$/, '/rules/tocrule/:slug'],
  [/^\/rules\/tocrule\/[^/]+$/, '/rules/tocrule/:slug'],
  [/^\/tvbox\/[^/]+\.json$/, '/tvbox/:slug'],
  [/^\/tvbox\/[^/]+$/, '/tvbox/:slug'],
  [/^\/booksource\/[^/]+\.json$/, '/booksource/:slug'],
  [/^\/booksource\/[^/]+$/, '/booksource/:slug'],
  [/^\/opml\/[^/]+\.xml$/, '/opml/:slug'],
  [/^\/opml\/[^/]+$/, '/opml/:slug'],
  [/^\/raw\/[^/]+\.txt$/, '/raw/:slug'],
  [/^\/raw\/[^/]+$/, '/raw/:slug'],
  [/^\/mcp\/[sg]\/[^/]+$/, '/mcp/:scope/:slug'],
];
const AI_ROUTE = /^\/(?:cc|ai)\/([^/]+)(\/.*)?$/;
const VIDEOS_ROUTE = /^\/v1\/videos\/(?:\[signed\]|[^/]+)(\/content(?:\/.*)?)?$/;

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
  const ai = pathname.match(AI_ROUTE);
  if (ai) return `/ai/:slug${ai[2] || ''}`;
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

// startup --trace：只解析固定格式的阶段行（[startup-trace] 阶段名 毫秒ms），其余输出忽略。
export function parseStartupTrace(output) {
  const phases = {};
  for (const rawLine of String(output || '').split('\n')) {
    const match = rawLine.trim().match(STARTUP_TRACE_RE);
    if (match) phases[match[1]] = Number(match[2]);
  }
  return phases;
}

// 只统计静态 import/export-from；动态 import(...) 先剥离，不计入首屏闭包。
export function staticSpecifiers(source) {
  const withoutDynamic = String(source).replace(/import\s*\(\s*["'][^"']+["']\s*\)/g, '');
  const specs = new Set();
  for (const match of withoutDynamic.matchAll(/\bfrom\s*["']([^"']+)["']/g)) specs.add(match[1]);
  for (const match of withoutDynamic.matchAll(/(?:^|[;}])\s*import\s*["']([^"']+)["']/g))
    specs.add(match[1]);
  return [...specs].filter((spec) => spec.startsWith('./') || spec.startsWith('../'));
}

function globToRegExp(pattern) {
  const escaped = String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`);
}

export function staticImportClosure(
  dir,
  { entryPattern = 'resources-page-*.js', maxFiles = CLOSURE_MAX_FILES } = {},
) {
  const root = path.resolve(dir);
  const stat = statOrNull(root);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory())
    throw new Error('bundle_dir_unreadable');
  const pattern = globToRegExp(entryPattern);
  const entries = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && pattern.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (!entries.length) throw new Error('closure_entry_missing');
  const seen = new Set();
  const queue = [...entries];
  const files = [];
  while (queue.length) {
    if (files.length >= maxFiles) throw new Error('closure_too_many_files');
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const full = path.join(root, name);
    const info = fs.lstatSync(full);
    if (info.isSymbolicLink()) throw new Error('closure_symlink');
    if (!info.isFile()) throw new Error('closure_unreadable');
    if (info.size > BUNDLE_FILE_BYTES_LIMIT) throw new Error('closure_file_too_large');
    const content = fs.readFileSync(full, 'utf8');
    files.push({ file: name, raw: Buffer.byteLength(content) });
    for (const spec of staticSpecifiers(content)) {
      const resolved = path.resolve(root, spec);
      if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error('closure_outside_dir');
      if (resolved.endsWith('.js')) queue.push(path.basename(resolved));
    }
  }
  files.sort((a, b) => b.raw - a.raw || a.file.localeCompare(b.file));
  return {
    entries,
    fileCount: files.length,
    rawBytes: files.reduce((sum, file) => sum + file.raw, 0),
    files,
  };
}
