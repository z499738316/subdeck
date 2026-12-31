/**
 * 角色表单「工具策略」多选（Phase 4 批 5，02-ui §3.1.2）：只列只读能力；策略里存在
 * 但能力表没有的名字置顶（未勾选、disabled、「不存在」）；已选在前，其余按名称；
 * 本地筛选；组级错误与两条固定提示中的工具提示逐字落地。
 */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { InlineError } from '@/components/common/inline-error';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type { AiWorkbenchCapabilityListResponse } from '@/lib/contracts/generated';

type CapabilityItem = AiWorkbenchCapabilityListResponse['data'][number];

const ROLE_TOOLS_NOTE =
  '取消勾选只影响本角色的策略；内置角色的预设工具可能在下次启动被补回，想彻底停用请到写能力开关停用';

interface ToolRowModel {
  name: string;
  description: string;
  missing: boolean;
  enabled: boolean;
  stale: boolean;
}

function sortByName(a: ToolRowModel, b: ToolRowModel): number {
  return a.name.localeCompare(b.name);
}

function capabilityRowOf(item: CapabilityItem): ToolRowModel {
  return {
    name: item.toolName,
    description: item.descriptionOverride ?? item.description,
    missing: false,
    enabled: item.enabled,
    stale: item.stale,
  };
}

/** 排序：策略里存在但能力表没有的名字 → 已选 → 其余按名称；再按筛选词过滤。 */
function buildToolRows(
  capabilities: CapabilityItem[],
  selected: string[],
  search: string,
): ToolRowModel[] {
  const readRows = capabilities.filter((item) => item.risk === 'read').map(capabilityRowOf);
  const byName = new Map(readRows.map((row) => [row.name, row]));
  const missing = selected
    .filter((name) => !byName.has(name))
    .map<ToolRowModel>((name) => ({
      name,
      description: '',
      missing: true,
      enabled: false,
      stale: false,
    }))
    .sort(sortByName);
  const selectedSet = new Set(selected);
  const chosen = selected
    .filter((name) => byName.has(name))
    .map((name) => byName.get(name) as ToolRowModel);
  const rest = readRows.filter((row) => !selectedSet.has(row.name)).sort(sortByName);
  const query = search.trim().toLowerCase();
  const all = [...missing, ...chosen, ...rest];
  if (query === '') return all;
  return all.filter(
    (row) =>
      row.name.toLowerCase().includes(query) || row.description.toLowerCase().includes(query),
  );
}

function ToolRowView({
  row,
  checked,
  onToggle,
}: {
  row: ToolRowModel;
  checked: boolean;
  onToggle(name: string, next: boolean): void;
}): React.ReactElement {
  return (
    <label className="flex min-h-10 items-start gap-2 px-2 py-1.5 hover:bg-surface-hover">
      <Checkbox
        aria-label={row.name}
        checked={checked}
        disabled={row.missing}
        onCheckedChange={(value) => {
          if (row.missing) return;
          onToggle(row.name, value === true);
        }}
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1">
          <code className="font-mono text-meta">{row.name}</code>
          {row.missing ? (
            <Badge tone="danger" outlined>
              不存在
            </Badge>
          ) : (
            <>
              {row.enabled ? null : (
                <Badge tone="warn" outlined>
                  未启用
                </Badge>
              )}
              {row.stale ? (
                <Badge tone="warn" outlined>
                  需重新确认
                </Badge>
              ) : null}
            </>
          )}
        </span>
        {row.description !== '' ? (
          <span className="line-clamp-1 text-meta text-muted" title={row.description}>
            {row.description}
          </span>
        ) : null}
      </span>
    </label>
  );
}

function ToolsListState({
  isLoading,
  isError,
  retry,
  rows,
  selected,
  onToggle,
}: {
  isLoading: boolean;
  isError: boolean;
  retry(): void;
  rows: ToolRowModel[];
  selected: string[];
  onToggle(name: string, next: boolean): void;
}): React.ReactElement {
  if (isLoading) {
    return (
      <div role="status" aria-busy="true" className="mt-2 space-y-2">
        <div className="sd-skeleton h-8 w-full" />
        <div className="sd-skeleton h-8 w-full" />
        <div className="sd-skeleton h-8 w-full" />
      </div>
    );
  }
  if (isError) {
    return (
      <div className="mt-2">
        <InlineError message="工具列表读取失败" onRetry={retry} testId="role-tools-error" />
      </div>
    );
  }
  if (rows.length === 0) {
    return <p className="mt-2 text-meta text-muted">没有匹配的工具</p>;
  }
  return (
    <div
      role="group"
      aria-label="工具"
      className="mt-2 max-h-[320px] overflow-y-auto rounded-sm border border-border-soft p-1"
    >
      {rows.map((row) => (
        <ToolRowView
          key={row.name}
          row={row}
          checked={!row.missing && selected.includes(row.name)}
          onToggle={onToggle}
        />
      ))}
    </div>
  );
}

export interface RoleToolsFieldProps {
  selected: string[];
  error: string | null;
  onChange(next: string[]): void;
}

export function RoleToolsField(props: RoleToolsFieldProps): React.ReactElement {
  const { selected, error, onChange } = props;
  const query = useQuery({
    queryKey: ['ai-workbench', 'capabilities'],
    queryFn: () => aiWorkbenchApi.capabilities(),
    retry: false,
  });
  const [search, setSearch] = React.useState('');
  const noteId = React.useId();
  const errorId = React.useId();
  const rows = React.useMemo(
    () => buildToolRows(query.data?.data ?? [], selected, search),
    [query.data, selected, search],
  );
  const toggle = (name: string, next: boolean): void => {
    onChange(next ? [...selected, name] : selected.filter((item) => item !== name));
  };
  return (
    <fieldset
      className="md:col-span-2"
      aria-describedby={[noteId, error ? errorId : null].filter(Boolean).join(' ')}
    >
      <legend className="text-sm font-medium">工具策略</legend>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <p className="text-hint text-dim">只列只读工具；写与删除类在「写能力开关」里按角色放行</p>
        <span className="font-mono text-hint text-dim num">选中 {selected.length} 项</span>
      </div>
      <Input
        type="search"
        aria-label="筛选工具"
        placeholder="筛选工具"
        className="mt-2"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        data-testid="role-form-tool-filter"
      />
      <ToolsListState
        isLoading={query.isLoading}
        isError={query.isError}
        retry={() => void query.refetch()}
        rows={rows}
        selected={selected}
        onToggle={toggle}
      />
      {error ? (
        <p
          id={errorId}
          role="alert"
          data-testid="role-form-toolPolicy-error"
          className="mt-1 text-meta text-danger"
        >
          {error}
        </p>
      ) : null}
      <p id={noteId} className="mt-1 text-hint text-dim" data-testid="role-form-tools-note">
        {ROLE_TOOLS_NOTE}
      </p>
    </fieldset>
  );
}
