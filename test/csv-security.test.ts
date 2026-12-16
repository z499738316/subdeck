/*
 * W2-3 CSV 保留分支的导出安全与兼容固化：
 * 公式注入前置单引号、引号/逗号 RFC 4180 转义、CR/LF/孤立 CR 折叠、
 * C0 控制字符清洗、8000 截断、对象 JSON、数值/金额/百分比格式、
 * UTF-8 BOM 仅文件首与 CRLF 行尾。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CSV_BOM,
  CSV_CELL_MAX,
  csvAmount,
  csvCell,
  csvLine,
  csvNumber,
  csvPercent,
} from '../src/shared/csv.js';
import { auditRowsToCsv } from '../src/modules/logs/audit-export.js';

test('CSV 公式注入：= + - @ 与 tab 开头前置单引号，截断后仍检查前缀', () => {
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-1'), "'-1");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('\tlead'), "'\tlead");
  assert.equal(csvCell('=a,b'), `"'=a,b"`);
  assert.equal(csvCell('=a"b'), `"'=a""b"`);
  assert.equal(csvCell('=a\r\nb'), "'=a b");
  const truncated = csvCell(`=${'x'.repeat(CSV_CELL_MAX + 50)}`);
  assert.equal(truncated.length, CSV_CELL_MAX + 1);
  assert.equal(truncated[0], "'");
  assert.equal(truncated[1], '=');
});

test('CSV 清洗与转义：CR/LF/孤立 CR 折叠、C0 清洗、双引号与对象 JSON', () => {
  assert.equal(csvCell('a\r\nb'), 'a b');
  assert.equal(csvCell('a\rb'), 'a b');
  assert.equal(csvCell('a\nb'), 'a b');
  for (const control of ['\u0000', '\u0008', '\u000b', '\u000c', '\u001f', '\u007f']) {
    assert.equal(csvCell(`a${control}b`), 'a b', JSON.stringify(control));
  }
  assert.equal(csvCell('a\tb'), 'a\tb', '中间制表符保留');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('a"b'), '"a""b"');
  assert.equal(csvCell('""'), '""""""');
  assert.equal(csvCell('中文,值'), '"中文,值"');
  assert.equal(csvCell({ note: 'x,y' }), '"{""note"":""x,y""}"');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
});

test('CSV 数值/金额/百分比与行拼接：固定口径不引入本地化格式', () => {
  assert.equal(csvNumber(''), '');
  assert.equal(csvNumber(null), '');
  assert.equal(csvNumber(0), '0');
  assert.equal(csvNumber('12.50'), '12.5');
  assert.equal(csvAmount(0.1 + 0.2), '0.3');
  assert.equal(csvAmount(-0), '0');
  assert.equal(csvAmount(Number.NaN), '');
  assert.equal(csvAmount('1.23456789'), '1.234568');
  assert.equal(csvPercent(12.345), '12.3');
  assert.equal(csvPercent(''), '');
  assert.equal(csvLine(['a', '=b', 3]), `a,'=b,3`);
  assert.equal(CSV_BOM, '﻿');
});

test('审计 CSV 导出：BOM 仅出现在文件首，行尾统一 CRLF，末行完整', () => {
  const csv = auditRowsToCsv([
    {
      createdAt: '2026-12-16T00:00:00.000Z',
      action: 'resource.update',
      targetType: 'resource',
      targetId: 1,
      targetName: '=HYPERLINK("https://example.test/x")',
      username: 'ad,min',
      ip: '127.0.0.1',
      userAgent: 'UA "quoted"',
      detail: 'line1\nline2',
    },
  ]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.equal(csv.indexOf(CSV_BOM), 0);
  assert.equal(csv.split(CSV_BOM).length, 2, 'BOM 只能出现一次');
  assert.ok(csv.endsWith('\r\n'));
  assert.equal(csv.replaceAll('\r\n', '').includes('\n'), false, '不得存在裸 LF 行尾');
  assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(csv.includes('"ad,min"'));
  assert.ok(csv.includes('line1 line2'));
});
