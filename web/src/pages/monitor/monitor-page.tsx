import * as React from 'react';
import { Activity, Server } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { PageHero } from '@/components/common/page-hero';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import HostsTab from './hosts/hosts-tab';
import ServicesTab from './services/services-tab';

type MonitorTab = 'hosts' | 'services';

/** 路径派生 tab：/monitor 视为主机 tab，渲染后 replace 到 /monitor/hosts。 */
function tabFromPath(pathname: string): MonitorTab {
  return pathname.replace(/\/+$/, '') === '/monitor/services' ? 'services' : 'hosts';
}

/**
 * 监控页外壳（02-ui §3/§4）：一级菜单「监控」，两个 tab 独立加载、独立报错。
 * 页面标题只保留 sr-only h1；可见标题由面包屑承担。
 */
export default function MonitorPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const tab = tabFromPath(location.pathname);

  React.useEffect(() => {
    const clean = location.pathname.replace(/\/+$/, '');
    if (clean === '/monitor') navigate('/monitor/hosts', { replace: true });
  }, [location.pathname, navigate]);

  const changeTab = (next: string) => {
    if (next !== tab) navigate(`/monitor/${next}`);
  };

  return (
    <div data-testid="page-monitor" className="flex min-w-0 flex-col gap-4">
      <PageHero title="监控" />
      <Tabs value={tab} onValueChange={changeTab}>
        <TabsList aria-label="监控分区" className="h-11">
          <TabsTrigger value="hosts" className="gap-2">
            <Server aria-hidden className="size-[18px]" />
            主机
          </TabsTrigger>
          <TabsTrigger value="services" className="gap-2">
            <Activity aria-hidden className="size-[18px]" />
            服务
          </TabsTrigger>
        </TabsList>
        <TabsContent value="hosts" data-testid="page-monitor-hosts">
          <h2 className="sr-only">主机管理</h2>
          <HostsTab active={tab === 'hosts'} />
        </TabsContent>
        <TabsContent value="services" data-testid="page-monitor-services">
          <h2 className="sr-only">服务监控</h2>
          <ServicesTab active={tab === 'services'} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
