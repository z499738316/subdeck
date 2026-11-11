import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CodeEditor } from '@/components/common/code-editor';
import { CopyButton } from '@/components/common/copy-button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { resourceSecretKey, secretVault } from '@/lib/secret-vault';
import {
  downloadText,
  extensionForRuleFormat,
  filenameFromPath,
  publicAbsoluteUrl,
} from './editor/editor-utils';

type RuleFormatId = 'mihomo-text' | 'mihomo-yaml' | 'sing-box' | 'adguard';

interface RulePreview {
  format?: string;
  contentType?: string;
  content?: string;
  skipped?: { line?: string; type?: string; reason?: string; source?: string }[];
  stats?: { converted?: number; skipped?: number; total?: number };
}

const FORMATS: { id: RuleFormatId; label: string }[] = [
  { id: 'mihomo-text', label: 'mihomo 文本' },
  { id: 'mihomo-yaml', label: 'mihomo YAML' },
  { id: 'sing-box', label: 'sing-box' },
  { id: 'adguard', label: 'AdGuard DNS' },
];

function formatPublicPath(resource: ResourceDetail, format: RuleFormatId): string | null {
  if (format === 'mihomo-yaml') return null;
  if (format === 'sing-box') return `/rules/proxy/${resource.slug}.sing-box.json`;
  if (format === 'adguard') return `/rules/proxy/${resource.slug}.adguard.txt`;
  return resource.publicPath;
}

function languageFor(format: RuleFormatId): 'json' | 'yaml' | 'text' {
  if (format === 'sing-box') return 'json';
  if (format === 'mihomo-yaml') return 'yaml';
  return 'text';
}

function appendStrategy(path: string, format: RuleFormatId, strategy: string): string {
  if (format !== 'adguard' || !strategy.trim()) return path;
  return `${path}${path.includes('?') ? '&' : '?'}strategy=${encodeURIComponent(strategy.trim())}`;
}

export function RuleFormatDialog({
  open,
  onOpenChange,
  resource,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  resource: ResourceDetail;
}) {
  const [format, setFormat] = React.useState<RuleFormatId>('mihomo-text');
  const [strategy, setStrategy] = React.useState('REJECT');
  const preview = useQuery({
    queryKey: ['rule-format-preview', resource.id, format, format === 'adguard' ? strategy : ''],
    queryFn: () =>
      api.ruleFormatPreview({
        resourceId: resource.id,
        format,
        strategy: format === 'adguard' ? strategy : undefined,
      }),
    enabled: open,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" data-testid="dialog-rule-format">
        <DialogHeader>
          <DialogTitle>规则格式预览</DialogTitle>
          <DialogDescription>
            预览公开转换结果；mihomo YAML 没有独立公开链接，其余格式可直接复制。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-col gap-3">
          <FormatOptions
            format={format}
            onFormat={setFormat}
            strategy={strategy}
            onStrategy={setStrategy}
            enabled={resource.enabled}
          />
          <PreviewBody preview={preview} format={format} resource={resource} />
        </DialogBody>
        <DialogFooter>
          <PublicLinkActions resource={resource} format={format} strategy={strategy} />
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
      <Tabs value={format} onValueChange={(value) => onFormat(value as RuleFormatId)}>
        <TabsList aria-label="规则格式">
          {FORMATS.map((item) => (
            <TabsTrigger key={item.id} value={item.id}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {enabled ? null : (
        <p className="rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-meta text-warn">
          资源已停用，公开链接会返回 404；预览和下载仍可用。
        </p>
      )}
      {format === 'adguard' ? (
        <FormField label="AdGuard 策略" hint="默认 REJECT，可填 REFUSED 或自定义策略。">
          <Input
            value={strategy}
            maxLength={80}
            onChange={(event) => onStrategy(event.target.value)}
            data-testid="field-adguard-strategy"
          />
        </FormField>
      ) : null}
    </>
  );
}

function PublicLinkActions({
  resource,
  format,
  strategy,
}: {
  resource: ResourceDetail;
  format: RuleFormatId;
  strategy: string;
}) {
  const path = formatPublicPath(resource, format);
  const publicPath = path ? appendStrategy(path, format, strategy) : null;
  return (
    <div className="mr-auto flex flex-wrap gap-1.5">
      {publicPath ? (
        <>
          <CopyButton
            value={publicAbsoluteUrl(publicPath)}
            label="复制链接"
            objectLabel="规则格式链接"
            variant="secondary"
          />
          <CopyButton
            getValue={() => {
              const token = secretVault.get(resourceSecretKey(resource.id));
              if (!token) return null;
              const url = publicAbsoluteUrl(publicPath);
              return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
            }}
            label="复制受保护链接"
            protectedLink
            objectLabel="规则格式受保护链接"
            variant="secondary"
          />
        </>
      ) : (
        <span className="self-center text-meta text-muted">该格式没有独立公开链接</span>
      )}
    </div>
  );
}

function PreviewBody({
  preview,
  format,
  resource,
}: {
  preview: ReturnType<typeof useQuery<Awaited<ReturnType<typeof api.ruleFormatPreview>>>>;
  format: RuleFormatId;
  resource: ResourceDetail;
}) {
  if (preview.isPending) return <LoadingState variant="table" rows={8} />;
  if (preview.isError)
    return <ErrorState error={preview.error} compact onRetry={() => void preview.refetch()} />;
  const data = preview.data as RulePreview;
  const content = data.content || '';
  const ext = extensionForRuleFormat(format);
  return (
    <>
      <PreviewStats data={data} />
      {content ? (
        <div className="flex min-h-[260px] flex-1 flex-col gap-2">
          <CodeEditor
            language={languageFor(format)}
            value={content}
            readOnly
            height="min(46dvh, 440px)"
            ariaLabel={`${format} 预览`}
          />
          <div className="flex flex-wrap gap-1.5">
            <CopyButton value={content} label="复制内容" variant="secondary" />
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                downloadText(filenameFromPath(resource.publicPath, `rules.${ext}`), content)
              }
            >
              <Download aria-hidden className="size-3.5" />
              下载 {ext}
            </Button>
          </div>
        </div>
      ) : (
        <EmptyState compact title="转换结果为空" description="当前资源没有可转换的规则行。" />
      )}
      <SkippedList skipped={data.skipped} />
    </>
  );
}

function PreviewStats({ data }: { data: RulePreview }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-meta">
      <span className="rounded-xs border border-border-soft bg-surface-sunken px-2 py-1 text-text-soft">
        已转换 <strong className="font-mono text-text">{data.stats?.converted ?? 0}</strong>
      </span>
      <span className="rounded-xs border border-border-soft bg-surface-sunken px-2 py-1 text-text-soft">
        跳过 <strong className="font-mono text-text">{data.stats?.skipped ?? 0}</strong>
      </span>
      <span className="rounded-xs border border-border-soft bg-surface-sunken px-2 py-1 text-muted">
        总计 {data.stats?.total ?? 0}
      </span>
      {data.contentType ? <span className="text-dim">{data.contentType}</span> : null}
    </div>
  );
}

function SkippedList({ skipped }: { skipped?: RulePreview['skipped'] }) {
  if (!skipped?.length) return null;
  return (
    <div className="rounded-sm border border-warn/40 bg-warn-soft">
      <div className="border-b border-warn/30 px-3 py-1.5 text-meta font-medium text-warn">
        跳过行{' '}
        {skipped.length > 200 ? `（显示前 200 / 共 ${skipped.length}）` : `（${skipped.length}）`}
      </div>
      <ul className="max-h-32 overflow-y-auto px-3 py-1.5 font-mono text-meta text-text-soft">
        {skipped.slice(0, 200).map((item, index) => (
          <li key={`${item.line ?? index}-${index}`} className="truncate">
            {item.reason || '无法转换'}
            {item.source ? ` · ${item.source}` : ''}
            {item.line ? ` · ${item.line}` : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}
