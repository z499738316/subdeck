import { useNavigate } from 'react-router-dom';
import { FilterChip } from '@/components/common/filter-bar';
import { ResourceTypeNav } from '@/components/common/resource-type-nav';
import type { FilterCounts } from '@/lib/resource-type-filters';
import { AI_MODEL_TYPES, AI_MODEL_TYPE_LABELS, RULE_SUB_FILTERS } from './constants';
import { mainFilterOf, type AiTypeFilter, type FilterKey } from './resource-filters';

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
  countDimmed,
}: {
  aiType: AiTypeFilter;
  counts: Record<AiTypeFilter, number | string>;
  onChange: (value: AiTypeFilter) => void;
  countDimmed?: boolean;
}) {
  return (
    <div className="sd-scroll-x overflow-x-auto" role="group" aria-label="模型类型筛选">
      <div className="flex w-max items-center gap-2">
        <FilterChip
          active={aiType === 'all'}
          count={counts.all}
          onClick={() => onChange('all')}
          countDimmed={countDimmed}
        >
          <span data-testid="filter-ai-all">全部</span>
        </FilterChip>
        {AI_MODEL_TYPES.map((type) => (
          <FilterChip
            key={type}
            active={aiType === type}
            count={counts[type]}
            onClick={() => onChange(type)}
            countDimmed={countDimmed}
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
  countDimmed,
}: {
  filter: FilterKey;
  aiType: AiTypeFilter;
  counts: FilterCounts;
  aiCounts: Record<AiTypeFilter, number | string>;
  onAiTypeChange: (value: AiTypeFilter) => void;
  /** 缩窄态：tab 计数弱化（裁决二）。 */
  countDimmed?: boolean;
}) {
  const main = mainFilterOf(filter);
  return (
    <div className="flex flex-col gap-2">
      <ResourceTypeNav
        active={main}
        counts={counts}
        countDimmed={countDimmed}
        allHint="不含代理订阅与 MCP"
      />
      {main === 'rules' ? <RuleSubFilters filter={filter} /> : null}
      {main === 'ai_model' ? (
        <AiTypeFilters
          aiType={aiType}
          counts={aiCounts}
          onChange={onAiTypeChange}
          countDimmed={countDimmed}
        />
      ) : null}
    </div>
  );
}
