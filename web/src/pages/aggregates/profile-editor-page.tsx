import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { AggregateDetail } from '@/pages/aggregates/aggregate-types';
import { toAggregate } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { ProfileEditorScreen } from './profile-editor-screen';

export default function ProfileEditorPage() {
  const { id = '' } = useParams();
  const aggregateQuery = useQuery({
    queryKey: queryKeys.aggregate(id),
    queryFn: () => api.aggregate(id),
    enabled: Boolean(id),
  });
  const aggregate: AggregateDetail | undefined = aggregateQuery.data
    ? toAggregate(aggregateQuery.data.data)
    : undefined;
  if (aggregateQuery.isPending) return <LoadingState variant="form" rows={8} />;
  if (aggregateQuery.isError || !aggregate || aggregate.kind !== 'profile') {
    return (
      <div className="flex flex-col gap-3">
        <ErrorState
          title="整包配置不存在"
          message={
            aggregateQuery.isError ? errorMessage(aggregateQuery.error) : '该聚合不是整包配置。'
          }
          onRetry={() => void aggregateQuery.refetch()}
        />
        <Link className="text-label text-accent hover:underline" to="/aggregates?kind=profile">
          返回聚合列表
        </Link>
      </div>
    );
  }
  return (
    <ProfileEditorScreen aggregate={aggregate} onRefresh={() => void aggregateQuery.refetch()} />
  );
}
