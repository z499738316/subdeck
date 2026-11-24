import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Resource } from '@/lib/api-types';
import { McpResourcesView } from '@/pages/mcp/servers/mcp-resources-view';
import type { AvailabilityRange } from './constants';
import { ResourcesPageDialogs } from './resources-page-dialogs';
import { ResourcesPageHeader } from './resources-page-header';
import { ResourcesPageList } from './resources-page-list';
import { ResourcesPageToolbar } from './resources-page-toolbar';
import type { ResourceCardHandlers } from './resource-card';
import { useResourceActions } from './use-resource-actions';
import { useResourcePageData } from './use-resource-page-data';
import { useResourcePageParams } from './use-resources-page';
import { ValidationBanner } from './validation-banner';

function ResourcesPageListSection({
  params,
  data,
  handlers,
  onCreate,
  onClear,
}: {
  params: ReturnType<typeof useResourcePageParams>;
  data: ReturnType<typeof useResourcePageData>;
  handlers: ResourceCardHandlers;
  onCreate: (kind?: Resource['kind']) => void;
  onClear: () => void;
}) {
  return (
    <div className="mt-4 flex flex-col gap-3">
      {params.filter === 'subscriptions' ? null : <ValidationBanner />}
      <ResourcesPageList
        filter={params.filter}
        query={params.query}
        aiType={params.aiType}
        items={data.filtered}
        loading={data.resources.isPending}
        error={data.resources.error}
        view={params.view}
        baseUrl={data.baseUrl}
        handlers={handlers}
        onRetry={() => void data.resources.refetch()}
        onClear={onClear}
        onCreate={onCreate}
      />
    </div>
  );
}

function buildHandlers(
  actions: ReturnType<typeof useResourceActions>,
  onAvailability: (resource: Resource) => void,
  onAccess: (resource: Resource) => void,
): ResourceCardHandlers {
  return {
    onToggle: (resource) => void actions.enable(resource),
    onDuplicate: (resource) => void actions.duplicate(resource),
    onSync: (resource) => actions.request('sync', resource),
    onDelete: (resource) => actions.request('delete', resource),
    onAvailability,
    onAccess,
    togglingId: actions.togglingId,
  };
}

function clearResourceFilters(
  params: ReturnType<typeof useResourcePageParams>,
  navigate: ReturnType<typeof useNavigate>,
): void {
  params.setQuery('');
  params.setAiType('all');
  navigate('/');
}

function resourcesMainBody({
  params,
  data,
  handlers,
  onCreate,
  onClear,
}: {
  params: ReturnType<typeof useResourcePageParams>;
  data: ReturnType<typeof useResourcePageData>;
  handlers: ResourceCardHandlers;
  onCreate: (kind?: Resource['kind']) => void;
  onClear: () => void;
}) {
  return (
    <>
      <div className="flex flex-col">
        <ResourcesPageHeader
          counts={data.counts}
          resultCount={data.filtered.length}
          onCreate={() => onCreate()}
        />
        <ResourcesPageToolbar
          filter={params.filter}
          query={params.query}
          onQueryChange={params.setQuery}
          aiType={params.aiType}
          onAiTypeChange={params.setAiType}
          counts={data.counts}
          aiCounts={data.aiCounts}
          view={params.view}
          onViewChange={params.setView}
          resultCount={data.filtered.length}
          loading={data.resources.isPending}
        />
      </div>
      <ResourcesPageListSection
        params={params}
        data={data}
        handlers={handlers}
        onCreate={onCreate}
        onClear={onClear}
      />
    </>
  );
}

export function ResourcesPageContent() {
  const navigate = useNavigate();
  const params = useResourcePageParams();
  const data = useResourcePageData(params);
  const actions = useResourceActions();
  const [newOpen, setNewOpen] = useState(false);
  const [newKind, setNewKind] = useState<Resource['kind']>('rules');
  const [availability, setAvailability] = useState<Resource | null>(null);
  const [access, setAccess] = useState<Resource | null>(null);
  const [range, setRange] = useState<AvailabilityRange>('24h');
  const openAvailability = (resource: Resource) => {
    setRange('24h');
    setAvailability(resource);
  };
  const handlers = buildHandlers(actions, openAvailability, setAccess);
  const openCreate = (kind: Resource['kind'] = 'rules') => {
    setNewKind(kind);
    setNewOpen(true);
  };
  return (
    <div className="flex flex-col" data-testid="page-resources">
      {params.filter === 'mcp' ? (
        <McpResourcesView params={params} data={data} />
      ) : (
        <>
          {resourcesMainBody({
            params,
            data,
            handlers,
            onCreate: openCreate,
            onClear: () => clearResourceFilters(params, navigate),
          })}
          <ResourcesPageDialogs
            newOpen={newOpen}
            onNewOpenChange={setNewOpen}
            newKind={newKind}
            availability={availability}
            onAvailabilityChange={(open) => !open && setAvailability(null)}
            range={range}
            onRangeChange={setRange}
            access={access}
            onAccessChange={(open) => !open && setAccess(null)}
            pending={actions.pending}
            actionBusy={actions.busy}
            actionError={actions.error}
            onActionOpenChange={actions.close}
            onActionConfirm={() => void actions.confirm()}
          />
        </>
      )}
    </div>
  );
}
