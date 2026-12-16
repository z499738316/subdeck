import { LazyChartBody } from '@/components/common/lazy-chart-body';
import { ChartDataTable } from '@/components/common/chart-data-table';
import type { ChartSeries } from '@/components/common/chart-types';
import {
  trendAriaLabel,
  trendRows,
  trendSummaryText,
  type QualityTrendPoint,
} from './aggregate-quality-model';

const SERIES: ChartSeries[] = [{ key: '节点数', label: '节点数', tone: 1 }];
const X_KEY = '时间';
const TREND_TITLE_ID = 'aggregate-quality-trend-title';

/** 节点数趋势：<2 点只给提示；≥2 点文本摘要 + 单序列折线 + 可展开数据表。 */
export function AggregateQualityTrend({ trend }: { trend: QualityTrendPoint[] }) {
  return (
    <section aria-labelledby={TREND_TITLE_ID} className="mt-4 min-w-0">
      <h4 id={TREND_TITLE_ID} className="text-label font-medium text-text-soft">
        节点数趋势
      </h4>
      {trend.length < 2 ? (
        <p className="mt-1 text-meta text-muted">继续使用后显示趋势。</p>
      ) : (
        <TrendChart trend={trend} />
      )}
    </section>
  );
}

function TrendChart({ trend }: { trend: QualityTrendPoint[] }) {
  const rows = trendRows(trend);
  return (
    <div className="mt-1 flex min-w-0 flex-col">
      <p className="text-meta text-muted">{trendSummaryText(trend)}</p>
      <div className="sd-chart h-[150px] min-w-0 md:h-[180px]">
        <LazyChartBody
          data={rows}
          series={SERIES}
          type="line"
          xKey={X_KEY}
          ariaLabel={trendAriaLabel(trend)}
        />
      </div>
      <ChartDataTable data={rows} series={SERIES} xKey={X_KEY} caption="节点数趋势数据表" />
    </div>
  );
}
