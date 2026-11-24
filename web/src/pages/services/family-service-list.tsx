import { History, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { formatRelative } from '@/lib/format';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { StatusLamp } from '@/components/common/status-lamp';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  familyElapsedText,
  familyErrorText,
  familyHostLabel,
  familyIntervalText,
  familyStatusInfo,
  groupFamilyServices,
  type FamilyServiceRow,
} from './services-model';

export interface FamilyServiceActions {
  onCheck: (service: FamilyServiceRow) => void;
  onHistory: (service: FamilyServiceRow) => void;
  onEdit: (service: FamilyServiceRow) => void;
  onDelete: (service: FamilyServiceRow) => void;
  onToggle: (service: FamilyServiceRow, enabled: boolean) => void;
  onCreate: () => void;
  onRetry: () => void;
}

function FamilyServiceEmpty({ onCreate }: { onCreate: () => void }) {
  return (
    <div data-testid="state-empty" className="pt-3">
      <EmptyState
        compact
        icon={<Plus aria-hidden className="size-5" />}
        title="还没有家庭服务"
        description="添加 NAS、路由器或自建服务，定期探测在线状态。"
        primary={
          <Button variant="primary" size="sm" onClick={onCreate}>
            <Plus aria-hidden className="size-3.5" />
            新建服务
          </Button>
        }
      />
    </div>
  );
}

export function FamilyServiceList({
  items,
  loading,
  error,
  checkingId,
  togglingId,
  actions,
}: {
  items: FamilyServiceRow[];
  loading: boolean;
  error: unknown;
  checkingId: number | null;
  togglingId: number | null;
  actions: FamilyServiceActions;
}) {
  if (loading) {
    return (
      <div data-testid="state-loading" className="pt-3">
        <LoadingState variant="table" rows={4} />
      </div>
    );
  }
  if (error) {
    return (
      <div data-testid="state-error" className="pt-3">
        <ErrorState compact error={error} onRetry={actions.onRetry} />
      </div>
    );
  }
  if (!items.length) {
    return <FamilyServiceEmpty onCreate={actions.onCreate} />;
  }
  const groups = groupFamilyServices(items);
  return (
    <div className="flex flex-col gap-4 pt-3" data-testid="family-service-groups">
      {groups.map((group) => (
        <div key={group.name}>
          <div className="mb-1 flex items-center gap-2 border-b border-border-soft pb-1">
            <h3 className="text-label font-semibold text-text-soft">{group.name}</h3>
            <span className="font-mono text-meta text-dim">{group.rows.length}</span>
          </div>
          <div className="divide-y divide-border-soft">
            {group.rows.map((service) => (
              <FamilyServiceRowView
                key={service.id}
                service={service}
                checking={checkingId === service.id}
                toggling={togglingId === service.id}
                actions={actions}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function FamilyServiceRowView({
  service,
  checking,
  toggling,
  actions,
}: {
  service: FamilyServiceRow;
  checking: boolean;
  toggling: boolean;
  actions: FamilyServiceActions;
}) {
  const status = familyStatusInfo(service.lastStatus);
  return (
    <div
      data-testid={`family-service-${service.id}`}
      className={`flex flex-col gap-2 py-2.5 lg:flex-row lg:items-center lg:gap-4 ${
        service.enabled ? '' : 'opacity-70'
      }`}
    >
      <ServiceRowMain service={service} />
      <div className="flex flex-wrap items-center gap-3">
        <StatusLamp
          status={status.lamp}
          label={status.label}
          detail={service.lastErrorCode ? familyErrorText(service.lastErrorCode) : undefined}
        />
        <Switch
          checked={service.enabled}
          disabled={toggling}
          aria-label={`启用 ${service.name}`}
          onCheckedChange={(checked) => actions.onToggle(service, checked === true)}
        />
        <ServiceRowActions service={service} checking={checking} actions={actions} />
      </div>
    </div>
  );
}

function ServiceRowMain({ service }: { service: FamilyServiceRow }) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="truncate text-body font-medium text-text">{service.name}</span>
        {service.group ? <Badge>{service.group}</Badge> : null}
        {service.enabled ? null : (
          <Badge tone="neutral" data-testid="service-disabled-badge">
            已停用
          </Badge>
        )}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted">
        <code className="font-mono text-text-soft">{familyHostLabel(service.host)}</code>
        <span>最近 {formatRelative(service.lastCheckedAt)}</span>
        <span>耗时 {familyElapsedText(service.lastElapsedMs)}</span>
        <span>间隔 {familyIntervalText(service.intervalSeconds)}</span>
        {service.lastErrorCode ? (
          <Badge tone="danger">{familyErrorText(service.lastErrorCode)}</Badge>
        ) : null}
      </div>
    </div>
  );
}

function ServiceRowActions({
  service,
  checking,
  actions,
}: {
  service: FamilyServiceRow;
  checking: boolean;
  actions: FamilyServiceActions;
}) {
  return (
    <div className="flex items-center gap-1 max-[390px]:w-full max-[390px]:flex-wrap">
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`检查 ${service.name}`}
        title="立即检查"
        data-testid={`action-check-service-${service.id}`}
        loading={checking}
        onClick={() => actions.onCheck(service)}
      >
        <RefreshCw aria-hidden className="size-3.5" />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`历史 ${service.name}`}
        title="检查历史"
        data-testid={`action-history-service-${service.id}`}
        onClick={() => actions.onHistory(service)}
      >
        <History aria-hidden className="size-3.5" />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`编辑 ${service.name}`}
        title="编辑"
        data-testid={`action-edit-service-${service.id}`}
        onClick={() => actions.onEdit(service)}
      >
        <Pencil aria-hidden className="size-3.5" />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`删除 ${service.name}`}
        title="删除"
        data-testid={`action-delete-service-${service.id}`}
        className="text-danger hover:text-danger"
        onClick={() => actions.onDelete(service)}
      >
        <Trash2 aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}
