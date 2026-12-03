import type { HostStatus } from '@/lib/api-types';
import { formatHostRate, hostRateParts } from './hosts-model';

const WIDTH = 100;
const HEIGHT = 28;
const PAD_Y = 2;

interface SeriesStats {
  points: number;
  last: number | null;
  min: number | null;
  max: number | null;
}

function seriesStats(values: (number | null)[]): SeriesStats {
  let last: number | null = null;
  let min: number | null = null;
  let max: number | null = null;
  let points = 0;
  for (const value of values) {
    if (value === null || !Number.isFinite(value)) continue;
    points += 1;
    last = value;
    min = min === null ? value : Math.min(min, value);
    max = max === null ? value : Math.max(max, value);
  }
  return { points, last, min, max };
}

function maxOf(stats: SeriesStats[]): number {
  const values = stats.map((item) => item.max ?? 0);
  return Math.max(1, ...values);
}

function pointX(index: number, length: number): number {
  if (length <= 1) return 0;
  return (index / (length - 1)) * WIDTH;
}

function pointY(value: number, peak: number): number {
  return HEIGHT - PAD_Y - (value / peak) * (HEIGHT - PAD_Y * 2);
}

/** 缺失桶断开、不插值；返回 path 的 d 片段。 */
function buildSegments(values: (number | null)[], peak: number): string[] {
  const segments: string[] = [];
  let current: string[] = [];
  values.forEach((value, index) => {
    if (value === null || !Number.isFinite(value)) {
      if (current.length) segments.push(current.join(' '));
      current = [];
      return;
    }
    const command = current.length ? 'L' : 'M';
    current.push(
      `${command} ${pointX(index, values.length).toFixed(2)} ${pointY(value, peak).toFixed(2)}`,
    );
  });
  if (current.length) segments.push(current.join(' '));
  return segments;
}

function rateValue(value: number | null): string {
  return value === null ? '—' : hostRateParts(value).value;
}

function rateWithUnit(value: number | null): string {
  return value === null ? '—' : formatHostRate(value);
}

function chartLabel(
  down: SeriesStats,
  up: SeriesStats,
  fallbackDown: number | null,
  fallbackUp: number | null,
): string {
  const downCurrent = down.last ?? fallbackDown;
  const upCurrent = up.last ?? fallbackUp;
  return [
    `网络近 60 分钟：下行当前 ${rateWithUnit(downCurrent)}、最低 ${rateValue(down.min)}、最高 ${rateValue(down.max)}`,
    `上行当前 ${rateWithUnit(upCurrent)}、最低 ${rateValue(up.min)}、最高 ${rateValue(up.max)}`,
  ].join('；');
}

function emptyText(status: HostStatus, totalPoints: number): string {
  if (status === 'pending') return '等待首次上报';
  if (totalPoints === 0) return '暂无最近数据';
  return '正在积累数据';
}

export function HostNetChart({
  down,
  up,
  status,
  rateDown,
  rateUp,
}: {
  down: (number | null)[];
  up: (number | null)[];
  status: HostStatus;
  rateDown: number | null;
  rateUp: number | null;
}) {
  const downStats = seriesStats(down);
  const upStats = seriesStats(up);
  const totalPoints = downStats.points + upStats.points;
  const showChart = status !== 'pending' && totalPoints >= 2;
  const peak = maxOf([downStats, upStats]);
  const downSegments = showChart ? buildSegments(down, peak) : [];
  const upSegments = showChart ? buildSegments(up, peak) : [];
  const text = showChart
    ? chartLabel(downStats, upStats, rateDown, rateUp)
    : emptyText(status, totalPoints);

  return (
    <div role="img" aria-label={text} data-testid="host-net-chart" className="host-net-chart">
      {showChart ? (
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden>
          {downSegments.map((segment, index) => (
            <path
              key={`down-${index}`}
              d={segment}
              fill="none"
              stroke="var(--color-chart-3)"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {upSegments.map((segment, index) => (
            <path
              key={`up-${index}`}
              d={segment}
              fill="none"
              stroke="var(--color-chart-5)"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
      ) : (
        <span className="host-net-empty">{text}</span>
      )}
    </div>
  );
}
