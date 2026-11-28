/*
 * 模型 Tab 卡片网格：全视口 1/2/3 列（<720 1、720–1199 2、≥1200 3），不再有桌面表格。
 * 整卡点击委托打开抽屉；工具栏/筛选/新增/复制/停用/删除/50 上限/空错态保持不变。
 */
import { useEffect, useRef, type RefObject } from 'react';
import { SectionPanel } from '@/components/common/section-panel';
import { AI_MODEL_MAX } from '@/lib/ai-models';
import { ModelToolbar } from './model-toolbar';
import { clusterRowViews, withRowErrors, type ClusterRowView } from './row-view';
import { ModelCard } from './model-card';
import { ModelEmptyStates, ROW_CLICK_IGNORE_SELECTOR } from './model-row-parts';
import type { ClusterEditor } from './use-cluster-editor';

function useDelegatedCardClick(editor: ClusterEditor, ref: RefObject<HTMLDivElement | null>): void {
  const editorRef = useRef(editor);
  editorRef.current = editor;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target || target.closest(ROW_CLICK_IGNORE_SELECTOR)) return;
      const card = target.closest<HTMLElement>('li[data-row-index]');
      if (!card) return;
      const index = Number(card.dataset.rowIndex);
      if (Number.isInteger(index)) editorRef.current.drawer.open({ index, mode: 'edit' });
    };
    element.addEventListener('click', onClick);
    return () => element.removeEventListener('click', onClick);
  }, [ref]);
}

const ADD_LIMIT_REASON = '已达上限：单个集群最多 50 个模型，请拆分集群。';

function GridNotes() {
  return (
    <details className="rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <summary className="cursor-pointer text-label font-medium text-text-soft">说明</summary>
      <div className="mt-2 flex flex-col gap-1 text-meta text-muted">
        <p>
          模型=上游模型名；映射=原始模型 →
          替换模型；新模型默认同名映射；停用模型后全部映射失效；价格按模型配置。
        </p>
      </div>
    </details>
  );
}

function GridHeader({ atLimit }: { atLimit: boolean }) {
  if (!atLimit) return null;
  return <p className="text-meta text-warn">{ADD_LIMIT_REASON}</p>;
}

export function ModelCardGrid({
  editor,
  onDeleteModel,
}: {
  editor: ClusterEditor;
  onDeleteModel: (index: number) => void;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  useDelegatedCardClick(editor, wrapperRef);
  const allRows = clusterRowViews(editor.values).map((row: ClusterRowView) =>
    withRowErrors(row, editor.form.formState.errors, editor.values),
  );
  const visible = new Set(editor.visibleRowIndexes);
  const shown = allRows.filter((row) => visible.has(row.index));
  const atLimit = allRows.length >= AI_MODEL_MAX;
  return (
    <SectionPanel
      title="模型"
      meta={`${allRows.length}/${AI_MODEL_MAX} · 含停用`}
      data-testid="model-card-grid"
      className="min-w-0"
    >
      <div ref={wrapperRef} className="flex min-w-0 flex-col gap-3">
        <ModelToolbar editor={editor} addFullWidth />
        <GridHeader atLimit={atLimit} />
        <ModelEmptyStates
          editor={editor}
          hasRows={allRows.length > 0}
          filteredOut={allRows.length > 0 && shown.length === 0}
          compact
        />
        {shown.length ? (
          <ul
            aria-label="模型列表"
            aria-busy={editor.saving || undefined}
            className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2"
          >
            {shown.map((row) => (
              <ModelCard
                key={row.index}
                editor={editor}
                row={row}
                total={allRows.length}
                onDeleteModel={onDeleteModel}
              />
            ))}
          </ul>
        ) : null}
        <GridNotes />
      </div>
    </SectionPanel>
  );
}
