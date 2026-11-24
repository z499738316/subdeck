import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-book-checks-export-test-'));
process.env.DATA_DIR = dataDir;

const { db, insertResource, setSetting } = await import('../src/db.js');
const { stringifyBookSources } = await import('../src/legado.js');
const { exportBookSourceCheckCsv, getBookSourceCheckOverview, __test } = await import(
  '../src/book-source-checks.js'
);

const HEADER = [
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

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5); // Asia/Shanghai = 2026-01-02 11:04
const STAMP = '20260102-1104';
const RUN_ID = 'run A/B?C';
const RUN_ROW = {
  runId: RUN_ID,
  startedAt: '2026-01-02T03:00:00.000Z',
  finishedAt: '2026-01-02T03:02:00.000Z',
};

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(() => {
  db.exec('DELETE FROM book_source_checks');
  db.exec('DELETE FROM book_source_check_runs');
  db.exec('DELETE FROM resources');
  setSetting('book_source_check_auto', '0');
  setSetting('book_source_check_interval_hours', '24');
});

let counter = 0;

function addCollection(name, sources) {
  counter += 1;
  return insertResource({
    slug: `export-collection-${counter}`,
    name,
    kind: 'legado_book_source',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: stringifyBookSources(sources),
    accessToken: '',
    enabled: true,
  });
}

function bookSource(url, overrides = {}) {
  return {
    bookSourceUrl: url,
    bookSourceName: '书源',
    bookSourceGroup: '测试分组',
    enabled: true,
    searchUrl: '',
    ...overrides,
  };
}

function insertRun({ runId = RUN_ID, startedAt = RUN_ROW.startedAt, finishedAt = RUN_ROW.finishedAt } = {}) {
  db.prepare(
    `INSERT INTO book_source_check_runs
      (run_id, trigger, scope_mode, scope_resource_ids, scope_names, started_at,
       finished_at, total, checked, passed, suspect, unknown, not_started,
       cancelled, timed_out, interrupted, request_count, duration_ms,
       skipped_resources, created_at)
     VALUES (?, 'manual', 'all', '[]', '[]', ?, ?, 4, 4, 2, 2, 0, 0, 0, 0, 0, 0, 0, '[]', ?)`
  ).run(runId, startedAt, finishedAt, startedAt);
}

function insertCheck({
  url,
  name = '书源',
  status = 'pass',
  reasonCode = '',
  stage = 'l1',
  probeLevel = 'site',
  host,
  l2Host = '',
  httpStatusL1,
  httpStatusL2 = 0,
  elapsedMs = 0,
  checkedAt = '2026-01-01T00:00:00.000Z',
  trigger = 'batch',
}) {
  const hash = __test.hashOf(url);
  const id = __test.insertCheckRow({
    hash,
    name,
    status,
    reasonCode,
    stage,
    probeLevel,
    host: host ?? new URL(url).hostname,
    l2Host,
    httpStatusL1: httpStatusL1 ?? (status === 'pass' ? 200 : 0),
    httpStatusL2,
    elapsedMs,
    trigger,
  });
  db.prepare('UPDATE book_source_checks SET checked_at = ?, created_at = ? WHERE id = ?').run(
    checkedAt,
    checkedAt,
    id
  );
  return hash;
}

/** 最小 CSV 解析器：支持双引号、双引号转义、字段内换行与 CRLF 记录分隔。 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      i += 1;
    } else {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function parsedExport(result) {
  return parseCsv(result.csv.slice(1)); // 去 BOM
}

function rowByName(rows, name) {
  return rows.find((row) => row[1] === name);
}

function buildStandardDataset() {
  const collection = addCollection('合集A,带"引号"\n第二行', [
    bookSource('https://suspect.example.com/site', { bookSourceName: '疑似书源', searchUrl: '' }),
    bookSource('https://pass.example.com/site', { bookSourceName: '正常书源', searchUrl: '' }),
    bookSource('https://formula.example.com/site', { bookSourceName: "=cmd|' /C calc'!A0" }),
    bookSource('https://quotes.example.com/site', { bookSourceName: '逗号,引号"测试' }),
  ]);
  insertCheck({
    url: 'https://suspect.example.com/site',
    name: '疑似书源',
    status: 'suspect',
    reasonCode: 'http_404',
    host: 'suspect.example.com',
    l2Host: '',
    httpStatusL1: 404,
    elapsedMs: 1234,
    checkedAt: '2026-01-01T01:00:00.000Z',
  });
  insertCheck({
    url: 'https://pass.example.com/site',
    name: '正常书源',
    status: 'pass',
    l2Host: '',
    httpStatusL1: 200,
    elapsedMs: 88,
    checkedAt: '2026-01-01T02:00:00.000Z',
  });
  // 防御性 host 清洗：数据库里被污染的 host 不能把协议/userinfo/token 带进 CSV。
  insertCheck({
    url: 'https://formula.example.com/site',
    name: "=cmd|' /C calc'!A0",
    status: 'suspect',
    reasonCode: 'http_404',
    stage: 'l2',
    probeLevel: 'site_search',
    host: 'HTTPS://User:Pass@Formula.Example.COM:8443/path?token=secret#frag',
    l2Host: 'l2.secret.example.com',
    httpStatusL1: 404,
    httpStatusL2: 0,
    elapsedMs: 50,
    checkedAt: '2026-01-01T03:00:00.000Z',
  });
  insertCheck({
    url: 'https://quotes.example.com/site',
    name: '逗号,引号"测试',
    status: 'pass',
    host: 'quotes.example.com',
    httpStatusL1: 200,
    elapsedMs: 12,
    checkedAt: '2026-01-01T04:00:00.000Z',
  });
  insertRun();
  return collection;
}

test('导出筛选 CSV：BOM、CRLF、固定列序、行数与 overview 一致', () => {
  runExportCsvFilterTest();
});

function runExportCsvFilterTest() {
  const collection = buildStandardDataset();
  const overview = getBookSourceCheckOverview({
    status: 'suspect',
    collectionId: collection.id,
    q: '',
    page: 1,
    pageSize: 50,
    now: NOW,
  });
  assert.equal(overview.total, 2);

  const result = exportBookSourceCheckCsv({
    runId: RUN_ID,
    status: 'suspect',
    collectionId: collection.id,
    q: '',
    now: NOW,
  });

  assert.equal(result.runId, RUN_ID);
  assert.equal(result.rowCount, overview.total);
  assert.equal(result.rowCount, 2);
  assert.equal(result.filename, `book-source-checks-runABC-${STAMP}.csv`);
  assert.match(result.filterHash, /^[0-9a-f]{16}$/);
  assert.ok(result.csv.startsWith('﻿'), '必须带 UTF-8 BOM');
  assert.ok(result.csv.endsWith('\r\n'), '记录必须以 CRLF 结尾');

  const body = result.csv.slice(1);
  const rows = parseCsv(body);
  assert.equal(rows.length, result.rowCount + 1);
  assert.deepEqual(rows[0], HEADER, '列名与顺序必须与契约一致');
  // 每个逻辑记录一个 CRLF（字段内换行使用 \n，不计入记录分隔）。
  assert.equal((body.match(/\r\n/g) || []).length, rows.length);
  assert.ok(body.split('\r\n').every((line) => line === '' || line.startsWith('"')));

  assertExportCsvSuspectRows(rows);

  assertExportCsvSanitized(result);

  assertExportCsvAllStatus(collection);
}

function assertExportCsvSuspectRows(rows) {
  for (const row of rows.slice(1)) {
    assert.equal(row.length, HEADER.length);
    assert.equal(row[3], '疑似失效');
    assert.equal(row[4], 'http_404');
    assert.equal(row[5], '页面不存在（404）');
    assert.equal(row[7], '404');
    assert.equal(row[8], '');
  }

  const suspectRow = rowByName(rows, '疑似书源');
  assert.ok(suspectRow);
  assert.equal(suspectRow[0], '合集A,带"引号"\n第二行');
  assert.equal(suspectRow[2], 'suspect.example.com');
  assert.equal(suspectRow[6], '仅站点');
  assert.equal(suspectRow[9], '1234');
  assert.equal(suspectRow[10], '2026-01-01T01:00:00.000Z');

  const formulaRow = rowByName(rows, "'=cmd|' /C calc'!A0");
  assert.ok(formulaRow, '公式注入必须以单引号开头');
  assert.equal(formulaRow[0], '合集A,带"引号"\n第二行');
  assert.equal(formulaRow[2], 'formula.example.com', 'host 只保留小写 hostname');
  assert.equal(formulaRow[6], '站点+搜索');
  assert.equal(formulaRow[9], '50');
}

function assertExportCsvSanitized(result) {
  // 脱敏：不得出现完整 URL、协议、userinfo、token、l2 host、header 关键字。
  for (const forbidden of [
    'https://',
    'token=',
    'secret',
    'User:Pass',
    'Cookie',
    'Authorization',
    'bookSourceUrl',
    'searchUrl',
    'l2.secret.example.com',
  ]) {
    assert.ok(!result.csv.includes(forbidden), `CSV 不应包含 ${forbidden}`);
  }
}

function assertExportCsvAllStatus(collection) {
  // 非公式名称里的逗号/引号按 RFC 4180 转义，解析后还原。
  const allResult = exportBookSourceCheckCsv({
    runId: RUN_ID,
    status: 'all',
    collectionId: collection.id,
    q: '',
    now: NOW,
  });
  const allRows = parsedExport(allResult);
  assert.equal(allRows.length, 5);
  assert.ok(allResult.csv.includes('"逗号,引号""测试"'));
  const quoteRow = rowByName(allRows, '逗号,引号"测试');
  assert.ok(quoteRow);
  assert.equal(quoteRow[0], '合集A,带"引号"\n第二行');
}

test('导出按当前状态与关键词筛选，并与列表 total 一致', () => {
  const collection = buildStandardDataset();
  const overview = getBookSourceCheckOverview({
    status: 'suspect',
    collectionId: collection.id,
    q: '疑似',
    page: 1,
    pageSize: 50,
    now: NOW,
  });
  assert.equal(overview.total, 1);

  const result = exportBookSourceCheckCsv({
    runId: RUN_ID,
    status: 'suspect',
    collectionId: collection.id,
    q: '疑似',
    now: NOW,
  });
  assert.equal(result.rowCount, 1);
  const rows = parsedExport(result);
  assert.equal(rows.length, 2);
  assert.equal(rows[1][1], '疑似书源');
});

test('status/collectionId 归一化与 filterHash 稳定', () => {
  const collection = buildStandardDataset();
  const all = exportBookSourceCheckCsv({
    runId: RUN_ID,
    status: 'all',
    collectionId: collection.id,
    q: '',
    now: NOW,
  });
  assert.equal(all.rowCount, 4);

  const again = exportBookSourceCheckCsv({
    runId: RUN_ID,
    status: 'all',
    collectionId: String(collection.id),
    q: '',
    now: NOW,
  });
  assert.equal(again.filterHash, all.filterHash, '同一筛选哈希必须稳定');
  assert.equal(again.csv, all.csv);

  const invalidStatus = exportBookSourceCheckCsv({
    runId: RUN_ID,
    status: 'not-a-status',
    collectionId: collection.id,
    q: '',
    now: NOW,
  });
  assert.equal(invalidStatus.rowCount, all.rowCount, '非法 status 归一为 all');
  assert.equal(invalidStatus.filterHash, all.filterHash);

  const elseQ = exportBookSourceCheckCsv({
    runId: RUN_ID,
    status: 'all',
    collectionId: collection.id,
    q: '正常',
    now: NOW,
  });
  assert.notEqual(elseQ.filterHash, all.filterHash);
  assert.equal(elseQ.rowCount, 1);

  const invalidCollection = exportBookSourceCheckCsv({
    runId: RUN_ID,
    status: 'all',
    collectionId: 'abc',
    q: '',
    now: NOW,
  });
  const zeroCollection = exportBookSourceCheckCsv({
    runId: RUN_ID,
    status: 'all',
    collectionId: 0,
    q: '',
    now: NOW,
  });
  assert.equal(invalidCollection.filterHash, zeroCollection.filterHash);
});

test('批次不存在与空结果返回约定的 HttpError', () => {
  buildStandardDataset();
  for (const runId of ['', '   ', 'missing-run']) {
    assert.throws(
      () => exportBookSourceCheckCsv({ runId, now: NOW }),
      (err) => {
        assert.equal(err.name, 'HttpError');
        assert.equal(err.status, 404);
        assert.equal(err.message, '体检批次不存在');
        assert.equal(err.extra?.code, 'run_not_found');
        return true;
      }
    );
  }

  assert.throws(
    () =>
      exportBookSourceCheckCsv({
        runId: RUN_ID,
        status: 'suspect',
        q: 'no-such-keyword',
        now: NOW,
      }),
    (err) => {
      assert.equal(err.name, 'HttpError');
      assert.equal(err.status, 409);
      assert.equal(err.message, '当前筛选没有可导出的结果');
      assert.equal(err.extra?.code, 'export_empty');
      return true;
    }
  );
});

test('runId 只保留安全字符用于文件名', () => {
  buildStandardDataset();
  insertRun({ runId: '!!!' });
  const result = exportBookSourceCheckCsv({ runId: '!!!', collectionId: 0, now: NOW });
  assert.equal(result.filename, `book-source-checks-run-${STAMP}.csv`);
});

test('超过单页时按 200 行上限收集，不丢行也不越界', () => {
  const sources = Array.from({ length: 205 }, (_, index) =>
    bookSource(`https://pages.example.com/site-${index}`, {
      bookSourceName: `分页书源 ${index}`,
    })
  );
  const collection = addCollection('分页合集', sources);
  insertRun();

  const overview = getBookSourceCheckOverview({
    status: 'all',
    collectionId: collection.id,
    q: '',
    page: 1,
    pageSize: 50,
    now: NOW,
  });
  assert.equal(overview.total, 205);

  const result = exportBookSourceCheckCsv({
    runId: RUN_ID,
    status: 'all',
    collectionId: collection.id,
    q: '',
    now: NOW,
  });
  assert.equal(result.rowCount, 200, '导出最多 200 行');
  const rows = parsedExport(result);
  assert.equal(rows.length, 201);
  assert.ok(rows.slice(1).every((row) => row[7] === '' && row[8] === ''));
});

test('已停用书源在 all 筛选下导出为已停用', () => {
  const collection = addCollection('停用合集', [
    bookSource('https://enabled.example.com/site', { bookSourceName: '启用书源' }),
    bookSource('https://disabled.example.com/site', {
      bookSourceName: '停用书源',
      enabled: false,
    }),
  ]);
  insertRun();
  const result = exportBookSourceCheckCsv({
    runId: RUN_ID,
    status: 'all',
    collectionId: collection.id,
    now: NOW,
  });
  const rows = parsedExport(result);
  const disabled = rowByName(rows, '停用书源');
  assert.ok(disabled);
  assert.equal(disabled[3], '已停用');
});
