/**
 * 设置页「角色管理」面板（Phase 4 批 5，02-ui §3.1）：面板头 + 结果行 + Radix Tabs
 * 「角色列表 / 回答反馈」；汇总查询与反馈子视图默认页同键，页面只发一次默认请求。
 */
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { AiWorkbenchRoleItem } from '@/lib/contracts/generated';
import {
  FeedbackView,
  feedbackQueryKey,
  fetchFeedbackPage,
  type FeedbackFilter,
} from './feedback-view';
import { RoleDialog, type RoleDialogMode } from './role-dialog';
import { RoleList } from './role-list';

function RolesPanelHead({ onCreate }: { onCreate(): void }): React.ReactElement {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3
          id="roles-title"
          tabIndex={-1}
          className="text-base font-semibold focus-visible:outline-2 focus-visible:outline-focus-ring"
        >
          角色管理
        </h3>
        <p className="mt-0.5 text-meta text-muted">
          内置角色可编辑与启停；自定义角色可新建、编辑、删除
        </p>
      </div>
      <Button variant="primary" data-testid="role-create" onClick={onCreate}>
        新建角色
      </Button>
    </div>
  );
}

function useRolesPanelModel() {
  const queryClient = useQueryClient();
  const [result, setResult] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<'list' | 'feedback'>('list');
  const [feedbackFilter, setFeedbackFilter] = React.useState<FeedbackFilter>({});
  const [dialog, setDialog] = React.useState<RoleDialogMode | null>(null);
  const feedbackTabRef = React.useRef<HTMLButtonElement>(null);
  const [pendingTabFocus, setPendingTabFocus] = React.useState(false);
  const summaryQuery = useQuery({
    queryKey: feedbackQueryKey({}),
    queryFn: () => fetchFeedbackPage({}),
    retry: false,
  });
  React.useEffect(() => {
    if (tab === 'feedback' && pendingTabFocus) {
      feedbackTabRef.current?.focus();
      setPendingTabFocus(false);
    }
  }, [tab, pendingTabFocus]);
  const byRole = summaryQuery.isSuccess ? summaryQuery.data?.summary.byRole : undefined;
  const viewDown = (role: AiWorkbenchRoleItem): void => {
    setFeedbackFilter({ rating: 'down', agentId: role.id });
    setTab('feedback');
    setPendingTabFocus(true);
  };
  const dialogDone = (message: string): void => {
    setDialog(null);
    setResult(message);
    void queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'roles'] });
  };
  return {
    result,
    setResult,
    tab,
    setTab,
    feedbackFilter,
    setFeedbackFilter,
    dialog,
    setDialog,
    feedbackTabRef,
    byRole,
    viewDown,
    dialogDone,
  };
}

export function RolesPanel(): React.ReactElement {
  const model = useRolesPanelModel();
  return (
    <section
      data-panel="roles"
      data-testid="roles-panel"
      aria-labelledby="roles-title"
      className="rounded-md border border-border bg-surface-raised p-4"
    >
      <RolesPanelHead onCreate={() => model.setDialog({ kind: 'create' })} />
      {model.result !== null ? (
        <p role="status" className="mt-2 text-meta text-muted" data-testid="roles-status">
          {model.result}
        </p>
      ) : null}
      <Tabs
        value={model.tab}
        onValueChange={(value) => model.setTab(value === 'feedback' ? 'feedback' : 'list')}
        data-testid="roles-tabs"
        className="mt-3"
      >
        <TabsList aria-label="角色管理视图">
          <TabsTrigger value="list">角色列表</TabsTrigger>
          <TabsTrigger value="feedback" ref={model.feedbackTabRef}>
            回答反馈
          </TabsTrigger>
        </TabsList>
        <TabsContent value="list">
          <RoleList
            byRole={model.byRole}
            onEdit={(role) => model.setDialog({ kind: 'edit', role })}
            onViewDown={model.viewDown}
            onResult={model.setResult}
          />
        </TabsContent>
        <TabsContent value="feedback">
          <FeedbackView filter={model.feedbackFilter} onFilterChange={model.setFeedbackFilter} />
        </TabsContent>
      </Tabs>
      {model.dialog !== null ? (
        <RoleDialog
          mode={model.dialog}
          onClose={() => model.setDialog(null)}
          onDone={model.dialogDone}
        />
      ) : null}
    </section>
  );
}
