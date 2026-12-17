import * as React from 'react';
import { Download } from 'lucide-react';
import type { RuleFormatPreviewResponse } from '@/lib/contracts/generated';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LazyCodeEditor } from '@/components/common/lazy-code-editor';
import { CopyButton } from '@/components/common/copy-button';
import { EmptyState } from '@/components/common/empty-state';
import { downloadText } from './editor/editor-utils';
import {
  DEFAULT_ADGUARD_STRATEGY,
  MAX_ADGUARD_STRATEGY_LENGTH,
  MAX_SKIPPED_RENDER,
  RULE_FORMAT_TABS,
  emptyRuleFormatDescription,
  formatSkippedEntry,
  languageForRuleFormat,
  ruleFormatExtension,
  ruleFormatFilename,
  skippedPanelTitle,
  type RuleFormatId,
} from './rule-format-preview-model';

export function RuleFormatTabs({
  value,
  onValueChange,
  ariaLabel = '输出格式',
}: {
  value: RuleFormatId;
  onValueChange: (value: RuleFormatId) => void;
  ariaLabel?: string;
}) {
  return (
    <Tabs value={value} onValueChange={(next) => onValueChange(next as RuleFormatId)}>
      <TabsList aria-label={ariaLabel}>
        {RULE_FORMAT_TABS.map((item) => (
          <TabsTrigger key={item.id} value={item.id}>
            {item.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

export function AdguardStrategyField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <FormField label="AdGuard 策略" hint="默认 REJECT，可填自定义策略" className="sm:max-w-xs">
      <Input
        value={value}
        maxLength={MAX_ADGUARD_STRATEGY_LENGTH}
        placeholder={DEFAULT_ADGUARD_STRATEGY}
        onChange={(event) => onChange(event.target.value)}
        data-testid="field-adguard-strategy"
      />
    </FormField>
  );
}

function StatChip({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-xs border border-border-soft bg-surface-sunken px-2 py-1 text-text-soft">
      {children}
    </span>
  );
}

export function RuleFormatStats({
  data,
  format,
  fallbackStrategy,
}: {
  data: RuleFormatPreviewResponse['data'];
  format: RuleFormatId;
  fallbackStrategy?: string;
}) {
  const stats = data.stats;
  const strategy = stats?.strategy || fallbackStrategy || DEFAULT_ADGUARD_STRATEGY;
  return (
    <div className="flex flex-wrap items-center gap-2 text-meta">
      <StatChip>{`转换 ${stats?.converted ?? 0} 条`}</StatChip>
      <StatChip>{`跳过 ${stats?.skipped ?? 0} 条`}</StatChip>
      <StatChip>{`总计 ${stats?.total ?? 0} 条`}</StatChip>
      {format === 'adguard' ? <StatChip>{`策略 ${strategy}`}</StatChip> : null}
      {data.contentType ? <span className="text-dim">{data.contentType}</span> : null}
    </div>
  );
}

export function RuleFormatSkippedPanel({
  skipped,
  total,
}: {
  skipped?: RuleFormatPreviewResponse['data']['skipped'];
  total?: number;
}) {
  if (!skipped?.length) return null;
  const count =
    typeof total === 'number' && Number.isFinite(total) && total >= skipped.length
      ? total
      : skipped.length;
  const visible = skipped.slice(0, MAX_SKIPPED_RENDER);
  return (
    <div className="min-w-0 rounded-sm border border-warn/40 bg-warn-soft">
      <div className="border-b border-warn/30 px-3 py-1.5 text-meta font-medium text-warn">
        {skippedPanelTitle(count)}
      </div>
      <ul className="max-h-48 overflow-y-auto px-3 py-1.5 font-mono text-meta text-text-soft">
        {visible.map((item, index) => (
          <li key={`${item.line ?? 'none'}-${index}`} className="[overflow-wrap:anywhere]">
            {formatSkippedEntry(item)}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RuleFormatDownloadButton({
  format,
  baseName,
  fallbackBase,
  content,
  disabled,
}: {
  format: RuleFormatId;
  baseName?: string | null;
  fallbackBase: string;
  content: string;
  disabled?: boolean;
}) {
  const ext = ruleFormatExtension(format);
  const filename = ruleFormatFilename(format, baseName, fallbackBase);
  const handleDownload = () => {
    if (!content) {
      toast.warn('没有可下载的内容');
      return;
    }
    if (downloadText(filename, content)) toast.success('开始下载');
    else toast.error('浏览器不支持下载');
  };
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={disabled}
      title={filename}
      onClick={handleDownload}
    >
      <Download aria-hidden className="size-3.5" />
      {`下载 .${ext}`}
    </Button>
  );
}

export function RuleFormatResult({
  data,
  format,
  baseName,
  fallbackBase,
  fallbackStrategy,
  busy,
  scope,
}: {
  data: RuleFormatPreviewResponse['data'];
  format: RuleFormatId;
  baseName?: string | null;
  fallbackBase: string;
  fallbackStrategy?: string;
  busy?: boolean;
  scope: 'aggregate' | 'resource';
}) {
  const content = data.content || '';
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <RuleFormatStats data={data} format={format} fallbackStrategy={fallbackStrategy} />
      {content ? (
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <LazyCodeEditor
            language={languageForRuleFormat(format)}
            value={content}
            readOnly
            height="min(46dvh, 440px)"
            ariaLabel={`${format} 预览`}
          />
        </div>
      ) : (
        <EmptyState
          compact
          title="转换结果为空"
          description={emptyRuleFormatDescription(format, scope)}
        />
      )}
      <div className="flex flex-wrap gap-1.5">
        <CopyButton value={content} label="复制内容" variant="secondary" />
        <RuleFormatDownloadButton
          format={format}
          baseName={baseName}
          fallbackBase={fallbackBase}
          content={content}
          disabled={busy}
        />
      </div>
      <RuleFormatSkippedPanel skipped={data.skipped} total={data.stats?.skipped} />
    </div>
  );
}
