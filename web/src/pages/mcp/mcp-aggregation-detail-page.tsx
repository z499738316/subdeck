import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { AggregationDetailScreen } from './aggregations/aggregation-detail-screen';

export default function McpAggregationDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const valid = Number.isInteger(id) && id > 0;
  const navigate = useNavigate();
  const detailQuery = useQuery({
    queryKey: queryKeys.mcpAggregation(id),
    queryFn: () => api.mcpAggregation(id),
    enabled: valid,
  });
  const missing = detailQuery.isError && (detailQuery.error as { status?: number })?.status === 404;
  React.useEffect(() => {
    if (!valid || missing) {
      toast.error('聚合不存在', '已返回聚合列表');
      navigate('/aggregates?kind=mcp', { replace: true });
    }
  }, [valid, missing, navigate]);
  if (!valid || missing) return null;
  if (detailQuery.isPending) {
    return (
      <div data-testid="page-mcp-aggregate">
        <LoadingState variant="form" rows={5} />
      </div>
    );
  }
  const aggregation = detailQuery.data?.data.aggregation;
  if (detailQuery.isError || !aggregation) {
    return (
      <div data-testid="page-mcp-aggregate">
        <ErrorState error={detailQuery.error} onRetry={() => void detailQuery.refetch()} />
      </div>
    );
  }
  return <AggregationDetailScreen aggregation={aggregation} />;
}
