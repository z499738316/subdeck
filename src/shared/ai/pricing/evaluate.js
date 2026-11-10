import { BUILTIN_HOLIDAY_CALENDAR } from '../holidays/index.js';
import {
  EXPRESSION_MAX_RESULT,
  EXPRESSION_MAX_STEPS,
  ExpressionEvaluationError,
} from './expression.js';
import { buildRequestVariables } from './variables.js';

/* ----------------------------- 求值 ----------------------------- */

function assertRuntimeNumber(value, node) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ExpressionEvaluationError('结果不是有限数字', node.index, node.length);
  }
  return value;
}

function evaluateUnary(node, context) {
  const value = evaluateNode(node.arg, context);
  if (node.op === '!') return !value;
  assertRuntimeNumber(value, node.arg);
  return node.op === '-' ? -value : value;
}

function evaluateNumericBinary(node, left, right) {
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

function evaluateBinary(node, context) {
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
  return evaluateNumericBinary(node, left, right);
}

function evaluateCall(node, context) {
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

function evaluateNode(node, context) {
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
      return node.value;
    case 'string':
      return node.value;
    case 'variable':
      return context.variables[node.name];
    case 'unary':
      return evaluateUnary(node, context);
    case 'binary':
      return evaluateBinary(node, context);
    case 'ternary': {
      const test = evaluateNode(node.test, context);
      return evaluateNode(test ? node.consequent : node.alternate, context);
    }
    case 'call':
      return evaluateCall(node, context);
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
      ast.length,
    );
  }
  return { cost: value, tier: context.tier || '' };
}

/** 用一条真实/样例请求求值；任何异常都转成 {ok:false}，供统计降级使用。 */
export function evaluateRequestExpression(
  ast,
  usage,
  createdAt,
  calendar = BUILTIN_HOLIDAY_CALENDAR,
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
