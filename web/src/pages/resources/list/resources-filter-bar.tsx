import { useNavigate } from 'react-router-dom';
import { FilterChip } from '@/components/common/filter-bar';
import {
  AI_MODEL_TYPES,
  AI_MODEL_TYPE_LABELS,
  RESOURCE_FILTERS,
  RULE_SUB_FILTERS,
  type ResourceFilterKey,
} from './constants';
import type { AiTypeFilter, FilterKey } from './resource-filters';

export type FilterCounts = Partial<Record<ResourceFilterKey, number | string>>;

function FilterStrip({ filter, counts }: { filter: FilterKey; counts: FilterCounts }) {
  const navigate = useNavigate();
  const main = filter.split(':')[0] as ResourceFilterKey;
  return (
    <div
      className="sd-scroll-x -mx-1 overflow-x-auto px-1 py-1"
      role="group"
      aria-label="资源类型筛选"
    >
      <div className="flex w-max items-center gap-2">
        {RESOURCE_FILTERS.map((item) => (
          <FilterChip
            key={item.key}
            active={main === item.key}
            count={counts[item.key] ?? '—'}
            onClick={() => navigate(item.to)}
          >
            <span data-testid={`filter-${item.key}`}>{item.label}</span>
          </FilterChip>
        ))}
      </div>
    </div>
  );
}

function RuleSubFilters({ filter }: { filter: FilterKey }) {
  const navigate = useNavigate();
  return (
    <div className="sd-scroll-x overflow-x-auto" role="group" aria-label="规则子类型筛选">
      <div className="flex w-max items-center gap-2">
        {RULE_SUB_FILTERS.map((item) => {
          const active = item.key ? filter === `rules:${item.key}` : filter === 'rules';
          return (
            <FilterChip key={item.to} active={active} onClick={() => navigate(item.to)}>
              <span data-testid={`filter-rule-${item.key || 'all'}`}>{item.label}</span>
            </FilterChip>
          );
        })}
      </div>
    </div>
  );
}

function AiTypeFilters({
  aiType,
  counts,
  onChange,
}: {
  aiType: AiTypeFilter;
  counts: Record<AiTypeFilter, number | string>;
  onChange: (value: AiTypeFilter) => void;
}) {
  return (
    <div className="sd-scroll-x overflow-x-auto" role="group" aria-label="模型类型筛选">
      <div className="flex w-max items-center gap-2">
        <FilterChip active={aiType === 'all'} count={counts.all} onClick={() => onChange('all')}>
          <span data-testid="filter-ai-all">全部</span>
        </FilterChip>
        {AI_MODEL_TYPES.map((type) => (
          <FilterChip
            key={type}
            active={aiType === type}
            count={counts[type]}
            onClick={() => onChange(type)}
          >
            <span data-testid={`filter-ai-${type}`}>
              {AI_MODEL_TYPE_LABELS[type]?.short || type}
            </span>
          </FilterChip>
        ))}
      </div>
    </div>
  );
}

export function ResourcesFilterBar({
  filter,
  aiType,
  counts,
  aiCounts,
  onAiTypeChange,
}: {
  filter: FilterKey;
  aiType: AiTypeFilter;
  counts: FilterCounts;
  aiCounts: Record<AiTypeFilter, number | string>;
  onAiTypeChange: (value: AiTypeFilter) => void;
}) {
  const main = filter.split(':')[0];
  return (
    <div className="flex flex-col gap-2">
      <FilterStrip filter={filter} counts={counts} />
      {main === 'rules' ? <RuleSubFilters filter={filter} /> : null}
      {main === 'ai_model' ? (
        <AiTypeFilters aiType={aiType} counts={aiCounts} onChange={onAiTypeChange} />
      ) : null}
    </div>
  );
}
