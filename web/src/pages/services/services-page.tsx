import * as React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { PageHeader } from '@/components/common/page-header';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ClientsSection } from './clients-section';
import { FamilyServicesSection } from './family-services-section';

const TABS = [
  { value: 'family', label: '家庭服务' },
  { value: 'clients', label: '客户端接入' },
] as const;

type ServicesTab = (typeof TABS)[number]['value'];

function tabFromPath(pathname: string): ServicesTab {
  return pathname.replace(/\/+$/, '').endsWith('/clients') ? 'clients' : 'family';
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
    <div data-testid="page-services" className="flex flex-col gap-3">
      <PageHeader
        index="04"
        eyebrow="接入与状态"
        title="接入与状态"
        description="家庭服务探测、公开状态页与客户端接入情况。"
      />
      <Tabs value={tab} onValueChange={changeTab}>
        <TabsList aria-label="接入与状态分区">
          {TABS.map((item) => (
            <TabsTrigger key={item.value} value={item.value}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {tab === 'clients' ? <ClientsSection /> : <FamilyServicesSection />}
    </div>
  );
}
