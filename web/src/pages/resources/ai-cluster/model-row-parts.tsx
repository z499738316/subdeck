/*
 * 模型卡片共用的小部件：类型 Badge、对外名按钮、端点按钮、更多菜单、行错误块。
 * 只消费 clusterRowViews 的只读视图；不写表单。
 */
import { MoreHorizontal, TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { AI_MODEL_MAX } from '@/lib/ai-models';
import { EmptyState } from '@/components/common/empty-state';
import type { ClusterRowView } from './row-view';
import type { ClusterEditor } from './use-cluster-editor';

/** 行/卡片委托点击时忽略的交互元素（按钮、输入、菜单等）。 */
export const ROW_CLICK_IGNORE_SELECTOR =
  'button, a, input, select, textarea, label, summary, [role="menuitem"], [role="menu"], [data-row-ignore-click]';

export function ModelTypeBadge({ view }: { view: ClusterRowView }) {
  return <Badge tone="neutral">{view.typeShort}</Badge>;
}

export function ModelMappingCountButton({
  editor,
  view,
}: {
  editor: ClusterEditor;
  view: ClusterRowView;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={`管理模型 ${view.modelLabel} 的 ${view.mappingCount} 个对外名`}
      title={view.mappingTitle}
      data-testid={`model-mapping-count-${view.index}`}
      onClick={() => editor.goToMappings(view.index)}
      className="h-auto min-h-7 max-w-full justify-start px-1.5 py-1 font-normal"
    >
      {view.mappingCount ? (
        <span className="min-w-0 truncate text-meta text-text-soft">
          {view.mappingCount} 个对外名
        </span>
      ) : (
        <span className="flex min-w-0 items-center gap-1 text-warn">
          <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
          没有对外名
        </span>
      )}
    </Button>
  );
}

export function ModelEndpointButton({
  editor,
  view,
  describedBy,
  className,
}: {
  editor: ClusterEditor;
  view: ClusterRowView;
  describedBy?: string;
  className?: string;
}) {
  const target = editor.drawer.target;
  const expanded = target?.index === view.index && target?.section === 'endpoints';
  const label = view.endpointsInherited
    ? `编辑模型 ${view.modelLabel} 的端点（未配置，自动）`
    : `编辑模型 ${view.modelLabel} 的端点（${view.endpoints.count} 条）`;
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-describedby={describedBy}
      title={
        view.endpointsInherited
          ? `未配置端点，将使用默认端点：${view.endpoints.title}`
          : view.endpoints.title
      }
      data-testid={`model-endpoints-${view.index}`}
      onClick={() =>
        editor.drawer.open({
          index: view.index,
          mode: 'edit',
          section: 'endpoints',
        })
      }
      className={cn('h-auto min-h-7 max-w-full justify-start px-1.5 py-1 font-normal', className)}
    >
      {view.endpointsInherited ? (
        <span className="min-w-0 truncate text-meta text-muted">{view.endpointsAutoText}</span>
      ) : view.endpoints.empty ? (
        <span className="flex min-w-0 items-center gap-1 text-warn">
          <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
          未配置端点
        </span>
      ) : (
        <span className="min-w-0 truncate font-mono text-meta text-text-soft">
          {view.endpoints.text}
        </span>
      )}
    </Button>
  );
}

export function ModelMoreMenu({
  editor,
  view,
  total,
  onDeleteModel,
}: {
  editor: ClusterEditor;
  view: ClusterRowView;
  total: number;
  onDeleteModel: (index: number) => void;
}) {
  const atLimit = total >= AI_MODEL_MAX;
  const lastRow = total <= 1;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`更多操作：${view.modelLabel}`}
          data-testid={`model-more-${view.index}`}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          disabled={atLimit}
          title={atLimit ? '单个集群最多 50 个模型，请拆分集群' : undefined}
          onSelect={() => editor.drawer.open({ index: view.index, mode: 'copy' })}
        >
          复制模型
        </DropdownMenuItem>
        <DropdownMenuItem
          destructive
          disabled={lastRow}
          title={lastRow ? '集群至少保留 1 个模型；如不再使用请停用集群。' : undefined}
          onSelect={() => onDeleteModel(view.index)}
        >
          删除模型
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ModelRowErrorBlock({
  view,
  id,
  onFix,
}: {
  view: ClusterRowView;
  id: string;
  onFix: () => void;
}) {
  if (!view.errorCount) return null;
  return (
    <div id={id} className="flex min-w-0 flex-col gap-1">
      <ul className="flex min-w-0 flex-col gap-0.5 text-meta text-danger">
        {view.errorTexts.map((text) => (
          <li key={text} className="break-words">
            {text.replace(/^：/, '')}
          </li>
        ))}
      </ul>
      <div>
        <Button variant="ghost" size="sm" onClick={onFix}>
          修复
        </Button>
      </div>
    </div>
  );
}

export function ModelEmptyStates({
  editor,
  hasRows,
  filteredOut,
  compact,
}: {
  editor: ClusterEditor;
  hasRows: boolean;
  filteredOut: boolean;
  compact: boolean;
}) {
  if (!hasRows) {
    return (
      <EmptyState
        compact={compact}
        title="还没有模型"
        description="添加模型后网关才会转发；模型名是上游模型名。"
        primary={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => editor.drawer.open({ index: 0, mode: 'create' })}
          >
            添加模型
          </Button>
        }
      />
    );
  }
  if (!filteredOut) return null;
  return (
    <EmptyState
      compact={compact}
      title="没有匹配的模型"
      description="换个关键词，或清除类型/状态筛选。"
      primary={
        <Button variant="secondary" size="sm" onClick={editor.clearModelFilter}>
          清除筛选
        </Button>
      }
    />
  );
}
