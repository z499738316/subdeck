/*
 * 表达式引擎共享定义（叶子模块）：上限常量、变量/函数白名单与词法错误。
 *
 * expression / lexer / parser / evaluate 都需要这些定义；单独下沉到叶子模块，
 * 避免 lexer/parser 反向 import expression 形成循环依赖。
 */

export const EXPRESSION_MAX_NODES = 500;
export const EXPRESSION_MAX_DEPTH = 32;
export const EXPRESSION_MAX_LITERAL = 1_000_000_000;
export const VARIABLES: Record<string, 'number' | 'boolean'> = {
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

export const FUNCTION_ARITY: Record<string, number> = {
  tier: 2,
  fixed: 1,
  max: 2,
  min: 2,
  abs: 1,
  ceil: 1,
  floor: 1,
};

export function codePointLength(text: unknown): number {
  return Array.from(String(text)).length;
}

export class ExpressionError extends Error {
  declare code: string;
  declare index: number;
  declare length: number;

  constructor(message: string, index: number = 0, length: number = 1) {
    super(message);
    this.name = 'ExpressionError';
    this.code = 'invalid_expression';
    this.index = Math.max(0, Number(index) || 0);
    this.length = Math.max(1, Number(length) || 1);
  }
}
