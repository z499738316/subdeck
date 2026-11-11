import { Boxes, Plus, SearchX } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Aggregate } from '@/lib/api-types';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { WarmParticles } from '@/components/effects/warm-particles';
import { Button } from '@/components/ui/button';
import { useIsExpanded } from '@/hooks/use-ui';
import { cn } from '@/lib/utils';
import { AggregateCard } from './aggregate-card';
import type { AggregateFilter } from './aggregate-model';

export interface AggregateGridProps {
  aggregates: Aggregate[];
  kind: AggregateFilter;
  search: string;
  loading: boolean;
  error: unknown;
  togglingId: number | null;
  onRetry: () => void;
  onEdit: (aggregate: Aggregate) => void;
  onWizard: (aggregate: Aggregate) => void;
  onFormats: (aggregate: Aggregate) => void;
  onTvboxCheck: (aggregate: Aggregate) => void;
  onAiInfo: (aggregate: Aggregate) => void;
  onDelete: (aggregate: Aggregate) => void;
  onToggle: (aggregate: Aggregate, enabled: boolean) => void;
  onCreate: () => void;
}

/** 12 栅节奏：两行 5/4/3 与 3/5/4，3 栅走紧凑卡。 */
const CARD_SPANS = [
  'xl:col-span-5',
  'xl:col-span-4',
  'xl:col-span-3',
  'xl:col-span-3',
  'xl:col-span-5',
  'xl:col-span-4',
];

function McpPanel() {
  return (
    <EmptyState
      icon={<Boxes aria-hidden className="size-6" />}
      title="MCP 聚合在独立页面管理"
      description="MCP 成员、工具、Token 与检查有专用页面；本页仅保留类型入口。"
      primary={
        <Button asChild variant="primary">
          <Link to="/aggregates/mcp">打开 MCP 聚合</Link>
        </Button>
      }
    />
  );
}

/** 页面级空态：面板实底，暖光粒子只作外围背景层，不拦事件。 */
function PageEmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="relative isolate">
      <WarmParticles />
      <div className="relative z-[1]">
        <EmptyState
          icon={<Boxes aria-hidden className="size-6" />}
          title="还没有聚合配置"
          description="从一个订阅、规则集或整包配置开始，把它发布成固定公开链接。"
          primary={
            <Button variant="primary" onClick={onCreate}>
              <Plus aria-hidden className="size-4" />
              新建聚合
            </Button>
          }
        />
      </div>
    </div>
  );
}

function FilteredEmptyState() {
  return (
    <EmptyState
      icon={<SearchX aria-hidden className="size-6" />}
      title="没有匹配的聚合"
      description="换个类型或清空搜索关键词。筛选与搜索都保存在 URL 中。"
      primary={
        <Button asChild variant="secondary">
          <Link to="/aggregates">查看全部聚合</Link>
        </Button>
      }
    />
  );
}

function GridBody({ props }: { props: AggregateGridProps }) {
  const expanded = useIsExpanded();
  if (props.loading) return <LoadingState rows={6} />;
  if (props.error) {
    return <ErrorState error={props.error} onRetry={props.onRetry} />;
  }
  if (props.kind === 'mcp') return <McpPanel />;
  if (props.aggregates.length === 0) {
    const filtered = props.kind !== 'all' || Boolean(props.search.trim());
    return filtered ? <FilteredEmptyState /> : <PageEmptyState onCreate={props.onCreate} />;
  }
  const count = props.aggregates.length;
  const rhythmic = count >= 3;
  return (
    <div
      className={cn(
        'grid grid-cols-1 gap-3',
        count > 1 && 'md:grid-cols-2',
        rhythmic && 'xl:grid-cols-12 xl:items-start',
      )}
    >
      {props.aggregates.map((aggregate, index) => {
        const span = rhythmic ? CARD_SPANS[index % CARD_SPANS.length] : undefined;
        const compact = expanded && rhythmic && span === 'xl:col-span-3';
        return (
          <div key={aggregate.id} className={cn('min-w-0', span)}>
            <AggregateCard
              aggregate={aggregate}
              compact={compact}
              onEdit={props.onEdit}
              onWizard={props.onWizard}
              onFormats={props.onFormats}
              onTvboxCheck={props.onTvboxCheck}
              onAiInfo={props.onAiInfo}
              onDelete={props.onDelete}
              onToggle={props.onToggle}
              toggling={props.togglingId === aggregate.id}
            />
          </div>
        );
      })}
    </div>
  );
}

export function AggregateGrid(props: AggregateGridProps) {
  return (
    <section aria-label="聚合列表" className="mt-4">
      <GridBody props={props} />
    </section>
  );
}
