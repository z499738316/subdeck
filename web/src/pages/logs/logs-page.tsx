import * as React from 'react';
import { useIsFetching } from '@tanstack/react-query';
import {
  Activity,
  Bell,
  FlaskConical,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/common/page-header';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AccessLogsTab } from './access-logs-tab';
import { AiUsageTab } from './ai-tab';
import { AiSamplingTab } from './ai-sampling-tab';
import { AuditLogsTab } from './audit-logs-tab';
import { LogSettingsDialog } from './log-settings-dialog';
import { LOG_TABS, type LogTab } from './logs-labels';
import { useRefreshLogs } from './logs-queries';
import { useLogsSearch, tabSwitchPatch, notifyRangeToast, type LogsSearch } from './logs-url';
import { NotificationLogsTab } from './notification-logs-tab';
import { TrafficTab } from './traffic-tab';

const TAB_META: { value: LogTab; label: string; icon: React.ReactNode }[] = [
  {
    value: 'traffic',
    label: '流量',
    icon: <Activity aria-hidden className="size-[18px]" />,
  },
  {
    value: 'ai',
    label: 'AI 用量',
    icon: <Sparkles aria-hidden className="size-[18px]" />,
  },
  {
    value: 'sampling',
    label: 'AI 采样',
    icon: <FlaskConical aria-hidden className="size-[18px]" />,
  },
  {
    value: 'access',
    label: '访问日志',
    icon: <ScrollText aria-hidden className="size-[18px]" />,
  },
  {
    value: 'audit',
    label: '操作日志',
    icon: <ShieldCheck aria-hidden className="size-[18px]" />,
  },
  {
    value: 'notify',
    label: '通知记录',
    icon: <Bell aria-hidden className="size-[18px]" />,
  },
];

function readTab(params: URLSearchParams): LogTab {
  const raw = params.get('tab');
  return raw && (LOG_TABS as readonly string[]).includes(raw) ? (raw as LogTab) : 'traffic';
}

function LogsHeaderActions({
  fetching,
  onSettings,
  onRefresh,
}: {
  fetching: number;
  onSettings: () => void;
  onRefresh: () => void;
}) {
  return (
    <>
      <Button variant="secondary" size="lg" onClick={onSettings}>
        <SlidersHorizontal aria-hidden className="size-4" />
        日志设置
      </Button>
      <Button
        variant="secondary"
        size="lg"
        onClick={onRefresh}
        disabled={fetching > 0}
        loading={fetching > 0}
        loadingLabel="刷新中"
        data-testid="logs-refresh"
      >
        <RefreshCw aria-hidden className="size-4" />
        刷新
      </Button>
    </>
  );
}

function logsTabs({
  tab,
  onTabChange,
  refreshToken,
}: {
  tab: LogTab;
  onTabChange: (value: LogTab) => void;
  refreshToken: number;
}) {
  return (
    <Tabs value={tab} onValueChange={(value) => onTabChange(value as LogTab)}>
      <TabsList aria-label="统计与日志分区" className="h-11">
        {TAB_META.map((item) => (
          <TabsTrigger key={item.value} value={item.value} data-testid={`logs-tab-${item.value}`}>
            {item.icon}
            {item.label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="traffic">
        <TrafficTab />
      </TabsContent>
      <TabsContent value="ai">
        <AiUsageTab />
      </TabsContent>
      <TabsContent value="sampling">
        <AiSamplingTab />
      </TabsContent>
      <TabsContent value="access">
        <AccessLogsTab />
      </TabsContent>
      <TabsContent value="audit">
        <AuditLogsTab />
      </TabsContent>
      <TabsContent value="notify">
        <NotificationLogsTab refreshToken={refreshToken} />
      </TabsContent>
    </Tabs>
  );
}

const LOG_FETCH_ROOTS = new Set(['logs', 'ai', 'notifications', 'settings']);

function useTabSwitch(params: URLSearchParams, tab: LogTab, patch: LogsSearch['patch']) {
  const last = React.useRef('');
  React.useEffect(() => {
    last.current = '';
  }, [params]);
  return (target: LogTab) => {
    if (target === tab) return;
    const key = `${params.toString()}=>${target}`;
    if (last.current === key) return;
    last.current = key;
    const plan = tabSwitchPatch(params, target);
    patch(plan.patch);
    if (plan.toast) notifyRangeToast(plan.toast);
  };
}

export default function LogsPage() {
  const { params, patch } = useLogsSearch();
  const tab = readTab(params);
  const rawTab = params.get('tab');
  // 只统计日志相关查询，避免 AppShell 的全量资源/聚合请求把刷新按钮带成 loading。
  const fetching = useIsFetching({
    predicate: (query) => LOG_FETCH_ROOTS.has(String(query.queryKey[0])),
  });
  const refreshLogs = useRefreshLogs();
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [refreshToken, setRefreshToken] = React.useState(0);
  const switchTab = useTabSwitch(params, tab, patch);

  React.useEffect(() => {
    if (rawTab !== null && rawTab !== '' && !(LOG_TABS as readonly string[]).includes(rawTab)) {
      patch({ tab: null }, { replace: true });
    }
  }, [rawTab, patch]);

  const refresh = async () => {
    setRefreshToken((value) => value + 1);
    await refreshLogs();
  };

  return (
    <div className="flex flex-col" data-testid="page-logs">
      <PageHeader
        title="统计与日志"
        description="流量、AI 用量、采样与访问/操作日志。"
        actions={
          <LogsHeaderActions
            fetching={fetching}
            onSettings={() => setSettingsOpen(true)}
            onRefresh={() => void refresh()}
          />
        }
      />
      {logsTabs({ tab, onTabChange: switchTab, refreshToken })}
      <LogSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onSaved={() => {
          setRefreshToken((value) => value + 1);
          void refreshLogs();
        }}
      />
    </div>
  );
}
