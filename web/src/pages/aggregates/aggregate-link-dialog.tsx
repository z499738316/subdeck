import * as React from 'react';
import type { Aggregate, RuleFormat } from '@/pages/aggregates/aggregate-types';
import type { RuleFormatPreviewResponse } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { aggregateErrorDescription, mapAggregateWarnings } from '@/lib/aggregate-error-copy';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/common/loading-state';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import {
  AdguardStrategyField,
  RuleFormatResult,
  RuleFormatTabs,
} from '@/pages/resources/rule-format-preview';
import {
  DEFAULT_ADGUARD_STRATEGY,
  normalizeAdguardStrategy,
  ruleFormatBaseName,
  type RuleFormatId,
} from '@/pages/resources/rule-format-preview-model';
import { AggregateContentCacheSection } from './aggregate-content-cache';
import { AggregateContentQualitySection } from './aggregate-content-quality';
import { AggregateSpeedTestSection } from './aggregate-speed-test';
import { FullConfigLinks } from './full-config-links';
import { DEFAULT_LINK_FORMAT_ID, orderLinkFormats } from './link-format';
import { Alert, InlineNote } from './ui-bits';
import { useAggregateLinkCopy } from './use-aggregate-link-copy';
import { usePreviewTask } from './use-preview-task';

function FormatRow({
  aggregate,
  format,
  options,
}: {
  aggregate: Aggregate;
  format: RuleFormat;
  options: Record<string, boolean>;
}) {
  const copy = useAggregateLinkCopy(aggregate, {
    request: { format: format.id, ...options },
  });
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-body font-medium text-text">{format.label}</span>
          {format.id === DEFAULT_LINK_FORMAT_ID ? (
            <span className="text-meta text-accent">默认</span>
          ) : null}
        </div>
        <div className="break-all font-mono text-meta text-muted">
          {aggregate.publicPath || '暂无公开路径'}
        </div>
        <div className="text-meta text-dim">{format.description}</div>
      </div>
      <ProtectedCopyButton
        copy={copy}
        objectLabel={format.label}
        protectedLabel="复制链接"
        publicLabel="复制链接"
        variant="secondary"
      />
    </div>
  );
}

function FormatRows({
  aggregate,
  formats,
  options,
}: {
  aggregate: Aggregate;
  formats: RuleFormat[];
  options: Record<string, boolean>;
}) {
  return (
    <div className="flex flex-col gap-1">
      {formats.map((format) => (
        <FormatRow key={format.id} aggregate={aggregate} format={format} options={options} />
      ))}
    </div>
  );
}

type SubstoreOptions = {
  includeUnsupportedProxy: boolean;
  prettyYaml: boolean;
  noFlow: boolean;
};

function SubstoreOptionToggles({
  options,
  onChange,
}: {
  options: SubstoreOptions;
  onChange: (next: SubstoreOptions) => void;
}) {
  return (
    <div
      role="group"
      aria-label="格式选项"
      className="flex flex-wrap gap-3 text-meta text-text-soft"
    >
      {(
        [
          ['includeUnsupportedProxy', '含不支持的协议'],
          ['prettyYaml', '更易读的 YAML'],
          ['noFlow', '不查询订阅流量'],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="flex min-h-10 items-center gap-1.5">
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-accent-fill)]"
            checked={options[key]}
            onChange={(event) => onChange({ ...options, [key]: event.target.checked })}
          />
          {label}
        </label>
      ))}
    </div>
  );
}

function PreviewWarnings({ warnings }: { warnings: string[] }) {
  if (!warnings.length) return null;
  return (
    <Alert tone="warn" title="生成警告">
      <ul className="list-disc pl-4">
        {warnings.map((warning, index) => (
          <li key={`${warning}-${index}`} className="break-words">
            {warning}
          </li>
        ))}
      </ul>
    </Alert>
  );
}

function SubstorePreview({ aggregate }: { aggregate: Aggregate }) {
  const previewTask = usePreviewTask<{ content: string; warnings: string[] }>(
    `${aggregate.id}|${aggregate.revision}|${aggregate.slug}`,
  );
  const runPreview = () =>
    previewTask.run(async () => {
      const result = await api.previewAggregate({
        kind: aggregate.kind,
        name: aggregate.name,
        slug: aggregate.slug,
        subscriptions: aggregate.subscriptions,
        config: aggregate.config,
      });
      const warnings = Array.isArray(result.data.warnings)
        ? mapAggregateWarnings(result.data.warnings)
        : [];
      return { content: String(result.data.content || '(空)'), warnings };
    });
  const error = previewTask.error ? aggregateErrorDescription(previewTask.error, 'preview') : '';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          loading={previewTask.busy}
          onClick={() => void runPreview()}
        >
          预览默认输出
        </Button>
        <InlineNote>预览不包含 token；复制含 token 链接需二次确认。</InlineNote>
      </div>
      {previewTask.busy ? (
        <p role="status" className="text-meta text-muted">
          正在生成预览…
        </p>
      ) : null}
      {error ? (
        <Alert tone="danger" title="预览失败">
          {error}
        </Alert>
      ) : null}
      {previewTask.result ? (
        <>
          <PreviewWarnings warnings={previewTask.result.warnings} />
          <pre className="max-h-64 overflow-auto rounded-sm border border-border-soft bg-code-bg p-3 font-mono text-meta">
            {previewTask.result.content}
          </pre>
        </>
      ) : null}
      {!previewTask.busy && !error && !previewTask.result ? (
        <InlineNote>还没有预览结果。</InlineNote>
      ) : null}
    </div>
  );
}

function SubstoreFormats({ aggregate, formats }: { aggregate: Aggregate; formats: RuleFormat[] }) {
  const [options, setOptions] = React.useState<SubstoreOptions>({
    includeUnsupportedProxy: false,
    prettyYaml: false,
    noFlow: false,
  });
  const ordered = orderLinkFormats(formats);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-body text-muted">所有格式由订阅引擎原样输出，不注入规则或代理组。</p>
      {aggregate.enabled ? null : (
        <Alert tone="warn" title="聚合停用">
          公开链接暂时不可用，启用后恢复。
        </Alert>
      )}
      {ordered.length === 0 ? (
        <InlineNote>格式列表未加载，请关闭后刷新聚合列表。</InlineNote>
      ) : (
        <>
          <SubstoreOptionToggles options={options} onChange={setOptions} />
          <FormatRows aggregate={aggregate} formats={ordered} options={options} />
          <FullConfigLinks aggregate={aggregate} />
          <SubstorePreview aggregate={aggregate} />
          <AggregateContentQualitySection aggregate={aggregate} formats={ordered} />
          <AggregateSpeedTestSection aggregate={aggregate} />
          <AggregateContentCacheSection aggregate={aggregate} formats={ordered} />
        </>
      )}
    </div>
  );
}

const PREVIEW_DEBOUNCE_MS = 300;

type RulePreviewParams = Parameters<typeof api.ruleFormatPreview>[0];

function useAutoRulesPreview(
  triggerRef: React.RefObject<string | null>,
  trigger: string,
  strategy: string,
  runPreview: () => Promise<void>,
) {
  React.useEffect(() => {
    const immediate = triggerRef.current !== trigger;
    triggerRef.current = trigger;
    if (immediate) {
      void runPreview();
      return;
    }
    const timer = window.setTimeout(() => void runPreview(), PREVIEW_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [trigger, strategy, runPreview, triggerRef]);
}

function useRulesPreview(aggregate: Aggregate, format: RuleFormatId, strategy: string) {
  const normalizedStrategy = normalizeAdguardStrategy(strategy);
  const previewTask = usePreviewTask<RuleFormatPreviewResponse['data']>(
    `${aggregate.id}|${aggregate.revision}|${aggregate.slug}|${format}|${
      format === 'adguard' ? normalizedStrategy : ''
    }`,
  );
  const { run } = previewTask;
  const runPreview = React.useCallback(() => {
    const params: RulePreviewParams =
      format === 'adguard'
        ? { aggregateId: aggregate.id, format, strategy: normalizedStrategy }
        : { aggregateId: aggregate.id, format };
    return run(async () => (await api.ruleFormatPreview(params)).data);
  }, [aggregate.id, format, normalizedStrategy, run]);
  const triggerRef = React.useRef<string | null>(null);
  useAutoRulesPreview(
    triggerRef,
    `${aggregate.id}|${aggregate.revision}|${format}`,
    strategy,
    runPreview,
  );
  return { previewTask, normalizedStrategy, runPreview };
}

function RulesPreview({ aggregate }: { aggregate: Aggregate }) {
  const [format, setFormat] = React.useState<RuleFormatId>('adguard');
  const [strategy, setStrategy] = React.useState(DEFAULT_ADGUARD_STRATEGY);
  const { previewTask, normalizedStrategy, runPreview } = useRulesPreview(
    aggregate,
    format,
    strategy,
  );
  const error = previewTask.error ? aggregateErrorDescription(previewTask.error, 'preview') : '';
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <RuleFormatTabs value={format} onValueChange={setFormat} />
      {format === 'adguard' ? (
        <AdguardStrategyField value={strategy} onChange={setStrategy} />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          loading={previewTask.busy}
          loadingLabel="生成中…"
          onClick={() => void runPreview()}
        >
          重新生成
        </Button>
      </div>
      {previewTask.busy ? <LoadingState variant="table" rows={6} label="正在生成预览" /> : null}
      {error ? (
        <Alert tone="danger" title="预览失败">
          {error}
        </Alert>
      ) : null}
      {previewTask.result ? (
        <RuleFormatResult
          data={previewTask.result}
          format={format}
          baseName={ruleFormatBaseName(aggregate.slug, aggregate.name, 'aggregate')}
          fallbackBase="aggregate"
          fallbackStrategy={normalizedStrategy}
          busy={previewTask.busy}
          scope="aggregate"
        />
      ) : null}
      {!previewTask.busy && !error && !previewTask.result ? (
        <InlineNote>还没有预览结果。</InlineNote>
      ) : null}
    </div>
  );
}

function FixedLink({ aggregate }: { aggregate: Aggregate }) {
  const copy = useAggregateLinkCopy(aggregate);
  return (
    <div className="flex flex-col gap-3">
      <InlineNote>该类型只有固定公开链接，可直接复制或交给客户端使用。</InlineNote>
      <div className="break-all rounded-sm border border-border-soft bg-surface-sunken p-3 font-mono text-body">
        {aggregate.publicPath || '暂无公开路径'}
      </div>
      <div>
        <ProtectedCopyButton
          copy={copy}
          protectedLabel="复制链接"
          publicLabel="复制链接"
          variant="secondary"
        />
      </div>
    </div>
  );
}

function FooterCopy({ aggregate }: { aggregate: Aggregate }) {
  const copy = useAggregateLinkCopy(aggregate);
  return (
    <ProtectedCopyButton
      copy={copy}
      protectedLabel="复制受保护链接"
      publicLabel="复制公开地址（不含密钥）"
      variant="primary"
    />
  );
}

export function AggregateLinkDialog({
  open,
  onOpenChange,
  aggregate,
  formats,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregate: Aggregate | null;
  formats: RuleFormat[];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-w-[1080px]" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{aggregate?.kind === 'rules' ? '规则格式预览' : '订阅链接'}</DialogTitle>
          <DialogDescription>{aggregate?.name}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {aggregate?.kind === 'substore' ? (
            <SubstoreFormats aggregate={aggregate} formats={formats} />
          ) : aggregate?.kind === 'rules' ? (
            <RulesPreview aggregate={aggregate} />
          ) : aggregate ? (
            <FixedLink aggregate={aggregate} />
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          {aggregate ? <FooterCopy aggregate={aggregate} /> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
