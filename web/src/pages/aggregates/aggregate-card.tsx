import { Link } from 'react-router-dom';
import {
  Blocks,
  Copy,
  FileText,
  History,
  KeyRound,
  Pencil,
  Radar,
  ScrollText,
  Trash2,
  Waypoints,
  type LucideIcon,
} from 'lucide-react';
import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import { Badge } from '@/components/ui/badge';
import { TypeBadge } from '@/components/common/type-badge';
import { StatusChip } from '@/components/common/status-chip';
import { IconPod, type IconPodKind } from '@/components/common/icon-pod';
import { CardFacts, type CardFact } from '@/components/common/card-facts';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  CardActions,
  CardDesc,
  CardHead,
  CardIdentity,
  CardMeta,
  CardShell,
} from '@/components/common/card-frame';
import { useListBackState, type ListBackState } from '@/app/use-list-back-state';
import { formatBytes, formatDateTime, formatNumber, formatRelative } from '@/lib/format';
import {
  aggregateMeta,
  bookSourceMemberCount,
  fileFormatBadge,
  fileFormatOf,
  FILE_FORMAT_LABELS,
  tvboxMemberStats,
  type AggregateResourcesState,
} from './aggregate-model';
import {
  aggregateCopyDisabledReason,
  aggregateHasEnabledKey,
  aggregateHasKeysButNoneEnabled,
} from './aggregate-token';
import { ExpiryBadge } from './aggregate-expiry';
import { effectiveEnabled, expiryBadgeView, expiryFact, isExpired } from './aggregate-expiry-model';
import { AiCardContent } from './ai-card-content';
import { formatLabel } from './aggregate-quality-model';
import { useAggregateLinkCopy } from './use-aggregate-link-copy';

export interface AggregateCardProps {
  aggregate: Aggregate;
  /** AI 卡静态健康/对外名派生使用；其他 kind 不读取。 */
  resources?: Resource[] | null;
  resourcesState?: AggregateResourcesState;
  /** 页面统一的到期时钟；缺省取渲染时刻（单测可显式传入）。 */
  now?: number;
  onEdit: (aggregate: Aggregate) => void;
  onFormats: (aggregate: Aggregate) => void;
  onTvboxCheck: (aggregate: Aggregate) => void;
  onAiInfo: (aggregate: Aggregate) => void;
  onDelete: (aggregate: Aggregate) => void;
  onToggle: (aggregate: Aggregate, enabled: boolean) => void;
  /** 打开访问密钥弹窗；未传时仍渲染入口（测试与只读嵌入方便）。 */
  onKeys?: (aggregate: Aggregate) => void;
  /** 打开版本历史弹窗；未传时仍渲染入口。 */
  onVersions?: (aggregate: Aggregate) => void;
  toggling?: boolean;
}

/**
 * 顶部徽标：类型永远第一个；有到期徽标时格式/受保护让位（02 §2.1.2）。
 * 受保护压缩为类型徽标内的钥匙图标，头部仍 ≤2 个徽标。
 * 文件聚合的第二徽标位被格式徽标占用，因此受保护标识始终压缩进类型徽标。
 */
function CardTags({ aggregate, now }: { aggregate: Aggregate; now: number }) {
  const protectedToken = aggregateHasEnabledKey(aggregate);
  const expiryVisible = expiryBadgeView(aggregate.expiresAt, aggregate.enabled, now) !== null;
  const compressProtected = protectedToken && (expiryVisible || aggregate.kind === 'file');
  return (
    <>
      <TypeBadge
        code={aggregate.kind}
        icon={compressProtected ? KeyRound : undefined}
        iconLabel={compressProtected ? '受保护' : undefined}
      />
      {expiryVisible ? (
        <ExpiryBadge
          id={aggregate.id}
          expiresAt={aggregate.expiresAt}
          enabled={aggregate.enabled}
          now={now}
        />
      ) : aggregate.kind === 'file' ? (
        <Badge
          tone="neutral"
          data-testid={`card-format-${aggregate.id}`}
          title={fileFormatBadge(fileFormatOf(aggregate.config?.format))}
        >
          {fileFormatBadge(fileFormatOf(aggregate.config?.format))}
        </Badge>
      ) : protectedToken ? (
        <Badge tone="success">
          <KeyRound aria-hidden className="size-3" />
          受保护
        </Badge>
      ) : null}
    </>
  );
}

const AGGREGATE_ICON: Record<string, { icon: LucideIcon; kind: IconPodKind }> = {
  rules: { icon: ScrollText, kind: 'rules' },
  tvbox: { icon: Blocks, kind: 'tvbox' },
  book_source: { icon: Blocks, kind: 'book-source' },
  ai: { icon: Waypoints, kind: 'ai' },
  profile: { icon: Blocks, kind: 'profile' },
  file: { icon: FileText, kind: 'file' },
  substore: { icon: Blocks, kind: 'substore' },
  mcp: { icon: Blocks, kind: 'mcp' },
};

function aggregateIcon(aggregate: Aggregate) {
  return AGGREGATE_ICON[aggregate.kind] ?? { icon: Blocks, kind: 'generic' as const };
}

function numberStat(aggregate: Aggregate, key: string): number | null {
  const value = aggregate.stats?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function aggregateRuleCount(aggregate: Aggregate): number {
  if (typeof aggregate.ruleCount === 'number' && Number.isFinite(aggregate.ruleCount)) {
    return aggregate.ruleCount;
  }
  return numberStat(aggregate, 'rules') ?? 0;
}

function fileFacts(aggregate: Aggregate): CardFact[] {
  const config = aggregate.config || {};
  const format = fileFormatOf(config.format);
  const ids = Array.isArray(config.resourceIds) ? config.resourceIds : [];
  const feeds = numberStat(aggregate, 'feeds');
  const bytes = numberStat(aggregate, 'bytes');
  const merged =
    format === 'opml'
      ? feeds !== null
        ? `${feeds} 个订阅`
        : null
      : bytes !== null
        ? formatBytes(bytes)
        : null;
  return [
    { label: '格式', value: FILE_FORMAT_LABELS[format] },
    { label: '资源数', value: String(ids.length) },
    { label: '合并结果', value: merged },
  ].filter((item) => item.value !== null && item.value !== undefined);
}

function tvboxFacts(aggregate: Aggregate, resources?: Resource[] | null): CardFact[] {
  const members = tvboxMemberStats(aggregate, resources);
  if (members) {
    return [
      { label: '站点', value: String(members.sites) },
      { label: '直播', value: String(members.lives) },
      { label: '资源', value: String(members.resources) },
    ];
  }
  return [
    { label: '源', value: String(numberStat(aggregate, 'sources') ?? 0) },
    { label: '资源', value: String(numberStat(aggregate, 'customResources') ?? 0) },
    expiryFact(aggregate.expiresAt),
  ];
}

function bookSourceFacts(aggregate: Aggregate, resources?: Resource[] | null): CardFact[] {
  const facts: CardFact[] = [
    { label: '合集', value: String(numberStat(aggregate, 'resources') ?? 0) },
  ];
  const memberBookSources = bookSourceMemberCount(aggregate, resources);
  if (memberBookSources !== null) {
    facts.push({ label: '书源', value: String(memberBookSources) });
  }
  facts.push({
    label: '过滤',
    value: aggregate.config?.healthFilter === 'reachable' ? '排除疑似失效' : '全部书源',
  });
  return facts;
}

/** 卡片事实区（02-ui §5.5）：按 kind 给 3 项真实统计；缺数据整项省略。 */
function aggregateFacts(aggregate: Aggregate, resources?: Resource[] | null): CardFact[] {
  const config = aggregate.config || {};
  if (aggregate.kind === 'file') return fileFacts(aggregate);
  if (aggregate.kind === 'substore') {
    const latest = aggregate.quality?.latest;
    const nodeCount = latest?.nodeCount;
    const hasStats =
      latest != null &&
      typeof nodeCount === 'number' &&
      Number.isInteger(nodeCount) &&
      nodeCount >= 0;
    return [
      { label: '订阅', value: String(aggregate.subscriptions.length) },
      hasStats
        ? {
            label: '节点数',
            value: `${latest.partial ? '部分结果 · ' : ''}${formatNumber(nodeCount)}`,
            title: `${formatLabel(latest.format)} · ${formatDateTime(latest.statsAt)}`,
          }
        : { label: '格式', value: String(numberStat(aggregate, 'formats') ?? 0) },
      expiryFact(aggregate.expiresAt),
    ];
  }
  if (aggregate.kind === 'rules') {
    return [
      { label: '资源数', value: String(aggregate.ruleIds.length) },
      { label: '规则数', value: String(aggregateRuleCount(aggregate)) },
      expiryFact(aggregate.expiresAt),
    ];
  }
  if (aggregate.kind === 'tvbox') return tvboxFacts(aggregate, resources);
  if (aggregate.kind === 'book_source') return bookSourceFacts(aggregate, resources);
  const count = (key: string) =>
    Array.isArray(config[key]) ? (config[key] as unknown[]).length : 0;
  return [
    { label: '订阅', value: String(count('subscriptions')) },
    { label: '规则集', value: String(count('rules')) },
    { label: '策略组', value: String(count('groups')) },
  ];
}

interface AggregateStatusView {
  tone: 'success' | 'neutral';
  label: string;
  /** 停用/已到期：状态行文字追加「链接不可用」。 */
  unavailable: boolean;
}

/** 启用且未到期 = 已发布；订阅聚合到期 = 到期（返回到期占位节点）；其余停用/到期 = 停用。 */
function aggregateStatus(aggregate: Aggregate, now: number): AggregateStatusView {
  if (!aggregate.enabled) {
    return { tone: 'neutral', label: '停用', unavailable: true };
  }
  if (isExpired(aggregate.expiresAt, now)) {
    if (aggregate.kind === 'substore') {
      return { tone: 'neutral', label: '到期', unavailable: false };
    }
    return { tone: 'neutral', label: '停用', unavailable: true };
  }
  return { tone: 'success', label: '已发布', unavailable: false };
}

function profileEditorAction(aggregate: Aggregate, backState: ListBackState) {
  return (
    <Button
      asChild
      variant="ghost"
      size="icon-sm"
      aria-label={`打开整包配置编辑器 ${aggregate.name}`}
      title="编辑器"
    >
      <Link
        to={`/profile/${aggregate.id}`}
        state={backState}
        data-testid={`action-edit-profile-${aggregate.id}`}
      >
        <Pencil aria-hidden className="size-4" />
      </Link>
    </Button>
  );
}

function substoreFormatsAction(aggregate: Aggregate, onFormats: (aggregate: Aggregate) => void) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`查看聚合格式 ${aggregate.name}`}
      title="格式"
      onClick={() => onFormats(aggregate)}
      data-testid={`action-formats-${aggregate.id}`}
    >
      <Copy aria-hidden className="size-4" />
    </Button>
  );
}

function AggregateTypeAction({
  aggregate,
  onFormats,
  onTvboxCheck,
}: Pick<AggregateCardProps, 'aggregate' | 'onFormats' | 'onTvboxCheck'>) {
  const backState = useListBackState();
  if (aggregate.kind === 'profile') {
    return profileEditorAction(aggregate, backState);
  }
  if (aggregate.kind === 'substore') {
    return substoreFormatsAction(aggregate, onFormats);
  }
  if (aggregate.kind === 'rules' && aggregate.config?.ruleType === 'proxy') {
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`查看规则格式 ${aggregate.name}`}
        title="规则格式"
        onClick={() => onFormats(aggregate)}
        data-testid={`action-formats-${aggregate.id}`}
      >
        <ScrollText aria-hidden className="size-4" />
      </Button>
    );
  }
  if (aggregate.kind === 'tvbox') {
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`体检 TVBox 聚合 ${aggregate.name}`}
        title="体检"
        onClick={() => onTvboxCheck(aggregate)}
        data-testid={`action-check-${aggregate.id}`}
      >
        <Radar aria-hidden className="size-4" />
      </Button>
    );
  }
  return null;
}

function VersionsAction({
  aggregate,
  onVersions,
}: Pick<AggregateCardProps, 'aggregate' | 'onVersions'>) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`版本历史 ${aggregate.name}`}
      title="版本历史"
      onClick={() => onVersions?.(aggregate)}
      data-testid={`action-versions-${aggregate.id}`}
    >
      <History aria-hidden className="size-4" />
    </Button>
  );
}

function KeysAction({ aggregate, onKeys }: Pick<AggregateCardProps, 'aggregate' | 'onKeys'>) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`管理访问密钥 ${aggregate.name}`}
      title="访问密钥"
      onClick={() => onKeys?.(aggregate)}
      data-testid={`action-keys-${aggregate.id}`}
    >
      <KeyRound aria-hidden className="size-4" />
    </Button>
  );
}

/** 其余类型卡片直接复制默认公开链接；订阅聚合改用「格式」弹窗按类型复制。 */
function CardDirectCopyAction({ aggregate }: { aggregate: Aggregate }) {
  const copy = useAggregateLinkCopy(aggregate, {
    disabledReason: aggregateCopyDisabledReason(aggregate),
    protected: aggregateHasEnabledKey(aggregate),
  });
  return (
    <ProtectedCopyButton
      copy={copy}
      protectedLabel="复制受保护链接"
      publicLabel="复制链接"
      objectLabel={aggregate.name}
      iconOnly
      hideReason
      variant="ghost"
      size="icon-sm"
      data-testid={`action-copy-${aggregate.id}`}
    />
  );
}

function CardContentActions({
  aggregate,
  onKeys,
  onVersions,
  onFormats,
  onTvboxCheck,
}: Pick<AggregateCardProps, 'aggregate' | 'onKeys' | 'onVersions' | 'onFormats' | 'onTvboxCheck'>) {
  return (
    <>
      {/* 订阅聚合已有「格式」弹窗可按类型复制，卡片不再直接复制默认链接。 */}
      {aggregate.kind === 'substore' ? null : <CardDirectCopyAction aggregate={aggregate} />}
      <KeysAction aggregate={aggregate} onKeys={onKeys} />
      <AggregateTypeAction
        aggregate={aggregate}
        onFormats={onFormats}
        onTvboxCheck={onTvboxCheck}
      />
      <VersionsAction aggregate={aggregate} onVersions={onVersions} />
    </>
  );
}

/** 卡片右上启停：40×40 命中区，写操作中禁用；本地已到期一律显示为关。 */
function AggregateToggle({
  aggregate,
  onToggle,
  toggling,
  now,
}: Pick<AggregateCardProps, 'aggregate' | 'onToggle' | 'toggling' | 'now'>) {
  const checked = effectiveEnabled(aggregate.enabled, aggregate.expiresAt, now);
  return (
    <Switch
      hitArea="card"
      checked={checked}
      disabled={toggling}
      aria-label={`${checked ? '停用聚合' : '启用聚合'} ${aggregate.name}`}
      onCheckedChange={(next) => onToggle(aggregate, next === true)}
    />
  );
}

/** 底部右固定：删除与编辑。 */
function CardDangerActions({
  aggregate,
  onDelete,
  onEdit,
}: Pick<AggregateCardProps, 'aggregate' | 'onDelete' | 'onEdit'>) {
  return (
    <>
      <Button
        variant="danger-outline"
        size="icon-sm"
        aria-label={`删除聚合 ${aggregate.name}`}
        title={`删除聚合 ${aggregate.name}`}
        onClick={() => onDelete(aggregate)}
        data-testid={`action-delete-${aggregate.id}`}
      >
        <Trash2 aria-hidden className="size-4" />
      </Button>
      <Button
        variant="secondary"
        size="sm"
        className="max-lg:w-10 max-lg:px-0"
        aria-label={`编辑聚合 ${aggregate.name}`}
        title={`编辑聚合 ${aggregate.name}`}
        onClick={() => onEdit(aggregate)}
        data-testid={`action-edit-${aggregate.id}`}
      >
        <Pencil aria-hidden className="size-3.5" />
        <span className="max-lg:sr-only">编辑</span>
      </Button>
    </>
  );
}

function AggregateTitleRow({ aggregate }: { aggregate: Aggregate }) {
  const icon = aggregateIcon(aggregate);
  return (
    <CardIdentity
      icon={<IconPod kind={icon.kind} size={40} icon={icon.icon} />}
      title={aggregate.name}
      path={aggregate.publicPath || '暂无公开路径'}
      pathTitle={aggregate.publicPath || '暂无公开路径'}
    />
  );
}

function GenericCardContent({
  aggregate,
  resources,
  now = Date.now(),
  onEdit,
  onFormats,
  onTvboxCheck,
  onDelete,
  onToggle,
  onKeys,
  onVersions,
  toggling,
}: Omit<AggregateCardProps, 'resourcesState' | 'onAiInfo'>) {
  const status = aggregateStatus(aggregate, now);
  const desc = aggregateMeta(aggregate, resources).join(' · ');
  const noEnabledKey = !status.unavailable && aggregateHasKeysButNoneEnabled(aggregate);
  const meta = `更新于 ${formatRelative(aggregate.updatedAt)}${
    status.unavailable ? ' · 链接不可用' : noEnabledKey ? ' · 无启用密钥' : ''
  }`;
  return (
    <>
      <CardHead
        left={<CardTags aggregate={aggregate} now={now} />}
        right={
          <AggregateToggle
            aggregate={aggregate}
            onToggle={onToggle}
            toggling={toggling}
            now={now}
          />
        }
      />
      <AggregateTitleRow aggregate={aggregate} />
      <CardDesc title={desc}>{desc}</CardDesc>
      <CardFacts
        items={aggregateFacts(aggregate, resources)}
        testId={`card-facts-${aggregate.id}`}
      />
      <CardMeta title={`${status.label} · ${meta}`}>
        <StatusChip tone={status.tone}>{status.label}</StatusChip>
        <span className="truncate">{meta}</span>
      </CardMeta>
      <CardActions
        testId={`card-actions-${aggregate.id}`}
        left={
          <CardContentActions
            aggregate={aggregate}
            onKeys={onKeys}
            onVersions={onVersions}
            onFormats={onFormats}
            onTvboxCheck={onTvboxCheck}
          />
        }
        right={<CardDangerActions aggregate={aggregate} onDelete={onDelete} onEdit={onEdit} />}
      />
    </>
  );
}

/** 聚合卡：普通 6 类共用固定外框，内容操作 ≤3，删除/编辑固定在底部右。 */
export function AggregateCard({
  aggregate,
  resources,
  resourcesState,
  now = Date.now(),
  onEdit,
  onFormats,
  onTvboxCheck,
  onAiInfo,
  onDelete,
  onToggle,
  onKeys,
  onVersions,
  toggling,
}: AggregateCardProps) {
  if (aggregate.kind === 'ai') {
    return (
      <CardShell
        label={`${aggregate.name} 聚合`}
        testId={`card-ai-${aggregate.id}`}
        kind={aggregate.kind}
      >
        <AiCardContent
          aggregate={aggregate}
          resources={resources}
          resourcesState={resourcesState}
          now={now}
          onAccess={onAiInfo}
          onDelete={onDelete}
          onEdit={onEdit}
          onToggle={onToggle}
          onKeys={onKeys}
          onVersions={onVersions}
          toggling={toggling}
        />
      </CardShell>
    );
  }
  return (
    <CardShell
      label={`${aggregate.name} 聚合`}
      testId={`card-${aggregate.kind}-${aggregate.id}`}
      kind={aggregate.kind}
    >
      <GenericCardContent
        aggregate={aggregate}
        resources={resources}
        now={now}
        onEdit={onEdit}
        onFormats={onFormats}
        onTvboxCheck={onTvboxCheck}
        onDelete={onDelete}
        onToggle={onToggle}
        onKeys={onKeys}
        onVersions={onVersions}
        toggling={toggling}
      />
    </CardShell>
  );
}
