import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { ResourceView } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { aggregateErrorDescription } from '@/lib/aggregate-error-copy';
import { queryKeys } from '@/lib/query-keys';
import { AdguardStrategyField, RuleFormatResult, RuleFormatTabs } from './rule-format-preview';
import {
  DEFAULT_ADGUARD_STRATEGY,
  normalizeAdguardStrategy,
  ruleFormatBaseName,
  type RuleFormatId,
} from './rule-format-preview-model';

export function RuleFormatDialog({
  open,
  onOpenChange,
  resource,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  resource: ResourceView;
}) {
  const [format, setFormat] = React.useState<RuleFormatId>('mihomo-text');
  const [strategy, setStrategy] = React.useState(DEFAULT_ADGUARD_STRATEGY);
  const normalizedStrategy = normalizeAdguardStrategy(strategy);
  const requestStrategy = format === 'adguard' ? normalizedStrategy : undefined;
  const preview = useQuery({
    queryKey: queryKeys.ruleFormatPreview({
      resourceId: resource.id,
      format,
      strategy: format === 'adguard' ? strategy : '',
    }),
    queryFn: () =>
      api.ruleFormatPreview({
        resourceId: resource.id,
        format,
        ...(requestStrategy ? { strategy: requestStrategy } : {}),
      }),
    enabled: open,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="max-w-[1080px]" data-testid="dialog-rule-format">
        <DialogHeader>
          <DialogTitle>规则格式预览</DialogTitle>
          <DialogDescription>
            预览转换结果；资源不提供公开链接，发布请在聚合页创建。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex min-h-0 min-w-0 flex-col gap-3">
          <FormatOptions
            format={format}
            onFormat={setFormat}
            strategy={strategy}
            onStrategy={setStrategy}
            enabled={resource.enabled === true}
          />
          <PreviewBody
            preview={preview}
            format={format}
            resource={resource}
            normalizedStrategy={normalizedStrategy}
          />
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FormatOptions({
  format,
  onFormat,
  strategy,
  onStrategy,
  enabled,
}: {
  format: RuleFormatId;
  onFormat: (format: RuleFormatId) => void;
  strategy: string;
  onStrategy: (strategy: string) => void;
  enabled: boolean;
}) {
  return (
    <>
      <RuleFormatTabs value={format} onValueChange={onFormat} ariaLabel="规则格式" />
      {enabled ? null : (
        <p className="rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-meta text-warn">
          资源停用；预览和下载仍可用。
        </p>
      )}
      {format === 'adguard' ? (
        <AdguardStrategyField value={strategy} onChange={onStrategy} />
      ) : null}
    </>
  );
}

function PreviewBody({
  preview,
  format,
  resource,
  normalizedStrategy,
}: {
  preview: ReturnType<typeof useQuery<Awaited<ReturnType<typeof api.ruleFormatPreview>>>>;
  format: RuleFormatId;
  resource: ResourceView;
  normalizedStrategy: string;
}) {
  if (preview.isPending) return <LoadingState variant="table" rows={6} label="正在生成预览" />;
  if (preview.isError) {
    return (
      <ErrorState
        title="预览失败"
        message={aggregateErrorDescription(preview.error, 'preview')}
        compact
        onRetry={() => void preview.refetch()}
      />
    );
  }
  const data = preview.data.data;
  return (
    <RuleFormatResult
      data={data}
      format={format}
      baseName={ruleFormatBaseName(resource.slug, resource.name, 'resource')}
      fallbackBase="resource"
      fallbackStrategy={normalizedStrategy}
      scope="resource"
    />
  );
}
