import { memo, type CSSProperties } from 'react';
import {
  BarChart3,
  BookOpen,
  Cpu,
  FileCode2,
  FileText,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Rss,
  Trash2,
  Tv,
  type LucideIcon,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { StatusChip } from '@/components/common/status-chip';
import { IconPod, type IconPodKind } from '@/components/common/icon-pod';
import { CardFacts } from '@/components/common/card-facts';
import { TypeBadge } from '@/components/common/type-badge';
import { RULE_TYPE_LABELS } from '@/components/common/type-badge-model';
import {
  CardActions,
  CardDesc,
  CardHead,
  CardIconAction,
  CardIdentity,
  CardMeta,
  CardShell,
} from '@/components/common/card-frame';
import { useListBackState } from '@/app/use-list-back-state';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { clusterBaseHost } from '@/lib/ai-cluster';
import { ttsNeedsProviderReconfig } from '../ai-model/tts-reconfig';
import {
  aiModelTypeLabel,
  formatResourceStats,
  resourceFacts,
  resourceSubtitle,
  sourceSummary,
  updatedText,
} from './resource-stats';

export interface ResourceCardHandlers {
  onToggle: (resource: ResourceSummary) => void;
  onDuplicate: (resource: ResourceSummary) => void;
  onSync: (resource: ResourceSummary) => void;
  onDelete: (resource: ResourceSummary) => void;
  onAvailability: (resource: ResourceSummary) => void;
  /** 正在执行启停的资源 id；该卡 Switch 进入 pending。 */
  togglingId?: number | null;
  /** 正在同步的资源 id；同一时间只允许一个同步，其余同步按钮禁用。 */
  syncingId?: number | null;
}

const KIND_ICON: Record<string, LucideIcon> = {
  rules: FileCode2,
  tvbox_json: Tv,
  legado_book_source: BookOpen,
  opml: Rss,
  raw: FileText,
  ai_model: Cpu,
};

const KIND_TONE: Record<string, IconPodKind> = {
  rules: 'rules',
  tvbox_json: 'tvbox',
  legado_book_source: 'book-source',
  opml: 'file',
  raw: 'file',
  ai_model: 'ai',
};

/**
 * 顶部徽标 ≤2：类型 + 子类型/来源。资源不再对外发布，因此不显示公开链接/访问密钥相关徽标。
 */
function ResourceCardBadges({ resource }: { resource: ResourceSummary }) {
  const hasSubtype = resource.kind === 'rules' && Boolean(resource.ruleType);
  return (
    <>
      <TypeBadge code={resource.kind} className="shrink-0 overflow-hidden" />
      {hasSubtype ? (
        <Badge tone="neutral" className="shrink-0">
          {RULE_TYPE_LABELS[resource.ruleType ?? ''] ?? resource.ruleType}
        </Badge>
      ) : (
        <Badge tone={resource.sourceUrl ? 'info' : 'neutral'} className="shrink-0">
          {resource.sourceUrl ? '第三方' : '自定义'}
        </Badge>
      )}
    </>
  );
}

function ResourceCardMenu({
  resource,
  handlers,
}: {
  resource: ResourceSummary;
  handlers: ResourceCardHandlers;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`更多操作：${resource.name}`}
          title="更多操作"
          data-testid={`action-more-resource-${resource.id}`}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => handlers.onDuplicate(resource)}>
          <Plus aria-hidden className="size-3.5" />
          创建副本
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ResourceContentActions({
  resource,
  handlers,
}: {
  resource: ResourceSummary;
  handlers: ResourceCardHandlers;
}) {
  return (
    <>
      {resource.sourceUrl ? (
        <CardIconAction
          label={`同步 ${resource.name}`}
          hint="同步"
          icon={RefreshCw}
          loading={handlers.syncingId === resource.id}
          disabled={handlers.syncingId != null && handlers.syncingId !== resource.id}
          onClick={() => handlers.onSync(resource)}
          testId={`action-sync-resource-${resource.id}`}
        />
      ) : null}
      {resource.kind === 'ai_model' ? (
        <CardIconAction
          label={`查看可用性 ${resource.name}`}
          hint="可用性"
          icon={BarChart3}
          onClick={() => handlers.onAvailability(resource)}
          testId={`action-availability-${resource.id}`}
        />
      ) : null}
      <ResourceCardMenu resource={resource} handlers={handlers} />
    </>
  );
}

function resourceCardActions({
  resource,
  handlers,
  listBack,
}: {
  resource: ResourceSummary;
  handlers: ResourceCardHandlers;
  listBack: object;
}) {
  return (
    <CardActions
      testId={`card-actions-${resource.id}`}
      left={<ResourceContentActions resource={resource} handlers={handlers} />}
      right={
        <>
          <CardIconAction
            danger
            label={`删除资源 ${resource.name}`}
            icon={Trash2}
            onClick={() => handlers.onDelete(resource)}
            testId={`action-delete-${resource.id}`}
          />
          <CardIconAction
            label={`编辑资源 ${resource.name}`}
            icon={Pencil}
            to={`/r/${resource.id}`}
            state={listBack}
            variant="secondary"
            testId={`action-edit-resource-${resource.id}`}
          />
        </>
      }
    />
  );
}

function cardSubtitle(resource: ResourceSummary): { text: string; title: string } {
  // R6：卡片路径只显示 base host（host+path，无 query），不带完整 baseUrl。
  if (resource.kind === 'ai_model') {
    const host = clusterBaseHost(resource.ai);
    return { text: host, title: host };
  }
  const text = resourceSubtitle(resource);
  return { text, title: text };
}

function ResourceIdentity({ resource }: { resource: ResourceSummary }) {
  const Icon = KIND_ICON[resource.kind] ?? FileText;
  const kind = KIND_TONE[resource.kind] ?? 'generic';
  const subtitle = cardSubtitle(resource);
  return (
    <CardIdentity
      icon={<IconPod kind={kind} size={40} icon={Icon} />}
      title={resource.name}
      path={subtitle.text}
      pathTitle={subtitle.title}
    />
  );
}

function ResourceCardToggle({
  resource,
  toggling,
  enableLocked,
  onToggle,
}: {
  resource: ResourceSummary;
  toggling: boolean;
  enableLocked: boolean;
  onToggle: (resource: ResourceSummary) => void;
}) {
  return (
    <Switch
      hitArea="card"
      checked={resource.enabled}
      disabled={toggling || enableLocked}
      title={enableLocked ? '需先配置 TTS 上游供应商，保存后再启用' : undefined}
      aria-busy={toggling || undefined}
      aria-label={
        enableLocked
          ? `启用模型 ${resource.name}（需先配置 TTS 上游供应商）`
          : `${resource.enabled ? '停用资源' : '启用资源'} ${resource.name}`
      }
      onCheckedChange={() => {
        if (enableLocked) return;
        onToggle(resource);
      }}
      data-testid={`action-toggle-${resource.id}`}
    />
  );
}

function ResourceCardDescription({ resource }: { resource: ResourceSummary }) {
  const description = resource.sourceError ? (
    <span className="text-warn">{resource.sourceError}</span>
  ) : (
    [
      formatResourceStats(resource),
      resource.kind === 'ai_model' ? aiModelTypeLabel(resource) : '',
      sourceSummary(resource),
      resource.description,
    ]
      .filter(Boolean)
      .join(' · ') || '暂无描述'
  );
  return <CardDesc title={resource.sourceError || String(description)}>{description}</CardDesc>;
}

/** 资源卡：IconPod 40 + 事实区 + 状态 chip + 更新于；操作条左内容、右删除/编辑。 */
function ResourceCardInner({
  resource,
  handlers,
  style,
}: {
  resource: ResourceSummary;
  handlers: ResourceCardHandlers;
  style?: CSSProperties;
}) {
  const toggling = handlers.togglingId === resource.id;
  const needsReconfig =
    resource.kind === 'ai_model' && ttsNeedsProviderReconfig(resource.ai).needsReconfig;
  const enableLocked = needsReconfig && !resource.enabled;
  const listBack = useListBackState();
  const facts = resourceFacts(resource);
  return (
    <CardShell
      label={`${resource.name} 资源`}
      testId={`card-${resource.kind}-${resource.id}`}
      kind={resource.kind}
      style={style}
      container
    >
      <CardHead
        left={<ResourceCardBadges resource={resource} />}
        right={
          <ResourceCardToggle
            resource={resource}
            toggling={toggling}
            enableLocked={enableLocked}
            onToggle={handlers.onToggle}
          />
        }
      />
      <ResourceIdentity resource={resource} />
      <ResourceCardDescription resource={resource} />
      <CardFacts items={facts} testId={`card-facts-${resource.id}`} />
      <CardMeta title={`${resource.enabled ? '启用' : '停用'} · 更新于 ${updatedText(resource)}`}>
        <StatusChip tone={resource.enabled ? 'success' : 'neutral'}>
          {resource.enabled ? '启用' : '停用'}
        </StatusChip>
        {needsReconfig ? (
          <StatusChip tone="warn" className="shrink-0" title="打开模型编辑器配置 TTS 上游供应商">
            需重新配置 provider
          </StatusChip>
        ) : null}
        <span className="truncate">更新于 {updatedText(resource)}</span>
      </CardMeta>
      {resourceCardActions({ resource, handlers, listBack })}
    </CardShell>
  );
}

export const ResourceCard = memo(ResourceCardInner);
