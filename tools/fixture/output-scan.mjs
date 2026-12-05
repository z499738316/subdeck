// 输出库单遍自检：行数、未声明列、敏感扫描、v1 密文、源敏感值残留共用一次 SELECT * 遍历。
// 只返回表/列/计数与耗时，不返回任何值；进度回调也只有行数。
import { HASH_COLUMNS, TABLE_NAMES } from './constants.mjs';
import { expectedColumnSet, isClearedColumnValue } from './column-policy.mjs';
import {
  LONG_HEX_EXEMPT,
  addScanHits,
  applyCiphertextKind,
  classifyV1Value,
  emptyScan,
  isStructuredText,
  iterateTableRows,
  looksLikeV1Value,
  scanTextValues,
  tableColumnInfos,
} from './scan.mjs';
import { forEachEqualityValue, forEachSensitiveHit } from './sensitive-equality.mjs';

const PROGRESS_ROWS = 20000;
export const DENY_DOMAINS_ENV = 'SUBDECK_FIXTURE_DENY_DOMAINS';

// 公开仓库不内置生产域名；输出自检通过环境变量注入 denylist（逗号分隔）。
// 不打印任何值，只用于命中计数。
export function deniedDomainsFromEnv(env = process.env) {
  return String(env[DENY_DOMAINS_ENV] || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

function recordHit(locations, table, column, token) {
  const key = `${table}.${column}`;
  let set = locations.get(key);
  if (!set) {
    set = new Set();
    locations.set(key, set);
  }
  set.add(token);
}

function undeclaredInfos(infos, expected) {
  return infos.filter((info) => !expected.has(info.name));
}

function scanRow({ row, rowInfo }) {
  const { infos, undeclared, table, scan, matchers, cache, deniedDomains } = rowInfo;
  for (const info of undeclared) {
    if (!isClearedColumnValue(info, row[info.name])) rowInfo.dirty += 1;
  }
  for (const info of infos) {
    const value = row[info.name];
    rowInfo.cells += 1;
    if (typeof value !== 'string' || !value) continue;
    rowInfo.textCells += 1;
    rowInfo.textChars += value.length;
    // 整值 V1 密文只做密文分类并跳过文本/等值扫描：文本规则读不到明文，随机密文
    // 反而可能偶然命中 URL/UUID/长 hex 等规则；等值匹配同样只会随机碰撞。
    // 分类覆盖真实残留（不可解密/非哨兵仍计 hits），v1_total 仍按整值计 1。
    if (looksLikeV1Value(value)) {
      applyCiphertextKind(scan, classifyV1Value(rowInfo.key, value, cache));
      scan.v1_total += 1;
      continue;
    }
    const skipLongHex = HASH_COLUMNS.has(info.name) || LONG_HEX_EXEMPT.has(`${table}.${info.name}`);
    scanTextValues(value, scan, {
      skipLongHex,
      structured: isStructuredText(table, info.name, value),
      deniedDomains,
    });
    // 等值检查只看结构化值的叶子，且跳过 E/R 密文/哈希列与公开枚举列；
    // 扫描器（scanTextValues）仍对整列执行，不共享这些豁免。
    forEachEqualityValue(table, info.name, value, (leaf) => {
      forEachSensitiveHit(leaf, matchers, (token) =>
        recordHit(rowInfo.locations, table, info.name, token),
      );
    });
  }
}

function equalitySummary(locations) {
  let hits = 0;
  const columns = [];
  for (const [key, set] of locations) {
    hits += set.size;
    const [table, column] = key.split('.');
    columns.push({ table, column, count: set.size });
  }
  return { hits, columns };
}

function scanTable({
  db,
  table,
  scan,
  matchers,
  cache,
  locations,
  key,
  deniedDomains,
  onProgress,
  state,
}) {
  const infos = tableColumnInfos(db, table);
  const undeclared = undeclaredInfos(infos, expectedColumnSet(table));
  const rowInfo = {
    infos,
    undeclared,
    table,
    scan,
    matchers,
    cache,
    locations,
    key,
    deniedDomains,
    cells: 0,
    textCells: 0,
    textChars: 0,
    dirty: 0,
  };
  let tableRows = 0;
  for (const row of iterateTableRows(db, table)) {
    tableRows += 1;
    state.rows += 1;
    scanRow({ row, rowInfo });
    if (onProgress && state.rows % PROGRESS_ROWS === 0) onProgress({ rows: state.rows, table });
  }
  return {
    tableRows,
    undeclared: undeclared.length,
    cells: rowInfo.cells,
    textCells: rowInfo.textCells,
    textChars: rowInfo.textChars,
    dirty: rowInfo.dirty,
  };
}

export function scanOutputDatabase({
  db,
  key,
  matchers,
  onProgress,
  deniedDomains = deniedDomainsFromEnv(),
}) {
  const scan = emptyScan();
  const counts = {};
  const locations = new Map();
  const cache = new Map();
  const state = { rows: 0 };
  let undeclaredColumns = 0;
  let dirty = 0;
  let cells = 0;
  let textCells = 0;
  let textChars = 0;
  for (const table of TABLE_NAMES) {
    const result = scanTable({
      db,
      table,
      scan,
      matchers,
      cache,
      locations,
      key,
      deniedDomains,
      onProgress,
      state,
    });
    counts[table] = result.tableRows;
    undeclaredColumns += result.undeclared;
    cells += result.cells;
    textCells += result.textCells;
    textChars += result.textChars;
    dirty += result.dirty;
  }
  const rows = state.rows;
  addScanHits(scan);
  const equality = equalitySummary(locations);
  return {
    scan,
    row_counts: counts,
    undeclared_columns: undeclaredColumns,
    undeclared_dirty: dirty,
    sensitive_equality_hits: equality.hits,
    sensitive_equality_columns: equality.columns,
    stats: {
      rows,
      cells,
      text_cells: textCells,
      text_chars: textChars,
      ciphertext_cache: cache.size,
    },
  };
}
