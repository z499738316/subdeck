import * as React from 'react';
import { useIsFetching } from '@tanstack/react-query';
import {
  Activity,
  Bell,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SceneHeader } from '@/components/effects/scene-header';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AccessLogsTab } from './access-logs-tab';
import { AiUsageTab } from './ai-tab';
import { AuditLogsTab } from './audit-logs-tab';
import { LogSettingsDialog } from './log-settings-dialog';
import { LOG_TABS, type LogTab } from './logs-labels';
import { useRefreshLogs } from './logs-queries';
import { useLogsSearch, type LogsSearch } from './logs-url';
import { NotificationLogsTab } from './notification-logs-tab';
import { TrafficTab } from './traffic-tab';

const TAB_META: { value: LogTab; index: string; label: string; icon: React.ReactNode }[] = [
  {
    value: 'traffic',
    index: '01',
    label: '流量统计',
    icon: <Activity aria-hidden className="size-3.5" />,
  },
  {
    value: 'ai',
    index: '02',
    label: 'AI 消耗',
    icon: <Sparkles aria-hidden className="size-3.5" />,
  },
  {
    value: 'access',
    index: '03',
    label: '访问日志',
    icon: <ScrollText aria-hidden className="size-3.5" />,
  },
  {
    value: 'audit',
    index: '04',
    label: '操作日志',
    icon: <ShieldCheck aria-hidden className="size-3.5" />,
  },
  {
    value: 'notify',
    index: '05',
    label: '通知记录',
    icon: <Bell aria-hidden className="size-3.5" />,
  },
];

function readTab(params: URLSearchParams): LogTab {
  const raw = params.get('tab');
  return raw && (LOG_TABS as readonly string[]).includes(raw) ? (raw as LogTab) : 'traffic';
}

function tabPatch(value: LogTab): { tab: string | null } {
  return { tab: value === 'traffic' ? null : value };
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
      <Button variant="secondary" onClick={onSettings}>
        <SlidersHorizontal aria-hidden className="size-3.5" />
        日志设置
      </Button>
      <Button
        variant="secondary"
        onClick={onRefresh}
        disabled={fetching > 0}
        loading={fetching > 0}
        loadingLabel="刷新中"
        data-testid="logs-refresh"
      >
        <RefreshCw aria-hidden className="size-3.5" />
        刷新
      </Button>
    </>
  );
}

function logsTabs({
  tab,
  patch,
  refreshToken,
}: {
  tab: LogTab;
  patch: LogsSearch['patch'];
  refreshToken: number;
}) {
  return (
    <Tabs value={tab} onValueChange={(value) => patch(tabPatch(value as LogTab))}>
      <TabsList aria-label="统计与日志分区">
        {TAB_META.map((item) => (
          <TabsTrigger key={item.value} value={item.value} data-testid={`logs-tab-${item.value}`}>
            <span className="font-mono text-meta text-dim">{item.index}</span>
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

export default function LogsPage() {
  const { params, patch } = useLogsSearch();
  const tab = readTab(params);
  const rawTab = params.get('tab');
  const fetching = useIsFetching();
  const refreshLogs = useRefreshLogs();
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [refreshToken, setRefreshToken] = React.useState(0);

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
      <SceneHeader
        variant="compact"
        index="05"
        eyebrow="统计与日志"
        title="统计与日志"
        description="公开入口流量、AI 消耗、访问与操作记录，统一在订阅控制台里查看。"
        actions={
          <LogsHeaderActions
            fetching={fetching}
            onSettings={() => setSettingsOpen(true)}
            onRefresh={() => void refresh()}
          />
        }
      />
      {logsTabs({ tab, patch, refreshToken })}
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
