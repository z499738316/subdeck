import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { PageToolbar } from '@/components/common/page-toolbar';
import { SearchInput } from '@/components/common/search-input';
import {
  ACCESS_KIND_OPTIONS,
  ACCESS_RANGES,
  ACCESS_STATUS_OPTIONS,
  rangeLabel,
  type AccessKind,
  type AccessRange,
  type AccessStatus,
} from './logs-labels';
import { comboOptions } from './access-combo';
import { RangeChips } from './range-chips';
import type { AiAccessChannel } from './traffic-model';

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="min-w-[132px] flex-1 lg:max-w-[190px]">
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function AiFilters({
  combo,
  stream,
  comboItems,
  onCombo,
  onStream,
}: {
  combo: string;
  stream: boolean;
  comboItems: AiAccessChannel[];
  onCombo: (value: string) => void;
  onStream: (value: boolean) => void;
}) {
  return (
    <>
      <FilterSelect
        label="渠道 · 模型"
        value={combo || '__all__'}
        options={comboOptions(comboItems, combo)}
        onChange={onCombo}
      />
      <label className="inline-flex min-h-9 items-center gap-1.5 text-label text-muted">
        <input
          type="checkbox"
          checked={stream}
          onChange={(event) => onStream(event.target.checked)}
          className="size-4 accent-accent"
        />
        只看流式
      </label>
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
  kind: AccessKind;
  status: AccessStatus;
  q: string;
  combo: string;
  stream: boolean;
  comboItems: AiAccessChannel[];
  activeCount: number;
  total?: number;
  onRange: (value: AccessRange) => void;
  onKind: (value: string) => void;
  onStatus: (value: string) => void;
  onQuery: (value: string) => void;
  onCombo: (value: string) => void;
  onStream: (value: boolean) => void;
  onClear: () => void;
}

export function AccessFilters({
  range,
  kind,
  status,
  q,
  combo,
  stream,
  comboItems,
  activeCount,
  total,
  onRange,
  onKind,
  onStatus,
  onQuery,
  onCombo,
  onStream,
  onClear,
}: AccessFiltersProps) {
  const isAi = kind === 'ai';
  return (
    <PageToolbar ariaLabel="访问日志筛选" className="flex-col items-stretch md:flex-col">
      <div className="flex flex-wrap items-center gap-2" data-testid="access-filters">
        <RangeChips value={range} options={ACCESS_RANGES} onChange={onRange} />
        <span className="text-meta text-dim">范围 {rangeLabel(range)}</span>
        {typeof total === 'number' ? (
          <span className="text-meta text-muted">结果 {total} 条</span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <FilterSelect
          label="类型"
          value={kind}
          options={ACCESS_KIND_OPTIONS.map(([value, label]) => ({ value, label }))}
          onChange={onKind}
        />
        <FilterSelect
          label="状态"
          value={status}
          options={ACCESS_STATUS_OPTIONS.map(([value, label]) => ({ value, label }))}
          onChange={onStatus}
        />
        {isAi ? (
          <AiFilters
            combo={combo}
            stream={stream}
            comboItems={comboItems}
            onCombo={onCombo}
            onStream={onStream}
          />
        ) : null}
        {accessSearchClear({ q, activeCount, onQuery, onClear })}
      </div>
    </PageToolbar>
  );
}
