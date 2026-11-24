import { ExternalLink, KeyRound, Link2, Pencil, Radar, Trash2 } from 'lucide-react';
import type { JsonObject } from '@/lib/api-types';
import { TypeBadge } from '@/components/common/type-badge';
import { StatusLamp } from '@/components/common/status-lamp';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  asCheckItem,
  checkTone,
  summaryTitle,
  type SubscriptionSummary,
} from './subscription-model';

export interface SubscriptionRowProps {
  subscription: SubscriptionSummary;
  check?: JsonObject;
  busy: boolean;
  onEdit: (subscription: SubscriptionSummary) => void;
  onLink: (subscription: SubscriptionSummary) => void;
  onCheck: (subscription: SubscriptionSummary) => void;
  onDelete: (subscription: SubscriptionSummary) => void;
  onToggle: (subscription: SubscriptionSummary, enabled: boolean) => void;
}

function SubscriptionMeta({ subscription }: { subscription: SubscriptionSummary }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted">
      {subscription.host ? <span className="break-all">{subscription.host}</span> : null}
      <span>流程 {subscription.processCount}</span>
      {subscription.tag.map((tag) => (
        <span key={tag} className="rounded-xs bg-surface-sunken px-1.5 py-0.5">
          {tag}
        </span>
      ))}
      {subscription.remark ? <span className="break-all">{subscription.remark}</span> : null}
    </div>
  );
}

function SubscriptionActions({
  subscription,
  busy,
  onEdit,
  onLink,
  onCheck,
  onDelete,
}: {
  subscription: SubscriptionSummary;
  busy: boolean;
  onEdit: (subscription: SubscriptionSummary) => void;
  onLink: (subscription: SubscriptionSummary) => void;
  onCheck: (subscription: SubscriptionSummary) => void;
  onDelete: (subscription: SubscriptionSummary) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5 border-t border-border-soft pt-2">
      <Button variant="ghost" size="sm" onClick={() => onEdit(subscription)}>
        <Pencil aria-hidden className="size-3.5" />
        编辑
      </Button>
      <Button variant="ghost" size="sm" onClick={() => onLink(subscription)}>
        <Link2 aria-hidden className="size-3.5" />
        链接
      </Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => onCheck(subscription)}>
        <Radar aria-hidden className="size-3.5" />
        体检
      </Button>
      {subscription.link ? (
        <Button asChild variant="ghost" size="sm">
          <a
            href={`/sub/${String(subscription.link.slug || '')}.yaml`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink aria-hidden className="size-3.5" />
            打开
          </a>
        </Button>
      ) : null}
      <Button
        variant="danger-outline"
        size="sm"
        className="sm:ml-auto"
        onClick={() => onDelete(subscription)}
      >
        <Trash2 aria-hidden className="size-3.5" />
        删除
      </Button>
    </div>
  );
}

function SubscriptionRowHeader({
  subscription,
  busy,
  onToggle,
}: {
  subscription: SubscriptionSummary;
  busy: boolean;
  onToggle: (subscription: SubscriptionSummary, enabled: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <TypeBadge code={subscription.source === 'local' ? 'local' : 'remote'} />
          {subscription.hasAccessToken ? (
            <span className="inline-flex items-center gap-1 text-meta text-success">
              <KeyRound aria-hidden className="size-3" />
              受保护
            </span>
          ) : null}
          {!subscription.enabled ? (
            <span className="rounded-xs border border-border-strong px-1 text-meta text-muted">
              已停用
            </span>
          ) : null}
        </div>
        <h3 className="mt-1 truncate text-body font-semibold text-text">
          {summaryTitle(subscription)}
        </h3>
        <p className="break-all font-mono text-meta text-muted">{subscription.name}</p>
      </div>
      <Switch
        checked={subscription.enabled}
        disabled={busy}
        aria-label={subscription.enabled ? '停用订阅' : '启用订阅'}
        onCheckedChange={(checked) => onToggle(subscription, checked === true)}
      />
    </div>
  );
}

function SubscriptionRow({
  subscription,
  check,
  busy,
  onEdit,
  onLink,
  onCheck,
  onDelete,
  onToggle,
}: SubscriptionRowProps) {
  const state = asCheckItem(check);
  return (
    <article
      className="flex min-w-0 flex-col gap-2 rounded-sm border border-border-soft bg-surface p-3"
      aria-label={`订阅 ${subscription.name}`}
    >
      <SubscriptionRowHeader subscription={subscription} busy={busy} onToggle={onToggle} />
      <SubscriptionMeta subscription={subscription} />
      <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-muted">
        <StatusLamp status={checkTone(state.status)} label={state.label} />
        <span>
          {state.latest.ttfbMs ? `TTFB ${Number(state.latest.ttfbMs)}ms` : '暂无响应记录'}
          {state.attention.any ? ' · 需关注' : ''}
        </span>
      </div>
      <SubscriptionActions
        subscription={subscription}
        busy={busy}
        onEdit={onEdit}
        onLink={onLink}
        onCheck={onCheck}
        onDelete={onDelete}
      />
    </article>
  );
}

export function SubscriptionList({
  items,
  checks,
  busyName,
  onEdit,
  onLink,
  onCheck,
  onDelete,
  onToggle,
}: {
  items: SubscriptionSummary[];
  checks: JsonObject[];
  busyName: string;
  onEdit: (subscription: SubscriptionSummary) => void;
  onLink: (subscription: SubscriptionSummary) => void;
  onCheck: (subscription: SubscriptionSummary) => void;
  onDelete: (subscription: SubscriptionSummary) => void;
  onToggle: (subscription: SubscriptionSummary, enabled: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {items.map((subscription) => (
        <SubscriptionRow
          key={subscription.name}
          subscription={subscription}
          check={checks.find((item) => item.name === subscription.name)}
          busy={busyName === subscription.name}
          onEdit={onEdit}
          onLink={onLink}
          onCheck={onCheck}
          onDelete={onDelete}
          onToggle={onToggle}
        />
      ))}
    </div>
  );
}
