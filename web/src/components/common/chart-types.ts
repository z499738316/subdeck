/*
 * 图表类型与常量放在不引入 Recharts 的轻量模块里：
 * ChartPanel/ChartDataTable/趋势与监控曲线只依赖这些类型，重库留在懒加载的 chart-body chunk。
 */
export type ChartCurve = 'monotone' | 'stepAfter';
export type ChartYDomain = [number | 'auto', number | 'auto'];

export interface ChartSeries {
  key: string;
  label: string;
  tone?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  stackId?: string;
}
