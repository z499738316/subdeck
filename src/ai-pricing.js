/*
 * AI 计费表达式引擎（1.28.0）。
 *
 * 安全设计：手写词法/语法分析 + 白名单求值，不调用 eval / new Function / vm，
 * 不把用户字符串交给任何解释器；变量、函数、运算符全部白名单。
 * 保存、试算、统计共用这里的解析与求值逻辑，避免多套语法漂移。
 */
import { loadHolidayCalendar, resolveHolidayDay, parseBeijingTime, formatBeijingMinute } from './ai-holidays.js';
import { AI_BILLING_UNIT_INFO } from './ai-protocol.js';

export const BILLING_MODES = ['usage', 'per_request', 'per_unit', 'expression'];
export const BILLING_MODE_LABELS = {
  usage: '按量',
  per_request: '按次',
  per_unit: '按单位',
  expression: '表达式',
};

export const EXPRESSION_MAX_CHARS = 2000;
export const EXPRESSION_MAX_NODES = 500;
export const EXPRESSION_MAX_DEPTH = 32;
export const EXPRESSION_MAX_STEPS = 20000;
export const EXPRESSION_MAX_LITERAL = 1_000_000_000;
export const EXPRESSION_MAX_RESULT = 1_000_000;

const VARIABLES = {
  p: 'number',
  c: 'number',
  cr: 'number',
  cc: 'number',
  len: 'number',
  chars: 'number',
  audioSeconds: 'number',
  images: 'number',
  videoSeconds: 'number',
  units: 'number',
  requests: 'number',
  hour: 'number',
  minute: 'number',
  weekday: 'number',
  month: 'number',
  day: 'number',
  date: 'number',
  holiday: 'boolean',
  workday: 'boolean',
};

const FUNCTION_ARITY = {
  tier: 2,
  fixed: 1,
  max: 2,
  min: 2,
  abs: 1,
  ceil: 1,
  floor: 1,
};

function codePointLength(text) {
  return Array.from(String(text)).length;
}

export class ExpressionError extends Error {
  constructor(message, index = 0, length = 1) {
    super(message);
    this.name = 'ExpressionError';
    this.code = 'invalid_expression';
    this.index = Math.max(0, Number(index) || 0);
    this.length = Math.max(1, Number(length) || 1);
  }
}

export class ExpressionEvaluationError extends Error {
  constructor(message, index = 0, length = 1) {
    super(message);
    this.name = 'ExpressionEvaluationError';
    this.index = Math.max(0, Number(index) || 0);
    this.length = Math.max(1, Number(length) || 1);
  }
}

/* ----------------------------- 词法分析 ----------------------------- */

const PUNCTUATION = new Set(['+', '-', '*', '/', '%', '<', '>', '!', '?', ':', '(', ')', ',']);

function lex(source) {
  const chars = Array.from(String(source ?? ''));
  const tokens = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const index = i;

    if (ch === '/' && chars[i + 1] === '/') {
      throw new ExpressionError('不支持注释', index, 2);
    }
    if (ch === '/' && chars[i + 1] === '*') {
      throw new ExpressionError('不支持注释', index, 2);
    }
    if (ch === '#') {
      throw new ExpressionError('不支持注释', index, 1);
    }
    if (ch === '`') {
      throw new ExpressionError('不支持反引号', index, 1);
    }
    if (ch === '\\') {
      throw new ExpressionError('不支持转义字符', index, 1);
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let value = '';
      let closed = false;
      while (i < chars.length) {
        const current = chars[i];
        if (current === quote) {
          closed = true;
          i += 1;
          break;
        }
        if (current === '\n' || current === '\r') {
          throw new ExpressionError('字符串未闭合', index, Math.max(1, i - index));
        }
        if (/[\u0000-\u001f\u007f]/.test(current)) {
          throw new ExpressionError('字符串不能包含控制字符', i, 1);
        }
        if (current === '\\') {
          throw new ExpressionError('字符串不支持转义', i, 1);
        }
        value += current;
        i += 1;
      }
      if (!closed) throw new ExpressionError('字符串未闭合', index, Math.max(1, i - index));
      tokens.push({ type: 'string', value, index, length: i - index });
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(chars[i + 1] || ''))) {
      let text = '';
      if (ch === '.') {
        text = '.';
        i += 1;
        while (/[0-9]/.test(chars[i] || '')) {
          text += chars[i];
          i += 1;
        }
      } else {
        while (/[0-9]/.test(chars[i] || '')) {
          text += chars[i];
          i += 1;
        }
        if (chars[i] === '.') {
          text += '.';
          i += 1;
          while (/[0-9]/.test(chars[i] || '')) {
            text += chars[i];
            i += 1;
          }
        }
      }
      if (chars[i] === '.') {
        throw new ExpressionError('非法数字（多个小数点）', i, 1);
      }
      if (chars[i] === 'e' || chars[i] === 'E') {
        throw new ExpressionError('不支持科学计数法', i, 1);
      }
      if (/[A-Za-z_]/.test(chars[i] || '')) {
        throw new ExpressionError('数字后不能紧跟字母', i, 1);
      }
      const value = Number(text);
      if (!Number.isFinite(value)) {
        throw new ExpressionError('非法数字', index, Math.max(1, i - index));
      }
      tokens.push({ type: 'number', value, index, length: i - index });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let name = '';
      while (/[A-Za-z0-9_]/.test(chars[i] || '')) {
        name += chars[i];
        i += 1;
      }
      tokens.push({ type: 'ident', value: name, index, length: i - index });
      continue;
    }

    if (ch === '=') {
      if (chars[i + 1] === '=') {
        tokens.push({ type: 'op', value: '==', index, length: 2 });
        i += 2;
        continue;
      }
      throw new ExpressionError('不支持赋值', index, 1);
    }
    if (ch === '&') {
      if (chars[i + 1] === '&') {
        tokens.push({ type: 'op', value: '&&', index, length: 2 });
        i += 2;
        continue;
      }
      throw new ExpressionError('不支持按位运算', index, 1);
    }
    if (ch === '|') {
      if (chars[i + 1] === '|') {
        tokens.push({ type: 'op', value: '||', index, length: 2 });
        i += 2;
        continue;
      }
      throw new ExpressionError('不支持按位运算', index, 1);
    }
    if (ch === '*' && chars[i + 1] === '*') {
      throw new ExpressionError('不支持幂运算', index, 2);
    }
    if (ch === '<' || ch === '>') {
      const value = chars[i + 1] === '=' ? `${ch}=` : ch;
      tokens.push({ type: 'op', value, index, length: value.length });
      i += value.length;
      continue;
    }
    if (ch === '!') {
      if (chars[i + 1] === '=') {
        tokens.push({ type: 'op', value: '!=', index, length: 2 });
        i += 2;
        continue;
      }
      tokens.push({ type: 'op', value: '!', index, length: 1 });
      i += 1;
      continue;
    }
    if (PUNCTUATION.has(ch)) {
      tokens.push({ type: 'op', value: ch, index, length: 1 });
      i += 1;
      continue;
    }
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
  tokens.push({ type: 'eof', value: '', index: chars.length, length: 1 });
  return tokens;
}

/* ----------------------------- 语法分析 ----------------------------- */

function typeOfNode(node) {
  return node ? node.nodeType : null;
}

function binaryResultType(op, left, right, token) {
  const lt = typeOfNode(left);
  const rt = typeOfNode(right);
  if (['+', '-', '*', '/', '%'].includes(op)) {
    if (lt !== 'number' || rt !== 'number') {
      throw new ExpressionError(`类型不匹配：\`${op}\` 两侧必须是数字`, token.index, token.length);
    }
    return 'number';
  }
  if (['<', '<=', '>', '>='].includes(op)) {
    if (lt !== 'number' || rt !== 'number') {
      throw new ExpressionError(`类型不匹配：\`${op}\` 两侧必须是数字`, token.index, token.length);
    }
    return 'boolean';
  }
  if (op === '==' || op === '!=') {
    if (lt !== rt || !['number', 'boolean'].includes(lt)) {
      throw new ExpressionError(
        '类型不匹配：`==' + '` / `!=' + '` 两侧必须是同类型数字或布尔值',
        token.index,
        token.length
      );
    }
    return 'boolean';
  }
  if (op === '&&' || op === '||') {
    if (lt !== 'boolean' || rt !== 'boolean') {
      throw new ExpressionError(`类型不匹配：\`${op}\` 两侧必须是布尔值`, token.index, token.length);
    }
    return 'boolean';
  }
  throw new ExpressionError(`不支持的运算符 \`${op}\``, token.index, token.length);
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
    this.nodes = 0;
    this.depth = 0;
  }

  current() {
    return this.tokens[this.pos];
  }

  advance() {
    const token = this.tokens[this.pos];
    this.pos += 1;
    return token;
  }

  matchOp(value) {
    const token = this.current();
    if (token.type === 'op' && token.value === value) {
      this.pos += 1;
      return token;
    }
    return null;
  }

  expectOp(value, message) {
    const token = this.matchOp(value);
    if (!token) {
      const current = this.current();
      throw new ExpressionError(message, current.index, current.length);
    }
    return token;
  }

  addNode(type, props, nodeType, token) {
    this.nodes += 1;
    if (this.nodes > EXPRESSION_MAX_NODES) {
      throw new ExpressionError(
        `表达式过于复杂（超过 ${EXPRESSION_MAX_NODES} 个节点）`,
        token.index,
        token.length
      );
    }
    return { type, ...props, nodeType, index: token.index, length: token.length };
  }

  withDepth(token, fn) {
    this.depth += 1;
    if (this.depth > EXPRESSION_MAX_DEPTH) {
      this.depth -= 1;
      throw new ExpressionError(
        `表达式嵌套过深（超过 ${EXPRESSION_MAX_DEPTH} 层）`,
        token.index,
        token.length
      );
    }
    try {
      return fn();
    } finally {
      this.depth -= 1;
    }
  }

  parse() {
    const node = this.parseTernary();
    const token = this.current();
    if (token.type !== 'eof') {
      if (token.type === 'op' && token.value === ',') {
        throw new ExpressionError('不支持逗号表达式', token.index, token.length);
      }
      throw new ExpressionError(`无法识别的标记 \`${token.value}\``, token.index, token.length);
    }
    if (node.nodeType !== 'number') {
      throw new ExpressionError('表达式结果必须是数字', node.index, node.length);
    }
    return node;
  }

  parseTernary() {
    let test = this.parseOr();
    const question = this.matchOp('?');
    if (!question) return test;
    if (test.nodeType !== 'boolean') {
      throw new ExpressionError('类型不匹配：三元表达式条件必须是布尔值', test.index, test.length);
    }
    const consequent = this.withDepth(question, () => this.parseTernary());
    this.expectOp(':', '三元表达式缺少 `:`');
    const alternate = this.withDepth(question, () => this.parseTernary());
    if (consequent.nodeType !== alternate.nodeType) {
      throw new ExpressionError('类型不匹配：三元表达式两个分支类型必须一致', question.index, 1);
    }
    if (!['number', 'boolean'].includes(consequent.nodeType)) {
      throw new ExpressionError('三元表达式分支必须是数字或布尔值', question.index, 1);
    }
    return this.addNode(
      'ternary',
      { test, consequent, alternate },
      consequent.nodeType,
      question
    );
  }

  parseOr() {
    let node = this.parseAnd();
    while (true) {
      const token = this.matchOp('||');
      if (!token) return node;
      const right = this.parseAnd();
      const nodeType = binaryResultType('||', node, right, token);
      node = this.addNode('binary', { op: '||', left: node, right }, nodeType, token);
    }
  }

  parseAnd() {
    let node = this.parseEquality();
    while (true) {
      const token = this.matchOp('&&');
      if (!token) return node;
      const right = this.parseEquality();
      const nodeType = binaryResultType('&&', node, right, token);
      node = this.addNode('binary', { op: '&&', left: node, right }, nodeType, token);
    }
  }

  parseEquality() {
    let node = this.parseComparison();
    while (true) {
      const token = this.matchOp('==') || this.matchOp('!=');
      if (!token) return node;
      const right = this.parseComparison();
      const nodeType = binaryResultType(token.value, node, right, token);
      node = this.addNode('binary', { op: token.value, left: node, right }, nodeType, token);
    }
  }

  parseComparison() {
    let node = this.parseAdditive();
    while (true) {
      const token =
        this.matchOp('<') ||
        this.matchOp('<=') ||
        this.matchOp('>') ||
        this.matchOp('>=');
      if (!token) return node;
      const right = this.parseAdditive();
      const nodeType = binaryResultType(token.value, node, right, token);
      node = this.addNode('binary', { op: token.value, left: node, right }, nodeType, token);
    }
  }

  parseAdditive() {
    let node = this.parseMultiplicative();
    while (true) {
      const token = this.matchOp('+') || this.matchOp('-');
      if (!token) return node;
      const right = this.parseMultiplicative();
      const nodeType = binaryResultType(token.value, node, right, token);
      node = this.addNode('binary', { op: token.value, left: node, right }, nodeType, token);
    }
  }

  parseMultiplicative() {
    let node = this.parseUnary();
    while (true) {
      const token = this.matchOp('*') || this.matchOp('/') || this.matchOp('%');
      if (!token) return node;
      const right = this.parseUnary();
      const nodeType = binaryResultType(token.value, node, right, token);
      node = this.addNode('binary', { op: token.value, left: node, right }, nodeType, token);
    }
  }

  parseUnary() {
    const token = this.current();
    if (token.type === 'op' && ['!', '+', '-'].includes(token.value)) {
      this.advance();
      const arg = this.withDepth(token, () => this.parseUnary());
      if (token.value === '!') {
        if (arg.nodeType !== 'boolean') {
          throw new ExpressionError('类型不匹配：`!` 后面必须是布尔值', token.index, token.length);
        }
        return this.addNode('unary', { op: '!', arg }, 'boolean', token);
      }
      if (arg.nodeType !== 'number') {
        throw new ExpressionError(`类型不匹配：\`${token.value}\` 后面必须是数字`, token.index, token.length);
      }
      return this.addNode('unary', { op: token.value, arg }, 'number', token);
    }
    const node = this.parsePrimary();
    const next = this.current();
    if (next.type === 'op' && next.value === '.') {
      throw new ExpressionError('不支持属性访问 `.`', next.index, next.length);
    }
    if (next.type === 'op' && (next.value === '[' || next.value === ']')) {
      throw new ExpressionError('不支持下标访问', next.index, next.length);
    }
    return node;
  }

  parsePrimary() {
    const token = this.current();
    if (token.type === 'number') {
      this.advance();
      if (token.value > EXPRESSION_MAX_LITERAL) {
        throw new ExpressionError('数值字面量不能超过 1,000,000,000', token.index, token.length);
      }
      return this.addNode('number', { value: token.value }, 'number', token);
    }
    if (token.type === 'string') {
      throw new ExpressionError('字符串只能作为 tier 的档位名', token.index, token.length);
    }
    if (token.type === 'ident') {
      this.advance();
      const next = this.current();
      if (next.type === 'op' && next.value === '(') {
        return this.parseCall(token);
      }
      if (Object.prototype.hasOwnProperty.call(FUNCTION_ARITY, token.value)) {
        throw new ExpressionError(`函数 \`${token.value}\` 需要括号调用`, token.index, token.length);
      }
      if (!Object.prototype.hasOwnProperty.call(VARIABLES, token.value)) {
        throw new ExpressionError(`未知变量 \`${token.value}\``, token.index, token.length);
      }
      return this.addNode(
        'variable',
        { name: token.value },
        VARIABLES[token.value],
        token
      );
    }
    if (token.type === 'op' && token.value === '(') {
      this.advance();
      const inner = this.withDepth(token, () => this.parseTernary());
      this.expectOp(')', '缺少右括号 `)`');
      return inner;
    }
    if (token.type === 'op' && (token.value === '[' || token.value === ']')) {
      throw new ExpressionError('不支持下标访问', token.index, token.length);
    }
    if (token.type === 'op' && token.value === '.') {
      throw new ExpressionError('不支持属性访问 `.`', token.index, token.length);
    }
    if (token.type === 'op' && token.value === ',') {
      throw new ExpressionError('不支持逗号表达式', token.index, token.length);
    }
    if (token.type === 'eof') {
      throw new ExpressionError('表达式不完整', token.index, 1);
    }
    throw new ExpressionError(`无法识别的标记 \`${token.value}\``, token.index, token.length);
  }

  parseCall(nameToken) {
    const name = nameToken.value;
    if (!Object.prototype.hasOwnProperty.call(FUNCTION_ARITY, name)) {
      throw new ExpressionError(`未知函数 \`${name}\``, nameToken.index, nameToken.length);
    }
    this.expectOp('(', '函数调用缺少 `(`');
    const args = [];
    const close = this.current();
    if (name === 'tier') {
      const labelToken = this.current();
      if (labelToken.type !== 'string') {
        throw new ExpressionError(
          'tier 档位名必须是 1–32 个字符的字符串字面量',
          labelToken.index,
          labelToken.length
        );
      }
      const label = labelToken.value;
      if (codePointLength(label) < 1 || codePointLength(label) > 32) {
        throw new ExpressionError(
          'tier 档位名必须是 1–32 个字符的字符串字面量',
          labelToken.index,
          labelToken.length
        );
      }
      if (/[\u0000-\u001f\u007f"'\\]/.test(label)) {
        throw new ExpressionError(
          'tier 档位名不能包含控制字符、引号或反斜杠',
          labelToken.index,
          labelToken.length
        );
      }
      this.advance();
      args.push(this.addNode('string', { value: label }, 'string', labelToken));
      this.expectOp(',', '函数 `tier` 需要 2 个参数');
      args.push(this.withDepth(close, () => this.parseTernary()));
      this.expectOp(')', '缺少右括号 `)`');
    } else if (name === 'fixed') {
      const arg = this.withDepth(close, () => this.parseTernary());
      if (arg.type !== 'number') {
        throw new ExpressionError(
          'fixed 金额必须是非负数值字面量',
          arg.index,
          arg.length
        );
      }
      args.push(arg);
      this.expectOp(')', '缺少右括号 `)`');
    } else {
      while (true) {
        const token = this.current();
        if (token.type === 'op' && token.value === ')') break;
        args.push(this.withDepth(close, () => this.parseTernary()));
        const comma = this.matchOp(',');
        if (!comma) break;
      }
      this.expectOp(')', '缺少右括号 `)`');
    }
    const expected = FUNCTION_ARITY[name];
    if (args.length !== expected) {
      throw new ExpressionError(
        `函数 \`${name}\` 需要 ${expected} 个参数`,
        nameToken.index,
        nameToken.length
      );
    }
    const numberArgs = name === 'tier' ? args.slice(1) : args;
    for (const arg of numberArgs) {
      if (arg.nodeType !== 'number') {
        throw new ExpressionError(
          `函数 \`${name}\` 的参数必须是数字`,
          arg.index,
          arg.length
        );
      }
    }
    return this.addNode('call', { name, args }, 'number', nameToken);
  }
}

/* ----------------------------- 编译与校验 ----------------------------- */

export function parseExpression(source) {
  const text = String(source ?? '');
  if (!text.trim()) throw new ExpressionError('表达式不能为空', 0, 1);
  if (codePointLength(text.trim()) > EXPRESSION_MAX_CHARS) {
    throw new ExpressionError(
      `表达式不能超过 ${EXPRESSION_MAX_CHARS.toLocaleString('en-US')} 个字符`,
      EXPRESSION_MAX_CHARS,
      1
    );
  }
  const tokens = lex(text);
  const parser = new Parser(tokens);
  return parser.parse();
}

export function compileExpression(source) {
  return parseExpression(source);
}

const TOKEN_SAMPLE_USAGES = [
  {
    id: 'zero',
    label: '全 0',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, protocol: 'anthropic' },
  },
  {
    id: 'typical',
    label: '典型用量',
    usage: {
      input: 1500,
      output: 500,
      cacheRead: 200,
      cacheWrite: 0,
      protocol: 'anthropic',
    },
  },
  {
    id: 'upper',
    label: '上限用量',
    // 让 len 达到产品样例的 4,000,000：未命中输入 2M + 缓存读 1M + 缓存写 1M。
    usage: {
      input: 2_000_000,
      output: 1_000_000,
      cacheRead: 1_000_000,
      cacheWrite: 1_000_000,
      protocol: 'anthropic',
    },
  },
];

const TIME_SAMPLE_VECTORS = [
  ['2026-01-05T00:59:00.000Z', '2026-01-05 08:59'],
  ['2026-01-05T01:00:00.000Z', '2026-01-05 09:00'],
  ['2026-01-05T03:59:00.000Z', '2026-01-05 11:59'],
  ['2026-01-05T04:00:00.000Z', '2026-01-05 12:00'],
  ['2026-01-05T05:59:00.000Z', '2026-01-05 13:59'],
  ['2026-01-05T06:00:00.000Z', '2026-01-05 14:00'],
  ['2026-01-05T09:59:00.000Z', '2026-01-05 17:59'],
  ['2026-01-05T10:00:00.000Z', '2026-01-05 18:00'],
  ['2026-01-05T15:59:00.000Z', '2026-01-05 23:59'],
  ['2026-01-05T16:00:00.000Z', '2026-01-06 00:00'],
  ['2026-01-03T02:00:00.000Z', '2026-01-03 10:00'],
  ['2026-02-17T02:00:00.000Z', '2026-02-17 10:00 春节'],
  ['2026-02-14T02:00:00.000Z', '2026-02-14 10:00 调休补班'],
  ['2026-10-01T02:00:00.000Z', '2026-10-01 10:00 国庆'],
  ['2027-01-01T02:00:00.000Z', '2027-01-01 10:00 元旦'],
  ['2028-01-03T02:00:00.000Z', '2028-01-03 10:00 未知年份'],
];

export const EXPRESSION_SAMPLE_LABELS = [
  ...TOKEN_SAMPLE_USAGES.map((sample) => sample.label),
  ...TIME_SAMPLE_VECTORS.map((item) => item[1]),
];

export function normalizeBillingProtocol(protocol, path) {
  const value = String(protocol || '').trim().toLowerCase();
  if (value === 'openai' || value === 'anthropic') return value;
  const pathText = String(path || '');
  if (/\/v1\/chat\/completions/.test(pathText) || /\/v1\/responses/.test(pathText)) {
    return 'openai';
  }
  return 'anthropic';
}

export function billableInputTokens({ input, cacheRead, protocol, path } = {}) {
  const inputTokens = Math.max(0, Number(input) || 0);
  const cacheReadTokens = Math.max(0, Number(cacheRead) || 0);
  return normalizeBillingProtocol(protocol, path) === 'openai'
    ? Math.max(0, inputTokens - cacheReadTokens)
    : inputTokens;
}

function unitQuantity(value, { integer = false } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return integer ? Math.floor(number) : number;
}

/**
 * 单位用量既可能来自 `usage.units`（网关 detail），也可能直接平铺在 usage 上
 * （日志按行重建表达式变量时）。tokens 单位沿用计费输入 token 口径。
 */
function unitUsageOf(usage = {}, billableInput = 0, output = 0) {
  const source =
    usage.units && typeof usage.units === 'object' && !Array.isArray(usage.units)
      ? usage.units
      : usage;
  const characters = unitQuantity(source.characters, { integer: true });
  const audioSeconds = unitQuantity(
    source.audio_seconds === undefined ? source.audioSeconds : source.audio_seconds
  );
  const images = unitQuantity(source.images, { integer: true });
  const videoSeconds = unitQuantity(
    source.video_seconds === undefined ? source.videoSeconds : source.video_seconds
  );
  const requests = unitQuantity(source.requests, { integer: true });
  const billingUnit = String(usage.billingUnit || usage.unit || '').trim();
  const info = Object.hasOwn(AI_BILLING_UNIT_INFO, billingUnit)
    ? AI_BILLING_UNIT_INFO[billingUnit]
    : null;
  let units = 0;
  if (usage.billingUnits !== undefined && usage.billingUnits !== null) {
    units = unitQuantity(usage.billingUnits);
  } else if (info) {
    units =
      info.metric === 'tokens'
        ? billableInput + output
        : unitQuantity(source[info.counter] ?? source[info.metric]);
  }
  return { characters, audioSeconds, images, videoSeconds, requests, units };
}

/**
 * 构造单请求表达式变量。createdAt 是访问日志 created_at（ISO UTC）；
 * 所有时间字段固定按 Asia/Shanghai 解释。
 */
export function buildRequestVariables(
  usage = {},
  createdAt,
  calendar = loadHolidayCalendar()
) {
  const input = Math.max(0, Number(usage.input) || 0);
  const output = Math.max(0, Number(usage.output) || 0);
  const cacheRead = Math.max(0, Number(usage.cacheRead) || 0);
  const cacheWrite = Math.max(0, Number(usage.cacheWrite) || 0);
  const protocol = normalizeBillingProtocol(usage.protocol, usage.path);
  const billableInput = billableInputTokens({
    input,
    cacheRead,
    protocol,
    path: usage.path,
  });
  const unitUsage = unitUsageOf(usage, billableInput, output);
  const parts = parseBeijingTime(createdAt);
  const day = resolveHolidayDay(calendar, parts);
  const variables = {
    p: billableInput / 1_000_000,
    c: output / 1_000_000,
    cr: cacheRead / 1_000_000,
    cc: cacheWrite / 1_000_000,
    // len 是完整输入（未命中 + 缓存读 + 缓存写），OpenAI 的缓存命中只算一次。
    len: billableInput + cacheRead + cacheWrite,
    chars: unitUsage.characters,
    audioSeconds: unitUsage.audioSeconds,
    images: unitUsage.images,
    videoSeconds: unitUsage.videoSeconds,
    units: unitUsage.units,
    requests: unitUsage.requests,
    hour: parts.hour,
    minute: parts.minute,
    weekday: parts.weekday,
    month: parts.month,
    day: parts.day,
    date: parts.date,
    holiday: day.holiday,
    workday: day.workday,
  };
  return {
    variables,
    parts,
    billableInput,
    cacheRead,
    cacheWrite,
    protocol,
    holiday: day.holiday,
    workday: day.workday,
    missingYear: day.missingYear,
  };
}

function assertRuntimeNumber(value, node) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ExpressionEvaluationError('结果不是有限数字', node.index, node.length);
  }
  return value;
}

function evaluateNode(node, context) {
  context.steps += 1;
  if (context.steps > EXPRESSION_MAX_STEPS) {
    throw new ExpressionEvaluationError(
      `表达式求值步数超过 ${EXPRESSION_MAX_STEPS.toLocaleString('en-US')}`,
      node.index,
      node.length
    );
  }
  switch (node.type) {
    case 'number':
      return node.value;
    case 'string':
      return node.value;
    case 'variable':
      return context.variables[node.name];
    case 'unary': {
      const value = evaluateNode(node.arg, context);
      if (node.op === '!') return !value;
      assertRuntimeNumber(value, node.arg);
      return node.op === '-' ? -value : value;
    }
    case 'binary': {
      if (node.op === '&&') {
        const left = evaluateNode(node.left, context);
        if (!left) return false;
        return Boolean(evaluateNode(node.right, context));
      }
      if (node.op === '||') {
        const left = evaluateNode(node.left, context);
        if (left) return true;
        return Boolean(evaluateNode(node.right, context));
      }
      const left = evaluateNode(node.left, context);
      const right = evaluateNode(node.right, context);
      switch (node.op) {
        case '+':
          return assertRuntimeNumber(left + right, node);
        case '-':
          return assertRuntimeNumber(left - right, node);
        case '*':
          return assertRuntimeNumber(left * right, node);
        case '/':
          if (right === 0) {
            throw new ExpressionEvaluationError('除数为 0', node.index, node.length);
          }
          return assertRuntimeNumber(left / right, node);
        case '%':
          if (right === 0) {
            throw new ExpressionEvaluationError('取模除数为 0', node.index, node.length);
          }
          return assertRuntimeNumber(left % right, node);
        case '<':
          return left < right;
        case '<=':
          return left <= right;
        case '>':
          return left > right;
        case '>=':
          return left >= right;
        case '==':
          return left === right;
        case '!=':
          return left !== right;
        default:
          throw new ExpressionEvaluationError(
            `不支持的运算符 \`${node.op}\``,
            node.index,
            node.length
          );
      }
    }
    case 'ternary': {
      const test = evaluateNode(node.test, context);
      return evaluateNode(test ? node.consequent : node.alternate, context);
    }
    case 'call': {
      const name = node.name;
      if (name === 'tier') {
        const value = evaluateNode(node.args[1], context);
        context.tier = node.args[0].value;
        return assertRuntimeNumber(value, node.args[1]);
      }
      if (name === 'fixed') return node.args[0].value;
      const args = node.args.map((arg) => evaluateNode(arg, context));
      switch (name) {
        case 'max':
          return Math.max(args[0], args[1]);
        case 'min':
          return Math.min(args[0], args[1]);
        case 'abs':
          return Math.abs(args[0]);
        case 'ceil':
          return Math.ceil(args[0]);
        case 'floor':
          return Math.floor(args[0]);
        default:
          throw new ExpressionEvaluationError(`未知函数 \`${name}\``, node.index, node.length);
      }
    }
    default:
      throw new ExpressionEvaluationError('表达式内部错误', node.index, node.length);
  }
}

/** 求值并检查最终结果；tier 为最后一次执行的 tier() 档位名。 */
export function evaluateAst(ast, variables) {
  const context = { variables, steps: 0, tier: '' };
  const value = evaluateNode(ast, context);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ExpressionEvaluationError('表达式结果不是有限数字', ast.index, ast.length);
  }
  if (value < 0) {
    throw new ExpressionEvaluationError('表达式结果不能为负数', ast.index, ast.length);
  }
  if (value > EXPRESSION_MAX_RESULT) {
    throw new ExpressionEvaluationError(
      '表达式结果超过 1,000,000 元/次上限',
      ast.index,
      ast.length
    );
  }
  return { cost: value, tier: context.tier || '' };
}

/** 用一条真实/样例请求求值；任何异常都转成 {ok:false}，供统计降级使用。 */
export function evaluateRequestExpression(
  ast,
  usage,
  createdAt,
  calendar = loadHolidayCalendar()
) {
  try {
    const built = buildRequestVariables(usage, createdAt, calendar);
    const result = evaluateAst(ast, built.variables);
    return {
      ok: true,
      cost: result.cost,
      tier: result.tier,
      holiday: built.holiday,
      workday: built.workday,
      missingYear: built.missingYear,
      variables: built.variables,
    };
  } catch (error) {
    return {
      ok: false,
      error,
      message: error instanceof Error ? error.message : '表达式求值失败',
      index: Number(error?.index) || 0,
      length: Number(error?.length) || 1,
    };
  }
}

function scenarioMessage(error, label) {
  const message = String(error?.message || '表达式求值失败');
  if (message.includes('结果不是有限数字')) {
    return `试算结果不是有限数字（场景：${label}）`;
  }
  if (message.includes('结果不能为负数')) {
    return `试算结果不能为负数（场景：${label}）`;
  }
  if (message.includes('上限')) {
    return `试算结果超过 1,000,000 元/次上限（场景：${label}）`;
  }
  return `试算失败（场景：${label}）：${message}`;
}

/**
 * 保存校验：语法/白名单/类型/复杂度 + 固定样例试算。
 * 返回 { ast, length, warnings }；失败抛出 ExpressionError（带 index/length）。
 */
export function validateExpression(source, calendar = loadHolidayCalendar()) {
  const text = String(source ?? '');
  const ast = parseExpression(text);
  const warnings = new Set();
  const sample = (usage, time, label) => {
    const built = buildRequestVariables(usage, time, calendar);
    if (built.missingYear) {
      warnings.add(
        `${built.missingYear} 年节假日数据缺失，已按非节假日/周一至周五处理`
      );
    }
    try {
      evaluateAst(ast, built.variables);
    } catch (error) {
      throw new ExpressionError(
        scenarioMessage(error, label),
        Number(error?.index) || ast.index,
        Number(error?.length) || ast.length
      );
    }
  };
  for (const item of TOKEN_SAMPLE_USAGES) {
    sample(item.usage, '2026-01-05T01:00:00.000Z', item.label);
  }
  for (const [time, label] of TIME_SAMPLE_VECTORS) {
    sample(TOKEN_SAMPLE_USAGES[1].usage, time, label);
  }
  return {
    ast,
    normalized: text.trim(),
    length: codePointLength(text.trim()),
    warnings: [...warnings],
  };
}

/* ----------------------------- 试算 ----------------------------- */

function normalizePreviewUsage(usage) {
  const source = usage && typeof usage === 'object' ? usage : {};
  const output = {};
  for (const [key, fallback] of [
    ['input', 0],
    ['output', 0],
    ['cacheRead', 0],
    ['cacheWrite', 0],
  ]) {
    const raw = source[key] === undefined || source[key] === '' ? fallback : source[key];
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000_000) {
      throw new ExpressionError('样例 token 必须是非负整数（不超过 1,000,000,000,000）', 0, 1);
    }
    output[key] = value;
  }
  // 非对话单位变量：字符/张数/次数为整数，音频秒/视频秒/计费单位允许小数。
  for (const [key, integer, label] of [
    ['characters', true, '字符'],
    ['audioSeconds', false, '音频秒'],
    ['images', true, '图片张数'],
    ['videoSeconds', false, '视频秒'],
    ['units', false, '计费单位用量'],
    ['requests', true, '请求次数'],
  ]) {
    const raw = source[key] === undefined || source[key] === '' ? 0 : source[key];
    const value = Number(raw);
    if (
      !Number.isFinite(value) ||
      value < 0 ||
      value > 1_000_000_000_000 ||
      (integer && !Number.isSafeInteger(value))
    ) {
      throw new ExpressionError(
        `样例${label}必须是${integer ? '非负整数' : '非负数字'}（不超过 1,000,000,000,000）`,
        0,
        1
      );
    }
    output[key] = value;
  }
  output.billingUnits = output.units;
  output.protocol = source.protocol === 'openai' ? 'openai' : 'anthropic';
  return output;
}

export function previewPricingExpression({
  expression,
  usage,
  time,
  calendar = loadHolidayCalendar(),
} = {}) {
  const validated = validateExpression(expression, calendar);
  const normalizedUsage = normalizePreviewUsage(usage);
  // 兼容 1.32.2 的试算响应：未提交单位样例时，variables 保持原有 11 个键，
  // 避免旧客户端/测试因新增键产生差异；传入任一单位样例后再展开 6 个新变量。
  const rawPreviewUsage = usage && typeof usage === 'object' ? usage : {};
  const includesUnitSample = [
    'characters',
    'audioSeconds',
    'images',
    'videoSeconds',
    'units',
    'requests',
  ].some((key) => rawPreviewUsage[key] !== undefined);
  let createdAt = time;
  if (!createdAt) createdAt = new Date();
  let built;
  try {
    built = buildRequestVariables(normalizedUsage, createdAt, calendar);
  } catch (error) {
    throw new ExpressionError(String(error?.message || '时间无效'), 0, 1);
  }
  let result;
  try {
    result = evaluateAst(validated.ast, built.variables);
  } catch (error) {
    throw new ExpressionError(
      error instanceof Error ? error.message : '表达式求值失败',
      Number(error?.index) || 0,
      Number(error?.length) || 1
    );
  }
  /*
   * 只返回本次试算实际使用年份缺失的 warning。
   * validateExpression 内部的 2028 样例向量仅用于保存校验，不能把样例噪声带进试算结果。
   */
  const warnings = [];
  if (built.missingYear) {
    warnings.push(
      `${built.missingYear} 年节假日数据缺失，已按非节假日/周一至周五处理`
    );
  }
  return {
    cost: result.cost,
    tier: result.tier,
    holiday: built.holiday,
    workday: built.workday,
    time: formatBeijingMinute(built.parts),
    weekday: built.parts.weekday,
    variables: {
      p: built.variables.p,
      c: built.variables.c,
      cr: built.variables.cr,
      cc: built.variables.cc,
      len: built.variables.len,
      ...(includesUnitSample
        ? {
            chars: built.variables.chars,
            audioSeconds: built.variables.audioSeconds,
            images: built.variables.images,
            videoSeconds: built.variables.videoSeconds,
            units: built.variables.units,
            requests: built.variables.requests,
          }
        : {}),
      hour: built.variables.hour,
      minute: built.variables.minute,
      weekday: built.variables.weekday,
      month: built.variables.month,
      day: built.variables.day,
      date: built.variables.date,
    },
    warnings,
    usage: {
      input: normalizedUsage.input,
      output: normalizedUsage.output,
      cacheRead: normalizedUsage.cacheRead,
      cacheWrite: normalizedUsage.cacheWrite,
      characters: normalizedUsage.characters,
      audioSeconds: normalizedUsage.audioSeconds,
      images: normalizedUsage.images,
      videoSeconds: normalizedUsage.videoSeconds,
      units: normalizedUsage.units,
      requests: normalizedUsage.requests,
      protocol: built.protocol,
      billableInput: built.billableInput,
    },
  };
}

/* ----------------------------- 费用计算 ----------------------------- */

export function normalizeBillingMode(value) {
  const text = String(value ?? '').trim();
  return BILLING_MODES.includes(text) ? text : 'usage';
}

export function isValidBillingMode(value) {
  return BILLING_MODES.includes(String(value ?? '').trim());
}

/**
 * 按量模式费用 =（token 费 + 计费请求数 × 请求附加费）× 倍率。
 * 服务端保留未舍入值；调用方负责格式化。
 */
export function usageModeCost(pricing, totals = {}) {
  const input = Math.max(0, Number(totals.billableInputTokens) || 0);
  const output = Math.max(0, Number(totals.outputTokens) || 0);
  const cacheRead = Math.max(0, Number(totals.cacheReadTokens) || 0);
  const cacheWrite = Math.max(0, Number(totals.cacheWriteTokens) || 0);
  const requests = Math.max(0, Number(totals.billableRequests) || 0);
  const tokenCost =
    (input * (Number(pricing?.input) || 0) +
      output * (Number(pricing?.output) || 0) +
      cacheWrite * (Number(pricing?.cacheWrite) || 0) +
      cacheRead * (Number(pricing?.cacheRead) || 0)) /
    1_000_000;
  const requestCost = requests * (Number(pricing?.request) || 0);
  const multiplier =
    pricing?.multiplier === undefined || pricing?.multiplier === null
      ? 1
      : Number(pricing.multiplier) || 0;
  return (tokenCost + requestCost) * multiplier;
}

export function perRequestModeCost(pricing, billableRequests) {
  return Math.max(0, Number(billableRequests) || 0) * (Number(pricing?.request) || 0);
}

/**
 * 单次请求可信费用上限（元）。超过视为异常用量/坏配置，降级为未知费用，
 * 避免把预算计数写坏或产生 Infinity。
 */
export const MAX_BILLING_COST = 1_000_000_000_000;

/**
 * 按单位模式费用 =（实际单位用量 / 单位数量）× 单位单价 × 倍率。
 * 统一保留 6 位小数，避免浮点尾差进入预算与报表。
 * 非 finite/负数用量或超上限费用返回 null，由调用方标记 costUnknown。
 */
export function perUnitModeCost(pricing, units) {
  const quantity = Number(units);
  if (!Number.isFinite(quantity) || quantity < 0) return null;
  const unitSize = Number(pricing?.unitSize);
  const size = Number.isFinite(unitSize) && unitSize > 0 ? unitSize : 1;
  const rawPrice = Number(pricing?.unitPrice);
  const unitPrice = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0;
  const rawMultiplier =
    pricing?.multiplier === undefined || pricing?.multiplier === null
      ? 1
      : Number(pricing.multiplier);
  const multiplier = Number.isFinite(rawMultiplier) && rawMultiplier >= 0 ? rawMultiplier : 0;
  const cost = (quantity / size) * unitPrice * multiplier;
  if (!Number.isFinite(cost) || cost < 0 || cost > MAX_BILLING_COST) return null;
  return Math.round(cost * 1_000_000) / 1_000_000;
}
