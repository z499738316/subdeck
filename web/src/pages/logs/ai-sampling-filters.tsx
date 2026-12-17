import { PageToolbar } from '@/components/common/page-toolbar';
import { SearchInput } from '@/components/common/search-input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { RangeChips } from './range-chips';
import {
  SAMPLING_ERROR_CATEGORIES,
  SAMPLING_RANGES,
  SAMPLING_RESULTS,
  SAMPLING_RESULT_LABELS,
  retentionHint,
  samplingErrorDisplayLabel,
  type SamplingRange,
  type SamplingResult,
} from './ai-sampling-model';

function FilterSelect({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <div className={`min-w-[132px] flex-1 lg:max-w-[190px] ${className || ''}`}>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label}>
          <SelectValue className="truncate" />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              <span className="truncate">{option.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export interface SamplingFilterState {
  range: SamplingRange;
  aggregate: string;
  model: string;
  result: SamplingResult;
  errorCategory: string;
  q: string;
}

function FilterSelects({
  filters,
  facets,
  onChange,
}: {
  filters: SamplingFilterState;
  facets: { aggregates: string[]; models: string[] };
  onChange: (changes: Partial<SamplingFilterState>) => void;
}) {
  return (
    <>
      <FilterSelect
        label="聚合"
        value={filters.aggregate || '__all__'}
        options={[
          { value: '__all__', label: '全部聚合' },
          ...facets.aggregates.map((name) => ({ value: name, label: name })),
        ]}
        onChange={(value) => onChange({ aggregate: value === '__all__' ? '' : value })}
      />
      <FilterSelect
        label="模型"
        value={filters.model || '__all__'}
        options={[
          { value: '__all__', label: '全部模型' },
          ...facets.models.map((name) => ({ value: name, label: name })),
        ]}
        onChange={(value) => onChange({ model: value === '__all__' ? '' : value })}
      />
      <FilterSelect
        label="结果"
        value={filters.result}
        options={SAMPLING_RESULTS.map((value) => ({
          value,
          label: SAMPLING_RESULT_LABELS[value],
        }))}
        onChange={(value) => onChange({ result: value as SamplingResult })}
      />
      <FilterSelect
        label="错误类别"
        value={filters.errorCategory || '__all__'}
        options={[
          { value: '__all__', label: '全部错误类别' },
          ...SAMPLING_ERROR_CATEGORIES.map((value) => ({
            value,
            label: samplingErrorDisplayLabel(value),
          })),
        ]}
        onChange={(value) => onChange({ errorCategory: value === '__all__' ? '' : value })}
      />
    </>
  );
}

export function SamplingFilters({
  filters,
  facets,
  retentionHours,
  activeCount,
  total,
  onChange,
  onClear,
}: {
  filters: SamplingFilterState;
  facets: { aggregates: string[]; models: string[] };
  retentionHours: number;
  activeCount: number;
  total?: number;
  onChange: (changes: Partial<SamplingFilterState>, options?: { replace?: boolean }) => void;
  onClear: () => void;
}) {
  return (
    <>
      <PageToolbar ariaLabel="AI 采样筛选">
        <RangeChips
          value={filters.range}
          options={SAMPLING_RANGES}
          onChange={(value) => onChange({ range: value })}
        />
        <FilterSelects filters={filters} facets={facets} onChange={onChange} />
        <SearchInput
          id="sampling-request-search"
          value={filters.q}
          onChange={(value) => onChange({ q: value }, { replace: true })}
          debounceMs={320}
          placeholder="搜索请求 ID"
          label="搜索请求 ID"
          className="w-full min-w-[180px] lg:max-w-[260px]"
        />
        <Button variant="ghost" size="sm" onClick={onClear} disabled={activeCount === 0}>
          清除筛选（{activeCount}）
        </Button>
        {typeof total === 'number' ? (
          <span className="text-meta text-muted">结果 {total} 条</span>
        ) : null}
      </PageToolbar>
      {retentionHint(filters.range, retentionHours) ? (
        <p className="text-hint text-dim">{retentionHint(filters.range, retentionHours)}</p>
      ) : null}
    </>
  );
}
