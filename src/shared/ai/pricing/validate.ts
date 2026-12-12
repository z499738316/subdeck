import type { AiHolidayCalendar, AiUsageRow } from '../../../types/ai.js';
import { BUILTIN_HOLIDAY_CALENDAR, formatBeijingMinute } from '../holidays/index.js';
import {
  ExpressionError,
  TIME_SAMPLE_VECTORS,
  TOKEN_SAMPLE_USAGES,
  codePointLength,
  parseExpression,
} from './expression.js';
import { evaluateAst } from './evaluate.js';
import { buildRequestVariables } from './variables.js';

function scenarioMessage(error: unknown, label: string): string {
  const detail = error as { message?: unknown } | null | undefined;
  const message = String(detail?.message || '表达式求值失败');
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
export function validateExpression(
  source: unknown,
  calendar: AiHolidayCalendar = BUILTIN_HOLIDAY_CALENDAR,
) {
  const text = String(source ?? '');
  const ast = parseExpression(text);
  const warnings = new Set<string>();
  const sample = (usage: AiUsageRow, time: unknown, label: string) => {
    const built = buildRequestVariables(usage, time, calendar);
    if (built.missingYear) {
      warnings.add(`${built.missingYear} 年节假日数据缺失，已按非节假日/周一至周五处理`);
    }
    try {
      evaluateAst(ast, built.variables);
    } catch (error) {
      const detail = error as { index?: unknown; length?: unknown } | null | undefined;
      throw new ExpressionError(
        scenarioMessage(error, label),
        Number(detail?.index) || ast.index,
        Number(detail?.length) || ast.length,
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

function normalizePreviewUsage(usage: AiUsageRow | undefined): Record<string, unknown> {
  const source: Record<string, unknown> = usage && typeof usage === 'object' ? usage : {};
  const output: Record<string, unknown> = {};
  // 边界：字段表是静态类型注解，擦除后与迁移前源码一致；取值仍逐项 Number/校验。
  for (const [key, fallback] of [
    ['input', 0],
    ['output', 0],
    ['cacheRead', 0],
    ['cacheWrite', 0],
  ] as Array<[string, number]>) {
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
  ] as Array<[string, boolean, string]>) {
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
        1,
      );
    }
    output[key] = value;
  }
  output.billingUnits = output.units;
  output.protocol = source.protocol === 'openai' ? 'openai' : 'anthropic';
  return output;
}

function previewVariables(
  built: ReturnType<typeof buildRequestVariables>,
  includesUnitSample: boolean,
) {
  return {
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
  };
}

/*
 * 只返回本次试算实际使用年份缺失的 warning。
 * validateExpression 内部的 2028 样例向量仅用于保存校验，不能把样例噪声带进试算结果。
 */
function previewWarnings(built: ReturnType<typeof buildRequestVariables>): string[] {
  return built.missingYear
    ? [`${built.missingYear} 年节假日数据缺失，已按非节假日/周一至周五处理`]
    : [];
}

function previewUsage(
  normalizedUsage: Record<string, unknown>,
  billableInput: number,
  protocol: string,
) {
  return {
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
    protocol,
    billableInput,
  };
}

export function previewPricingExpression({
  expression,
  usage,
  time,
  calendar = BUILTIN_HOLIDAY_CALENDAR,
}: {
  expression?: unknown;
  usage?: AiUsageRow;
  time?: unknown;
  calendar?: AiHolidayCalendar;
} = {}) {
  const validated = validateExpression(expression, calendar);
  const normalizedUsage = normalizePreviewUsage(usage);
  // 兼容 1.32.2 的试算响应：未提交单位样例时，variables 保持原有 11 个键，
  // 避免旧客户端/测试因新增键产生差异；传入任一单位样例后再展开 6 个新变量。
  const rawPreviewUsage: Record<string, unknown> = usage && typeof usage === 'object' ? usage : {};
  const includesUnitSample = [
    'characters',
    'audioSeconds',
    'images',
    'videoSeconds',
    'units',
    'requests',
  ].some((key) => rawPreviewUsage[key] !== undefined);
  let createdAt: unknown = time;
  if (!createdAt) createdAt = new Date();
  let built: ReturnType<typeof buildRequestVariables>;
  try {
    built = buildRequestVariables(normalizedUsage, createdAt, calendar);
  } catch (error) {
    const detail = error as { message?: unknown } | null | undefined;
    throw new ExpressionError(String(detail?.message || '时间无效'), 0, 1);
  }
  let result: ReturnType<typeof evaluateAst>;
  try {
    result = evaluateAst(validated.ast, built.variables);
  } catch (error) {
    const detail = error as { index?: unknown; length?: unknown } | null | undefined;
    throw new ExpressionError(
      error instanceof Error ? error.message : '表达式求值失败',
      Number(detail?.index) || 0,
      Number(detail?.length) || 1,
    );
  }
  return {
    cost: result.cost,
    tier: result.tier,
    holiday: built.holiday,
    workday: built.workday,
    time: formatBeijingMinute(built.parts),
    weekday: built.parts.weekday,
    variables: previewVariables(built, includesUnitSample),
    warnings: previewWarnings(built),
    usage: previewUsage(normalizedUsage, built.billableInput, built.protocol),
  };
}
