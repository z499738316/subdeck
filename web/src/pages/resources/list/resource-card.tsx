import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import {
  BarChart3,
  Copy,
  Link2,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { ProtectedCopyConfirm } from '@/components/common/copy-button';
import {
  useProtectedCopy,
  type ProtectedCopyController,
} from '@/components/common/use-protected-copy';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { Resource } from '@/lib/api-types';
import { api } from '@/lib/api';
import { resourceSecretKey, secretVault } from '@/lib/secret-vault';
import {
  aiDisplayPath,
  aiModelTypeLabel,
  capabilityLabels,
  endpointShortList,
  formatResourceStats,
  kindCode,
  pricingLabel,
  protectedUrl,
  sourceSummary,
  updatedText,
} from './resource-stats';

export interface ResourceCardHandlers {
  onToggle: (resource: Resource) => void;
  onDuplicate: (resource: Resource) => void;
  onSync: (resource: Resource) => void;
  onDelete: (resource: Resource) => void;
  onAvailability: (resource: Resource) => void;
  onAccess: (resource: Resource) => void;
  /** 正在执行启停的资源 id；该卡 Switch 进入 pending。 */
  togglingId?: number | null;
}

/**
 * 顶部徽标 ≤3：类型 → 受保护 → 密钥/来源状态；AI 端点、类型与定价并入元信息。
 */
function ResourceCardBadges({ resource }: { resource: Resource }) {
  const protectedLink = secretVault.has(resourceSecretKey(resource.id));
  const isAi = resource.kind === 'ai_model';
  return (
    <>
      <TypeBadge
        code={kindCode(resource)}
        label={kindCode(resource)}
        className="shrink-0 overflow-hidden"
      />
      {protectedLink ? (
        <Badge tone="warn" className="shrink-0">
          受保护
        </Badge>
      ) : null}
      {isAi ? (
        <Badge tone={resource.ai?.hasKey ? 'success' : 'neutral'} className="shrink-0">
          {resource.ai?.hasKey ? '密钥已配置' : '未配置密钥'}
        </Badge>
      ) : (
        <Badge tone={resource.sourceUrl ? 'info' : 'neutral'} className="shrink-0">
          {resource.sourceUrl ? '第三方' : '自定义'}
        </Badge>
      )}
    </>
  );
}

function metaText(resource: Resource): string {
  const capabilities = capabilityLabels(resource);
  const summary = sourceSummary(resource);
  const isAi = resource.kind === 'ai_model';
  return [
    formatResourceStats(resource),
    updatedText(resource),
    isAi ? endpointShortList(resource.ai) : '',
    isAi ? aiModelTypeLabel(resource) : '',
    isAi && pricingLabel(resource) ? pricingLabel(resource) : '',
    capabilities.length ? `能力 ${capabilities.join('、')}` : '',
    summary,
  ]
    .filter(Boolean)
    .join(' · ');
}

function ResourceCardMeta({ resource }: { resource: Resource }) {
  const text = metaText(resource);
  return (
    <CardMeta title={text}>
      <StatusLamp
        status={resource.enabled ? 'ok' : 'idle'}
        label={resource.enabled ? '已发布' : '已停用'}
      />
      <span className="truncate">{text}</span>
    </CardMeta>
  );
}

function ResourceCardMenu({
  resource,
  handlers,
}: {
  resource: Resource;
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
        {resource.sourceUrl ? (
          <DropdownMenuItem onSelect={() => handlers.onSync(resource)}>
            <RefreshCw aria-hidden className="size-3.5" />
            从来源更新
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function useResourceCopy(resource: Resource, baseUrl: string) {
  const key = resourceSecretKey(resource.id);
  return useProtectedCopy({
    objectKey: key,
    getToken: () => secretVault.get(key),
    refresh: async () => {
      await api.resources();
    },
    buildUrl: (token) => protectedUrl(resource, baseUrl, token),
  });
}

function ResourceCopyButton({
  resource,
  copy,
}: {
  resource: Resource;
  copy: ProtectedCopyController;
}) {
  const copyLabel = copy.protectedMode ? '复制受保护链接' : '复制公开链接';
  // 读取密钥失败时按钮保留可点：点击即重试；原因只进 title + sr-only，不撑卡片。
  const retryable = Boolean(copy.error) && !copy.loading;
  return (
    <>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`${copyLabel}：${resource.name}`}
        aria-describedby={copy.disabledReason ? copy.reasonId : undefined}
        title={copy.disabledReason || copyLabel}
        disabled={copy.disabled && !retryable}
        onClick={retryable ? copy.retry : copy.requestCopy}
        data-testid={`action-copy-link-${resource.id}`}
      >
        <Copy aria-hidden className="size-4" />
      </Button>
      {copy.disabledReason ? (
        <span id={copy.reasonId} className="sr-only">
          {copy.disabledReason}
          {retryable ? '；点击可重试' : ''}
        </span>
      ) : null}
      <ProtectedCopyConfirm
        open={copy.confirmOpen}
        onOpenChange={copy.setConfirmOpen}
        onConfirm={copy.confirmCopy}
      />
    </>
  );
}

function ResourceContentActions({
  resource,
  handlers,
  copy,
}: {
  resource: Resource;
  handlers: ResourceCardHandlers;
  copy: ProtectedCopyController;
}) {
  return (
    <>
      <ResourceCopyButton resource={resource} copy={copy} />
      {resource.kind === 'ai_model' ? (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`查看可用性 ${resource.name}`}
          title="可用性"
          onClick={() => handlers.onAvailability(resource)}
          data-testid={`action-availability-${resource.id}`}
        >
          <BarChart3 aria-hidden className="size-4" />
        </Button>
      ) : null}
      {resource.kind !== 'raw' ? (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`接入资源 ${resource.name}`}
          title="接入"
          onClick={() => handlers.onAccess(resource)}
          data-testid={`action-access-${resource.id}`}
        >
          <Link2 aria-hidden className="size-4" />
        </Button>
      ) : null}
      <ResourceCardMenu resource={resource} handlers={handlers} />
    </>
  );
}

function resourceCardActions({
  resource,
  handlers,
  copy,
}: {
  resource: Resource;
  handlers: ResourceCardHandlers;
  copy: ProtectedCopyController;
}) {
  return (
    <CardActions
      testId={`card-actions-${resource.id}`}
      left={<ResourceContentActions resource={resource} handlers={handlers} copy={copy} />}
      right={
        <>
          <Button
            variant="danger-outline"
            size="icon-sm"
            aria-label={`删除资源 ${resource.name}`}
            title={`删除资源 ${resource.name}`}
            onClick={() => handlers.onDelete(resource)}
            data-testid={`action-delete-${resource.id}`}
          >
            <Trash2 aria-hidden className="size-4" />
          </Button>
          <Link
            to={`/r/${resource.id}`}
            className="inline-flex h-[28px] items-center gap-1 whitespace-nowrap rounded-sm border border-border-control bg-surface-raised px-2.5 text-label font-semibold text-text hover:border-border-control-hover hover:bg-surface-hover max-lg:h-10 max-lg:w-10 max-lg:justify-center max-lg:px-0"
            aria-label={`编辑资源 ${resource.name}`}
            title={`编辑资源 ${resource.name}`}
            data-testid={`action-edit-resource-${resource.id}`}
          >
            <Pencil aria-hidden className="size-3.5" />
            <span className="max-lg:sr-only">编辑</span>
          </Link>
        </>
      }
    />
  );
}

/** 资源卡：固定外框 + 顶部启停 + 底部左内容操作、右删除/编辑（编辑最右）。 */
export function ResourceCard({
  resource,
  baseUrl,
  handlers,
  style,
}: {
  resource: Resource;
  baseUrl: string;
  handlers: ResourceCardHandlers;
  style?: CSSProperties;
}) {
  const copy = useResourceCopy(resource, baseUrl);
  const toggling = handlers.togglingId === resource.id;
  const path = aiDisplayPath(resource);
  const description = resource.sourceError ? (
    <span className="text-warn">{resource.sourceError}</span>
  ) : (
    resource.description || '暂无描述'
  );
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
          <Switch
            hitArea="card"
            checked={resource.enabled}
            disabled={toggling}
            aria-busy={toggling || undefined}
            aria-label={`${resource.enabled ? '停用资源' : '启用资源'} ${resource.name}`}
            onCheckedChange={() => handlers.onToggle(resource)}
            data-testid={`action-toggle-${resource.id}`}
          />
        }
      />
      <CardTitle title={resource.name}>{resource.name}</CardTitle>
      <CardPath title={path || '暂无公开路径'}>{path || '暂无公开路径'}</CardPath>
      <CardDesc title={resource.sourceError || resource.description || undefined}>
        {description}
      </CardDesc>
      <ResourceCardMeta resource={resource} />
      {resourceCardActions({ resource, handlers, copy })}
    </CardShell>
  );
}
