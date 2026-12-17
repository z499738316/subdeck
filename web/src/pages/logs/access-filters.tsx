import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { PageToolbar } from '@/components/common/page-toolbar';
import { SearchInput } from '@/components/common/search-input';
import { cn } from '@/lib/utils';
import {
  ACCESS_KIND_OPTIONS,
  ACCESS_STATUS_OPTIONS,
  rangeLabel,
  type AccessKind,
  type AccessRange,
  type AccessStatus,
} from './logs-labels';
import { ATTRIBUTION_ERROR_FILTER_OPTIONS } from './attribution-labels';
import { accessKeySelectOptions, comboOptions } from './access-combo';
import { RangeChips } from './range-chips';
import type { AccessKeyOption } from './log-model';
import type { AiAccessChannel } from './traffic-model';

function FilterSelect({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string; title?: string }[];
  onChange: (value: string) => void;
  className?: string;
}) {
  const selectedLabel = options.find((option) => option.value === value)?.label || '';
  return (
    <div className={cn('min-w-[132px] flex-1 lg:max-w-[190px]', className)}>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label} title={selectedLabel || undefined}>
          <SelectValue className="truncate" />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              title={option.title ?? option.label}
            >
              <span className="truncate">{option.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function AccessKeyFilter({
  accessKeyId,
  options,
  onChange,
}: {
  accessKeyId: number | null;
  options: readonly AccessKeyOption[];
  onChange: (value: string) => void;
}) {
  return (
    <FilterSelect
      label="访问密钥"
      value={accessKeyId === null ? '__all__' : String(accessKeyId)}
      options={accessKeySelectOptions(options, accessKeyId)}
      onChange={onChange}
      className="min-w-[160px]"
    />
  );
}

function AiFilterCheckbox({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="inline-flex min-h-10 shrink-0 cursor-pointer items-center gap-1.5 text-label text-muted max-lg:min-h-11">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="size-4 accent-accent"
      />
      {label}
    </label>
  );
}

function AiFilters({
  combo,
  stream,
  errorCategory,
  retried,
  failover,
  comboItems,
  onCombo,
  onStream,
  onErrorCategory,
  onRetried,
  onFailover,
}: {
  combo: string;
  stream: boolean;
  errorCategory: string;
  retried: boolean;
  failover: boolean;
  comboItems: AiAccessChannel[];
  onCombo: (value: string) => void;
  onStream: (value: boolean) => void;
  onErrorCategory: (value: string) => void;
  onRetried: (value: boolean) => void;
  onFailover: (value: boolean) => void;
}) {
  return (
    <>
      <FilterSelect
        label="渠道 · 模型"
        value={combo || '__all__'}
        options={comboOptions(comboItems, combo)}
        onChange={onCombo}
      />
      <AiFilterCheckbox label="只看流式" checked={stream} onChange={onStream} />
      <FilterSelect
        label="错误类别"
        value={errorCategory}
        options={ATTRIBUTION_ERROR_FILTER_OPTIONS}
        onChange={onErrorCategory}
        className="min-w-[160px]"
      />
      <AiFilterCheckbox label="仅重试" checked={retried} onChange={onRetried} />
      <AiFilterCheckbox label="仅主备切换" checked={failover} onChange={onFailover} />
    </>
  );
}

function accessSearchClear({
  q,
  activeCount,
  onQuery,
  onClear,
}: {
  q: string;
  activeCount: number;
  onQuery: (value: string) => void;
  onClear: () => void;
}) {
  return (
    <>
      <SearchInput
        id="access-log-search"
        value={q}
        onChange={onQuery}
        debounceMs={320}
        placeholder="搜索名称、路径或请求 ID"
        label="搜索访问日志"
        className="min-w-[220px] lg:max-w-[320px]"
      />
      {activeCount > 0 ? (
        <button
          type="button"
          onClick={onClear}
          className="min-h-8 text-meta text-muted underline-offset-2 hover:text-text hover:underline"
        >
          清除筛选（{activeCount}）
        </button>
      ) : null}
    </>
  );
}

export interface AccessFiltersProps {
  range: AccessRange;
  rangeOptions: readonly AccessRange[];
  kind: AccessKind;
  status: AccessStatus;
  q: string;
  combo: string;
  stream: boolean;
  errorCategory: string;
  retried: boolean;
  failover: boolean;
  comboItems: AiAccessChannel[];
  accessKeyId: number | null;
  accessKeyOptions?: AccessKeyOption[];
  activeCount: number;
  total?: number;
  onRange: (value: AccessRange) => void;
  onKind: (value: string) => void;
  onStatus: (value: string) => void;
  onQuery: (value: string) => void;
  onCombo: (value: string) => void;
  onStream: (value: boolean) => void;
  onErrorCategory: (value: string) => void;
  onRetried: (value: boolean) => void;
  onFailover: (value: boolean) => void;
  onAccessKey: (value: string) => void;
  onClear: () => void;
}

export function AccessFilters(props: AccessFiltersProps) {
  const isAi = props.kind === 'ai';
  const showAccessKey =
    props.accessKeyOptions !== undefined &&
    (props.accessKeyOptions.length > 0 || props.accessKeyId !== null);
  return (
    <PageToolbar ariaLabel="访问日志筛选" className="flex-col items-stretch md:flex-col">
      <div className="flex flex-wrap items-center gap-2" data-testid="access-filters">
        <RangeChips value={props.range} options={props.rangeOptions} onChange={props.onRange} />
        <span className="text-meta text-dim">范围 {rangeLabel(props.range)}</span>
        {typeof props.total === 'number' ? (
          <span className="text-meta text-muted">结果 {props.total} 条</span>
        ) : null}
      </div>
      <AccessFilterRow
        {...props}
        isAi={isAi}
        showAccessKey={showAccessKey}
        onQuery={props.onQuery}
      />
    </PageToolbar>
  );
}

function AccessFilterRow(props: AccessFiltersProps & { isAi: boolean; showAccessKey: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterSelect
        label="类型"
        value={props.kind}
        options={ACCESS_KIND_OPTIONS.map(([value, label]) => ({ value, label }))}
        onChange={props.onKind}
      />
      <FilterSelect
        label="状态"
        value={props.status}
        options={ACCESS_STATUS_OPTIONS.map(([value, label]) => ({ value, label }))}
        onChange={props.onStatus}
      />
      {props.showAccessKey && props.accessKeyOptions ? (
        <AccessKeyFilter
          accessKeyId={props.accessKeyId}
          options={props.accessKeyOptions}
          onChange={props.onAccessKey}
        />
      ) : null}
      {props.isAi ? (
        <AiFilters
          combo={props.combo}
          stream={props.stream}
          errorCategory={props.errorCategory}
          retried={props.retried}
          failover={props.failover}
          comboItems={props.comboItems}
          onCombo={props.onCombo}
          onStream={props.onStream}
          onErrorCategory={props.onErrorCategory}
          onRetried={props.onRetried}
          onFailover={props.onFailover}
        />
      ) : null}
      {accessSearchClear({
        q: props.q,
        activeCount: props.activeCount,
        onQuery: props.onQuery,
        onClear: props.onClear,
      })}
    </div>
  );
}
