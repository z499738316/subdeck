import * as React from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { DataTable, type dataTableFeatures } from '@/components/common/data-table';
import { SectionPanel } from '@/components/common/section-panel';
import { formatCompact, formatCost, formatMs, formatNumber, formatPercent } from '@/lib/format';
import type { AiChannel } from './traffic-model';

type ChannelColumn = ColumnDef<typeof dataTableFeatures, AiChannel>;

function channelKey(channel: AiChannel): string {
  return `${channel.channel}\u0000${channel.model}`;
}

function streamRatio(channel: AiChannel): number {
  return channel.requests ? channel.streamRequests / channel.requests : 0;
}

/* 旧记录标注：手机显示完整句，桌面短标注 + 悬停；读屏名称始终是完整句。 */
function LegacyCostNote({ count }: { count: number }) {
  if (!(count > 0)) return null;
  const full = `含 ${formatNumber(count)} 条旧记录按当前价格估算`;
  return (
    <span className="ml-1 text-muted" data-testid="ai-channel-legacy-cost" title={full}>
      <span className="lg:whitespace-nowrap">含 {formatNumber(count)} 条旧记录</span>
      <span className="lg:sr-only">按当前价格估算</span>
    </span>
  );
}

const channelColumns: ChannelColumn[] = [
  {
    header: '渠道',
    meta: { mobileLabel: '渠道' },
    cell: ({ row }) => (
      <span className="block max-w-[180px] truncate text-label font-semibold text-text">
        {row.original.channel || '未记录渠道'}
      </span>
    ),
  },
  {
    header: '模型',
    meta: { mobileLabel: '模型' },
    cell: ({ row }) => (
      <div className="min-w-0">
        <div className="truncate font-mono text-meta text-text-soft">
          {row.original.model || '—'}
        </div>
        <div className="text-meta text-dim">{row.original.modelType || '—'}</div>
      </div>
    ),
  },
  {
    header: '请求',
    meta: { mobileLabel: '请求', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text num">
        {formatNumber(row.original.requests)}
      </span>
    ),
  },
  {
    header: '输入',
    meta: { mobileLabel: '输入', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text-soft num">
        {formatCompact(row.original.billableInputTokens)}
      </span>
    ),
  },
  {
    header: '输出',
    meta: { mobileLabel: '输出', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text-soft num">
        {formatCompact(row.original.outputTokens)}
      </span>
    ),
  },
  {
    header: '缓存读',
    meta: { mobileLabel: '缓存读', align: 'right', hideOnMobile: true },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text-soft num">
        {formatCompact(row.original.cacheReadTokens)}
      </span>
    ),
  },
  {
    header: '缓存写',
    meta: { mobileLabel: '缓存写', align: 'right', hideOnMobile: true },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text-soft num">
        {formatCompact(row.original.cacheWriteTokens)}
      </span>
    ),
  },
  {
    header: '预估费用',
    meta: { mobileLabel: '预估费用', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text-soft num">
        {formatCost(row.original.estimatedCost)}
        {row.original.costPartial ? <span className="ml-1 text-warn">下限</span> : null}
        <LegacyCostNote count={row.original.legacyCostRequests} />
      </span>
    ),
  },
  {
    header: '失败',
    meta: { mobileLabel: '失败', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-danger num">
        {formatNumber(row.original.errors)}
      </span>
    ),
  },
  {
    header: '平均首字',
    meta: { mobileLabel: '平均首字', align: 'right', hideOnMobile: true },
    cell: ({ row }) => (
      <span className="whitespace-nowrap font-mono text-meta text-muted num">
        {formatMs(row.original.avgFirstByteMs)}
      </span>
    ),
  },
  {
    header: '流式占比',
    meta: { mobileLabel: '流式占比', align: 'right', hideOnMobile: true },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-muted num">
        {formatPercent(streamRatio(row.original) * 100)}
      </span>
    ),
  },
];

function ChannelSelect({
  channels,
  value,
  onChange,
}: {
  channels: AiChannel[];
  value: string;
  onChange: (value: string) => void;
}) {
  const options = React.useMemo(() => {
    const seen = new Set<string>();
    const result: { value: string; label: string }[] = [];
    for (const channel of channels) {
      const key = channelKey(channel);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({
        value: key,
        label: `${channel.channel || '未记录渠道'} · ${channel.model || '（未记录模型）'}`,
      });
    }
    return result;
  }, [channels]);

  return (
    <Select
      value={value || '__all__'}
      onValueChange={(next) => onChange(next === '__all__' ? '' : next)}
    >
      <SelectTrigger aria-label="筛选渠道与模型" className="min-w-[180px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="__all__">全部渠道 · 全部模型</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function AiChannelsTable({ channels }: { channels: AiChannel[] }) {
  const [selected, setSelected] = React.useState('');
  const effective = channels.some((channel) => channelKey(channel) === selected) ? selected : '';
  const filtered = effective
    ? channels.filter((channel) => channelKey(channel) === effective)
    : channels;
  const visible = filtered.slice(0, 12);

  return (
    <SectionPanel
      title="渠道与模型明细"
      meta={`${channels.length} 组 / 筛选后 ${filtered.length} / ${channels.length}`}
      actions={<ChannelSelect channels={channels} value={effective} onChange={setSelected} />}
    >
      <DataTable
        columns={channelColumns}
        data={visible}
        getRowId={(row) => `${row.channel}-${row.model}`}
        empty={<span className="text-meta text-muted">当前范围没有可归属的渠道与模型。</span>}
        ariaLabel="AI 渠道与模型明细"
        caption="AI 渠道与模型明细，包含请求、Token、费用、失败与流式占比"
        testId="ai-channels-table"
      />
      <p className="mt-2 text-meta text-muted">
        默认显示前 12 组；筛选只影响当前表格，不重新请求数据。未归属请求不进入渠道明细。
      </p>
    </SectionPanel>
  );
}
