import type { ReactNode } from 'react';
import { Archive } from 'lucide-react';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { SectionPanel } from '@/components/common/section-panel';
import { Alert } from './ui-bits';
import { aiLegacyInfo, aiLegacySummary, type AiLegacyInfo } from './ai-aggregate-model';

function LegacyRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-3">
      <dt className="text-meta text-muted">{label}</dt>
      <dd className="min-w-0 text-body text-text-soft">{children}</dd>
    </div>
  );
}

function LegacyRows({ info }: { info: AiLegacyInfo }) {
  return (
    <dl className="flex flex-col gap-2">
      <LegacyRow label="旧策略">{info.strategyLabel}</LegacyRow>
      <LegacyRow label="旧成员">{info.members} 个资源</LegacyRow>
      <LegacyRow label="旧权重">{info.weightsText}</LegacyRow>
      {info.failoverOff ? (
        <LegacyRow label="故障转移">旧故障转移关闭已忽略；两种模式都带故障转移。</LegacyRow>
      ) : null}
    </dl>
  );
}

/** 旧配置只读块：仅 existing.config 含旧键时显示，默认折叠，不显示内部 id/token。 */
export function AiLegacyNote({
  existing,
  hasTargets,
}: {
  existing: Aggregate;
  hasTargets: boolean;
}) {
  const info = aiLegacyInfo(existing.config);
  if (!info.present) return null;
  return (
    <SectionPanel
      radius="md"
      data-testid="ai-legacy-note"
      title={
        <span className="inline-flex items-center gap-2">
          <Archive aria-hidden className="size-4 text-muted" />
          旧版配置（只读）
        </span>
      }
      meta={aiLegacySummary(info)}
    >
      <div className="flex flex-col gap-3">
        {hasTargets ? null : <Alert tone="warn" title="旧配置未生成可用目标，请添加目标后保存。" />}
        <details className="flex flex-col gap-2">
          <summary className="cursor-pointer text-label text-muted">展开旧字段</summary>
          <div className="mt-3 flex flex-col gap-2">
            <LegacyRows info={info} />
            <p className="text-meta text-muted">新保存只写模式与目标；旧字段不再参与路由。</p>
          </div>
        </details>
      </div>
    </SectionPanel>
  );
}
