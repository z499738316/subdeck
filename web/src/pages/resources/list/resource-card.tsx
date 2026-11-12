import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import {
  BarChart3,
  Copy,
  Link2,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ProtectedCopyConfirm, ProtectedCopyReason } from '@/components/common/copy-button';
import {
  useProtectedCopy,
  type ProtectedCopyController,
} from '@/components/common/use-protected-copy';
import { StatusLamp } from '@/components/common/status-lamp';
import { TypeBadge } from '@/components/common/type-badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { Resource } from '@/lib/api-types';
import { api } from '@/lib/api';
import { resourceSecretKey, secretVault } from '@/lib/secret-vault';
import { cn } from '@/lib/utils';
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
}

function ResourceCardMenu({
  resource,
  handlers,
  compact = false,
}: {
  resource: Resource;
  handlers: ResourceCardHandlers;
  compact?: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`更多操作：${resource.name}`}
          data-testid={`action-more-resource-${resource.id}`}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {compact ? (
          <>
            {resource.kind === 'ai_model' ? (
              <DropdownMenuItem
                onSelect={() => handlers.onAvailability(resource)}
                data-testid={`action-availability-${resource.id}`}
              >
                <BarChart3 aria-hidden className="size-3.5" />
                可用性
              </DropdownMenuItem>
            ) : null}
            {resource.kind !== 'raw' ? (
              <DropdownMenuItem
                onSelect={() => handlers.onAccess(resource)}
                data-testid={`action-access-${resource.id}`}
              >
                <Link2 aria-hidden className="size-3.5" />
                接入
              </DropdownMenuItem>
            ) : null}
            {resource.kind !== 'raw' ? <DropdownMenuSeparator /> : null}
          </>
        ) : null}
        <DropdownMenuItem onSelect={() => handlers.onToggle(resource)}>
          <Play aria-hidden className="size-3.5" />
          {resource.enabled ? '停用资源' : '启用资源'}
        </DropdownMenuItem>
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
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-danger focus:bg-danger-soft focus:text-danger"
          onSelect={() => handlers.onDelete(resource)}
        >
          <Trash2 aria-hidden className="size-3.5" />
          删除资源
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * AI 端点徽标：endpoint 列表（如 Anthropic / Chat / Responses / Responses Compact）
 * 会随配置变长，必须限制在卡片内；完整文案放 `title`，视觉上截断。
 * 只做卡片局部约束，不改全局 Badge 的 nowrap/尺寸契约（其它页面依赖）。
 */
function AiEndpointBadge({ resource, className }: { resource: Resource; className?: string }) {
  const label = endpointShortList(resource.ai);
  return (
    <Badge
      tone="neutral"
      className={cn('min-w-0 max-w-full', className)}
      title={label}
      data-testid={`endpoint-badge-${resource.id}`}
    >
      <span className="min-w-0 truncate">{label}</span>
    </Badge>
  );
}

function ResourceCardBadges({ resource, max }: { resource: Resource; max?: number }) {
  const protectedLink = secretVault.has(resourceSecretKey(resource.id));
  const isAi = resource.kind === 'ai_model';
  const badges = [
    protectedLink ? (
      <Badge key="protected" tone="warn">
        受保护
      </Badge>
    ) : null,
    isAi ? (
      <Badge key="ai-key" tone={resource.ai?.hasKey ? 'success' : 'neutral'}>
        {resource.ai?.hasKey ? '密钥已配置' : '未配置密钥'}
      </Badge>
    ) : (
      <Badge key="source" tone={resource.sourceUrl ? 'info' : 'neutral'}>
        {resource.sourceUrl ? '第三方' : '自定义'}
      </Badge>
    ),
    isAi && pricingLabel(resource) ? (
      <Badge key="pricing" tone="accent">
        {pricingLabel(resource)}
      </Badge>
    ) : null,
  ];
  const shown = typeof max === 'number' ? badges.slice(0, max) : badges;
  return <div className="flex flex-wrap items-center gap-1.5">{shown}</div>;
}

function ResourceCardMeta({ resource }: { resource: Resource }) {
  const isAi = resource.kind === 'ai_model';
  const capabilities = capabilityLabels(resource);
  const summary = sourceSummary(resource);
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-meta text-muted">
      {isAi ? <Badge tone="info">{aiModelTypeLabel(resource)}</Badge> : null}
      <span>{formatResourceStats(resource)}</span>
      <span aria-hidden>·</span>
      <time dateTime={resource.updatedAt || undefined} title={resource.updatedAt || undefined}>
        {updatedText(resource)}
      </time>
      {capabilities.length ? <span>· 能力 {capabilities.join('、')}</span> : null}
      {summary ? (
        <span
          className={resource.sourceError ? 'text-warn' : undefined}
          title={resource.sourceError || undefined}
        >
          · {summary}
        </span>
      ) : null}
    </div>
  );
}

function ResourceCardActions({
  resource,
  handlers,
}: {
  resource: Resource;
  handlers: ResourceCardHandlers;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {resource.kind === 'ai_model' ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => handlers.onAvailability(resource)}
          data-testid={`action-availability-${resource.id}`}
        >
          <BarChart3 aria-hidden className="size-3.5" />
          可用性
        </Button>
      ) : null}
      {resource.kind !== 'raw' ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => handlers.onAccess(resource)}
          data-testid={`action-access-${resource.id}`}
        >
          <Link2 aria-hidden className="size-3.5" />
          接入
        </Button>
      ) : null}
      <Link
        to={`/r/${resource.id}`}
        className="inline-flex h-7 items-center gap-1 rounded-sm px-2 text-label font-medium text-accent hover:bg-surface-hover max-lg:h-10"
        data-testid={`action-edit-resource-${resource.id}`}
      >
        <Pencil aria-hidden className="size-3.5" />
        编辑
      </Link>
      <ResourceCardMenu resource={resource} handlers={handlers} />
    </div>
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
  return (
    <Button
      size="icon-lg"
      variant="ghost"
      aria-label={`${copyLabel}：${resource.name}`}
      aria-describedby={copy.disabledReason ? copy.reasonId : undefined}
      title={copy.disabledReason || copyLabel}
      disabled={copy.disabled}
      onClick={copy.requestCopy}
      data-testid={`action-copy-link-${resource.id}`}
    >
      <Copy aria-hidden className="size-4" />
    </Button>
  );
}

function ResourceCopyFeedback({ copy }: { copy: ProtectedCopyController }) {
  return (
    <>
      {copy.disabledReason ? (
        <div className="flex justify-end">
          <ProtectedCopyReason
            id={copy.reasonId}
            text={copy.disabledReason}
            tone={copy.reasonTone}
            onRetry={copy.error ? copy.retry : undefined}
          />
        </div>
      ) : null}
      <ProtectedCopyConfirm
        open={copy.confirmOpen}
        onOpenChange={copy.setConfirmOpen}
        onConfirm={copy.confirmCopy}
      />
    </>
  );
}

function ResourceCardCompactBody({
  resource,
  handlers,
  copy,
}: {
  resource: Resource;
  handlers: ResourceCardHandlers;
  copy: ProtectedCopyController;
}) {
  const isAi = resource.kind === 'ai_model';
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <TypeBadge code={kindCode(resource)} label={kindCode(resource)} className="shrink-0" />
          {isAi ? <AiEndpointBadge resource={resource} /> : null}
          <Link
            to={`/r/${resource.id}`}
            className="min-w-0 truncate text-title-sm font-semibold text-text hover:text-accent"
          >
            {resource.name}
          </Link>
        </div>
        {isAi ? null : <ResourceCopyButton resource={resource} copy={copy} />}
      </div>
      <ResourceCopyFeedback copy={copy} />
      <div
        className="min-w-0 truncate font-mono text-meta text-text-soft"
        title={aiDisplayPath(resource)}
      >
        {aiDisplayPath(resource) || '—'}
      </div>
      <p className="line-clamp-1 text-body text-muted">{resource.description || '暂无描述'}</p>
      <ResourceCardBadges resource={resource} max={2} />
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-border-soft pt-1.5">
        <StatusLamp
          status={resource.enabled ? 'ok' : 'idle'}
          label={resource.enabled ? '已发布' : '已停用'}
        />
        <div className="flex items-center gap-1.5">
          <Link
            to={`/r/${resource.id}`}
            className="inline-flex h-7 items-center gap-1 rounded-sm px-2 text-label font-medium text-accent hover:bg-surface-hover max-lg:h-10"
            data-testid={`action-edit-resource-${resource.id}`}
          >
            <Pencil aria-hidden className="size-3.5" />
            编辑
          </Link>
          <ResourceCardMenu resource={resource} handlers={handlers} compact />
        </div>
      </div>
    </>
  );
}

function ResourceCardStandardBody({
  resource,
  handlers,
  copy,
}: {
  resource: Resource;
  handlers: ResourceCardHandlers;
  copy: ProtectedCopyController;
}) {
  const isAi = resource.kind === 'ai_model';
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <TypeBadge code={kindCode(resource)} label={kindCode(resource)} />
          {isAi ? <AiEndpointBadge resource={resource} /> : null}
        </div>
        {isAi ? null : <ResourceCopyButton resource={resource} copy={copy} />}
      </div>
      <ResourceCopyFeedback copy={copy} />
      <Link
        to={`/r/${resource.id}`}
        className="min-w-0 text-title-sm font-semibold text-text hover:text-accent"
      >
        {resource.name}
      </Link>
      <div
        className="min-w-0 break-all font-mono text-meta text-text-soft"
        title={aiDisplayPath(resource)}
      >
        {aiDisplayPath(resource) || '—'}
      </div>
      <p className="line-clamp-2 min-h-[2.5em] text-body text-muted">
        {resource.description || '暂无描述'}
      </p>
      <ResourceCardMeta resource={resource} />
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border-soft pt-2">
        <div className="flex flex-wrap items-center gap-2">
          <StatusLamp
            status={resource.enabled ? 'ok' : 'idle'}
            label={resource.enabled ? '已发布' : '已停用'}
          />
          <ResourceCardBadges resource={resource} />
        </div>
        <ResourceCardActions resource={resource} handlers={handlers} />
      </div>
    </>
  );
}

export function ResourceCard({
  resource,
  baseUrl,
  handlers,
  style,
  compact = false,
  className,
}: {
  resource: Resource;
  baseUrl: string;
  handlers: ResourceCardHandlers;
  style?: CSSProperties;
  /** 3 栅紧凑卡（02-ui §2.4）：描述 1 行、徽标最多 2 个、资源级操作收进更多菜单。 */
  compact?: boolean;
  className?: string;
}) {
  const copy = useResourceCopy(resource, baseUrl);
  return (
    <article
      className={cn(
        'sd-hover-line flex min-w-0 flex-col rounded-lg border border-border-soft bg-surface shadow-panel sd-card-paper',
        compact ? 'gap-1.5 px-3 py-2.5' : 'gap-2 p-3',
        className,
      )}
      style={style}
      data-sd-spotlight="true"
      data-testid={`card-${resource.kind}-${resource.id}`}
      data-kind={resource.kind}
    >
      {compact ? (
        <ResourceCardCompactBody resource={resource} handlers={handlers} copy={copy} />
      ) : (
        <ResourceCardStandardBody resource={resource} handlers={handlers} copy={copy} />
      )}
    </article>
  );
}
