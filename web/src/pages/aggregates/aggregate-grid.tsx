import { Boxes, Plus, SearchX } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Aggregate, McpAggregation } from '@/lib/api-types';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { InlineError } from '@/components/common/inline-error';
import { CardSkeleton } from '@/components/common/card-frame';
import { WarmParticles } from '@/components/effects/warm-particles';
import { Button } from '@/components/ui/button';
import { AggregateCard } from './aggregate-card';
import { AggregationCard } from '@/pages/mcp/aggregations/aggregation-card';
import type { AggregateFilter } from './aggregate-model';

export interface AggregateGridProps {
  aggregates: Aggregate[];
  mcpAggregations: McpAggregation[];
  kind: AggregateFilter;
  search: string;
  loading: boolean;
  error: unknown;
  mcpLoading: boolean;
  mcpError: unknown;
  mcpWarning?: string;
  togglingId: number | null;
  mcpTogglingId: number | null;
  checkingId: number | null;
  onRetry: () => void;
  onRetryMcp: () => void;
  onClearFilters: () => void;
  onEdit: (aggregate: Aggregate) => void;
  onWizard: (aggregate: Aggregate) => void;
  onFormats: (aggregate: Aggregate) => void;
  onTvboxCheck: (aggregate: Aggregate) => void;
  onAiInfo: (aggregate: Aggregate) => void;
  onDelete: (aggregate: Aggregate) => void;
  onToggle: (aggregate: Aggregate, enabled: boolean) => void;
  onMcpEdit: (aggregation: McpAggregation) => void;
  onMcpDelete: (aggregation: McpAggregation) => void;
  onMcpCheck: (aggregation: McpAggregation) => void;
  onMcpToggle: (aggregation: McpAggregation, enabled: boolean) => void;
  onCreate: () => void;
  onCreateMcp: () => void;
}

/** 聚合网格：<720 1 列 / 720–1199 2 列 / ≥1200 3 列，等宽 + 同排等高（02-ui §1.1）。 */
const GRID_CLASS = 'grid items-stretch gap-3 md:grid-cols-2 xl:grid-cols-3';

/** 骨架与真实网格同列同高，数据到达后不跳版（02-ui §6.4）。 */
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
        <CardSkeleton key={index} />
      ))}
    </div>
  );
}

/** 页面级空态：面板实底，暖光粒子只作外围背景层，不拦事件。 */
function PageEmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div data-testid="state-empty" className="relative isolate">
      <WarmParticles />
      <div className="relative z-[1] flex justify-center py-6 lg:px-16 xl:px-[120px]">
        <EmptyState
          className="mx-auto w-full max-w-[640px]"
          testId="empty-state-panel"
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

function McpEmptyState({
  onCreateMcp,
  showParticles,
}: {
  onCreateMcp: () => void;
  showParticles: boolean;
}) {
  return (
    <div data-testid="state-mcp-empty" className="relative isolate">
      {showParticles ? <WarmParticles /> : null}
      <div className="relative z-[1] flex justify-center py-6 lg:px-16 xl:px-[120px]">
        <EmptyState
          className="mx-auto w-full max-w-[640px]"
          testId="empty-state-panel"
          icon={<Boxes aria-hidden className="size-6" />}
          title="还没有 MCP 聚合"
          description="把聚合内自建的多个 MCP 合并成一个地址，用同一个 Token 调用全部工具。"
          primary={
            <Button variant="primary" onClick={onCreateMcp}>
              <Plus aria-hidden className="size-4" />
              新建聚合
            </Button>
          }
        />
      </div>
    </div>
  );
}

function FilteredEmptyState({ onClearFilters }: { onClearFilters: () => void }) {
  return (
    <div data-testid="state-filtered-empty">
      <EmptyState
        icon={<SearchX aria-hidden className="size-6" />}
        title="没有匹配的聚合"
        description="换个类型或清空搜索关键词。筛选与搜索都保存在 URL 中。"
        primary={
          <Button variant="secondary" onClick={onClearFilters}>
            清除筛选
          </Button>
        }
        secondary={
          <Button asChild variant="ghost">
            <Link to="/aggregates">查看全部聚合</Link>
          </Button>
        }
      />
    </div>
  );
}

function GridCards({ props }: { props: AggregateGridProps }) {
  const showNormal = props.kind !== 'mcp';
  const showMcp = props.kind === 'all' || props.kind === 'mcp';
  return (
    <div className={GRID_CLASS} data-testid="aggregates-grid">
      {showNormal
        ? props.aggregates.map((aggregate) => (
            <AggregateCard
              key={`aggregate-${aggregate.id}`}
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
          ))
        : null}
      {showMcp
        ? props.mcpAggregations.map((aggregation) => (
            <AggregationCard
              key={`mcp-${aggregation.id}`}
              aggregation={aggregation}
              checking={props.checkingId === aggregation.id}
              updating={props.mcpTogglingId === aggregation.id}
              callbacks={{
                onEdit: props.onMcpEdit,
                onDelete: props.onMcpDelete,
                onCheck: props.onMcpCheck,
                onToggleEnabled: props.onMcpToggle,
              }}
            />
          ))
        : null}
    </div>
  );
}

/** 警告与错误提示：合并视图用内联错误，单视图用整块错误态。 */
function GridNotices({ props }: { props: AggregateGridProps }) {
  const showNormal = props.kind !== 'mcp';
  const showMcp = props.kind === 'all' || props.kind === 'mcp';
  const merged = showNormal && showMcp;
  return (
    <>
      {props.mcpWarning && showMcp ? (
        <p
          className="mb-3 rounded-sm border border-warn bg-warn-soft px-3 py-2 text-label text-warn"
          data-testid="mcp-warning"
        >
          {props.mcpWarning}
        </p>
      ) : null}
      {merged && props.error ? (
        <div className="mb-3">
          <InlineError
            message="普通聚合加载失败"
            onRetry={props.onRetry}
            testId="error-normal-inline"
          />
        </div>
      ) : null}
      {merged && props.mcpError ? (
        <div className="mb-3">
          <InlineError
            message="MCP 聚合加载失败"
            onRetry={props.onRetryMcp}
            testId="error-mcp-inline"
          />
        </div>
      ) : null}
      {showNormal && !merged && props.error ? (
        <div data-testid="state-error">
          <ErrorState error={props.error} onRetry={props.onRetry} />
        </div>
      ) : null}
      {showMcp && !merged && props.mcpError ? (
        <div data-testid="state-mcp-error">
          <ErrorState error={props.mcpError} onRetry={props.onRetryMcp} />
        </div>
      ) : null}
    </>
  );
}

function GridBody({ props }: { props: AggregateGridProps }) {
  const showNormal = props.kind !== 'mcp';
  const showMcp = props.kind === 'all' || props.kind === 'mcp';
  const normalCards = showNormal ? props.aggregates : [];
  const mcpCards = showMcp ? props.mcpAggregations : [];
  const cardCount = normalCards.length + mcpCards.length;
  const anyLoading = (showNormal && props.loading) || (showMcp && props.mcpLoading);
  const anyError = (showNormal && Boolean(props.error)) || (showMcp && Boolean(props.mcpError));
  const showSkeletons = anyLoading && cardCount === 0;
  const filtered = props.kind !== 'all' || Boolean(props.search.trim());

  return (
    <>
      <GridNotices props={props} />
      {showSkeletons ? <AggregateSkeletons /> : null}
      {!showSkeletons && cardCount > 0 ? <GridCards props={props} /> : null}
      {!showSkeletons && cardCount === 0 && !anyError ? (
        props.kind === 'mcp' ? (
          <McpEmptyState onCreateMcp={props.onCreateMcp} showParticles={!props.search.trim()} />
        ) : filtered ? (
          <FilteredEmptyState onClearFilters={props.onClearFilters} />
        ) : (
          <PageEmptyState onCreate={props.onCreate} />
        )
      ) : null}
    </>
  );
}

export function AggregateGrid(props: AggregateGridProps) {
  return (
    <section aria-label="聚合列表" className="mt-4">
      <GridBody props={props} />
    </section>
  );
}
