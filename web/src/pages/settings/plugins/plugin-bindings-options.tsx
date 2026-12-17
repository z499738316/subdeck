import { ErrorState } from '@/components/common/error-state';
import { EmptyState } from '@/components/common/empty-state';
import { InlineError } from '@/components/common/inline-error';
import { ListPagination } from '@/components/common/list-pagination';
import { LoadingState } from '@/components/common/loading-state';
import { SearchInput } from '@/components/common/search-input';
import { StatusChip } from '@/components/common/status-chip';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import {
  ruleTypeLabel,
  toBindingAggregateOption,
  type BindingAggregateOption,
} from './plugin-model';
import { BINDING_PAGE_SIZE, type useBindingAggregates } from './use-plugins';

type AggregatesQuery = ReturnType<typeof useBindingAggregates>;

function BindingsToolRow({
  q,
  selectedCount,
  saving,
  onSearchChange,
  onClear,
}: {
  q: string;
  selectedCount: number;
  saving: boolean;
  onSearchChange: (value: string) => void;
  onClear: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[200px] flex-1" data-testid="field-plugin-binding-search">
          <SearchInput
            id="plugin-binding-search"
            label="搜索规则聚合"
            placeholder="名称或 ID"
            value={q}
            onChange={onSearchChange}
            debounceMs={250}
          />
        </div>
        <span data-testid="plugin-binding-count" className="whitespace-nowrap text-meta text-muted">
          选中 {selectedCount}/100
        </span>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={selectedCount === 0 || saving}
          onClick={onClear}
        >
          清空选中
        </Button>
      </div>
      {selectedCount >= 100 ? (
        <p role="status" className="text-meta text-warn">
          达到 100 个绑定上限；取消部分选择后再添加。
        </p>
      ) : null}
    </div>
  );
}

function BindingOptionRow({
  item,
  checked,
  disabled,
  onToggle,
}: {
  item: BindingAggregateOption;
  checked: boolean;
  disabled: boolean;
  onToggle: (id: number, checked: boolean) => void;
}) {
  return (
    <li className="border-b border-border-soft last:border-b-0">
      <label
        htmlFor={`plugin-binding-option-${item.id}`}
        className={cn(
          'flex min-h-11 cursor-pointer items-center gap-2 px-3 py-2 hover:bg-surface-hover',
          checked && 'bg-accent-soft',
          disabled && 'cursor-not-allowed',
        )}
      >
        <Checkbox
          id={`plugin-binding-option-${item.id}`}
          checked={checked}
          disabled={disabled}
          onCheckedChange={(value) => onToggle(item.id, value === true)}
          data-testid={`plugin-binding-checkbox-${item.id}`}
        />
        <span className="min-w-0 flex-1 truncate text-body text-text" title={item.name}>
          {item.name}
        </span>
        <span className="text-meta text-muted">{ruleTypeLabel(item.ruleType)}</span>
        <StatusChip
          tone={item.enabled ? 'success' : 'neutral'}
          testId={`plugin-binding-option-status-${item.id}`}
        >
          {item.enabled ? '启用' : '停用'}
        </StatusChip>
        <span className="font-mono text-hint text-dim">#{item.id}</span>
      </label>
    </li>
  );
}

function BindingsRows({
  rows,
  query,
  selected,
  saving,
  onToggle,
  onRetry,
}: {
  rows: BindingAggregateOption[];
  query: AggregatesQuery;
  selected: Set<number>;
  saving: boolean;
  onToggle: (id: number, checked: boolean) => void;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {query.isError ? (
        <InlineError message="规则聚合刷新失败，显示上次数据" onRetry={onRetry} />
      ) : null}
      <ul
        aria-label="规则聚合列表"
        data-testid="plugin-binding-options"
        className="max-h-[min(420px,45dvh)] overflow-y-auto rounded-lg border border-border-soft bg-surface"
      >
        {rows.map((item) => {
          const checked = selected.has(item.id);
          return (
            <BindingOptionRow
              key={item.id}
              item={item}
              checked={checked}
              disabled={saving || (!checked && selected.size >= 100)}
              onToggle={onToggle}
            />
          );
        })}
      </ul>
    </div>
  );
}

function BindingsList({
  query,
  q,
  selected,
  saving,
  onToggle,
  onRetry,
}: {
  query: AggregatesQuery;
  q: string;
  selected: Set<number>;
  saving: boolean;
  onToggle: (id: number, checked: boolean) => void;
  onRetry: () => void;
}) {
  if (query.isPending) {
    return <LoadingState variant="table" rows={4} label="正在读取规则聚合" />;
  }
  if (query.isError && !query.data) {
    return (
      <ErrorState
        compact
        title="规则聚合读取失败"
        message={errorMessage(query.error)}
        onRetry={onRetry}
      />
    );
  }
  const rows = (query.data?.data ?? []).map(toBindingAggregateOption);
  if (!rows.length) {
    return q.trim() ? (
      <EmptyState compact title="没有匹配的规则聚合" />
    ) : (
      <EmptyState compact title="没有规则聚合" description="先在聚合页创建规则聚合，再回来绑定。" />
    );
  }
  return (
    <BindingsRows
      rows={rows}
      query={query}
      selected={selected}
      saving={saving}
      onToggle={onToggle}
      onRetry={onRetry}
    />
  );
}

export function PluginBindingsOptions({
  query,
  q,
  page,
  selected,
  saving,
  onSearchChange,
  onPageChange,
  onToggle,
  onClear,
}: {
  query: AggregatesQuery;
  q: string;
  page: number;
  selected: Set<number>;
  saving: boolean;
  onSearchChange: (value: string) => void;
  onPageChange: (page: number) => void;
  onToggle: (id: number, checked: boolean) => void;
  onClear: () => void;
}) {
  const pagination = query.data?.pagination;
  return (
    <div className="flex flex-col gap-3">
      <BindingsToolRow
        q={q}
        selectedCount={selected.size}
        saving={saving}
        onSearchChange={onSearchChange}
        onClear={onClear}
      />
      <BindingsList
        query={query}
        q={q}
        selected={selected}
        saving={saving}
        onToggle={onToggle}
        onRetry={() => void query.refetch()}
      />
      {pagination ? (
        <ListPagination
          total={pagination.total}
          page={pagination.page || page}
          pageSize={pagination.pageSize || BINDING_PAGE_SIZE}
          pageCount={pagination.totalPages}
          unit="个"
          onPageChange={onPageChange}
          testId="plugin-binding-pagination"
        />
      ) : null}
    </div>
  );
}
