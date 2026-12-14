import { cn } from '@/lib/utils';
import { formatCompact, formatCost, formatPercent } from '@/lib/format';
import type { AiBudgetPrediction } from './log-model';

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 达限额时间 `MM/DD HH:mm`（本地时间）；空值返回空串。 */
export function formatLimitAt(value: string): string {
  if (!value) return '';
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return '';
  const date = new Date(time);
  return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function toneClass(prediction: AiBudgetPrediction, softPercent: number): string {
  if (prediction.status === 'exhausted') return 'text-danger';
  if (prediction.percent !== null && prediction.percent >= 100) return 'text-danger';
  if (prediction.percent !== null && prediction.percent >= softPercent) return 'text-warn';
  return 'text-text-soft';
}

function FixedState({ title, hint, tone }: { title: string; hint?: string; tone: string }) {
  return (
    <div className={cn('min-w-[150px] text-meta', tone)}>
      <div className={tone === 'text-danger' ? 'font-semibold' : undefined}>{title}</div>
      {hint ? <div className="text-hint">{hint}</div> : null}
    </div>
  );
}

function PredictionDetail({ prediction }: { prediction: AiBudgetPrediction }) {
  const pieces: string[] = [];
  if (prediction.projectedTokens !== null) {
    pieces.push(`期末 ${formatCompact(prediction.projectedTokens)}`);
  }
  if (prediction.projectedCost !== null) pieces.push(formatCost(prediction.projectedCost));
  const reached = prediction.percent !== null && prediction.percent >= 100;
  const at = formatLimitAt(prediction.limitAt);
  return (
    <div className="flex flex-wrap gap-x-1 text-hint text-dim">
      {pieces.length ? <span>{pieces.join(' · ')} · </span> : null}
      <span>{reached ? (at ? `${at} 达限额` : '') : '本周期不会达到限额'}</span>
    </div>
  );
}

export function AiBudgetPredictionCell({
  prediction,
  softPercent,
}: {
  prediction: AiBudgetPrediction | null;
  softPercent: number;
}) {
  if (!prediction) return <span className="text-meta text-muted">—</span>;
  if (prediction.status === 'unavailable') {
    return (
      <FixedState
        title="预测不可用（周期刚开始）"
        hint={`已过 ${formatPercent(prediction.elapsedPercent)} · 满 5% 后显示`}
        tone="text-muted"
      />
    );
  }
  if (prediction.status === 'exhausted') {
    return <FixedState title="已耗尽" hint="限额已用尽，不显示预测时间" tone="text-danger" />;
  }
  if (prediction.status === 'none') {
    return <span className="text-meta text-muted">无适用限额</span>;
  }
  if (prediction.status === 'zero') {
    return <FixedState title="0%" hint="本周期暂无用量" tone="text-text-soft" />;
  }
  return (
    <div className="min-w-[150px]">
      <div
        className={cn('font-mono text-label font-semibold num', toneClass(prediction, softPercent))}
        title="预测按当前用量线性外推，仅供参考"
      >
        {prediction.percent === null ? '—' : formatPercent(prediction.percent)}
      </div>
      <PredictionDetail prediction={prediction} />
    </div>
  );
}
