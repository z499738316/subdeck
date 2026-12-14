/*
 * AI 计费表达式引擎（1.28.0）。
 *
 * 安全设计：手写词法/语法分析 + 白名单求值，不调用 eval / new Function / vm，
 * 不把用户字符串交给任何解释器；变量、函数、运算符全部白名单。
 * 保存、试算、统计共用这里的解析与求值逻辑，避免多套语法漂移。
 */
import type { AiExprNode } from '../../../types/ai.js';
import { lex } from './lexer.js';
import { Parser } from './parser.js';
import { ExpressionError, codePointLength } from './expression-core.js';

export {
  EXPRESSION_MAX_DEPTH,
  EXPRESSION_MAX_LITERAL,
  EXPRESSION_MAX_NODES,
  ExpressionError,
  codePointLength,
} from './expression-core.js';

export const EXPRESSION_MAX_CHARS = 2000;
export const EXPRESSION_MAX_STEPS = 20000;
export const EXPRESSION_MAX_RESULT = 1_000_000;

export class ExpressionEvaluationError extends Error {
  declare index: number;
  declare length: number;

  constructor(message: string, index: number = 0, length: number = 1) {
    super(message);
    this.name = 'ExpressionEvaluationError';
    this.index = Math.max(0, Number(index) || 0);
    this.length = Math.max(1, Number(length) || 1);
  }
}

export const TOKEN_SAMPLE_USAGES = [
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

export const TIME_SAMPLE_VECTORS = [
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

export function parseExpression(source: unknown): AiExprNode {
  const text = String(source ?? '');
  if (!text.trim()) throw new ExpressionError('表达式不能为空', 0, 1);
  if (codePointLength(text.trim()) > EXPRESSION_MAX_CHARS) {
    throw new ExpressionError(
      `表达式不能超过 ${EXPRESSION_MAX_CHARS.toLocaleString('en-US')} 个字符`,
      EXPRESSION_MAX_CHARS,
      1,
    );
  }
  const tokens = lex(text);
  const parser = new Parser(tokens);
  return parser.parse();
}

export function compileExpression(source: unknown): AiExprNode {
  return parseExpression(source);
}
