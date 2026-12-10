/*
 * 3.0 定价试算服务（B3a）：解析/求值复用 shared/ai/pricing 单一实现；
 * 路由先限长（2000 字符）再进入解析器，错误统一 422 invalid_expression。
 * 节假日日历由 3.0 实例注入（证明不读旧库）。
 * 本文件不 import 旧 db/settings。
 */
import { ExpressionError, previewPricingExpression } from '../../shared/ai/pricing/index.js';
import { codePointLength } from '../../shared/ai/pricing/expression-core.js';
import { HttpError } from '../../infra/errors.js';
import type { AiHolidayCalendar, AiUsageRow } from '../../types/ai.js';

const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL
export const PRICING_EXPRESSION_MAX = 2000;

function safeMessage(error: { message?: unknown }): string {
  return String(error?.message || '表达式无效')
    .replace(CONTROL_PATTERN, ' ')
    .trim()
    .slice(0, 200);
}

function detail(index: number, length: number) {
  const i = Number(index);
  const l = Number(length);
  return {
    index: Number.isFinite(i) && i >= 0 ? Math.floor(i) : 0,
    length: Number.isFinite(l) && l >= 1 ? Math.floor(l) : 1,
  };
}

export function createPricingService({
  loadHolidayCalendar,
}: {
  loadHolidayCalendar: () => AiHolidayCalendar;
}) {
  function preview({
    expression,
    usage,
    time,
  }: { expression?: unknown; usage?: AiUsageRow; time?: unknown } = {}) {
    const text = String(expression ?? '');
    if (codePointLength(text) > PRICING_EXPRESSION_MAX) {
      throw new HttpError(422, '表达式长度不能超过 2000 个字符', {
        code: 'invalid_expression',
        details: detail(PRICING_EXPRESSION_MAX, codePointLength(text) - PRICING_EXPRESSION_MAX),
      });
    }
    // 日历读取在 try 之外：库/节假日读取异常必须冒泡为 500，不能伪装成表达式 422。
    const calendar = loadHolidayCalendar();
    try {
      return previewPricingExpression({ expression: text, usage, time, calendar });
    } catch (error) {
      if (!(error instanceof ExpressionError)) throw error;
      throw new HttpError(422, safeMessage(error), {
        code: 'invalid_expression',
        details: detail(error.index, error.length),
      });
    }
  }

  return { preview };
}
