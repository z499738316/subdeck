import * as React from 'react';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import type { VersionScope, VersionTarget } from './version-model';

export interface VersionDialogRequest {
  scope: VersionScope;
  target: VersionTarget;
  draftDirty?: boolean;
  closeEditor?: boolean;
}

interface McpVersionSource {
  id: number;
  name: string;
  revision?: number | null;
}

function aggregateTarget(aggregate: Aggregate): VersionTarget {
  return {
    id: aggregate.id,
    name: aggregate.name,
    revision: aggregate.revision,
    kind: aggregate.kind,
  };
}

export function useVersionDialogRequest(onCloseEditor: () => void) {
  const [request, setRequest] = React.useState<VersionDialogRequest | null>(null);
  const openAggregate = (aggregate: Aggregate) => {
    setRequest({ scope: 'aggregate', target: aggregateTarget(aggregate) });
  };
  const openEditor = (aggregate: Aggregate, draftDirty: boolean) => {
    setRequest({
      scope: 'aggregate',
      target: aggregateTarget(aggregate),
      draftDirty,
      closeEditor: true,
    });
  };
  const openMcp = (aggregation: McpVersionSource) => {
    setRequest({
      scope: 'mcp',
      target: {
        id: aggregation.id,
        name: aggregation.name,
        revision: aggregation.revision ?? null,
      },
    });
  };
  const close = () => setRequest(null);
  const onRestored = () => {
    if (request?.closeEditor) onCloseEditor();
  };
  return { request, openAggregate, openEditor, openMcp, close, onRestored };
}

export type VersionDialogRequestState = ReturnType<typeof useVersionDialogRequest>;
