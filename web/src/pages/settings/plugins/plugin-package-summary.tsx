import type { ReactNode } from 'react';
import { formatBytes } from '@/lib/format';
import type { ManifestSummary } from './plugin-model';

function SummaryField({
  label,
  children,
  mono,
}: {
  label: string;
  children: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-hint text-dim">{label}</dt>
      <dd
        className={
          mono
            ? 'break-all font-mono text-meta text-text-soft'
            : 'break-words text-meta text-text-soft'
        }
      >
        {children}
      </dd>
    </div>
  );
}

function SourceSizeValue({ summary }: { summary: ManifestSummary }) {
  if (summary.sourceBytes === undefined) return <span>—</span>;
  return (
    <span className={summary.sourceTooLarge ? 'text-danger' : undefined}>
      {formatBytes(summary.sourceBytes)}
      {summary.sourceTooLarge ? ' · 超过 256 KiB 上限' : ''}
    </span>
  );
}

export function PluginPackageSummary({ summary }: { summary: ManifestSummary }) {
  return (
    <div
      data-testid="plugin-package-summary"
      className="rounded-md border border-border-soft bg-surface p-4"
    >
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 min-[720px]:grid-cols-2">
        <SummaryField label="名称">{summary.name}</SummaryField>
        <SummaryField label="插件 ID" mono>
          {summary.id}
        </SummaryField>
        <SummaryField label="版本" mono>
          {summary.version}
        </SummaryField>
        <SummaryField label="扩展点">
          <span className="block truncate" title={summary.hookTitle ?? summary.hookText}>
            {summary.hookText}
          </span>
        </SummaryField>
        <SummaryField label="源码大小">
          <SourceSizeValue summary={summary} />
        </SummaryField>
      </dl>
      {summary.description ? (
        <div className="mt-3 flex min-w-0 flex-col gap-0.5">
          <span className="text-hint text-dim">描述</span>
          <p
            className="line-clamp-2 break-words text-meta text-text-soft"
            title={summary.description}
          >
            {summary.description}
          </p>
        </div>
      ) : null}
    </div>
  );
}
