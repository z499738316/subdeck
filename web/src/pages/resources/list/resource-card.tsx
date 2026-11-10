import { Link } from 'react-router-dom';
import {
  BarChart3,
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
import { CopyButton } from '@/components/common/copy-button';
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
          data-testid={`action-more-resource-${resource.id}`}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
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

function ResourceCardBadges({ resource }: { resource: Resource }) {
  const protectedLink = secretVault.has(resourceSecretKey(resource.id));
  const isAi = resource.kind === 'ai_model';
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {protectedLink ? <Badge tone="warn">受保护</Badge> : null}
      {isAi ? (
        <Badge tone={resource.ai?.hasKey ? 'success' : 'neutral'}>
          {resource.ai?.hasKey ? '密钥已配置' : '未配置密钥'}
        </Badge>
      ) : (
        <Badge tone={resource.sourceUrl ? 'info' : 'neutral'}>
          {resource.sourceUrl ? '第三方' : '自定义'}
        </Badge>
      )}
      {isAi && pricingLabel(resource) ? (
        <Badge tone="accent">{pricingLabel(resource)}</Badge>
      ) : null}
    </div>
  );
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

export function ResourceCard({
  resource,
  baseUrl,
  handlers,
}: {
  resource: Resource;
  baseUrl: string;
  handlers: ResourceCardHandlers;
}) {
  const isAi = resource.kind === 'ai_model';
  const protectedLink = secretVault.has(resourceSecretKey(resource.id));
  return (
    <article
      className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-surface p-3 shadow-panel"
      data-testid={`card-${resource.kind}-${resource.id}`}
      data-kind={resource.kind}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <TypeBadge code={kindCode(resource)} label={kindCode(resource)} />
          {isAi ? <Badge tone="neutral">{endpointShortList(resource.ai)}</Badge> : null}
        </div>
        {isAi ? null : (
          <CopyButton
            size="icon-sm"
            variant="ghost"
            label="复制链接"
            objectLabel={`：${resource.name}`}
            protectedLink={protectedLink}
            getValue={() =>
              protectedUrl(resource, baseUrl, secretVault.get(resourceSecretKey(resource.id)))
            }
            data-testid={`action-copy-link-${resource.id}`}
          />
        )}
      </div>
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
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
        <div className="flex flex-wrap items-center gap-2">
          <StatusLamp
            status={resource.enabled ? 'ok' : 'idle'}
            label={resource.enabled ? '已发布' : '已停用'}
          />
          <ResourceCardBadges resource={resource} />
        </div>
        <ResourceCardActions resource={resource} handlers={handlers} />
      </div>
    </article>
  );
}
