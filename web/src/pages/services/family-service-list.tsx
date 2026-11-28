import { History, Pencil, Plus, RefreshCw, Server, Trash2 } from 'lucide-react';
import { formatRelative } from '@/lib/format';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { IconPod } from '@/components/common/icon-pod';
import { LoadingState } from '@/components/common/loading-state';
import { StatusChip, type StatusChipTone } from '@/components/common/status-chip';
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

const LAMP_TONE: Record<string, StatusChipTone> = {
  ok: 'success',
  warn: 'warn',
  error: 'danger',
  idle: 'neutral',
  busy: 'info',
};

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
    <div className="flex flex-col gap-6 pt-3" data-testid="family-service-groups">
      {groups.map((group) => (
        <section key={group.name} aria-label={`${group.name} 服务`}>
          <div className="mb-3 flex items-center gap-2 border-b border-border-soft pb-2">
            <h3 className="text-title-sm font-semibold text-text-soft">{group.name}</h3>
            <span className="font-mono text-meta text-dim num">{group.rows.length}</span>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {group.rows.map((service) => (
              <FamilyServiceCard
                key={service.id}
                service={service}
                checking={checkingId === service.id}
                toggling={togglingId === service.id}
                actions={actions}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function FamilyServiceCardHeader({
  service,
  toggling,
  actions,
}: {
  service: FamilyServiceRow;
  toggling: boolean;
  actions: FamilyServiceActions;
}) {
  return (
    <div className="flex items-start gap-3">
      <IconPod kind="mcp" size={40} icon={Server} />
      <div className="min-w-0 flex-1">
        <h4 className="truncate text-title-sm font-semibold text-text" title={service.name}>
          {service.name}
        </h4>
        <p
          className="truncate font-mono text-meta text-muted"
          title={familyHostLabel(service.host)}
        >
          {familyHostLabel(service.host)}
        </p>
      </div>
      <Switch
        checked={service.enabled}
        disabled={toggling}
        aria-label={`启用 ${service.name}`}
        onCheckedChange={(checked) => actions.onToggle(service, checked === true)}
      />
    </div>
  );
}

function FamilyServiceChips({ service }: { service: FamilyServiceRow }) {
  const status = familyStatusInfo(service.lastStatus);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <StatusChip tone={LAMP_TONE[status.lamp] ?? 'neutral'}>{status.label}</StatusChip>
      {service.group ? <Badge>{service.group}</Badge> : null}
      {service.enabled ? null : (
        <Badge tone="neutral" data-testid="service-disabled-badge">
          已停用
        </Badge>
      )}
      {service.lastErrorCode ? (
        <Badge tone="danger">{familyErrorText(service.lastErrorCode)}</Badge>
      ) : null}
    </div>
  );
}

function FamilyServiceStats({ service }: { service: FamilyServiceRow }) {
  return (
    <dl className="grid grid-cols-3 gap-2 border-t border-border-soft pt-3">
      <div className="min-w-0">
        <dt className="text-hint text-dim">延迟</dt>
        <dd className="truncate font-mono text-display font-semibold leading-tight text-text tabular-nums">
          {familyElapsedText(service.lastElapsedMs)}
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="text-hint text-dim">最近检查</dt>
        <dd className="truncate text-meta text-text-soft">
          {formatRelative(service.lastCheckedAt)}
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="text-hint text-dim">间隔</dt>
        <dd className="truncate text-meta text-text-soft">
          {familyIntervalText(service.intervalSeconds)}
        </dd>
      </div>
    </dl>
  );
}

function ServiceAction({
  label,
  hint,
  testId,
  icon: Icon,
  danger,
  loading,
  onClick,
}: {
  label: string;
  hint: string;
  testId: string;
  icon: typeof RefreshCw;
  danger?: boolean;
  loading?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      size="icon-lg"
      variant="ghost"
      aria-label={label}
      title={hint}
      data-testid={testId}
      loading={loading}
      onClick={onClick}
      className={danger ? 'text-danger hover:text-danger' : undefined}
    >
      <Icon aria-hidden className="size-4" />
    </Button>
  );
}

function FamilyServiceCardActions({
  service,
  checking,
  actions,
}: {
  service: FamilyServiceRow;
  checking: boolean;
  actions: FamilyServiceActions;
}) {
  return (
    <div className="mt-auto flex items-center justify-between gap-1 border-t border-border-soft pt-2">
      <ServiceAction
        label={`检查 ${service.name}`}
        hint="立即检查"
        testId={`action-check-service-${service.id}`}
        icon={RefreshCw}
        loading={checking}
        onClick={() => actions.onCheck(service)}
      />
      <div className="flex items-center gap-1">
        <ServiceAction
          label={`历史 ${service.name}`}
          hint="检查历史"
          testId={`action-history-service-${service.id}`}
          icon={History}
          onClick={() => actions.onHistory(service)}
        />
        <ServiceAction
          label={`编辑 ${service.name}`}
          hint="编辑"
          testId={`action-edit-service-${service.id}`}
          icon={Pencil}
          onClick={() => actions.onEdit(service)}
        />
        <ServiceAction
          label={`删除 ${service.name}`}
          hint="删除"
          testId={`action-delete-service-${service.id}`}
          icon={Trash2}
          danger
          onClick={() => actions.onDelete(service)}
        />
      </div>
    </div>
  );
}

function FamilyServiceCard({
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
  return (
    <article
      data-testid={`family-service-${service.id}`}
      aria-label={`家庭服务 ${service.name}`}
      className={`flex min-h-[280px] min-w-0 flex-col gap-3 overflow-clip rounded-md border border-border-soft bg-surface p-4 shadow-card transition-colors hover:border-border-control ${
        service.enabled ? '' : 'opacity-80'
      }`}
    >
      <FamilyServiceCardHeader service={service} toggling={toggling} actions={actions} />
      <FamilyServiceChips service={service} />
      <FamilyServiceStats service={service} />
      <FamilyServiceCardActions service={service} checking={checking} actions={actions} />
    </article>
  );
}
