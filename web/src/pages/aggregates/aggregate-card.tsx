import { Link } from 'react-router-dom';
import {
  Blocks,
  Copy,
  FileText,
  KeyRound,
  Pencil,
  Radar,
  ScrollText,
  Trash2,
  Waypoints,
  type LucideIcon,
} from 'lucide-react';
import type { Aggregate, Resource } from '@/lib/api-types';
import { api } from '@/lib/api';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { Badge } from '@/components/ui/badge';
import { TypeBadge } from '@/components/common/type-badge';
import { StatusChip } from '@/components/common/status-chip';
import { IconPod, type IconPodKind } from '@/components/common/icon-pod';
import { CardFacts, type CardFact } from '@/components/common/card-facts';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import { useProtectedCopy } from '@/components/common/use-protected-copy';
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
import { formatBytes, formatRelative } from '@/lib/format';
import {
  aggregateMeta,
  aggregateUrl,
  bookSourceMemberCount,
  fileFormatBadge,
  fileFormatOf,
  FILE_FORMAT_LABELS,
  tvboxMemberStats,
  withToken,
  type AggregateResourcesState,
} from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';
import { AiCardContent } from './ai-card-content';

export interface AggregateCardProps {
  aggregate: Aggregate;
  /** AI 卡静态健康/对外名派生使用；其他 kind 不读取。 */
  resources?: Resource[] | null;
  resourcesState?: AggregateResourcesState;
  onEdit: (aggregate: Aggregate) => void;
  onWizard: (aggregate: Aggregate) => void;
  onFormats: (aggregate: Aggregate) => void;
  onTvboxCheck: (aggregate: Aggregate) => void;
  onAiInfo: (aggregate: Aggregate) => void;
  onDelete: (aggregate: Aggregate) => void;
  onToggle: (aggregate: Aggregate, enabled: boolean) => void;
  toggling?: boolean;
}

/** 顶部徽标：类型 + 保护/格式（最多 2 个，超出由槽位裁掉）。 */
function CardTags({ aggregate }: { aggregate: Aggregate }) {
  return (
    <>
      <TypeBadge code={aggregate.kind} />
      {aggregate.kind === 'file' ? (
        <Badge
          tone="neutral"
          data-testid={`card-format-${aggregate.id}`}
          title={fileFormatBadge(fileFormatOf(aggregate.config?.format))}
        >
          {fileFormatBadge(fileFormatOf(aggregate.config?.format))}
        </Badge>
      ) : aggregateHasStoredToken(aggregate) ? (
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
    { label: '缓存', value: aggregate.cachedAt ? '正常' : '待刷新' },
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
    return [
      { label: '订阅', value: String(aggregate.subscriptions.length) },
      { label: '格式', value: String(numberStat(aggregate, 'formats') ?? 0) },
      { label: '缓存', value: aggregate.cachedAt ? '正常' : '待刷新' },
    ];
  }
  if (aggregate.kind === 'rules') {
    return [
      { label: '资源数', value: String(aggregate.ruleIds.length) },
      { label: '规则数', value: String(aggregateRuleCount(aggregate)) },
      { label: '缓存', value: aggregate.cachedAt ? '正常' : '待刷新' },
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

function aggregateStatus(aggregate: Aggregate): {
  status: 'ok' | 'warn' | 'idle';
  label: string;
  cache: string;
} {
  if (!aggregate.enabled) return { status: 'idle', label: '停用', cache: '链接不可用' };
  if (aggregate.cachedBytes) return { status: 'ok', label: '已发布', cache: '缓存正常' };
  return { status: 'warn', label: '已发布', cache: '暂无缓存' };
}

function useCardCopy(aggregate: Aggregate) {
  const key = aggregateSecretKey(aggregate.id);
  return useProtectedCopy({
    objectKey: key,
    getToken: () => secretVault.get(key),
    refresh: async () => {
      await api.aggregate(aggregate.id);
    },
    buildUrl: (token) => withToken(aggregateUrl(aggregate.publicPath), token),
    hasToken: aggregateHasStoredToken(aggregate),
  });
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

function CardContentActions({
  aggregate,
  onWizard,
  onFormats,
  onTvboxCheck,
}: Pick<AggregateCardProps, 'aggregate' | 'onWizard' | 'onFormats' | 'onTvboxCheck'>) {
  const copy = useCardCopy(aggregate);
  return (
    <>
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
      {aggregate.kind === 'file' ? null : (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`接入聚合 ${aggregate.name}`}
          title="接入"
          onClick={() => onWizard(aggregate)}
          data-testid={`action-connect-${aggregate.id}`}
        >
          <Blocks aria-hidden className="size-4" />
        </Button>
      )}
      <AggregateTypeAction
        aggregate={aggregate}
        onFormats={onFormats}
        onTvboxCheck={onTvboxCheck}
      />
    </>
  );
}

/** 卡片右上启停：40×40 命中区，写操作中禁用。 */
function AggregateToggle({
  aggregate,
  onToggle,
  toggling,
}: Pick<AggregateCardProps, 'aggregate' | 'onToggle' | 'toggling'>) {
  return (
    <Switch
      hitArea="card"
      checked={aggregate.enabled}
      disabled={toggling}
      aria-label={`${aggregate.enabled ? '停用聚合' : '启用聚合'} ${aggregate.name}`}
      onCheckedChange={(checked) => onToggle(aggregate, checked === true)}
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
  onEdit,
  onWizard,
  onFormats,
  onTvboxCheck,
  onDelete,
  onToggle,
  toggling,
}: Omit<AggregateCardProps, 'resourcesState' | 'onAiInfo'>) {
  const status = aggregateStatus(aggregate);
  const desc = aggregateMeta(aggregate, resources).join(' · ');
  const meta = `更新于 ${formatRelative(aggregate.updatedAt)} · ${status.cache}`;
  const chipTone =
    status.status === 'ok' ? 'success' : status.status === 'warn' ? 'warn' : 'neutral';
  return (
    <>
      <CardHead
        left={<CardTags aggregate={aggregate} />}
        right={<AggregateToggle aggregate={aggregate} onToggle={onToggle} toggling={toggling} />}
      />
      <AggregateTitleRow aggregate={aggregate} />
      <CardDesc title={desc}>{desc}</CardDesc>
      <CardFacts
        items={aggregateFacts(aggregate, resources)}
        testId={`card-facts-${aggregate.id}`}
      />
      <CardMeta title={`${status.label} · ${meta}`}>
        <StatusChip tone={chipTone}>{status.label}</StatusChip>
        {aggregate.kind === 'file' && aggregateHasStoredToken(aggregate) ? (
          <Badge tone="success">
            <KeyRound aria-hidden className="size-3" />
            受保护
          </Badge>
        ) : null}
        <span className="truncate">{meta}</span>
      </CardMeta>
      <CardActions
        testId={`card-actions-${aggregate.id}`}
        left={
          <CardContentActions
            aggregate={aggregate}
            onWizard={onWizard}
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
  onEdit,
  onWizard,
  onFormats,
  onTvboxCheck,
  onAiInfo,
  onDelete,
  onToggle,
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
          onAccess={onAiInfo}
          onDelete={onDelete}
          onEdit={onEdit}
          onToggle={onToggle}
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
        onEdit={onEdit}
        onWizard={onWizard}
        onFormats={onFormats}
        onTvboxCheck={onTvboxCheck}
        onDelete={onDelete}
        onToggle={onToggle}
        toggling={toggling}
      />
    </CardShell>
  );
}
