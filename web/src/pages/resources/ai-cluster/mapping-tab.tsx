/*
 * 模型映射 Tab：扁平两列表格（原始模型 → 替换模型）+ 搜索 + 添加表单。
 * 行 = 一个 (模型行, mappings[j]) 对；服务端错误用 data-model-index/data-mapping-index 定位。
 */
import { useState } from 'react';
import { Search } from 'lucide-react';
import { EmptyState } from '@/components/common/empty-state';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { AiModelRowValues } from '../ai-model/schema';
import { AddMappingForm } from './mapping-add-row';
import { duplicatedModelNames } from './mapping-options';
import {
  flatMappingIssues,
  flatMappingRows,
  mappingIssueAt,
  type FlatMappingRow,
} from './mapping-table';
import { MappingRow, type MoveHint } from './mapping-table-row';
import type { ClusterEditor } from './use-cluster-editor';

function rhfMappingError(
  editor: ClusterEditor,
  modelIndex: number,
  mappingIndex: number,
): string | null {
  const models = editor.form?.formState?.errors?.models as unknown;
  if (!Array.isArray(models)) return null;
  const row = models[modelIndex] as { mappings?: unknown } | undefined;
  const mappings = row?.mappings;
  if (!Array.isArray(mappings)) return null;
  const item = mappings[mappingIndex] as { message?: string } | undefined;
  return item?.message ?? null;
}

function goAddModel(editor: ClusterEditor): void {
  editor.setTab('models');
  window.setTimeout(() => {
    document.querySelector<HTMLElement>('[data-testid="model-add"]')?.focus();
  }, 0);
}

function goModels(editor: ClusterEditor): void {
  editor.setTab('models');
  window.setTimeout(() => {
    document.querySelector<HTMLElement>('[data-testid="tab-models"]')?.focus();
  }, 0);
}

function MappingSearchBar({
  editor,
  shown,
  total,
}: {
  editor: ClusterEditor;
  shown: number;
  total: number;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <div className="relative min-w-[180px] flex-1">
        <Search
          aria-hidden
          className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-dim"
        />
        <Input
          type="search"
          data-testid="mapping-search"
          value={editor.mappingQuery}
          placeholder="搜索原始模型或替换模型"
          aria-label="搜索原始模型或替换模型"
          className="pl-8"
          onChange={(event) => editor.setMappingQuery(event.target.value)}
        />
      </div>
      <span data-testid="mapping-count" className="text-meta text-muted">
        显示 {shown} / {total} 个映射
      </span>
      {editor.mappingQuery ? (
        <Button variant="ghost" size="sm" onClick={editor.clearMappingQuery}>
          清除搜索
        </Button>
      ) : null}
    </div>
  );
}

function MappingRules() {
  return (
    <details className="rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <summary className="cursor-pointer text-label font-medium text-text-soft">映射规则</summary>
      <div className="mt-2 flex flex-col gap-1 text-meta text-muted">
        <p>原始模型给客户端，替换模型发给上游。</p>
        <p>改名后旧名立即失效，不保留别名。</p>
        <p>同一资源内原始模型不能重复；不同集群可以同名。</p>
        <p>多个原始模型可以指向同一替换模型。</p>
        <p>停用替换模型后，它的全部映射失效。</p>
      </div>
    </details>
  );
}

function EmptyStates({
  editor,
  models,
  total,
  visible,
}: {
  editor: ClusterEditor;
  models: AiModelRowValues[];
  total: number;
  visible: number;
}) {
  if (!models.length) {
    return (
      <EmptyState
        compact
        testId="mapping-no-models"
        title="还没有模型"
        description="添加至少 1 个模型后才能设置映射。"
        primary={
          <Button variant="secondary" size="sm" onClick={() => goAddModel(editor)}>
            去添加模型
          </Button>
        }
      />
    );
  }
  if (!total) {
    return (
      <EmptyState
        compact
        testId="mapping-empty"
        title="模型没有对外名，客户端无法调用。"
        primary={
          <Button variant="secondary" size="sm" onClick={() => goModels(editor)}>
            去模型
          </Button>
        }
      />
    );
  }
  if (!visible) {
    return (
      <EmptyState
        compact
        testId="mapping-filter-empty"
        title="没有匹配的映射"
        description="换个关键词，或清除搜索。"
        primary={
          <Button variant="secondary" size="sm" onClick={editor.clearMappingQuery}>
            清除搜索
          </Button>
        }
      />
    );
  }
  return null;
}

function MappingTableHead() {
  return (
    <thead className="max-md:sr-only">
      <tr className="border-b border-border-strong">
        <th scope="col" className="w-1/2 pb-2 text-label font-semibold text-text-soft md:pr-3">
          原始模型
        </th>
        <th scope="col" className="w-1/2 pb-2 text-label font-semibold text-text-soft">
          替换模型
        </th>
      </tr>
    </thead>
  );
}

interface MappingTableProps {
  editor: ClusterEditor;
  indexed: Array<{ row: FlatMappingRow; flatIndex: number }>;
  models: AiModelRowValues[];
  duplicates: Set<string>;
  issues: ReturnType<typeof flatMappingIssues>;
  moveHint: MoveHint | null;
  onMoveHint: (hint: MoveHint | null) => void;
}

function MappingTable(props: MappingTableProps) {
  const { editor, indexed, models, duplicates, issues, moveHint, onMoveHint } = props;
  return (
    <div className="min-w-0 overflow-x-auto max-md:overflow-visible">
      <table
        data-testid="mapping-table"
        className="w-full min-w-0 table-fixed border-collapse text-left"
      >
        <caption className="sr-only">模型映射：原始模型与替换模型</caption>
        <MappingTableHead />
        <tbody className="max-md:block">
          {indexed.map(({ row, flatIndex }) => {
            const issue = mappingIssueAt(issues, row.modelIndex, row.mappingIndex);
            return (
              <MappingRow
                key={row.key}
                editor={editor}
                row={row}
                flatIndex={flatIndex}
                models={models}
                duplicates={duplicates}
                canMove={(models[row.modelIndex]?.mappings ?? []).length > 1}
                message={
                  issue?.message ??
                  rhfMappingError(editor, row.modelIndex, row.mappingIndex) ??
                  undefined
                }
                suggestion={issue?.suggestion}
                moveHint={moveHint}
                onMoveHint={onMoveHint}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function MappingTab({ editor }: { editor: ClusterEditor }) {
  const models = editor.values.models ?? [];
  const rows = flatMappingRows(models);
  const issues = flatMappingIssues(models);
  const total = rows.length;
  const keyword = editor.mappingQuery.trim().toLowerCase();
  const indexed = rows.map((row, flatIndex) => ({ row, flatIndex }));
  const visible = keyword
    ? indexed.filter(({ row }) =>
        `${row.original}\n${row.replacementModel}`.toLowerCase().includes(keyword),
      )
    : indexed;
  const duplicates = duplicatedModelNames(models);
  const [moveHint, setMoveHint] = useState<MoveHint | null>(null);
  return (
    <SectionPanel
      title="模型映射"
      meta={`${total} 个映射 · ${models.length} 个模型`}
      data-testid="mapping-tab"
      className="min-w-0"
    >
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-col gap-2">
          <MappingSearchBar editor={editor} shown={visible.length} total={total} />
          <MappingRules />
        </div>
        <EmptyStates editor={editor} models={models} total={total} visible={visible.length} />
        {visible.length ? (
          <MappingTable
            editor={editor}
            indexed={visible}
            models={models}
            duplicates={duplicates}
            issues={issues}
            moveHint={moveHint}
            onMoveHint={setMoveHint}
          />
        ) : null}
        {models.length ? (
          <AddMappingForm editor={editor} models={models} duplicates={duplicates} />
        ) : null}
      </div>
    </SectionPanel>
  );
}
