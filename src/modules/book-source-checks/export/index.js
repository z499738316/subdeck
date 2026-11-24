/*
 * 书源体检 CSV 导出域（S6-1 自 src/book-source-checks.js 原样移出）。
 *
 * 导出安全语义零改动（红线 R4）：
 * - EXPORT_FORMULA_TRIGGERS（= + - @ \t \r）命中首字符前置单引号；整格双引号、内部引号翻倍；
 * - exportHost 只输出小写 hostname；safeRunIdForFile 只保留 [A-Za-z0-9._-]；
 * - BOM + CRLF、固定列序、200 行上限、404 run_not_found / 409 export_empty 不变；
 * - 行数据仍来自注入的 getBookSourceCheckOverview（与弹窗列表同源），本目录不自行拼 SQL/URL。
 * exportHost 仅作为内部 helper 返回给根门面供 __test 使用，不进入公共导出。
 */
import { createHash } from 'node:crypto';
import { db } from '../../../db.js';
import { HttpError } from '../../../errors.js';

/*
 * 导出与弹窗列表同源：行数据是“每书源最新结果”，不是某个 run 的历史快照，
 * 因此不按 run_id 过滤；runId 只用于校验批次存在、文件名与审计。
 * 导出只读数据库，不写结果、不写日志正文，最多 200 行。
 */
const EXPORT_COLUMNS = [
  '合集',
  '书源名称',
  'host',
  '状态',
  '原因码',
  '原因说明',
  '探测级别',
  'L1 HTTP',
  'L2 HTTP',
  '耗时(ms)',
  '最近检查时间',
];
const EXPORT_STATUS_VALUES = new Set(['all', 'pass', 'suspect', 'unknown', 'unchecked']);
const EXPORT_FORMULA_TRIGGERS = new Set(['=', '+', '-', '@', '\t', '\r']);

function normalizeExportStatus(value) {
  const text = String(value ?? '');
  return EXPORT_STATUS_VALUES.has(text) ? text : 'all';
}

function normalizeExportCollectionId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

/** CSV 单元格：整格双引号、内部引号翻倍、公式注入前置单引号。 */
function csvCell(value) {
  let text = String(value ?? '');
  if (text && EXPORT_FORMULA_TRIGGERS.has(text.charAt(0))) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** host 列只输出小写 hostname：防御性去掉协议、userinfo、端口、路径与 query。 */
function exportHost(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  let hostname;
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
    hostname = new URL(candidate).hostname;
  } catch {
    hostname = raw
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
      .replace(/^[^/@]*@/, '')
      .split(/[/?#]/)[0]
      .replace(/:\d+$/, '')
      .replace(/^\[|\]$/g, '');
  }
  return String(hostname || '')
    .toLowerCase()
    .replace(/[\s\u0000-\u001f\u007f]/g, ''); // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL（及空白）
}

/** 文件名时间戳固定按 Asia/Shanghai（UTC+8）生成。 */
function exportShanghaiStamp(now) {
  const ms = Number(now);
  const date = new Date(Number.isFinite(ms) ? ms : Date.now());
  const shifted = new Date(date.getTime() + 8 * 3600 * 1000);
  const pad = (value) => String(value).padStart(2, '0');
  return (
    `${shifted.getUTCFullYear()}${pad(shifted.getUTCMonth() + 1)}${pad(shifted.getUTCDate())}` +
    `-${pad(shifted.getUTCHours())}${pad(shifted.getUTCMinutes())}`
  );
}

function safeRunIdForFile(runId) {
  return String(runId ?? '').replace(/[^A-Za-z0-9._-]/g, '') || 'run';
}

function exportFilterHash(filter) {
  return createHash('sha256').update(JSON.stringify(filter)).digest('hex').slice(0, 16);
}

function exportRowCells(deps, item) {
  const collectionNames = (item.collections || [])
    .map((collection) => collection.name)
    .filter(Boolean);
  return [
    collectionNames.length ? collectionNames.join('、') : item.group || '',
    item.name || '',
    exportHost(item.host),
    item.disabled ? '已停用' : item.statusLabel || deps.statusLabel(item.status),
    item.reasonCode || '',
    item.reasonLabel || '',
    item.probeLevel === 'site_search' ? '站点+搜索' : '仅站点',
    // HTTP 0 表示没拿到状态码，输出空串避免与真实状态混淆。
    Number(item.httpStatusL1) ? String(Number(item.httpStatusL1)) : '',
    Number(item.httpStatusL2) ? String(Number(item.httpStatusL2)) : '',
    String(Number(item.elapsedMs) || 0),
    item.checkedAt || '',
  ];
}

/**
 * 复用 overview 的筛选/排序结果。overview 的 pageSize 上限是 50（列表分页契约），
 * 因此这里按页收集到 200 行上限，保证导出行与列表筛选一致且不丢行。
 */
function collectExportItems(deps, { status, collectionId, q, now }) {
  const first = deps.getBookSourceCheckOverview({
    status,
    collectionId,
    q,
    page: 1,
    pageSize: deps.BOOK_SOURCE_CHECK_MAX_SOURCES,
    now,
  });
  const total = Number(first.total) || 0;
  if (total <= 0) return [];
  const limit = Math.min(total, deps.BOOK_SOURCE_CHECK_MAX_SOURCES);
  const items = [];
  const seen = new Set();
  const append = (list) => {
    for (const item of list || []) {
      if (items.length >= limit) return;
      const key = item.hash || `${item.name}|${item.host}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
  };
  append(first.items);
  let page = Number(first.page) || 1;
  const pageCount = Math.max(1, Number(first.pageCount) || 1);
  while (items.length < limit && page < pageCount) {
    page += 1;
    const next = deps.getBookSourceCheckOverview({
      status,
      collectionId,
      q,
      page,
      pageSize: deps.BOOK_SOURCE_CHECK_MAX_SOURCES,
      now,
    });
    if (!next.items?.length) break;
    append(next.items);
  }
  return items;
}

/**
 * D3 导出当前筛选结果为 CSV。
 * 失败：批次不存在 404 run_not_found；无行 409 export_empty。
 */
function exportBookSourceCheckCsvWithDeps(deps, options) {
  const { runId, status = 'all', collectionId = 0, q = '', now = Date.now() } = options;
  const id = String(runId ?? '').trim();
  if (!id) throw new HttpError(404, '体检批次不存在', { code: 'run_not_found' });
  const run = db.prepare('SELECT run_id FROM book_source_check_runs WHERE run_id = ?').get(id);
  if (!run) throw new HttpError(404, '体检批次不存在', { code: 'run_not_found' });

  const normalizedStatus = normalizeExportStatus(status);
  const normalizedCollectionId = normalizeExportCollectionId(collectionId);
  const keyword = String(q ?? '');
  const items = collectExportItems(deps, {
    status: normalizedStatus,
    collectionId: normalizedCollectionId,
    q: keyword,
    now,
  });
  if (!items.length) {
    throw new HttpError(409, '当前筛选没有可导出的结果', { code: 'export_empty' });
  }

  const lines = [EXPORT_COLUMNS.map(csvCell).join(',')];
  for (const item of items) lines.push(exportRowCells(deps, item).map(csvCell).join(','));
  const stamp = exportShanghaiStamp(now);
  return {
    runId: id,
    rowCount: items.length,
    filename: `book-source-checks-${safeRunIdForFile(id)}-${stamp}.csv`,
    csv: `\uFEFF${lines.join('\r\n')}\r\n`,
    filterHash: exportFilterHash({
      status: normalizedStatus,
      collectionId: normalizedCollectionId,
      q: keyword,
    }),
  };
}

export function createBookSourceExportDomain(deps) {
  const exportBookSourceCheckCsv = (options = {}) =>
    exportBookSourceCheckCsvWithDeps(deps, options);
  return { exportBookSourceCheckCsv, exportHost };
}
