import type { CSSProperties, ReactNode } from 'react';
import { Pencil, Radar, RadioTower, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  CardActions,
  CardDescLines,
  CardHead,
  CardIconAction,
  CardMeta,
  CardPath,
  CardShell,
  CardTitle,
} from '@/components/common/card-frame';
import { CardFacts } from '@/components/common/card-facts';
import { IconPod } from '@/components/common/icon-pod';
import { StatusChip } from '@/components/common/status-chip';
import { ResourceCardGrid } from '@/components/common/resource-card-grid';
import { cardEntryStyle } from '@/components/common/card-entry';
import { TypeBadge } from '@/components/common/type-badge';
import { formatRelative } from '@/lib/format';
import { errorMessage } from '@/lib/errors';
import {
  expireDateText,
  expireText,
  trafficText,
  ttfbText,
  type SubscriptionCheckView,
} from './subscription-check-model';
import {
  useSubscriptionCardActions,
  type SubscriptionCardActions,
} from './use-subscription-card-actions';

/** 「全部」列表里的订阅卡片段：与资源/MCP 卡同栅格；count 进入工具栏结果数。 */
export interface ResourceListSubscriptionSection {
  cards: ReactNode;
  /** 实际渲染的订阅卡数（已按搜索词过滤）。 */
  count: number;
  /** 是否有订阅卡命中搜索（空态判定用）。 */
  hasItems: boolean;
  /** 加载/失败提示（资源未加载完时不展示）。 */
  status?: ReactNode;
}

function SubscriptionBadges({ item }: { item: SubscriptionCheckView }) {
  return (
    <>
      <TypeBadge
        code={item.source === 'local' ? 'local' : 'remote'}
        label={item.source === 'local' ? '本地' : '远程'}
        mono={false}
        className="shrink-0 overflow-hidden"
      />
      {item.attention.any ? (
        <Badge tone="warn" className="shrink-0">
          需关注
        </Badge>
      ) : null}
      {!item.enabled ? (
        <Badge tone="neutral" className="shrink-0">
          已停用
        </Badge>
      ) : null}
    </>
  );
}

/** 卡片操作：左体检，右删除/编辑；启停在卡头。 */
function SubscriptionCardActionBar({
  item,
  actions,
}: {
  item: SubscriptionCheckView;
  actions: SubscriptionCardActions;
}) {
  const name = item.displayName || item.name;
  return (
    <CardActions
      testId={`subscription-card-actions-${item.name}`}
      left={
        <CardIconAction
          label={`体检订阅 ${name}`}
          hint="体检"
          icon={Radar}
          loading={actions.checking}
          disabled={actions.busy && !actions.checking}
          onClick={actions.check}
          testId={`action-check-subscription-${item.name}`}
        />
      }
      right={
        <>
          <CardIconAction
            danger
            label={`删除订阅 ${name}`}
            icon={Trash2}
            disabled={actions.busy}
            onClick={actions.requestDelete}
            testId={`action-delete-subscription-${item.name}`}
          />
          <CardIconAction
            label={`编辑订阅 ${name}`}
            icon={Pencil}
            variant="secondary"
            disabled={actions.busy}
            onClick={actions.requestEdit}
            testId={`action-edit-subscription-${item.name}`}
          />
        </>
      }
    />
  );
}

/** 标题区：IconPod + 显示名 + host；无 host 不展示内部标识。 */
function SubscriptionIdentity({ item, title }: { item: SubscriptionCheckView; title: string }) {
  const path = item.host || (item.source === 'local' ? '本地订阅' : '远程订阅');
  return (
    <div className="flex min-w-0 items-start gap-3">
      <IconPod kind="substore" size={40} icon={RadioTower} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <CardTitle title={title}>{title}</CardTitle>
        <CardPath title={path}>{path}</CardPath>
      </div>
    </div>
  );
}

/** 事实区：流量/到期/响应，沿用体检数据与三列布局。 */
function SubscriptionFactsView({ item }: { item: SubscriptionCheckView }) {
  const traffic = trafficText(item);
  return (
    <CardFacts
      wrap
      items={[
        { label: '流量', value: traffic, title: traffic },
        { label: '到期', value: expireDateText(item), title: expireText(item) },
        { label: '响应', value: ttfbText(item) },
      ]}
      testId={`subscription-facts-${item.name}`}
    />
  );
}

/** 元信息：体检状态 chip + 最近体检/关注原因。 */
function SubscriptionMetaLine({ item }: { item: SubscriptionCheckView }) {
  const metaText = item.attention.any
    ? item.attention.reasons[0] || '需要关注'
    : item.latest
      ? `最近体检 ${formatRelative(item.latest.checkedAt)}`
      : item.enabled
        ? '已启用'
        : '已停用';
  return (
    <CardMeta title={`${item.statusLabel || '未知'} · ${metaText}`}>
      <StatusChip tone={item.attention.any ? 'warn' : item.enabled ? 'success' : 'neutral'}>
        {item.statusLabel || '未知'}
      </StatusChip>
      <span className="truncate">{metaText}</span>
    </CardMeta>
  );
}

/**
 * 订阅卡：数据来自订阅体检 items（不新增字段/API）。
 * 固定槽位：来源/关注/停用 → 显示名 → host → 流量/到期/最近成功 → 体检状态 → 操作。
 * 启停/体检/编辑/删除直接在卡片完成，不再跳转聚合页。
 */
export function SubscriptionCard({
  item,
  style,
}: {
  item: SubscriptionCheckView;
  style?: CSSProperties;
}) {
  const title = item.displayName || item.name;
  const lastSuccess = formatRelative(item.lastSuccessAt);
  const actions = useSubscriptionCardActions(item);
  return (
    <>
      <CardShell
        label={`订阅 ${title}`}
        testId={`subscription-card-${item.name}`}
        kind="subscription"
        style={style}
        container
      >
        <CardHead
          left={<SubscriptionBadges item={item} />}
          right={
            <Switch
              hitArea="card"
              checked={item.enabled}
              disabled={actions.busy}
              aria-busy={actions.toggling || undefined}
              aria-label={`${item.enabled ? '停用订阅' : '启用订阅'} ${title}`}
              onCheckedChange={(checked) => actions.toggle(checked === true)}
              data-testid={`action-toggle-subscription-${item.name}`}
            />
          }
        />
        <SubscriptionIdentity item={item} title={title} />
        <CardDescLines title={`最近成功 ${lastSuccess}`}>
          <span className="block truncate">最近成功 {lastSuccess}</span>
        </CardDescLines>
        <SubscriptionFactsView item={item} />
        <SubscriptionMetaLine item={item} />
        <SubscriptionCardActionBar item={item} actions={actions} />
      </CardShell>
      {actions.dialogs}
    </>
  );
}

export function SubscriptionCardGrid({
  items,
  testId = 'subscriptions-cards-grid',
  offset = 0,
  className,
}: {
  items: SubscriptionCheckView[];
  testId?: string;
  /** 与资源卡同栅格时的入场序号偏移。 */
  offset?: number;
  className?: string;
}) {
  return (
    <ResourceCardGrid testId={testId} className={className}>
      {items.map((item, index) => (
        <SubscriptionCard key={item.name} item={item} style={cardEntryStyle(offset + index)} />
      ))}
    </ResourceCardGrid>
  );
}

/** 「全部」列表的订阅加载/失败提示：资源未加载完时由调用方隐藏。 */
export function SubscriptionCardsInlineStatus({
  pending,
  error,
  onRetry,
}: {
  pending: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  if (pending) {
    return (
      <p role="status" className="text-meta text-muted">
        订阅加载中…
      </p>
    );
  }
  if (!error) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-sm border border-danger/30 bg-danger-soft/40 px-3 py-2 text-meta text-danger"
    >
      <span>订阅加载失败：{errorMessage(error)}</span>
      <Button size="sm" variant="ghost" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}
