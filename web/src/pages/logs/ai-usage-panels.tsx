import { Badge } from '@/components/ui/badge';
import { ChartPanel } from '@/components/common/chart-panel';
import { SectionPanel } from '@/components/common/section-panel';
import { StatReadout } from '@/components/common/stat-readout';
import {
  formatCompact,
  formatCost,
  formatDuration,
  formatMs,
  formatNumber,
  formatPercent,
} from '@/lib/format';
import { COST_STATUS_LABELS } from './logs-labels';
import type { TrafficAi } from './traffic-model';

const BILLING_MODE_LABELS: Record<string, string> = {
  usage: '按量',
  per_token: '按量',
  per_request: '按次',
  per_unit: '按单位',
  expression: '表达式',
};

const UNKNOWN_BILLING_MODE = '未知计费方式';

function billingModeLabel(mode: string): string {
  const key = mode.trim();
  if (!key) return '';
  return BILLING_MODE_LABELS[key] || UNKNOWN_BILLING_MODE;
}

/** 先映射为中文标签再按首次出现去重；无渠道或全空值显示 —。 */
function billingModeText(ai: Pick<TrafficAi, 'channels'>): string {
  const labels = new Set<string>();
  for (const channel of ai.channels) {
    const label = billingModeLabel(channel.billingMode);
    if (label) labels.add(label);
  }
  return [...labels].join(' + ') || '—';
}

function costTone(status: string): 'success' | 'warn' | 'danger' | 'neutral' {
  if (status === 'configured') return 'success';
  if (status === 'partial') return 'warn';
  if (status === 'error') return 'danger';
  return 'neutral';
}

function costNotes(ai: TrafficAi): string[] {
  const notes: string[] = [];
  // 有金额才解释口径；没有金额且没有其他提示时说明为空（hint 不渲染）。
  if (ai.estimatedCost !== null) {
    notes.push('费用以请求完成时的记录为准，改价只影响之后的请求；以上游账单为准。');
  }
  if (ai.costPartial) notes.push('部分请求费用为估算下限。');
  if (ai.unattributedRequests)
    notes.push(`未归属请求 ${formatNumber(ai.unattributedRequests)} 次，未计入渠道明细。`);
  const message = ai.channels.find((channel) => channel.costMessage)?.costMessage;
  if (message) notes.push(message);
  return notes;
}

export function AiCostCard({
  ai,
  hasWorkbenchUsage,
}: {
  ai: TrafficAi;
  hasWorkbenchUsage?: boolean;
}) {
  const notes = costNotes(ai);
  // 工作台用量不计价（Q2）：费用读数旁标注，仅当前时间范围确有工作台用量时显示（02-ui §9.3）。
  const hint = hasWorkbenchUsage
    ? [...notes, '不含 AI 工作台（未定价）'].join(' ')
    : notes.join(' ');
  return (
    <SectionPanel
      title="总费用"
      meta={`计费方式：${billingModeText(ai)}`}
      actions={
        <Badge tone={costTone(ai.costStatus)}>
          {COST_STATUS_LABELS[ai.costStatus] || ai.costStatus || '未配置'}
        </Badge>
      }
    >
      <StatReadout
        label="预估总费用"
        value={formatCost(ai.estimatedCost)}
        tone={
          ai.costStatus === 'error' ? 'danger' : ai.costStatus === 'partial' ? 'warn' : 'default'
        }
        hint={hint}
      />
    </SectionPanel>
  );
}

function TokenReadout({ label, value }: { label: string; value: number }) {
  return (
    <StatReadout
      label={label}
      value={
        <span title={`${formatNumber(value)}`} aria-label={`${label} ${formatNumber(value)}`}>
          {formatCompact(value)}
        </span>
      }
    />
  );
}

export function AiTokenCards({ ai }: { ai: TrafficAi }) {
  const { tokens } = ai;
  const empty = tokens.total === 0;
  return (
    <SectionPanel
      title="Token 用量"
      meta={empty ? '当前范围没有 Token 记录' : '合计 = 非缓存输入 + 输出 + 缓存读 + 缓存写'}
    >
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <TokenReadout label="总量" value={tokens.total} />
        <TokenReadout label="输入（非缓存）" value={tokens.billableInput} />
        <TokenReadout label="输出" value={tokens.output} />
        <TokenReadout label="缓存读取" value={tokens.cacheRead} />
        <TokenReadout label="缓存写入" value={tokens.cacheWrite} />
      </div>
      <p className="mt-2 text-meta text-muted">
        count_tokens 请求不计入 Token；输入卡显示非缓存输入，缓存读取/写入单列，不重复计入。
      </p>
    </SectionPanel>
  );
}

export function AiCallCards({ ai }: { ai: TrafficAi }) {
  const failRate = ai.requests ? ai.errors / ai.requests : 0;
  return (
    <SectionPanel title="调用指标" meta={`含 count_tokens ${formatNumber(ai.countRequests)} 次`}>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatReadout
          label="调用数"
          value={formatNumber(ai.requests)}
          unit="次"
          hint={`计费请求 ${formatNumber(ai.billableRequests)} 次`}
        />
        <StatReadout
          label="失败"
          value={formatNumber(ai.errors)}
          unit="次"
          tone={ai.errors ? 'danger' : 'success'}
          hint={`失败率 ${formatPercent(failRate * 100)}`}
        />
        <StatReadout label="平均首字" value={formatMs(ai.avgFirstByteMs)} />
        <StatReadout
          label="流式占比"
          value={formatPercent(ai.streamRatio * 100)}
          hint={`${formatNumber(ai.streamRequests)} 次流式`}
        />
      </div>
    </SectionPanel>
  );
}

function tokenPeak(ai: TrafficAi): { label: string; total: number } | null {
  let best: { label: string; total: number } | null = null;
  for (const point of ai.series) {
    if (!best || point.total > best.total) best = { label: point.label, total: point.total };
  }
  return best;
}

export function AiTokenTrend({ ai, range }: { ai: TrafficAi; range: string }) {
  const peak = tokenPeak(ai);
  const data = ai.series.map((point) => ({
    label: point.label,
    input: point.input,
    output: point.output,
    cacheRead: point.cacheRead,
    cacheWrite: point.cacheWrite,
  }));
  return (
    <ChartPanel
      title="Token 趋势"
      testId="chart-ai-tokens"
      data={data}
      type="stackedBar"
      series={[
        { key: 'input', label: '输入（非缓存）', tone: 1 },
        { key: 'output', label: '输出', tone: 2 },
        { key: 'cacheRead', label: '缓存读取', tone: 3 },
        { key: 'cacheWrite', label: '缓存写入', tone: 4 },
      ]}
      range={range}
      summary={
        <>
          合计 {formatCompact(ai.tokens.total)} tokens
          {peak ? `，峰值 ${formatCompact(peak.total)}（${peak.label}）` : ''}
        </>
      }
      empty="当前范围没有 AI Token 记录。"
      height={300}
      className="p-4 md:p-6"
    />
  );
}

export function AiUnitCards({ ai }: { ai: TrafficAi }) {
  const units = ai.units;
  const empty = !units.characters && !units.audioSeconds && !units.images && !units.videoSeconds;
  return (
    <SectionPanel
      title="按单位用量"
      meta={
        empty
          ? '当前范围四项均为 0'
          : `${formatNumber(units.requests)} 次计量请求 · 估算 ${formatNumber(units.estimatedRequests)} 次 · 费用未知 ${formatNumber(units.costUnknownRequests)} 次`
      }
    >
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatReadout label="字符" value={formatNumber(units.characters)} />
        <StatReadout label="音频秒" value={formatDuration(units.audioSeconds)} />
        <StatReadout label="图片" value={formatNumber(units.images)} unit="张" />
        <StatReadout label="视频秒" value={formatDuration(units.videoSeconds)} />
      </div>
    </SectionPanel>
  );
}

export function AiHolidayHint({ ai }: { ai: TrafficAi }) {
  if (!ai.holidayData.length) return null;
  const loaded = ai.holidayData
    .map((item) => `${item.year} ${item.sourceLabel || item.source}（${item.status}）`)
    .join('；');
  return <p className="text-meta text-muted">节假日计费数据：{loaded}。</p>;
}
