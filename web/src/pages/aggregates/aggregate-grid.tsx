import { ArrowUpRight, Boxes, Plus, SearchX } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Aggregate } from '@/lib/api-types';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { WarmParticles } from '@/components/effects/warm-particles';
import { Button } from '@/components/ui/button';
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

/** 聚合网格：<720 1 列 / 720–1199 2 列 / ≥1200 3 列，等宽 + 同排等高（02-ui §1.1）。 */
const GRID_CLASS = 'grid items-stretch gap-3 md:grid-cols-2 xl:grid-cols-3';

/** 骨架与真实网格同列同高下限，数据到达后不跳版（02-ui §5.1 备选方案）。 */
function AggregateSkeletons() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="正在加载聚合"
      data-testid="state-loading"
      className={GRID_CLASS}
    >
      {Array.from({ length: 6 }, (_, index) => (
        <div
          key={index}
          className="sd-skeleton min-h-[180px] rounded-lg border border-border-soft bg-surface md:min-h-[200px]"
        />
      ))}
    </div>
  );
}

function McpPanel() {
  return (
    <div data-testid="state-mcp-panel">
      <EmptyState
        icon={<Boxes aria-hidden className="size-6" />}
        title="MCP 聚合在独立页面管理"
        description="MCP 聚合不在本页计数；成员、工具、Token 与检查都在独立页面管理。"
        primary={
          <Button asChild variant="primary">
            <Link to="/aggregates/mcp">
              打开 MCP 聚合
              <ArrowUpRight aria-hidden className="size-4" />
            </Link>
          </Button>
        }
      />
    </div>
  );
}

/** 页面级空态：面板实底，暖光粒子只作外围背景层，不拦事件。 */
function PageEmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div data-testid="state-empty" className="relative isolate">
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
    <div data-testid="state-filtered-empty">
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
    </div>
  );
}

function GridBody({ props }: { props: AggregateGridProps }) {
  if (props.loading) return <AggregateSkeletons />;
  if (props.error) {
    return (
      <div data-testid="state-error">
        <ErrorState error={props.error} onRetry={props.onRetry} />
      </div>
    );
  }
  if (props.kind === 'mcp') return <McpPanel />;
  if (props.aggregates.length === 0) {
    const filtered = props.kind !== 'all' || Boolean(props.search.trim());
    return filtered ? <FilteredEmptyState /> : <PageEmptyState onCreate={props.onCreate} />;
  }
  return (
    <div className={GRID_CLASS} data-testid="aggregates-grid">
      {props.aggregates.map((aggregate) => (
        <AggregateCard
          key={aggregate.id}
          aggregate={aggregate}
          onEdit={props.onEdit}
          onWizard={props.onWizard}
          onFormats={props.onFormats}
          onTvboxCheck={props.onTvboxCheck}
          onAiInfo={props.onAiInfo}
          onDelete={props.onDelete}
          onToggle={props.onToggle}
          toggling={props.togglingId === aggregate.id}
        />
      ))}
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
