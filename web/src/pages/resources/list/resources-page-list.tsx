import type { CSSProperties } from 'react';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { CardSkeleton } from '@/components/common/card-frame';
import { WarmParticles } from '@/components/effects/warm-particles';
import { Button } from '@/components/ui/button';
import type { Resource } from '@/lib/api-types';
import { cn } from '@/lib/utils';
import type { ResourceView } from './constants';
import type { CreateKind } from './new-resource-kind-picker';
import { ResourceCard, type ResourceCardHandlers } from './resource-card';
import { ResourceTable } from './resource-table';
import { hasActiveFilter, type AiTypeFilter, type FilterKey } from './resource-filters';
import { SubscriptionChecksPanel } from './subscription-checks-panel';

/** 资源网格：<720 1 列 / 720–1199 2 列 / ≥1200 3 列，等宽 + 同排等高（02-ui §1.1）。 */
const GRID_CLASS = 'grid items-stretch gap-3 md:grid-cols-2 xl:grid-cols-3';

function ResourceSkeletons() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="正在加载资源"
      className={GRID_CLASS}
      data-testid="state-loading"
    >
      {Array.from({ length: 6 }, (_, index) => (
        <CardSkeleton key={index} />
      ))}
    </div>
  );
}

function aiEmptyState({
  filtered,
  onClear,
  onCreate,
}: {
  filtered: boolean;
  onClear: () => void;
  onCreate: (kind?: CreateKind) => void;
}) {
  return (
    <EmptyState
      title="还没有 AI 模型"
      description="新建模型后可在聚合配置中发布为 AI 网关，供客户端与 AI 助手使用。"
      primary={
        <Button size="sm" onClick={() => onCreate('ai_model')} data-testid="action-new-ai-model">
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
  );
}

function filteredEmptyState({
  onClear,
  onCreate,
}: {
  onClear: () => void;
  onCreate: (kind?: CreateKind) => void;
}) {
  return (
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
  );
}

function noResourcesEmptyState({ onCreate }: { onCreate: (kind?: CreateKind) => void }) {
  return (
    <div className="relative isolate">
      <WarmParticles />
      <div className="relative z-[1] flex justify-center py-6 lg:px-16 xl:px-[120px]">
        <EmptyState
          className="mx-auto w-full max-w-[640px]"
          testId="empty-state-panel"
          title="还没有资源"
          description="从规则、TVBox 源、书源、订阅清单、AI 模型或通用文件开始。"
          primary={
            <Button size="sm" onClick={() => onCreate()} data-testid="action-create-first-resource">
              新建第一条资源
            </Button>
          }
        />
      </div>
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
      {filter === 'ai_model' && !query
        ? aiEmptyState({ filtered, onClear, onCreate })
        : filtered
          ? filteredEmptyState({ onClear, onCreate })
          : noResourcesEmptyState({ onCreate })}
    </div>
  );
}

function resourcesGrid({
  items,
  baseUrl,
  handlers,
}: {
  items: Resource[];
  baseUrl: string;
  handlers: ResourceCardHandlers;
}) {
  return (
    <div className={cn(GRID_CLASS, 'sd-list-enter')} data-testid="resources-grid">
      {items.map((resource, index) => (
        <ResourceCard
          key={resource.id}
          resource={resource}
          baseUrl={baseUrl}
          handlers={handlers}
          style={{ '--sd-i': index } as CSSProperties}
        />
      ))}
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
  if (filter === 'subscriptions') return <SubscriptionChecksPanel />;
  if (loading) {
    return view === 'table' ? (
      <ResourceTable resources={[]} handlers={handlers} loading />
    ) : (
      <ResourceSkeletons />
    );
  }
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
  return resourcesGrid({ items, baseUrl, handlers });
}
