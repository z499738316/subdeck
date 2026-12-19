/*
 * DEP-P1 CSV 库适配：csv-stringify 同步 API 负责引号/逗号/RFC 4180，
 * 薄层保留清洗/截断/公式注入前缀/数值格式与 BOM/CRLF 口径。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
import { csvChunks } from '../src/modules/b3c/ai/usage-export.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('CSV 逐字节表征：空值/标量/对象/引号/逗号/RFC 4180 双写', () => {
  const cases: Array<[unknown, string]> = [
    ['', ''],
    [null, ''],
    [undefined, ''],
    [0, '0'],
    [false, 'false'],
    ['a', 'a'],
    ['a,b', '"a,b"'],
    ['a"b', '"a""b"'],
    ['""', '""""""'],
    ['中文,值', '"中文,值"'],
    [' a', ' a'],
    ['a ', 'a '],
    ['a\tb', 'a\tb'],
    [{ note: 'x,y' }, '"{""note"":""x,y""}"'],
    [{ note: 'a"b' }, '"{""note"":""a\\""b""}"'],
    [['a', 'b'], '"[""a"",""b""]"'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(csvCell(input), expected, JSON.stringify(input));
  }
});

test('CSV 清洗顺序：CR/LF 折叠、C0/DEL 清洗保留 Tab、截断后公式前缀', () => {
  assert.equal(csvCell('a\r\nb'), 'a b');
  assert.equal(csvCell('a\rb'), 'a b');
  assert.equal(csvCell('a\nb'), 'a b');
  for (const control of ['\u0000', '\u0008', '\u000b', '\u000c', '\u001f', '\u007f']) {
    assert.equal(csvCell(`a${control}b`), 'a b', JSON.stringify(control));
  }
  assert.equal(csvCell('a\tb'), 'a\tb');
  // 先清洗 CR/LF 再检查危险前缀：行首 CR/LF 变空格，不会命中 CR 前缀。
  assert.equal(csvCell('\r=1'), ' =1');
  assert.equal(csvCell('\n=1'), ' =1');
  for (const prefix of ['=', '+', '-', '@', '\t']) {
    assert.equal(csvCell(`${prefix}x`), `'${prefix}x`, JSON.stringify(prefix));
  }
  const long = csvCell(`=${'x'.repeat(CSV_CELL_MAX + 50)}`);
  assert.equal(long.length, CSV_CELL_MAX + 1);
  assert.equal(long.startsWith("'="), true);
  // 清洗/截断后再转义：截断后以逗号结尾时带引号。
  const cutComma = csvCell(`${'a'.repeat(CSV_CELL_MAX - 1)},tail`);
  assert.equal(cutComma.length, CSV_CELL_MAX + 2);
  assert.equal(cutComma.endsWith('"'), true);
});

test('CSV 行拼接与逐字节口径：无行尾、空列保留、公式列前导单引号', () => {
  assert.equal(csvLine([]), '');
  assert.equal(csvLine(['', '', '']), ',,');
  assert.equal(csvLine(['a', '=b', 3]), "a,'=b,3");
  assert.equal(csvLine(['a,b', 'c"d', '', 'e']), '"a,b","c""d",,e');
  assert.equal(csvLine(['=a\r\nb', '  x  ']), "'=a b,  x  ");
});

test('CSV 数值/金额/百分比口径：非有限数沿用既有行为（不改输出）', () => {
  assert.equal(csvNumber(''), '');
  assert.equal(csvNumber(null), '');
  assert.equal(csvNumber(undefined), '');
  assert.equal(csvNumber(0), '0');
  assert.equal(csvNumber(-0), '0');
  assert.equal(csvNumber('12.50'), '12.5');
  // 既有行为：csvNumber 不做有限数判断；仅金额/百分比返回空串。
  assert.equal(csvNumber(Number.NaN), 'NaN');
  assert.equal(csvNumber(Number.POSITIVE_INFINITY), 'Infinity');
  assert.equal(csvAmount(Number.NaN), '');
  assert.equal(csvAmount(Number.POSITIVE_INFINITY), '');
  assert.equal(csvAmount(''), '');
  assert.equal(csvAmount(-0), '0');
  assert.equal(csvAmount(0.1 + 0.2), '0.3');
  assert.equal(csvAmount('1.23456789'), '1.234568');
  assert.equal(csvPercent(''), '');
  assert.equal(csvPercent(null), '');
  assert.equal(csvPercent(Number.NaN), '');
  assert.equal(csvPercent(Number.POSITIVE_INFINITY), '');
  assert.equal(csvPercent(12.345), '12.3');
});

test('CSV BOM 仅调用方写一次、CRLF 仅调用方控制、审计/用量导出一致', async () => {
  assert.equal(CSV_BOM, '﻿');
  const audit = auditRowsToCsv([
    {
      createdAt: '2026-12-16T00:00:00.000Z',
      action: 'resource.update',
      targetType: 'resource',
      targetId: 1,
      targetName: '=HYPERLINK("https://example.test/x")',
      username: 'ad,min',
      ip: '127.0.0.1',
      userAgent: 'UA "quoted"',
      detail: 'a\r\nb',
    },
  ]);
  assert.equal(audit.startsWith(CSV_BOM), true);
  assert.equal(audit.split(CSV_BOM).length, 2);
  assert.equal(audit.endsWith('\r\n'), true);
  assert.equal(audit.replaceAll('\r\n', '').includes('\n'), false);
  assert.ok(audit.includes("'=HYPERLINK"));
  assert.ok(audit.includes('"ad,min"'));
  assert.ok(audit.includes('"UA ""quoted"""'));
  assert.ok(audit.includes('a b'));

  const chunks: string[] = [];
  for await (const chunk of csvChunks({
    headers: ['h1', 'h2'],
    rows: [
      ['=1', 'a,b'],
      [null, 'x"y'],
    ],
  })) {
    chunks.push(chunk);
  }
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0], `${CSV_BOM}h1,h2\r\n`);
  assert.equal(chunks[1], '\'=1,"a,b"\r\n');
  assert.equal(chunks[2], ',"x""y"\r\n');
  assert.equal(chunks.join('').split(CSV_BOM).length, 2);
});

test('CSV 静态：引号/行生成由 csv-stringify 同步 API 承担', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/shared/csv.ts'), 'utf8');
  assert.match(source, /import\s*\{\s*stringify\s*\}\s*from\s*'csv-stringify\/sync'/);
  assert.match(source, /stringify\(\[cells\]/);
  assert.equal(source.includes("replaceAll('\"'"), false);
  assert.equal(source.includes('CSV_BOM ='), true);
});
