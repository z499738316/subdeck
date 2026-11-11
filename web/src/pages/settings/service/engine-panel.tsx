import { useQuery } from '@tanstack/react-query';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { SectionPanel } from '@/components/common/section-panel';
import { StatusLamp, type LampStatus } from '@/components/common/status-lamp';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import type { SubStoreOverview } from '@/lib/api-types';
import { errorMessage } from '@/lib/errors';

interface EngineView {
  status: LampStatus;
  label: string;
  title: string;
  description: string;
  facts: { label: string; value: string }[];
}

function engineView(
  overview: SubStoreOverview | undefined,
  error: unknown,
  pending: boolean,
): EngineView {
  if (pending) {
    return {
      status: 'busy',
      label: '检查中',
      title: '正在检查订阅引擎…',
      description: '正在读取内置转换核心与代理订阅列表。',
      facts: [],
    };
  }
  if (error) {
    return {
      status: 'error',
      label: '连接失败',
      title: '无法读取订阅引擎状态',
      description: errorMessage(error),
      facts: [],
    };
  }
  if (!overview?.configured) {
    return {
      status: 'warn',
      label: '未就绪',
      title: '订阅引擎尚未就绪',
      description: '内置转换核心未启动，订阅聚合暂不可用；规则与 TVBox 聚合不受影响。',
      facts: [],
    };
  }
  if (!overview.reachable) {
    return {
      status: 'error',
      label: '连接失败',
      title: '无法连接订阅引擎',
      description: overview.error || '请查看容器日志，确认内置转换核心是否正常启动。',
      facts: [],
    };
  }
  const subscriptions = Array.isArray(overview.subscriptions) ? overview.subscriptions : [];
  const collections = Array.isArray(overview.collections)
    ? overview.collections.filter((name) => !String(name).startsWith('__subdeck_'))
    : [];
  return {
    status: 'ok',
    label: '可用',
    title: '订阅引擎已就绪',
    description: '订阅转换与组合功能运行正常。',
    facts: [
      { label: '代理订阅', value: String(subscriptions.length) },
      { label: '组合订阅', value: String(collections.length) },
      { label: '连接方式', value: '内置' },
    ],
  };
}

export function EnginePanel() {
  const query = useQuery({
    queryKey: ['settings', 'engine-overview'],
    queryFn: () => api.substoreOverview(),
    staleTime: 15_000,
  });
  const view = engineView(query.data, query.error, query.isPending || query.isFetching);

  return (
    <SectionPanel
      title="订阅引擎"
      meta={<StatusLamp status={view.status} label={view.label} />}
      data-testid="panel-engine"
    >
      <div className="flex flex-col gap-3">
        <div>
          <p className="text-body font-medium text-text">{view.title}</p>
          <p className="mt-0.5 text-meta text-muted">{view.description}</p>
        </div>
        {view.facts.length ? (
          <dl className="grid gap-2 sm:grid-cols-3">
            {view.facts.map((fact) => (
              <div
                key={fact.label}
                className="rounded-sm border border-border-soft bg-surface-sunken px-3 py-2"
              >
                <dt className="text-meta text-muted">{fact.label}</dt>
                <dd className="font-mono text-body text-text num">{fact.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            data-testid="action-recheck-engine"
          >
            <RefreshCw aria-hidden className="size-3.5" />
            重新检查
          </Button>
          <Button asChild variant="secondary" size="sm">
            <Link to="/aggregates" data-testid="link-manage-subscriptions">
              去管理订阅
              <ArrowRight aria-hidden className="size-3.5" />
            </Link>
          </Button>
        </div>
      </div>
    </SectionPanel>
  );
}
