/**
 * 看板读数视图模型（Phase 3 批 3，02-ui §4.3 / R-05）：读数响应按不可信输入读取，
 * summary 逐键校验（{ total, peak, trough } 皆有限数，否则按缺数据处理）；缺数据不补零。
 */
import { metricLabel, readingsTickLabel } from './workbench-model';

export interface ReadingsPoint {
  at: number;
  value: number | null;
}

export interface SummaryShape {
  total: number;
  peak: number;
  trough: number;
}

export interface ReadingsMetricView {
  key: string;
  label: string;
  points: ReadingsPoint[];
  summary: SummaryShape | null;
  /** 该指标整窗缺数据：missing=true 且无点且 summary 为空（或 summary 形状不合法）。 */
  wholeMissing: boolean;
  /** 序列中 value:null 的时段数（不把 null 当 0）。 */
  missingPoints: number;
  /** 部分时段缺数据（存在 null 点且非整窗缺 / 非整窗空）。 */
  partialMissing: boolean;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** summary 形状校验：不合格返回 null（按缺数据 / 表格「—」处理，不让抽屉崩溃）。 */
export function parseSummary(raw: unknown): SummaryShape | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const total = finiteNumber(record.total);
  const peak = finiteNumber(record.peak);
  const trough = finiteNumber(record.trough);
  if (total === null || peak === null || trough === null) return null;
  return { total, peak, trough };
}

function readPoints(raw: unknown): ReadingsPoint[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Record<string, unknown>;
    const at = typeof record.at === 'number' && Number.isFinite(record.at) ? record.at : null;
    if (at === null) return [];
    const value =
      typeof record.value === 'number' && Number.isFinite(record.value) ? record.value : null;
    return [{ at, value }];
  });
}

/** 读数指标 → 视图行（未知键显示原键文本；summary 形状不合法按缺数据处理）。 */
export function buildMetricViews(rawMetrics: unknown, empty: boolean): ReadingsMetricView[] {
  if (!Array.isArray(rawMetrics)) return [];
  return rawMetrics.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Record<string, unknown>;
    const key = typeof record.key === 'string' ? record.key : '';
    if (key === '') return [];
    const points = empty ? [] : readPoints(record.points);
    const summary = empty ? null : parseSummary(record.summary);
    const missing = record.missing === true;
    const missingPoints = points.filter((point) => point.value === null).length;
    const wholeMissing = empty || (missing && points.length === 0 && summary === null);
    return [
      {
        key,
        label: metricLabel(key),
        points,
        summary,
        wholeMissing,
        missingPoints,
        partialMissing: !wholeMissing && !empty && missingPoints > 0,
      },
    ];
  });
}

/** 图表 / stat 的无障碍名：{指标名} {窗口}，合计 {值}{单位}[，{N} 个时段缺数据]。 */
export function readingsAriaLabel(
  view: ReadingsMetricView,
  windowLabel: string,
  unit: string,
): string {
  const total = view.summary === null ? '—' : String(view.summary.total);
  const suffix = unit === '' ? '' : unit;
  const missing =
    view.partialMissing && view.missingPoints > 0 ? `，${view.missingPoints} 个时段缺数据` : '';
  return `${view.label} ${windowLabel}，合计 ${total}${suffix}${missing}`;
}

/** 逐桶明细最大展示行数（U4；契约内 1h 12 / 24h 24 / 7d 28 / 30d 30 不会触发截断）。 */
export const READINGS_DETAIL_MAX_ROWS = 30;

export interface ReadingsDetailRow {
  key: string;
  label: string;
  value: number | null;
}

/** 逐桶明细行：只读 points[].at / value；时段标签与图表 X 轴同一函数；null 保留不补零。 */
export function detailRows(
  view: ReadingsMetricView,
  granularityMs: number,
  max = READINGS_DETAIL_MAX_ROWS,
): ReadingsDetailRow[] {
  return view.points.slice(0, max).map((point, index) => ({
    key: `${point.at}-${index}`,
    label: readingsTickLabel(point.at, granularityMs),
    value: point.value,
  }));
}

/** 契约外超 30 点：截断并标注「仅显示前 30 个时段」。 */
export function detailTruncated(view: ReadingsMetricView, max = READINGS_DETAIL_MAX_ROWS): boolean {
  return view.points.length > max;
}
