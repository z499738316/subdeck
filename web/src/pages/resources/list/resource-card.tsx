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

/** 窄卡（1200–1365 三列）只显示图标，文字用 sr-only 保留可访问名（02-ui §1.2）。 */
const NARROW_LABEL = '@max-[340px]:sr-only';
const NARROW_PAD = '@max-[340px]:px-2';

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
 * AI 端点徽标：endpoint 列表会随配置变长，必须限制在卡片内；完整文案放 `title`，
 * 视觉上截断。只做卡片局部约束，不改全局 Badge 的 nowrap/尺寸契约。
 */
function AiEndpointBadge({ resource }: { resource: Resource }) {
  const label = endpointShortList(resource.ai);
  return (
    <Badge
      tone="neutral"
      className="min-w-0 max-w-full flex-1"
      title={label}
      data-testid={`endpoint-badge-${resource.id}`}
    >
      <span className="min-w-0 truncate">{label}</span>
    </Badge>
  );
}

function ResourceCardBadges({ resource }: { resource: Resource }) {
  const protectedLink = secretVault.has(resourceSecretKey(resource.id));
  const isAi = resource.kind === 'ai_model';
  return (
    <span className="flex shrink-0 items-center gap-1.5">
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
      {isAi ? <Badge tone="info">{aiModelTypeLabel(resource)}</Badge> : null}
      {isAi && pricingLabel(resource) ? (
        <Badge tone="accent">{pricingLabel(resource)}</Badge>
      ) : null}
    </span>
  );
}

function metaText(resource: Resource): string {
  const capabilities = capabilityLabels(resource);
  const summary = sourceSummary(resource);
  return [
    formatResourceStats(resource),
    updatedText(resource),
    capabilities.length ? `能力 ${capabilities.join('、')}` : '',
    summary,
  ]
    .filter(Boolean)
    .join(' · ');
}

function ResourceCardMeta({ resource }: { resource: Resource }) {
  const text = metaText(resource);
  const title = resource.sourceError ? `${text}（${resource.sourceError}）` : text;
  return (
    <div className="flex min-w-0 items-center gap-1.5 overflow-hidden text-meta text-muted">
      <ResourceCardBadges resource={resource} />
      <span className={cn('min-w-0 truncate', resource.sourceError && 'text-warn')} title={title}>
        {text}
      </span>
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
    <div className="flex items-center gap-1" data-testid={`card-actions-${resource.id}`}>
      {resource.kind === 'ai_model' ? (
        <Button
          size="sm"
          variant="ghost"
          className={NARROW_PAD}
          title="可用性"
          onClick={() => handlers.onAvailability(resource)}
          data-testid={`action-availability-${resource.id}`}
        >
          <BarChart3 aria-hidden className="size-3.5" />
          <span className={NARROW_LABEL}>可用性</span>
        </Button>
      ) : null}
      {resource.kind !== 'raw' ? (
        <Button
          size="sm"
          variant="ghost"
          className={NARROW_PAD}
          title="接入"
          onClick={() => handlers.onAccess(resource)}
          data-testid={`action-access-${resource.id}`}
        >
          <Link2 aria-hidden className="size-3.5" />
          <span className={NARROW_LABEL}>接入</span>
        </Button>
      ) : null}
      <Link
        to={`/r/${resource.id}`}
        className={cn(
          'inline-flex h-7 items-center gap-1 rounded-sm px-2 text-label font-medium text-accent hover:bg-surface-hover max-lg:h-10',
          NARROW_PAD,
        )}
        title="编辑"
        data-testid={`action-edit-resource-${resource.id}`}
      >
        <Pencil aria-hidden className="size-3.5" />
        <span className={NARROW_LABEL}>编辑</span>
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
      size="icon"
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

/** 唯一标准卡 anatomy（02-ui §1.2）：所有类型同背景/边框/圆角/内边距/操作区。 */
function ResourceCardBody({
  resource,
  handlers,
  copy,
}: {
  resource: Resource;
  handlers: ResourceCardHandlers;
  copy: ProtectedCopyController;
}) {
  const isAi = resource.kind === 'ai_model';
  const path = aiDisplayPath(resource);
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <TypeBadge code={kindCode(resource)} label={kindCode(resource)} className="shrink-0" />
          {isAi ? <AiEndpointBadge resource={resource} /> : null}
        </span>
        {isAi ? null : <ResourceCopyButton resource={resource} copy={copy} />}
      </div>
      <ResourceCopyFeedback copy={copy} />
      <Link
        to={`/r/${resource.id}`}
        className="min-w-0 truncate text-title-sm font-semibold text-text hover:text-accent"
        title={resource.name}
      >
        {resource.name}
      </Link>
      <div className="min-w-0 truncate font-mono text-meta text-text-soft" title={path}>
        {path || '—'}
      </div>
      <p className="line-clamp-2 text-body text-muted">{resource.description || '暂无描述'}</p>
      <ResourceCardMeta resource={resource} />
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-border-soft pt-2">
        <StatusLamp
          status={resource.enabled ? 'ok' : 'idle'}
          label={resource.enabled ? '已发布' : '已停用'}
        />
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
}: {
  resource: Resource;
  baseUrl: string;
  handlers: ResourceCardHandlers;
  style?: CSSProperties;
}) {
  const copy = useResourceCopy(resource, baseUrl);
  return (
    <article
      className="sd-hover-line sd-card-paper @container flex min-h-[180px] min-w-0 flex-col gap-1.5 rounded-lg border border-border-soft bg-surface p-3 shadow-panel md:min-h-[200px]"
      style={style}
      data-sd-spotlight="true"
      data-testid={`card-${resource.kind}-${resource.id}`}
      data-kind={resource.kind}
    >
      <ResourceCardBody resource={resource} handlers={handlers} copy={copy} />
    </article>
  );
}
