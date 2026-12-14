import type {
  AiExprIdentToken,
  AiExprNode,
  AiExprOpToken,
  AiExprToken,
} from '../../../types/ai.js';
import {
  EXPRESSION_MAX_DEPTH,
  EXPRESSION_MAX_LITERAL,
  EXPRESSION_MAX_NODES,
  ExpressionError,
  FUNCTION_ARITY,
  VARIABLES,
  codePointLength,
} from './expression-core.js';

/* ----------------------------- 语法分析 ----------------------------- */

function typeOfNode(node: AiExprNode): string | null {
  return node ? node.nodeType : null;
}

export function hasForbiddenTierChar(label: string): boolean {
  for (const ch of label) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
    if (ch === '"' || ch === "'" || ch === '\\') return true;
  }
  return false;
}

function binaryResultType(
  op: string,
  left: AiExprNode,
  right: AiExprNode,
  token: AiExprOpToken,
): 'number' | 'boolean' {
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
    if (lt !== rt || lt === null || !['number', 'boolean'].includes(lt)) {
      throw new ExpressionError(
        '类型不匹配：`==' + '` / `!=' + '` 两侧必须是同类型数字或布尔值',
        token.index,
        token.length,
      );
    }
    return 'boolean';
  }
  if (op === '&&' || op === '||') {
    if (lt !== 'boolean' || rt !== 'boolean') {
      throw new ExpressionError(
        `类型不匹配：\`${op}\` 两侧必须是布尔值`,
        token.index,
        token.length,
      );
    }
    return 'boolean';
  }
  throw new ExpressionError(`不支持的运算符 \`${op}\``, token.index, token.length);
}

export class Parser {
  declare tokens: AiExprToken[];
  declare pos: number;
  declare nodes: number;
  declare depth: number;

  constructor(tokens: AiExprToken[]) {
    this.tokens = tokens;
    this.pos = 0;
    this.nodes = 0;
    this.depth = 0;
  }

  current(): AiExprToken {
    return this.tokens[this.pos];
  }

  advance(): AiExprToken {
    const token = this.tokens[this.pos];
    this.pos += 1;
    return token;
  }

  matchOp(value: string): AiExprOpToken | null {
    const token = this.current();
    if (token.type === 'op' && token.value === value) {
      this.pos += 1;
      return token;
    }
    return null;
  }

  expectOp(value: string, message: string): AiExprOpToken {
    const token = this.matchOp(value);
    if (!token) {
      const current = this.current();
      throw new ExpressionError(message, current.index, current.length);
    }
    return token;
  }

  addNode(
    type: AiExprNode['type'],
    props: Partial<AiExprNode>,
    nodeType: AiExprNode['nodeType'],
    token: AiExprToken,
  ): AiExprNode {
    this.nodes += 1;
    if (this.nodes > EXPRESSION_MAX_NODES) {
      throw new ExpressionError(
        `表达式过于复杂（超过 ${EXPRESSION_MAX_NODES} 个节点）`,
        token.index,
        token.length,
      );
    }
    return { type, ...props, nodeType, index: token.index, length: token.length };
  }

  withDepth<T>(token: AiExprToken, fn: () => T): T {
    this.depth += 1;
    if (this.depth > EXPRESSION_MAX_DEPTH) {
      this.depth -= 1;
      throw new ExpressionError(
        `表达式嵌套过深（超过 ${EXPRESSION_MAX_DEPTH} 层）`,
        token.index,
        token.length,
      );
    }
    try {
      return fn();
    } finally {
      this.depth -= 1;
    }
  }

  parse(): AiExprNode {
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

  parseTernary(): AiExprNode {
    const test = this.parseOr();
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
    return this.addNode('ternary', { test, consequent, alternate }, consequent.nodeType, question);
  }

  parseOr(): AiExprNode {
    let node = this.parseAnd();
    while (true) {
      const token = this.matchOp('||');
      if (!token) return node;
      const right = this.parseAnd();
      const nodeType = binaryResultType('||', node, right, token);
      node = this.addNode('binary', { op: '||', left: node, right }, nodeType, token);
    }
  }

  parseAnd(): AiExprNode {
    let node = this.parseEquality();
    while (true) {
      const token = this.matchOp('&&');
      if (!token) return node;
      const right = this.parseEquality();
      const nodeType = binaryResultType('&&', node, right, token);
      node = this.addNode('binary', { op: '&&', left: node, right }, nodeType, token);
    }
  }

  parseEquality(): AiExprNode {
    let node = this.parseComparison();
    while (true) {
      const token = this.matchOp('==') || this.matchOp('!=');
      if (!token) return node;
      const right = this.parseComparison();
      const nodeType = binaryResultType(token.value, node, right, token);
      node = this.addNode('binary', { op: token.value, left: node, right }, nodeType, token);
    }
  }

  parseComparison(): AiExprNode {
    let node = this.parseAdditive();
    while (true) {
      const token =
        this.matchOp('<') || this.matchOp('<=') || this.matchOp('>') || this.matchOp('>=');
      if (!token) return node;
      const right = this.parseAdditive();
      const nodeType = binaryResultType(token.value, node, right, token);
      node = this.addNode('binary', { op: token.value, left: node, right }, nodeType, token);
    }
  }

  parseAdditive(): AiExprNode {
    let node = this.parseMultiplicative();
    while (true) {
      const token = this.matchOp('+') || this.matchOp('-');
      if (!token) return node;
      const right = this.parseMultiplicative();
      const nodeType = binaryResultType(token.value, node, right, token);
      node = this.addNode('binary', { op: token.value, left: node, right }, nodeType, token);
    }
  }

  parseMultiplicative(): AiExprNode {
    let node = this.parseUnary();
    while (true) {
      const token = this.matchOp('*') || this.matchOp('/') || this.matchOp('%');
      if (!token) return node;
      const right = this.parseUnary();
      const nodeType = binaryResultType(token.value, node, right, token);
      node = this.addNode('binary', { op: token.value, left: node, right }, nodeType, token);
    }
  }

  parseUnary(): AiExprNode {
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
        throw new ExpressionError(
          `类型不匹配：\`${token.value}\` 后面必须是数字`,
          token.index,
          token.length,
        );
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

  parsePrimary(): AiExprNode {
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
        throw new ExpressionError(
          `函数 \`${token.value}\` 需要括号调用`,
          token.index,
          token.length,
        );
      }
      if (!Object.prototype.hasOwnProperty.call(VARIABLES, token.value)) {
        throw new ExpressionError(`未知变量 \`${token.value}\``, token.index, token.length);
      }
      return this.addNode('variable', { name: token.value }, VARIABLES[token.value], token);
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

  parseTierCall(): AiExprNode[] {
    const close = this.current();
    const labelToken = this.current();
    if (labelToken.type !== 'string') {
      throw new ExpressionError(
        'tier 档位名必须是 1–32 个字符的字符串字面量',
        labelToken.index,
        labelToken.length,
      );
    }
    const label = labelToken.value;
    if (codePointLength(label) < 1 || codePointLength(label) > 32) {
      throw new ExpressionError(
        'tier 档位名必须是 1–32 个字符的字符串字面量',
        labelToken.index,
        labelToken.length,
      );
    }
    if (hasForbiddenTierChar(label)) {
      throw new ExpressionError(
        'tier 档位名不能包含控制字符、引号或反斜杠',
        labelToken.index,
        labelToken.length,
      );
    }
    this.advance();
    const args = [this.addNode('string', { value: label }, 'string', labelToken)];
    this.expectOp(',', '函数 `tier` 需要 2 个参数');
    args.push(this.withDepth(close, () => this.parseTernary()));
    this.expectOp(')', '缺少右括号 `)`');
    return args;
  }

  parseFixedCall(): AiExprNode[] {
    const close = this.current();
    const arg = this.withDepth(close, () => this.parseTernary());
    if (arg.type !== 'number') {
      throw new ExpressionError('fixed 金额必须是非负数值字面量', arg.index, arg.length);
    }
    this.expectOp(')', '缺少右括号 `)`');
    return [arg];
  }

  parseGenericCall(): AiExprNode[] {
    const close = this.current();
    const args: AiExprNode[] = [];
    while (true) {
      const token = this.current();
      if (token.type === 'op' && token.value === ')') break;
      args.push(this.withDepth(close, () => this.parseTernary()));
      const comma = this.matchOp(',');
      if (!comma) break;
    }
    this.expectOp(')', '缺少右括号 `)`');
    return args;
  }

  parseCall(nameToken: AiExprIdentToken): AiExprNode {
    const name = nameToken.value;
    if (!Object.prototype.hasOwnProperty.call(FUNCTION_ARITY, name)) {
      throw new ExpressionError(`未知函数 \`${name}\``, nameToken.index, nameToken.length);
    }
    this.expectOp('(', '函数调用缺少 `(`');
    let args: AiExprNode[];
    if (name === 'tier') args = this.parseTierCall();
    else if (name === 'fixed') args = this.parseFixedCall();
    else args = this.parseGenericCall();

    const expected = FUNCTION_ARITY[name];
    if (args.length !== expected) {
      throw new ExpressionError(
        `函数 \`${name}\` 需要 ${expected} 个参数`,
        nameToken.index,
        nameToken.length,
      );
    }
    const numberArgs = name === 'tier' ? args.slice(1) : args;
    for (const arg of numberArgs) {
      if (arg.nodeType !== 'number') {
        throw new ExpressionError(`函数 \`${name}\` 的参数必须是数字`, arg.index, arg.length);
      }
    }
    return this.addNode('call', { name, args }, 'number', nameToken);
  }
}
