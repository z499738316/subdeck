import type { CSSProperties } from 'react';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { WarmParticles } from '@/components/effects/warm-particles';
import { Button } from '@/components/ui/button';
import { useIsExpanded } from '@/hooks/use-ui';
import type { Resource } from '@/lib/api-types';
import { cn } from '@/lib/utils';
import type { ResourceView } from './constants';
import type { CreateKind } from './new-resource-kind-picker';
import { ResourceCard, type ResourceCardHandlers } from './resource-card';
import { ResourceTable } from './resource-table';
import { hasActiveFilter, type AiTypeFilter, type FilterKey } from './resource-filters';
import { SubscriptionChecksPanel } from './subscription-checks-panel';

/** 12 栅 5/4/3 + 3/5/4 斜向节奏（02-ui §2.3），按 index 循环。 */
const GRID_SPANS = [
  'xl:col-span-5',
  'xl:col-span-4',
  'xl:col-span-3',
  'xl:col-span-3',
  'xl:col-span-5',
  'xl:col-span-4',
] as const;

function isCompactIndex(index: number): boolean {
  const slot = index % 6;
  return slot === 2 || slot === 3;
}

function ResourceSkeletons() {
  return (
    <div
      className="grid gap-3 min-[720px]:grid-cols-2 xl:grid-cols-12 xl:items-start"
      data-testid="state-loading"
      aria-label="正在加载资源"
    >
      {Array.from({ length: 8 }, (_, index) => (
        <div
          key={index}
          className={cn(
            'sd-skeleton rounded-lg border border-border-soft bg-surface',
            GRID_SPANS[index % 6],
            isCompactIndex(index) ? 'h-[184px]' : 'h-[214px]',
          )}
        />
      ))}
    </div>
  );
}

function ResourcesEmptyState({
  filter,
  query,
  aiType,
  onClear,
  onCreate,
}: {
  filter: FilterKey;
  query: string;
  aiType: AiTypeFilter;
  onClear: () => void;
  onCreate: (kind?: CreateKind) => void;
}) {
  const filtered = hasActiveFilter(filter, query, aiType);
  return (
    <div data-testid="state-empty">
      {filter === 'ai_model' && !query ? (
        <EmptyState
          title="还没有 AI 模型"
          description="新建模型后可在聚合配置中发布为 AI 网关，供客户端与 AI 助手使用。"
          primary={
            <Button
              size="sm"
              onClick={() => onCreate('ai_model')}
              data-testid="action-new-ai-model"
            >
              新建 AI 模型
            </Button>
          }
          secondary={
            filtered ? (
              <Button size="sm" variant="ghost" onClick={onClear}>
                清除筛选
              </Button>
            ) : null
          }
        />
      ) : filtered ? (
        <EmptyState
          title="没有匹配的资源"
          description="换个关键词，或清除筛选与搜索条件后查看全部资源。"
          primary={
            <Button size="sm" variant="secondary" onClick={onClear}>
              清除筛选
            </Button>
          }
          secondary={
            <Button size="sm" variant="ghost" onClick={() => onCreate()}>
              新建资源
            </Button>
          }
        />
      ) : (
        <div className="relative">
          <WarmParticles />
          <div className="relative z-[1]">
            <EmptyState
              title="还没有资源"
              description="从规则、TVBox 源、书源、订阅清单、AI 模型或通用文件开始。"
              primary={
                <Button
                  size="sm"
                  onClick={() => onCreate()}
                  data-testid="action-create-first-resource"
                >
                  新建第一条资源
                </Button>
              }
            />
          </div>
        </div>
      )}
    </div>
  );
}

export function ResourcesPageList({
  filter,
  query,
  aiType,
  items,
  loading,
  error,
  view,
  baseUrl,
  handlers,
  onRetry,
  onClear,
  onCreate,
}: {
  filter: FilterKey;
  query: string;
  aiType: AiTypeFilter;
  items: Resource[];
  loading: boolean;
  error: unknown;
  view: ResourceView;
  baseUrl: string;
  handlers: ResourceCardHandlers;
  onRetry: () => void;
  onClear: () => void;
  onCreate: (kind?: CreateKind) => void;
}) {
  const expanded = useIsExpanded();
  if (filter === 'subscriptions') return <SubscriptionChecksPanel />;
  if (loading) return <ResourceSkeletons />;
  if (error) {
    return (
      <div data-testid="state-error">
        <ErrorState title="资源加载失败" error={error} onRetry={onRetry} />
      </div>
    );
  }
  if (!items.length) {
    return (
      <ResourcesEmptyState
        filter={filter}
        query={query}
        aiType={aiType}
        onClear={onClear}
        onCreate={onCreate}
      />
    );
  }
  if (view === 'table') return <ResourceTable resources={items} handlers={handlers} />;
  const useTwelveGrid = items.length >= 3;
  return (
    <div
      className={cn(
        'sd-list-enter grid gap-3 min-[720px]:grid-cols-2',
        useTwelveGrid ? 'xl:grid-cols-12 xl:items-start' : 'xl:grid-cols-3',
      )}
    >
      {items.map((resource, index) => (
        <ResourceCard
          key={resource.id}
          resource={resource}
          baseUrl={baseUrl}
          handlers={handlers}
          compact={expanded && useTwelveGrid && isCompactIndex(index)}
          className={useTwelveGrid ? GRID_SPANS[index % 6] : undefined}
          style={{ '--sd-i': index } as CSSProperties}
        />
      ))}
    </div>
  );
}
