import type { AiExprToken } from '../../../types/ai.js';
import { ExpressionError } from './expression-core.js';

/* ----------------------------- 词法分析 ----------------------------- */

const PUNCTUATION = new Set(['+', '-', '*', '/', '%', '<', '>', '!', '?', ':', '(', ')', ',']);

function isControlChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return code <= 0x1f || code === 0x7f;
}

export function lex(source: unknown): AiExprToken[] {
  return new Lexer(source).run();
}

class Lexer {
  declare chars: string[];
  declare tokens: AiExprToken[];
  declare i: number;

  constructor(source: unknown) {
    this.chars = Array.from(String(source ?? ''));
    this.tokens = [];
    this.i = 0;
  }

  run(): AiExprToken[] {
    while (this.i < this.chars.length) this.readNext();
    this.tokens.push({ type: 'eof', value: '', index: this.chars.length, length: 1 });
    return this.tokens;
  }

  readNext() {
    const ch = this.chars[this.i];
    if (/\s/.test(ch)) {
      this.i += 1;
      return;
    }
    if (this.readComment(ch)) return;

    if (ch === '"' || ch === "'") {
      this.readString();
      return;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(this.chars[this.i + 1] || ''))) {
      this.readNumber();
      return;
    }

    if (/[A-Za-z_]/.test(ch)) {
      this.readIdentifier();
      return;
    }

    this.readOperator(ch);
  }

  readComment(ch: string): boolean {
    const index = this.i;
    if (ch === '/' && this.chars[this.i + 1] === '/') {
      throw new ExpressionError('不支持注释', index, 2);
    }
    if (ch === '/' && this.chars[this.i + 1] === '*') {
      throw new ExpressionError('不支持注释', index, 2);
    }
    if (ch === '#') throw new ExpressionError('不支持注释', index, 1);
    if (ch === '`') throw new ExpressionError('不支持反引号', index, 1);
    if (ch === '\\') throw new ExpressionError('不支持转义字符', index, 1);
    return false;
  }

  readString() {
    const index = this.i;
    const quote = this.chars[this.i];
    this.i += 1;
    let value = '';
    let closed = false;
    while (this.i < this.chars.length) {
      const current = this.chars[this.i];
      if (current === quote) {
        closed = true;
        this.i += 1;
        break;
      }
      if (current === '\n' || current === '\r') {
        throw new ExpressionError('字符串未闭合', index, Math.max(1, this.i - index));
      }
      if (isControlChar(current)) {
        throw new ExpressionError('字符串不能包含控制字符', this.i, 1);
      }
      if (current === '\\') {
        throw new ExpressionError('字符串不支持转义', this.i, 1);
      }
      value += current;
      this.i += 1;
    }
    if (!closed) throw new ExpressionError('字符串未闭合', index, Math.max(1, this.i - index));
    this.tokens.push({ type: 'string', value, index, length: this.i - index });
  }

  readNumber() {
    const index = this.i;
    const chars = this.chars;
    let text = '';
    if (chars[this.i] === '.') {
      text = '.';
      this.i += 1;
      while (/[0-9]/.test(chars[this.i] || '')) {
        text += chars[this.i];
        this.i += 1;
      }
    } else {
      while (/[0-9]/.test(chars[this.i] || '')) {
        text += chars[this.i];
        this.i += 1;
      }
      if (chars[this.i] === '.') {
        text += '.';
        this.i += 1;
        while (/[0-9]/.test(chars[this.i] || '')) {
          text += chars[this.i];
          this.i += 1;
        }
      }
    }
    if (chars[this.i] === '.') {
      throw new ExpressionError('非法数字（多个小数点）', this.i, 1);
    }
    if (chars[this.i] === 'e' || chars[this.i] === 'E') {
      throw new ExpressionError('不支持科学计数法', this.i, 1);
    }
    if (/[A-Za-z_]/.test(chars[this.i] || '')) {
      throw new ExpressionError('数字后不能紧跟字母', this.i, 1);
    }
    const value = Number(text);
    if (!Number.isFinite(value)) {
      throw new ExpressionError('非法数字', index, Math.max(1, this.i - index));
    }
    this.tokens.push({ type: 'number', value, index, length: this.i - index });
  }

  readIdentifier() {
    const index = this.i;
    let name = '';
    while (/[A-Za-z0-9_]/.test(this.chars[this.i] || '')) {
      name += this.chars[this.i];
      this.i += 1;
    }
    this.tokens.push({ type: 'ident', value: name, index, length: this.i - index });
  }

  readOperator(ch: string) {
    const index = this.i;
    if (ch === '=' || ch === '&' || ch === '|') {
      this.readLogicalOperator(ch);
      return;
    }
    if (ch === '*' && this.chars[this.i + 1] === '*') {
      throw new ExpressionError('不支持幂运算', index, 2);
    }
    if (ch === '<' || ch === '>') {
      const value = this.chars[this.i + 1] === '=' ? `${ch}=` : ch;
      this.pushOp(value, index);
      return;
    }
    if (ch === '!') {
      if (this.chars[this.i + 1] === '=') {
        this.pushOp('!=', index);
        return;
      }
      this.pushOp('!', index);
      return;
    }
    if (PUNCTUATION.has(ch)) {
      this.pushOp(ch, index);
      return;
    }
    this.readUnsupportedSymbol(ch);
  }

  readLogicalOperator(ch: string) {
    const index = this.i;
    const next = this.chars[this.i + 1];
    if (ch === '=') {
      if (next === '=') {
        this.pushOp('==', index);
        return;
      }
      throw new ExpressionError('不支持赋值', index, 1);
    }
    if (ch === '&') {
      if (next === '&') {
        this.pushOp('&&', index);
        return;
      }
      throw new ExpressionError('不支持按位运算', index, 1);
    }
    if (next === '|') {
      this.pushOp('||', index);
      return;
    }
    throw new ExpressionError('不支持按位运算', index, 1);
  }

  readUnsupportedSymbol(ch: string) {
    const index = this.i;
    if (ch === '[' || ch === ']') {
      throw new ExpressionError('不支持下标访问', index, 1);
    }
    if (ch === '.') {
      throw new ExpressionError('不支持属性访问 `.`', index, 1);
    }
    if (ch === ';') {
      throw new ExpressionError('不支持分号', index, 1);
    }
    throw new ExpressionError(`无法识别的字符 \`${ch}\``, index, 1);
  }

  pushOp(value: string, index: number) {
    this.tokens.push({ type: 'op', value, index, length: value.length });
    this.i += value.length;
  }
}
