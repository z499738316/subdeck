import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, Monitor, Server } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { PageHero } from '@/components/common/page-hero';
import { StatStrip } from '@/components/common/page-toolbar';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { ClientsSection } from './clients-section';
import { FamilyServicesSection } from './family-services-section';
import { normalizeClientStatus, normalizeFamilySummary } from './services-model';

type ServicesTab = 'family' | 'clients';

function tabFromPath(pathname: string): ServicesTab {
  return pathname.replace(/\/+$/, '').endsWith('/clients') ? 'clients' : 'family';
}

function useServicesOverview() {
  const family = useQuery({
    queryKey: queryKeys.familyStatus,
    queryFn: () => api.familyStatus(),
  });
  const clients = useQuery({
    queryKey: queryKeys.clientStatus(7),
    queryFn: () => api.clientStatus(7),
  });
  const summary = React.useMemo(() => normalizeFamilySummary(family.data), [family.data]);
  const clientData = React.useMemo(() => normalizeClientStatus(clients.data), [clients.data]);
  return {
    familyReady: Boolean(family.data),
    clientsReady: Boolean(clients.data),
    summary,
    clients: clientData,
  };
}

function ServicesStats() {
  const overview = useServicesOverview();
  return (
    <StatStrip
      ariaLabel="接入与状态总览"
      items={[
        {
          key: 'family',
          label: '家庭服务',
          value: overview.familyReady ? overview.summary.total : '—',
          hint: overview.familyReady ? `未检查 ${overview.summary.counts.unknown}` : undefined,
          icon: Server,
        },
        {
          key: 'online',
          label: '在线',
          value: overview.familyReady ? overview.summary.counts.online : '—',
          tone: 'success',
          icon: Activity,
        },
        {
          key: 'error',
          label: '异常',
          value: overview.familyReady ? overview.summary.counts.error : '—',
          hint: overview.familyReady
            ? `离线 ${overview.summary.counts.offline} · 需登录 ${overview.summary.counts.auth}`
            : undefined,
          tone: 'danger',
          icon: AlertTriangle,
        },
        {
          key: 'clients',
          label: '客户端',
          value: overview.clientsReady ? overview.clients.entries.length : '—',
          hint: overview.clientsReady ? `近 7 天请求 ${overview.clients.totalRequests}` : undefined,
          icon: Monitor,
        },
      ]}
    />
  );
}

export default function ServicesPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const tab = tabFromPath(location.pathname);

  React.useEffect(() => {
    const clean = location.pathname.replace(/\/+$/, '');
    if (clean === '/services' || clean === '') {
      navigate('/services/family', { replace: true });
    }
  }, [location.pathname, navigate]);

  const changeTab = (next: string) => {
    if (next !== tab) navigate(`/services/${next}`, { replace: true });
  };

  return (
    <div data-testid="page-services" className="flex flex-col gap-6">
      <PageHero title="接入与状态" />
      <ServicesStats />
      <Tabs value={tab} onValueChange={changeTab}>
        <TabsList aria-label="接入与状态分区" className="h-11">
          <TabsTrigger key="family" value="family" className="gap-2">
            <Server aria-hidden className="size-[18px]" />
            家庭服务
          </TabsTrigger>
          <TabsTrigger key="clients" value="clients" className="gap-2">
            <Monitor aria-hidden className="size-[18px]" />
            客户端接入
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === 'clients' ? <ClientsSection /> : <FamilyServicesSection />}
    </div>
  );
}
