import type { CSSProperties } from 'react';
import { ExternalLink, KeyRound, Link2, Pencil, Radar, Trash2 } from 'lucide-react';
import type { JsonObject } from '@/pages/aggregates/aggregate-types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { StatusLamp } from '@/components/common/status-lamp';
import { TypeBadge } from '@/components/common/type-badge';
import {
  CardActions,
  CardDesc,
  CardHead,
  CardMeta,
  CardPath,
  CardShell,
  CardTitle,
} from '@/components/common/card-frame';
import { ResourceCardGrid } from '@/components/common/resource-card-grid';
import { cardEntryStyle } from '@/components/common/card-entry';
import {
  asCheckItem,
  checkTone,
  sourceKindLabel,
  sourceKindTitle,
  subscriptionSourceKind,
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

/** 头部徽标 ≤3：远程/本地/合并 → 受保护 → 停用。 */
function SubscriptionBadges({ subscription }: { subscription: SubscriptionSummary }) {
  const kind = subscriptionSourceKind(subscription);
  return (
    <>
      <TypeBadge
        code={sourceKindTitle(kind, subscription.mergeSources)}
        label={sourceKindLabel(kind)}
        mono={false}
        className="shrink-0 overflow-hidden"
      />
      {subscription.hasAccessToken ? (
        <Badge tone="success" className="shrink-0">
          <KeyRound aria-hidden className="size-3" />
          受保护
        </Badge>
      ) : null}
      {!subscription.enabled ? (
        <Badge tone="neutral" className="shrink-0">
          停用
        </Badge>
      ) : null}
    </>
  );
}

function subscriptionDesc(subscription: SubscriptionSummary): string {
  const kind = subscriptionSourceKind(subscription);
  return [
    kind === 'merge' ? sourceKindTitle(kind, subscription.mergeSources) : '',
    subscription.host,
    `流程 ${subscription.processCount}`,
    ...subscription.tag,
    subscription.remark,
  ]
    .filter(Boolean)
    .join(' · ');
}

function SubscriptionMeta({ check }: { check?: JsonObject }) {
  const state = asCheckItem(check);
  const detail = `${
    state.latest.ttfbMs ? `TTFB ${Number(state.latest.ttfbMs)}ms` : '暂无响应记录'
  }${state.attention.any ? ' · 需关注' : ''}`;
  return (
    <CardMeta title={`${state.label} · ${detail}`}>
      <StatusLamp status={checkTone(state.status)} label={state.label} />
      <span className="truncate">{detail}</span>
    </CardMeta>
  );
}

function subscriptionPath(subscription: SubscriptionSummary): string {
  const kind = subscriptionSourceKind(subscription);
  if (kind === 'local') return '本地订阅';
  return subscription.host || (kind === 'merge' ? '合并来源' : '远程订阅');
}

/** 「打开」只在订阅与隐藏链接都启用、且链接公开时渲染；受保护链接的完整 URL 只走复制。 */
function openableSubscriptionLink(subscription: SubscriptionSummary): string | null {
  if (subscription.enabled === false) return null;
  if (subscription.hasAccessToken) return null;
  return subscription.link?.publicPath || null;
}

function SubscriptionContentActions({
  subscription,
  busy,
  onLink,
  onCheck,
}: {
  subscription: SubscriptionSummary;
  busy: boolean;
  onLink: (subscription: SubscriptionSummary) => void;
  onCheck: (subscription: SubscriptionSummary) => void;
}) {
  const name = subscription.name;
  const openHref = openableSubscriptionLink(subscription);
  return (
    <>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`链接订阅 ${name}`}
        title="订阅链接"
        onClick={() => onLink(subscription)}
      >
        <Link2 aria-hidden className="size-4" />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`体检订阅 ${name}`}
        title="体检"
        disabled={busy}
        onClick={() => onCheck(subscription)}
      >
        <Radar aria-hidden className="size-4" />
      </Button>
      {openHref ? (
        <Button asChild size="icon-sm" variant="ghost">
          <a
            href={openHref}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`打开订阅 ${name}`}
            title="打开"
          >
            <ExternalLink aria-hidden className="size-4" />
          </a>
        </Button>
      ) : null}
    </>
  );
}

function SubscriptionDangerActions({
  subscription,
  onEdit,
  onDelete,
}: {
  subscription: SubscriptionSummary;
  onEdit: (subscription: SubscriptionSummary) => void;
  onDelete: (subscription: SubscriptionSummary) => void;
}) {
  const visibleName = summaryTitle(subscription);
  return (
    <>
      <Button
        variant="danger-outline"
        size="icon-sm"
        aria-label={`删除订阅 ${subscription.name}`}
        title={`删除订阅 ${visibleName}`}
        onClick={() => onDelete(subscription)}
      >
        <Trash2 aria-hidden className="size-4" />
      </Button>
      <Button
        variant="secondary"
        size="sm"
        className="max-xl:w-10 max-xl:px-0"
        aria-label={`编辑订阅 ${subscription.name}`}
        title={`编辑订阅 ${visibleName}`}
        onClick={() => onEdit(subscription)}
      >
        <Pencil aria-hidden className="size-3.5" />
        <span className="max-xl:sr-only">编辑</span>
      </Button>
    </>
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
  style,
}: SubscriptionRowProps & { style?: CSSProperties }) {
  const title = summaryTitle(subscription);
  const desc = subscriptionDesc(subscription);
  return (
    <CardShell
      label={`订阅 ${subscription.name}`}
      testId={`subscription-card-${subscription.name}`}
      kind="subscription"
      style={style}
      container
    >
      <CardHead
        left={<SubscriptionBadges subscription={subscription} />}
        right={
          <Switch
            hitArea="card"
            checked={subscription.enabled}
            disabled={busy}
            aria-label={subscription.enabled ? '停用订阅' : '启用订阅'}
            onCheckedChange={(checked) => onToggle(subscription, checked === true)}
          />
        }
      />
      <CardTitle title={title}>{title}</CardTitle>
      <CardPath title={subscriptionPath(subscription)}>{subscriptionPath(subscription)}</CardPath>
      <CardDesc title={desc || undefined}>{desc || '暂无来源信息'}</CardDesc>
      <SubscriptionMeta check={check} />
      <CardActions
        left={
          <SubscriptionContentActions
            subscription={subscription}
            busy={busy}
            onLink={onLink}
            onCheck={onCheck}
          />
        }
        right={
          <SubscriptionDangerActions
            subscription={subscription}
            onEdit={onEdit}
            onDelete={onDelete}
          />
        }
      />
    </CardShell>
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
    <ResourceCardGrid testId="subscriptions-grid">
      {items.map((subscription, index) => (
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
          style={cardEntryStyle(index)}
        />
      ))}
    </ResourceCardGrid>
  );
}
