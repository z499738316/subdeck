import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import AiModelEditorPage from './ai-model-editor-page';
import ResourceEditorPage from './resource-editor-page';

export default function ResourceEditorRoute() {
  const { id } = useParams();
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: queryKeys.resource(id ?? ''),
    queryFn: ({ signal }) => api.resource(id ?? '', signal),
    enabled: Boolean(id),
  });

  if (!id)
    return (
      <ErrorState
        title="缺少资源 ID"
        message="请从资源列表重新进入。"
        onRetry={() => navigate('/')}
        retryLabel="返回资源"
      />
    );
  if (query.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <LoadingState variant="line" />
        <LoadingState variant="form" rows={4} />
        <LoadingState variant="table" rows={6} />
      </div>
    );
  }
  if (query.isError) {
    return (
      <ErrorState
        title="资源读取失败"
        error={query.error}
        onRetry={() => void query.refetch()}
        retryLabel="重试"
        className="my-8"
      />
    );
  }
  if (!query.data) return null;

  const resource = query.data.resource;
  const reload = () => query.refetch();

  if (resource.kind === 'ai_model') {
    return <AiModelEditorPage resource={resource} reload={reload} />;
  }
  return <ResourceEditorPage resource={resource} reload={reload} />;
}
