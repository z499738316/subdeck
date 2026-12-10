/*
 * 迁移 SQL 静态守卫（B2-AC-02 / R10）。
 *
 * 迁移文件由 runner 在事务内执行，因此必须拒绝：
 * - 事务控制：BEGIN / COMMIT / END / ROLLBACK / SAVEPOINT / RELEASE；
 * - 连接/文件级：ATTACH / DETACH / VACUUM / PRAGMA。
 *
 * `END` 是 SQLite 的 `COMMIT` 别名，但也是 `CASE ... END` 的结束词，不能用
 * 词级匹配；这里做词法级语句识别：只有作为独立语句开头的 `END [TRANSACTION]`
 * 才拒绝，`CASE ... END` 保留。
 *
 * 只匹配注释、字符串、引号标识符之外的裸词；注释作为分隔符被剥离，
 * 不会把 `EN/**\/D` 这类拼接误当成关键字（SQLite 同样不接受拼接关键字）。
 * 扫描器不做 SQL 解析，只做词法匹配，失败关闭。
 */
import { PlatformError } from '../errors.js';

export const FORBIDDEN_SQL_KEYWORDS = Object.freeze([
  'BEGIN',
  'COMMIT',
  'END',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
  'ATTACH',
  'DETACH',
  'VACUUM',
  'PRAGMA',
]);

// 词级禁止：任何位置出现都拒绝。END 单独按语句级判定（见 STATEMENT_FORBIDDEN）。
const WORD_FORBIDDEN = new Set(FORBIDDEN_SQL_KEYWORDS.filter((keyword) => keyword !== 'END'));
// 语句级禁止：仅当它是语句的第一个词（SQLite 的 COMMIT 别名）。
const STATEMENT_FORBIDDEN = new Set(['END']);

/**
 * @param {string} sql 待扫描 SQL
 * @param {number} start 起始引号下标
 * @param {string} quote 引号字符（'、"、`）
 * @returns {number} 引号段结束后的下标
 */
function skipQuoted(sql, start, quote) {
  let index = start + 1;
  while (index < sql.length) {
    if (sql[index] === quote) {
      if (sql[index + 1] === quote) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  return sql.length;
}

/**
 * @param {string} sql 待扫描 SQL
 * @param {number} start '[' 下标
 * @returns {number} 方括号标识符结束后的下标
 */
function skipBracket(sql, start) {
  const end = sql.indexOf(']', start + 1);
  return end < 0 ? sql.length : end + 1;
}

/**
 * @param {string} sql 待扫描 SQL
 * @param {number} start '--' 起始下标
 * @returns {number} 行注释结束后的下标
 */
function skipLineComment(sql, start) {
  const end = sql.indexOf('\n', start);
  return end < 0 ? sql.length : end + 1;
}

/**
 * @param {string} sql 待扫描 SQL
 * @param {number} start 块注释起始下标
 * @returns {number} 块注释结束后的下标
 */
function skipBlockComment(sql, start) {
  const end = sql.indexOf('*/', start + 2);
  return end < 0 ? sql.length : end + 2;
}

const WORD_START = /[A-Za-z_]/;
const WORD_CHAR = /[A-Za-z0-9_$]/;

/**
 * 词法 token：{ type: 'word', value } 或 { type: 'symbol', value: ';' }。
 * 注释/字符串/引号标识符被剥离；语句分隔符保留用于识别语句开头。
 * @param {unknown} sql 待扫描 SQL
 * @returns {Array<{ type: 'word' | 'symbol', value: string }>}
 */
export function sqlTokens(sql) {
  const text = String(sql);
  /** @type {Array<{ type: 'word' | 'symbol', value: string }>} */
  const tokens = [];
  let word = '';
  const flush = () => {
    if (word) tokens.push({ type: 'word', value: word.toUpperCase() });
    word = '';
  };
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (char === "'") {
      flush();
      index = skipQuoted(text, index, "'");
    } else if (char === '"') {
      flush();
      index = skipQuoted(text, index, '"');
    } else if (char === '`') {
      flush();
      index = skipQuoted(text, index, '`');
    } else if (char === '[') {
      flush();
      index = skipBracket(text, index);
    } else if (char === '-' && next === '-') {
      flush();
      index = skipLineComment(text, index);
    } else if (char === '/' && next === '*') {
      flush();
      index = skipBlockComment(text, index);
    } else if (WORD_START.test(char)) {
      word += char;
      index += 1;
    } else if (WORD_CHAR.test(char)) {
      // 数字/`$` 等标识符字符：延续当前词，避免把 x1begin 拆成 begin。
      word += char;
      index += 1;
    } else {
      flush();
      if (char === ';') tokens.push({ type: 'symbol', value: ';' });
      index += 1;
    }
  }
  flush();
  return tokens;
}

/**
 * 返回注释/字符串/引号标识符之外的裸词（大写）。
 * @param {unknown} sql 待扫描 SQL
 * @returns {string[]}
 */
export function sqlWords(sql) {
  return sqlTokens(sql)
    .filter((token) => token.type === 'word')
    .map((token) => token.value);
}

/**
 * @param {string} keyword 触发的禁用词
 * @param {string | undefined} version 迁移版本号
 * @param {string | undefined} name 迁移名称
 * @returns {PlatformError}
 */
function forbiddenError(keyword, version, name) {
  return new PlatformError(
    'MIGRATION_SQL_FORBIDDEN',
    `迁移 ${version}_${name} 含禁用语句 ${keyword}；迁移文件不得包含事务控制/ATTACH/PRAGMA/VACUUM`,
    { version, detail: { keyword } },
  );
}

/**
 * @param {unknown} sql 待校验的迁移 SQL
 * @param {{ version?: string, name?: string }} [options] 迁移版本与名称（用于错误文案）
 * @returns {void}
 */
export function assertSafeMigrationSql(sql, { version, name } = {}) {
  let atStatementStart = true;
  for (const token of sqlTokens(sql)) {
    if (token.type === 'symbol') {
      atStatementStart = token.value === ';';
      continue;
    }
    if (WORD_FORBIDDEN.has(token.value)) throw forbiddenError(token.value, version, name);
    if (atStatementStart && STATEMENT_FORBIDDEN.has(token.value)) {
      throw forbiddenError(token.value, version, name);
    }
    atStatementStart = false;
  }
}
