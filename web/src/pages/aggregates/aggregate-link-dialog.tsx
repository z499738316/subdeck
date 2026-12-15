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
import { NativeSelect } from '@/components/ui/input';
import { CopyButton, ProtectedCopyButton } from '@/components/common/copy-button';
import { AggregateContentCacheSection } from './aggregate-content-cache';
import { AggregateContentQualitySection } from './aggregate-content-quality';
import { DEFAULT_LINK_FORMAT_ID, orderLinkFormats } from './link-format';
import { Alert, InlineNote } from './ui-bits';
import { useAggregateLinkCopy } from './use-aggregate-link-copy';
import { usePreviewTask } from './use-preview-task';

const RULE_FORMATS = [
  { value: 'mihomo-text', label: 'mihomo text' },
  { value: 'mihomo-yaml', label: 'mihomo YAML' },
  { value: 'sing-box', label: 'sing-box' },
  { value: 'adguard', label: 'AdGuard' },
];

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
          <SubstorePreview aggregate={aggregate} />
          <AggregateContentQualitySection aggregate={aggregate} formats={ordered} />
          <AggregateContentCacheSection aggregate={aggregate} formats={ordered} />
        </>
      )}
    </div>
  );
}

function RulePreviewControls({
  format,
  onFormatChange,
  strategy,
  onStrategyChange,
}: {
  format: string;
  onFormatChange: (value: string) => void;
  strategy: string;
  onStrategyChange: (value: string) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="flex flex-col gap-1 text-label">
        输出格式
        <NativeSelect value={format} onChange={(event) => onFormatChange(event.target.value)}>
          {RULE_FORMATS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </NativeSelect>
      </label>
      <label htmlFor="aggregate-merge-strategy" className="flex flex-col gap-1 text-label">
        合并策略
        <NativeSelect
          id="aggregate-merge-strategy"
          value={strategy}
          onChange={(event) => onStrategyChange(event.target.value)}
        >
          <option value="merge">合并</option>
          <option value="dedupe">去重</option>
        </NativeSelect>
      </label>
    </div>
  );
}

function RulesPreview({ aggregate }: { aggregate: Aggregate }) {
  const [format, setFormat] = React.useState('mihomo-text');
  const [strategy, setStrategy] = React.useState('merge');
  const previewTask = usePreviewTask<RuleFormatPreviewResponse['data']>(
    `${aggregate.id}|${format}|${strategy}`,
  );
  const run = () =>
    previewTask.run(async () => {
      const response = await api.ruleFormatPreview({
        aggregateId: aggregate.id,
        format: format as 'mihomo-text' | 'mihomo-yaml' | 'sing-box' | 'adguard',
        strategy,
      });
      return response.data;
    });
  const error = previewTask.error ? aggregateErrorDescription(previewTask.error, 'preview') : '';
  const result = previewTask.result;
  const skipped = Number(result?.stats?.skipped) || 0;
  return (
    <div className="flex flex-col gap-3">
      <RulePreviewControls
        format={format}
        onFormatChange={setFormat}
        strategy={strategy}
        onStrategyChange={setStrategy}
      />
      <div>
        <Button variant="secondary" size="sm" loading={previewTask.busy} onClick={() => void run()}>
          生成预览
        </Button>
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
      {result ? (
        <>
          <pre className="max-h-64 overflow-auto rounded-sm border border-border-soft bg-code-bg p-3 font-mono text-meta">
            {String(result.content || '(空)')}
          </pre>
          <div className="flex items-center justify-between gap-2">
            <span className="text-meta text-muted">
              格式 {String(result.format || format)} · 转换 {String(result.stats?.converted ?? '—')}{' '}
              条{skipped > 0 ? ` · 跳过 ${skipped} 条` : ''}
            </span>
            <CopyButton getValue={() => String(result.content || '')} label="复制内容" />
          </div>
        </>
      ) : null}
      {!previewTask.busy && !error && !result ? <InlineNote>还没有预览结果。</InlineNote> : null}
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
