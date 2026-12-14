import type { AiExprNode, AiHolidayCalendar, AiUsageRow } from '../../../types/ai.js';
import { BUILTIN_HOLIDAY_CALENDAR } from '../holidays/index.js';
import {
  EXPRESSION_MAX_RESULT,
  EXPRESSION_MAX_STEPS,
  ExpressionEvaluationError,
} from './expression.js';
import { buildRequestVariables } from './variables.js';

/* ----------------------------- 求值 ----------------------------- */

interface ExpressionEvaluationContext {
  variables: Record<string, number | boolean>;
  steps: number;
  tier: string | number;
}

function assertRuntimeNumber(value: unknown, node: AiExprNode): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ExpressionEvaluationError('结果不是有限数字', node.index, node.length);
  }
  return value;
}

// 边界：parser 保证对应节点字段已填充；缺失只可能来自手工构造的非法 AST，
// 与迁移前在求值过程中读空字段抛 TypeError 同样不可达。
function requireChild(parent: AiExprNode, value: AiExprNode | undefined): AiExprNode {
  if (value === undefined) {
    throw new ExpressionEvaluationError('表达式内部错误', parent.index, parent.length);
  }
  return value;
}

function requireArgs(node: AiExprNode): AiExprNode[] {
  if (node.args === undefined) {
    throw new ExpressionEvaluationError('表达式内部错误', node.index, node.length);
  }
  return node.args;
}

function requireValue(node: AiExprNode): number | string {
  if (node.value === undefined) {
    throw new ExpressionEvaluationError('表达式内部错误', node.index, node.length);
  }
  return node.value;
}

function requireName(node: AiExprNode): string {
  if (node.name === undefined) {
    throw new ExpressionEvaluationError('表达式内部错误', node.index, node.length);
  }
  return node.name;
}

function evaluateUnary(node: AiExprNode, context: ExpressionEvaluationContext) {
  const arg = requireChild(node, node.arg);
  const value = evaluateNode(arg, context);
  if (node.op === '!') return !value;
  assertRuntimeNumber(value, arg);
  return node.op === '-' ? -(value as number) : value;
}

function evaluateNumericBinary(node: AiExprNode, left: number, right: number): number | boolean {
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
      throw new ExpressionEvaluationError(`不支持的运算符 \`${node.op}\``, node.index, node.length);
  }
}

function evaluateBinary(node: AiExprNode, context: ExpressionEvaluationContext) {
  if (node.op === '&&') {
    const left = evaluateNode(requireChild(node, node.left), context);
    if (!left) return false;
    return Boolean(evaluateNode(requireChild(node, node.right), context));
  }
  if (node.op === '||') {
    const left = evaluateNode(requireChild(node, node.left), context);
    if (left) return true;
    return Boolean(evaluateNode(requireChild(node, node.right), context));
  }
  const left = evaluateNode(requireChild(node, node.left), context);
  const right = evaluateNode(requireChild(node, node.right), context);
  // 边界：parser 已保证数值二元节点的两侧是数字节点；断言只把求值联合类型收窄为
  // 数值二元运算所需的 number，擦除后与迁移前源码一致。
  return evaluateNumericBinary(node, left as number, right as number);
}

function evaluateCall(node: AiExprNode, context: ExpressionEvaluationContext) {
  const name = node.name;
  if (name === 'tier') {
    const args = requireArgs(node);
    const value = evaluateNode(args[1], context);
    context.tier = requireValue(args[0]);
    return assertRuntimeNumber(value, args[1]);
  }
  if (name === 'fixed') return requireValue(requireArgs(node)[0]);
  // 边界：parser 已校验通用函数的参数 nodeType 为 number；断言只把求值联合类型
  // 收窄为 Math.* 所需的 number[]，擦除后与迁移前源码一致。
  const args = requireArgs(node).map((arg) => evaluateNode(arg, context)) as number[];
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

function evaluateNode(
  node: AiExprNode,
  context: ExpressionEvaluationContext,
): number | string | boolean {
  context.steps += 1;
  if (context.steps > EXPRESSION_MAX_STEPS) {
    throw new ExpressionEvaluationError(
      `表达式求值步数超过 ${EXPRESSION_MAX_STEPS.toLocaleString('en-US')}`,
      node.index,
      node.length,
    );
  }
  switch (node.type) {
    case 'number':
      return requireValue(node);
    case 'string':
      return requireValue(node);
    case 'variable':
      return context.variables[requireName(node)];
    case 'unary':
      return evaluateUnary(node, context);
    case 'binary':
      return evaluateBinary(node, context);
    case 'ternary': {
      const test = evaluateNode(requireChild(node, node.test), context);
      return evaluateNode(
        test ? requireChild(node, node.consequent) : requireChild(node, node.alternate),
        context,
      );
    }
    case 'call':
      return evaluateCall(node, context);
    default:
      throw new ExpressionEvaluationError('表达式内部错误', node.index, node.length);
  }
}

/** 求值并检查最终结果；tier 为最后一次执行的 tier() 档位名。 */
export function evaluateAst(ast: AiExprNode, variables: Record<string, number | boolean>) {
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
      ast.length,
    );
  }
  return { cost: value, tier: context.tier || '' };
}

/** 用一条真实/样例请求求值；任何异常都转成 {ok:false}，供统计降级使用。 */
export function evaluateRequestExpression(
  ast: AiExprNode,
  usage: AiUsageRow,
  createdAt: unknown,
  calendar: AiHolidayCalendar = BUILTIN_HOLIDAY_CALENDAR,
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
    const detail = error as { index?: unknown; length?: unknown } | null | undefined;
    return {
      ok: false,
      error,
      message: error instanceof Error ? error.message : '表达式求值失败',
      index: Number(detail?.index) || 0,
      length: Number(detail?.length) || 1,
    };
  }
}
