/*
 * DEP-P2 #3（AC-04）：slugifyName 冻结对照语料（characterization）。
 *
 * 用途：把 2026-12-19 二次适配（DEP-P2）中与 slugify@1.6.9 /
 * @sindresorhus/slugify@4.0.1 的逐字节差分语料固化为回归基线：
 *   - `a___b!!!c`  → 现实现 `a-b-c`（slugify strict 输出 `abc`）
 *   - ` straße-bier ` → 现实现 `stra-e-bier`（两库均 `strasse-bier`）
 *   - `ß`          → 现实现丢弃（两库均 `ss`）
 *   - `ÀÉÎÕÜ`      → 现实现 `aeiou`（@sindresorhus 输出 `aeioue`）
 *   - `ABC_123`    → 现实现 `abc-123`（slugify 输出 `abc123`）
 * 任何一行变化都意味着名称→公开 slug 映射漂移，必须先确认不会改写/失效
 * 既有公开链接（docs/dependency-decisions.md §6.2 #3）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { slugifyName } from '../src/shared/slug.js';

/** [输入, 期望输出]，输入覆盖中英文/Unicode/连字符/标点/emoji/全角/组合记号/超长。 */
const CORPUS: Array<[string, string, number?]> = [
  ['a___b!!!c', 'a-b-c'],
  [' straße-bier ', 'stra-e-bier'],
  ['Straße', 'stra-e'],
  ['中文标题', ''],
  ['中文 English 混排', 'english'],
  ['😀emoji-title', 'emoji-title'],
  ['ÀÉÎÕÜ', 'aeiou'],
  ['café-2', 'cafe-2'],
  ['  ', ''],
  ['a', 'a'],
  ['ABC_123', 'abc-123'],
  ['点.分隔', ''],
  ['trailing---dash---', 'trailing-dash'],
  ['hello  world', 'hello-world'],
  ['ß', ''],
  ['ligature-ﬁ', 'ligature-fi'],
  ['ｆｕｌｌｗｉｄｔｈ', 'fullwidth'],
  ['école', 'ecole'],
  ['áb́c', 'abc'],
  ['🎬-_movie-2026!', 'movie-2026'],
  ['x'.repeat(80), 'x'.repeat(56), 56],
  ['short-name', 'short-name', 24],
  ['tvbox-title-超长-超出部分应截断', 'tvbox-title', 12],
];

test('DEP-P2 slug 冻结语料：slugifyName 输出逐字节一致', () => {
  for (const [input, expected, maxLength] of CORPUS) {
    const actual = maxLength === undefined ? slugifyName(input) : slugifyName(input, maxLength);
    assert.equal(actual, expected, JSON.stringify({ input, actual, expected }));
  }
});

test('DEP-P2 slug 纯函数：不改写入参', () => {
  const input = '  Straße-中文-😀  ';
  const copy = String(input);
  slugifyName(input);
  assert.equal(input, copy);
});
