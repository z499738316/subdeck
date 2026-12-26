/**
 * 写能力开关面板（批次 4，02-ui §8.4）：筛选片、四列行、开关状态矩阵、编辑弹窗；
 * 角色名单来自接口（S3），前端不写死角色名。行/筛选/弹窗拆分在 capability-row.tsx /
 * capability-dialog.tsx（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { aiWorkbenchApi, aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import { CapabilityEditDialog } from './capability-dialog';
import { CapabilityListState, CapabilityPanelHead } from './capability-row';
import type { CapabilityFilter, CapabilityRow, CapabilityToggleApi } from './capability-row';

/** 开关提交（写/删除类启用必须带角色；停用保留现有角色清单）。 */
function useCapabilityToggle(queryClient: ReturnType<typeof useQueryClient>): CapabilityToggleApi {
  const toggle = useMutation({
    retry: false,
    mutationFn: async (input: { row: CapabilityRow; enabled: boolean; roleVisibility: string[] }) =>
      aiWorkbenchApi.capabilityOverride(input.row.toolName, {
        enabled: input.enabled,
        // 写/删除类启用必须带角色；停用保留现有角色清单。
        roleVisibility: input.enabled
          ? input.roleVisibility.length > 0
            ? input.roleVisibility
            : []
          : input.row.roleVisibility,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'capabilities'] });
    },
  });
  return toggle;
}

export function CapabilityPanel(): React.ReactElement {
  const queryClient = useQueryClient();
  const capsQuery = useQuery({
    queryKey: ['ai-workbench', 'capabilities'],
    queryFn: () => aiWorkbenchApi.capabilities(),
    retry: false,
  });
  const rolesQuery = useQuery({
    queryKey: ['ai-workbench', 'roles'],
    queryFn: () => aiWorkbenchConfigApi.roles(),
    retry: false,
  });
  const [filter, setFilter] = React.useState<CapabilityFilter>('write');
  const [editing, setEditing] = React.useState<CapabilityRow | null>(null);
  const rows = (capsQuery.data?.data ?? []) as unknown as CapabilityRow[];
  const filtered = rows.filter((row) =>
    filter === 'write' ? row.risk !== 'read' : row.risk === 'read',
  );
  const roles = rolesQuery.data?.data.roles ?? [];
  const toggle = useCapabilityToggle(queryClient);
  const writeCount = rows.filter((row) => row.risk !== 'read').length;
  const readCount = rows.length - writeCount;
  return (
    <section
      className="rounded-md border border-border bg-surface-raised p-4"
      data-panel="capabilities"
      data-testid="capability-panel"
    >
      <CapabilityPanelHead
        filter={filter}
        writeCount={writeCount}
        readCount={readCount}
        onChange={setFilter}
      />
      <CapabilityListState
        isLoading={capsQuery.isLoading}
        isError={capsQuery.isError}
        rows={filtered}
        toggle={toggle}
        onEdit={setEditing}
      />
      <CapabilityEditDialog
        row={editing}
        roles={roles}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'capabilities'] });
        }}
      />
    </section>
  );
}
