import { EmptyState } from '@/components/common/empty-state';
import { StatusLamp } from '@/components/common/status-lamp';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatDateTime, formatDuration, formatNumber } from '@/lib/format';
import type { BookSourceDetail, BookSourceHistoryEntry } from './types';
import { statusTone } from './types';

export function BookSourceDetailTabs({ item }: { item: BookSourceDetail }) {
  return (
    <Tabs defaultValue="overview">
      <TabsList aria-label="书源详情分区">
        <TabsTrigger value="overview">概览</TabsTrigger>
        <TabsTrigger value="history">历史 {item.history?.length ?? 0}</TabsTrigger>
      </TabsList>
      <TabsContent value="overview">
        <DetailOverview item={item} />
      </TabsContent>
      <TabsContent value="history">
        <DetailHistory history={item.history} />
      </TabsContent>
    </Tabs>
  );
}

function DetailOverview({ item }: { item: BookSourceDetail }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-border-soft bg-surface-sunken p-2.5 text-meta">
        <StatusLamp status={statusTone(item.status)} label={item.statusLabel || item.status} />
        <span className="font-mono text-body text-text">{item.name}</span>
        <span className="text-muted">{item.host || '—'}</span>
        {item.expired ? <span className="text-warn">结果已过期</span> : null}
        {item.disabled ? <span className="text-muted">停用，不参与体检</span> : null}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-sm border border-border-soft bg-surface p-3 text-meta sm:grid-cols-3">
        <Field label="原因" value={item.reasonLabel || item.reasonCode || '—'} />
        <Field label="探测级别" value={item.probeLevel || '—'} />
        <Field label="耗时" value={formatDuration((item.elapsedMs ?? 0) / 1000)} />
        <Field label="L1 HTTP" value={String(item.httpStatusL1 || '—')} />
        <Field label="L2 HTTP" value={String(item.httpStatusL2 || '—')} />
        <Field label="重定向" value={formatNumber(item.redirects ?? 0)} />
        <Field label="最近检查" value={formatDateTime(item.checkedAt)} />
        <Field label="触发来源" value={item.trigger || '—'} />
        <Field label="分组" value={item.group || '—'} />
      </dl>
      {item.collections?.length ? (
        <p className="truncate text-meta text-muted">
          所属合集：
          {item.collections.map((collection) => collection.name || `#${collection.id}`).join('、')}
        </p>
      ) : null}
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-dim">{label}</dt>
      <dd className="truncate text-text-soft" title={value}>
        {value}
      </dd>
    </div>
  );
}

function DetailHistory({ history }: { history?: BookSourceHistoryEntry[] }) {
  if (!history?.length) return <EmptyState compact title="暂无体检历史" />;
  return (
    <div className="max-h-[42dvh] overflow-auto rounded-sm border border-border-soft">
      <table className="w-full min-w-[560px] text-meta">
        <thead className="sticky top-0 bg-surface-sunken text-left text-muted">
          <tr>
            <th className="px-2 py-1.5 font-medium">时间</th>
            <th className="px-2 py-1.5 font-medium">状态</th>
            <th className="px-2 py-1.5 font-medium">原因</th>
            <th className="px-2 py-1.5 font-medium">HTTP</th>
            <th className="px-2 py-1.5 font-medium">耗时</th>
            <th className="px-2 py-1.5 font-medium">触发</th>
          </tr>
        </thead>
        <tbody>
          {history.map((entry) => (
            <tr key={entry.id} className="border-t border-border-soft">
              <td className="px-2 py-1.5 text-text-soft">{formatDateTime(entry.checkedAt)}</td>
              <td className="px-2 py-1.5">
                <StatusLamp
                  status={statusTone(entry.status ?? '')}
                  label={entry.statusLabel || entry.status || '未知'}
                />
              </td>
              <td className="max-w-[200px] truncate px-2 py-1.5 text-muted">
                {entry.reasonLabel || entry.reasonCode || '—'}
              </td>
              <td className="px-2 py-1.5 font-mono text-text-soft">
                {entry.httpStatusL1 || 0}/{entry.httpStatusL2 || 0}
              </td>
              <td className="px-2 py-1.5 font-mono text-text-soft">
                {formatNumber(entry.elapsedMs ?? 0)}ms
              </td>
              <td className="px-2 py-1.5 text-muted">{entry.trigger || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
