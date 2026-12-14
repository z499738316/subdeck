import { ChartPanel } from '@/components/common/chart-panel';
import {
  availabilityChartData,
  latencyChartData,
  type AvailabilityData,
} from './availability-model';

/*
 * S6-Opt-3 C1：可复用性对话框的图表内容单独成 chunk，由 availability-dialog
 * 动态 import（chart-panel/recharts 不再进入资源列表页首屏静态闭包）。
 * 只负责渲染已有 AvailabilityData，不发起请求、不改视觉。
 */
export function AvailabilityCharts({ data }: { data: AvailabilityData }) {
  return (
    <div className="grid gap-3 lg:grid-cols-2" data-testid="availability-chart">
      <ChartPanel
        title="可用性趋势"
        summary="本地校验错误与客户端断开不计入分母"
        range={`${data.totals.attempted} 次有效请求`}
        data={availabilityChartData(data)}
        series={[{ key: 'availabilityPct', label: '可用率 %', tone: 2 }]}
        type="line"
        empty="所选范围内没有有效请求。"
        testId="availability-chart-availability"
      />
      <ChartPanel
        title="首字延迟趋势"
        summary="只统计有首字时间的请求"
        range={`${data.buckets.reduce((sum, item) => sum + item.latencySamples, 0)} 次采样`}
        data={latencyChartData(data)}
        series={[{ key: 'firstByteMs', label: '首字延迟 ms', tone: 4 }]}
        type="line"
        empty="所选范围内没有首字延迟采样。"
        testId="availability-chart-latency"
      />
    </div>
  );
}
