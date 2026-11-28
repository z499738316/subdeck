/*
 * 模型列表工具栏（模型 Tab）：搜索、计数、「从上游获取模型」、「添加模型」、类型/状态 chips。
 * 筛选是局部视图状态，不写 URL；添加/定位时由调用方清空筛选。
 */
import { Download, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FilterChip } from '@/components/common/filter-bar';
import { AI_MODEL_MAX, AI_MODEL_TYPES, AI_MODEL_TYPE_SHORT } from '@/lib/ai-models';
import type { ClusterEditor } from './use-cluster-editor';

const ENABLED_FILTERS = [
  { value: 'all', label: '全部状态' },
  { value: 'on', label: '已启用' },
  { value: 'off', label: '已停用' },
] as const;

const ADD_LIMIT_REASON = '已达上限：单个集群最多 50 个模型，请拆分集群。';

export interface ModelToolbarProps {
  editor: ClusterEditor;
  /** <900 卡片列表：获取/添加按钮整宽。 */
  addFullWidth?: boolean;
}

function typeCount(editor: ClusterEditor, type: string): number {
  return editor.rows.filter((row) => row.effectiveType === type).length;
}

/** 获取模型前置：保存中、密钥操作中、无 baseUrl 时禁用并给原因。 */
function fetchDisabledReason(editor: ClusterEditor): string | undefined {
  if (editor.saving) return '正在保存，请稍候';
  if (editor.keys.mutating) return '密钥操作进行中，请稍候';
  if (!String(editor.values.baseUrl ?? '').trim()) return '先填写接口地址。';
  return undefined;
}

function TypeFilterChips({ editor }: { editor: ClusterEditor }) {
  return (
    <div
      className="sd-scroll-x flex min-w-0 flex-nowrap gap-1 overflow-x-auto"
      role="group"
      aria-label="模型类型筛选"
    >
      <FilterChip
        active={editor.modelFilter.type === 'all'}
        count={editor.rows.length}
        onClick={() => editor.setModelFilter({ ...editor.modelFilter, type: 'all' })}
        testId="filter-model-type-all"
      >
        全部类型
      </FilterChip>
      {AI_MODEL_TYPES.map((type) => (
        <FilterChip
          key={type}
          active={editor.modelFilter.type === type}
          count={typeCount(editor, type)}
          onClick={() => editor.setModelFilter({ ...editor.modelFilter, type })}
          testId={`filter-model-type-${type}`}
        >
          {AI_MODEL_TYPE_SHORT[type] ?? type}
        </FilterChip>
      ))}
    </div>
  );
}

function EnabledFilterChips({ editor }: { editor: ClusterEditor }) {
  const enabled = editor.rows.filter((row) => row.enabled).length;
  const countOf = (value: 'all' | 'on' | 'off') =>
    value === 'all' ? editor.rows.length : value === 'on' ? enabled : editor.rows.length - enabled;
  return (
    <div
      className="sd-scroll-x flex min-w-0 flex-nowrap gap-1 overflow-x-auto"
      role="group"
      aria-label="模型状态筛选"
    >
      {ENABLED_FILTERS.map((option) => (
        <FilterChip
          key={option.value}
          active={editor.modelFilter.enabled === option.value}
          count={countOf(option.value)}
          onClick={() => editor.setModelFilter({ ...editor.modelFilter, enabled: option.value })}
          testId={`filter-model-enabled-${option.value}`}
        >
          {option.label}
        </FilterChip>
      ))}
    </div>
  );
}

function ToolbarActions({ editor, addFullWidth }: ModelToolbarProps) {
  const total = editor.rows.length;
  const atLimit = total >= AI_MODEL_MAX;
  const fetchReason = fetchDisabledReason(editor);
  const add = () => editor.drawer.open({ index: total, mode: 'create' });
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className={addFullWidth ? 'w-full sm:w-auto' : undefined}
        data-testid="model-fetch"
        disabled={Boolean(fetchReason)}
        title={fetchReason}
        loading={editor.fetch.loading}
        loadingLabel="正在获取…"
        onClick={() => editor.fetch.setOpen(true)}
      >
        <Download aria-hidden className="size-3.5" />
        从上游获取模型
      </Button>
      <Button
        variant="secondary"
        size="sm"
        className={addFullWidth ? 'w-full sm:w-auto' : undefined}
        disabled={atLimit}
        title={atLimit ? ADD_LIMIT_REASON : undefined}
        onClick={add}
        data-testid="model-add"
      >
        <Plus aria-hidden className="size-3.5" />
        添加模型
      </Button>
    </>
  );
}

export function ModelToolbar({ editor, addFullWidth }: ModelToolbarProps) {
  const total = editor.rows.length;
  const visible = editor.visibleRowIndexes.length;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-dim"
          />
          <Input
            type="search"
            data-testid="model-search"
            value={editor.modelFilter.query}
            placeholder="搜索上游模型名或对外名"
            aria-label="搜索上游模型名或对外名"
            className="pl-8"
            onChange={(event) =>
              editor.setModelFilter({ ...editor.modelFilter, query: event.target.value })
            }
          />
        </div>
        <span data-testid="model-count" className="text-meta text-muted">
          显示 {visible} / {total} 个模型
        </span>
        <ToolbarActions editor={editor} addFullWidth={addFullWidth} />
      </div>
      <TypeFilterChips editor={editor} />
      <EnabledFilterChips editor={editor} />
    </div>
  );
}
