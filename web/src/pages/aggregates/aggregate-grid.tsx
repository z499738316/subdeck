import { Boxes, Plus, SearchX } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Aggregate } from '@/lib/api-types';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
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

function GridBody({ props }: { props: AggregateGridProps }) {
  if (props.loading) return <LoadingState rows={6} />;
  if (props.error) {
    return <ErrorState error={props.error} onRetry={props.onRetry} />;
  }
  if (props.kind === 'mcp') return <McpPanel />;
  if (props.aggregates.length === 0) {
    const filtered = props.kind !== 'all' || Boolean(props.search.trim());
    return (
      <EmptyState
        icon={
          filtered ? (
            <SearchX aria-hidden className="size-6" />
          ) : (
            <Boxes aria-hidden className="size-6" />
          )
        }
        title={filtered ? '没有匹配的聚合' : '还没有聚合配置'}
        description={
          filtered
            ? '换个类型或清空搜索关键词。筛选与搜索都保存在 URL 中。'
            : '从一个订阅、规则集或整包配置开始，把它发布成固定公开链接。'
        }
        primary={
          filtered ? (
            <Button asChild variant="secondary">
              <Link to="/aggregates">查看全部聚合</Link>
            </Button>
          ) : (
            <Button variant="primary" onClick={props.onCreate}>
              <Plus aria-hidden className="size-4" />
              新建聚合
            </Button>
          )
        }
      />
    );
  }
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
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
    <section aria-label="聚合列表" className="mt-3">
      <GridBody props={props} />
    </section>
  );
}
