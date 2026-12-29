/*
 * 产出 definition 封闭形状校验（Phase 3 批次 1，从 outputs/validate.ts 拆出满足文件行数上限）：
 * 三类 definition（widget / report / postmortem）键白名单、枚举与深度约束；看板组件指标键
 * 只接受受控枚举（不开放任意 SQL / 表达式 / 脚本）；规范化序列化 ≤ 64 KiB（UTF-8 字节）。
 * 键集合 / 枚举与工具入参 schema 同一常量来源（constants.ts，双层校验）。
 */
import { isInvisibleCodePoint } from '../../../shared/version-redaction.js';
import { stableStringify } from '../proposals/audit.js';
import {
  OUTPUT_DEFINITION_KEYS,
  OUTPUT_DEFINITION_MAX_BYTES,
  OUTPUT_DISPLAY_KEYS,
  OUTPUT_MARKDOWN_MAX,
  OUTPUT_MAX_METRICS,
  OUTPUT_METRIC_KEYS,
  OUTPUT_NUMERIC_ID_MAX,
  OUTPUT_REPORT_KINDS,
  OUTPUT_REPORT_PERIODS,
  OUTPUT_UNIT_MAX,
  OUTPUT_WIDGET_CHARTS,
  OUTPUT_WIDGET_RANGE_DEFAULT,
  OUTPUT_WIDGET_RANGES,
  type OutputType,
} from './constants.js';

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function charLength(value: string): number {
  return Array.from(value).length;
}

export function hasInvisibleChars(value: string, allowLf = false): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (allowLf && code === 0x0a) continue;
    if (isInvisibleCodePoint(code)) return true;
  }
  return false;
}

export function pushUnknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
  errors: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) errors.push(`${label}含未知键「${key}」`);
  }
}

function validateMetrics(value: unknown, errors: string[]): string[] | null {
  if (!Array.isArray(value)) {
    errors.push('指标列表必须是字符串数组');
    return null;
  }
  if (value.length === 0) errors.push('指标列表不能为空');
  if (value.length > OUTPUT_MAX_METRICS) {
    errors.push(`指标数量不能超过 ${OUTPUT_MAX_METRICS} 项`);
  }
  const seen = new Set<string>();
  let ok = value.length > 0 && value.length <= OUTPUT_MAX_METRICS;
  for (const item of value) {
    if (typeof item !== 'string' || !(OUTPUT_METRIC_KEYS as readonly string[]).includes(item)) {
      errors.push('指标键不在受控枚举内');
      ok = false;
      continue;
    }
    if (seen.has(item)) {
      errors.push('指标键不能重复');
      ok = false;
      continue;
    }
    seen.add(item);
  }
  return ok ? [...(value as string[])] : null;
}

function validateRange(value: unknown, errors: string[]): string {
  if (value === undefined) return OUTPUT_WIDGET_RANGE_DEFAULT;
  if (typeof value !== 'string' || !(OUTPUT_WIDGET_RANGES as readonly string[]).includes(value)) {
    errors.push('时间范围不在可选值范围内');
    return OUTPUT_WIDGET_RANGE_DEFAULT;
  }
  return value;
}

function validateDisplay(value: unknown, errors: string[]): Record<string, unknown> | null {
  if (!isPlainRecord(value)) {
    errors.push('展示配置必须是对象');
    return null;
  }
  pushUnknownKeys(value, OUTPUT_DISPLAY_KEYS, 'definition.display ', errors);
  if (!Object.hasOwn(value, 'chart')) {
    errors.push('definition.display 缺少必需键「chart」');
  } else if (
    typeof value.chart !== 'string' ||
    !(OUTPUT_WIDGET_CHARTS as readonly string[]).includes(value.chart)
  ) {
    errors.push('展示类型不在可选值范围内');
  }
  const normalized: Record<string, unknown> = {};
  if (typeof value.chart === 'string') normalized.chart = value.chart;
  if (Object.hasOwn(value, 'unit') && value.unit !== undefined) {
    if (typeof value.unit !== 'string') errors.push('单位标注必须是字符串');
    else if (charLength(value.unit) > OUTPUT_UNIT_MAX) {
      errors.push(`单位标注超过 ${OUTPUT_UNIT_MAX} 字上限`);
    } else if (hasInvisibleChars(value.unit)) errors.push('单位标注含控制字符或不可见字符');
    else normalized.unit = value.unit;
  }
  return normalized;
}

function validateWidgetDefinition(
  value: Record<string, unknown>,
  errors: string[],
): Record<string, unknown> | null {
  if (!Object.hasOwn(value, 'metrics')) errors.push('definition 缺少必需键「metrics」');
  if (!Object.hasOwn(value, 'display')) errors.push('definition 缺少必需键「display」');
  const metrics = Object.hasOwn(value, 'metrics') ? validateMetrics(value.metrics, errors) : null;
  const range = validateRange(value.range, errors);
  const display = Object.hasOwn(value, 'display') ? validateDisplay(value.display, errors) : null;
  if (metrics === null || display === null) return null;
  return { metrics, range, display };
}

function validateReportDefinition(
  value: Record<string, unknown>,
  errors: string[],
): Record<string, unknown> | null {
  if (!Object.hasOwn(value, 'reportKind')) errors.push('definition 缺少必需键「reportKind」');
  if (!Object.hasOwn(value, 'period')) errors.push('definition 缺少必需键「period」');
  let ok = true;
  if (
    Object.hasOwn(value, 'reportKind') &&
    (typeof value.reportKind !== 'string' ||
      !(OUTPUT_REPORT_KINDS as readonly string[]).includes(value.reportKind))
  ) {
    errors.push('报表种类不在可选值范围内');
    ok = false;
  }
  if (
    Object.hasOwn(value, 'period') &&
    (typeof value.period !== 'string' ||
      !(OUTPUT_REPORT_PERIODS as readonly string[]).includes(value.period))
  ) {
    errors.push('周期不在可选值范围内');
    ok = false;
  }
  if (!ok || typeof value.reportKind !== 'string' || typeof value.period !== 'string') {
    return null;
  }
  return { reportKind: value.reportKind, period: value.period };
}

function validatePostmortemDefinition(
  value: Record<string, unknown>,
  errors: string[],
): Record<string, unknown> | null {
  let ok = true;
  if (!Object.hasOwn(value, 'markdown')) {
    errors.push('definition 缺少必需键「markdown」');
    ok = false;
  } else if (typeof value.markdown !== 'string' || value.markdown.trim() === '') {
    errors.push('复盘正文不能为空');
    ok = false;
  } else {
    if (charLength(value.markdown) > OUTPUT_MARKDOWN_MAX) {
      errors.push(`复盘正文超过 ${OUTPUT_MARKDOWN_MAX} 字上限`);
      ok = false;
    }
    if (hasInvisibleChars(value.markdown, true)) {
      errors.push('复盘正文含不可见字符（换行除外）');
      ok = false;
    }
  }
  const normalized: Record<string, unknown> = {};
  if (ok) normalized.markdown = value.markdown;
  if (Object.hasOwn(value, 'sourceEventId') && value.sourceEventId !== undefined) {
    const id = value.sourceEventId;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > OUTPUT_NUMERIC_ID_MAX) {
      errors.push('关联事件编号必须是正整数');
      ok = false;
    } else normalized.sourceEventId = id;
  }
  return ok ? normalized : null;
}

export function validateDefinitionValue(
  type: OutputType,
  value: unknown,
  errors: string[],
): Record<string, unknown> | null {
  if (!isPlainRecord(value)) {
    errors.push('definition 必须是对象');
    return null;
  }
  pushUnknownKeys(value, OUTPUT_DEFINITION_KEYS[type], 'definition ', errors);
  const normalized =
    type === 'widget'
      ? validateWidgetDefinition(value, errors)
      : type === 'report'
        ? validateReportDefinition(value, errors)
        : validatePostmortemDefinition(value, errors);
  if (normalized === null) return null;
  if (Buffer.byteLength(stableStringify(normalized), 'utf8') > OUTPUT_DEFINITION_MAX_BYTES) {
    errors.push(`definition 超过 ${OUTPUT_DEFINITION_MAX_BYTES} 字节上限`);
    return null;
  }
  return normalized;
}
