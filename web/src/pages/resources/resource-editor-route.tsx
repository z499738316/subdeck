import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import AiClusterEditorPage from './ai-cluster-editor-page';
import ResourceEditorPage from './resource-editor-page';
import {
  EditorErrorBackLink,
  ResourceEditorErrorState,
  ResourceEditorLoading,
} from './shell/resource-editor-state';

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
      <ResourceEditorErrorState
        title="缺少资源 ID"
        message="请从资源列表重新进入。"
        onRetry={() => navigate('/')}
        retryLabel="返回资源"
        back={<EditorErrorBackLink fallback="/" label="返回资源列表" />}
      />
    );
  if (query.isPending) return <ResourceEditorLoading />;
  if (query.isError) {
    // 加载失败时不知道资源类型，无来路只能回资源列表（02-ui §1 补充）。
    return (
      <ResourceEditorErrorState
        error={query.error}
        onRetry={() => void query.refetch()}
        back={<EditorErrorBackLink fallback="/" label="返回资源列表" />}
      />
    );
  }
  if (!query.data) return null;

  const resource = query.data.resource;
  const reload = () => query.refetch();

  if (resource.kind === 'ai_model') {
    return <AiClusterEditorPage resource={resource} reload={reload} />;
  }
  return <ResourceEditorPage resource={resource} reload={reload} />;
}
