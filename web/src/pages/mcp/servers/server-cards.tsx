import * as React from 'react';
import {
  Copy,
  Download,
  KeyRound,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Trash2,
  Wrench,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { CopyButton } from '@/components/common/copy-button';
import { StatusLamp } from '@/components/common/status-lamp';
import { TypeBadge } from '@/components/common/type-badge';
import { CompactCheckFeedback } from '@/components/mcp/check-feedback';
import type { CheckOutcome } from '@/components/mcp/check-model';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { McpServer } from '@/lib/api-types';
import { healthLamp, serverStatus } from './server-model';
import { ServerCardHealth } from './server-card-health';

export interface ServerCallbacks {
  onEdit: (server: McpServer) => void;
  onDelete: (server: McpServer) => void;
  onCheck: (server: McpServer) => void;
  onToggleEnabled: (server: McpServer, enabled: boolean) => void;
  onToggleDirect: (server: McpServer, enabled: boolean) => void;
  onTools: (server: McpServer) => void;
  onTokens: (server: McpServer) => void;
  onExport: (server: McpServer) => void;
}

interface CardProps {
  server: McpServer;
  actions: ServerCallbacks;
  checking: boolean;
  updating: boolean;
  /** 3 栅紧凑卡（≥1200）：只留传输/名称/地址/状态与编辑/检查，其余收进「更多」。 */
  compact?: boolean;
  feedback?: CheckOutcome | null;
  onDismissFeedback?: () => void;
  className?: string;
  style?: React.CSSProperties;
}

/*
 * 只有图标的 sm ghost 按钮（36 宽）：<900 按钮本身抬到 --tap-min 宽（命中区 40×40），
 * 等量负 margin 抵消；悬停底色与焦点环改画在内层 36×40 视觉块上，范围与修复前一致。
 * ≥900 内层只是透明包裹，按钮外观不变。
 */
const ICON_SM_HIT =
  'group/hit max-lg:-mx-[calc((var(--tap-min)-36px)/2)] max-lg:w-[var(--tap-min)] max-lg:rounded-none max-lg:border-0 max-lg:px-0 max-lg:hover:bg-transparent! max-lg:focus-visible:outline-none!';
const ICON_SM_VISUAL =
  'inline-flex items-center justify-center max-lg:h-full max-lg:w-[36px] max-lg:rounded-sm max-lg:transition-colors max-lg:duration-[var(--duration-fast)] max-lg:group-hover/hit:bg-surface-hover max-lg:group-focus-visible/hit:outline-2 max-lg:group-focus-visible/hit:outline-offset-2 max-lg:group-focus-visible/hit:outline-focus';

/*
 * <900「直连」开关命中区 40 高、比 20 高的行下沿多出 10px：行间距补到 10px，
 * 命中区与下方按钮行贴边不重叠（S2-d）。≥900 不变。
 */
function ServerCardFooter({ server, actions, checking, updating }: CardProps) {
  return (
    <div className="mt-2 flex flex-col gap-2 border-t border-border-soft pt-2 max-lg:gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-muted">
        <span className="font-mono">
          工具 {formatNumber(server.toolCount)} · Token {formatNumber(server.activeTokenCount)}/
          {formatNumber(server.tokenCount)}
        </span>
        <div className="flex items-center gap-1.5">
          <span>直连</span>
          <Switch
            checked={server.directEnabled}
            disabled={updating}
            aria-label={`直连 ${server.name}`}
            onCheckedChange={(checked) => actions.onToggleDirect(server, checked)}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="ghost" onClick={() => actions.onTools(server)}>
          <Wrench aria-hidden className="size-3.5" />
          工具
        </Button>
        <Button size="sm" variant="ghost" onClick={() => actions.onTokens(server)}>
          <KeyRound aria-hidden className="size-3.5" />
          Token
        </Button>
        <Button size="sm" variant="ghost" onClick={() => actions.onExport(server)}>
          <Download aria-hidden className="size-3.5" />
          导出
        </Button>
        <Button
          size="sm"
          variant="ghost"
          loading={checking}
          onClick={() => actions.onCheck(server)}
        >
          <RefreshCw aria-hidden className="size-3.5" />
          检查
        </Button>
        <Button size="sm" variant="ghost" onClick={() => actions.onEdit(server)}>
          <Pencil aria-hidden className="size-3.5" />
          编辑
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`删除 ${server.name}`}
          className={ICON_SM_HIT}
          onClick={() => actions.onDelete(server)}
        >
          <span className={ICON_SM_VISUAL}>
            <Trash2 aria-hidden className="size-3.5 text-danger" />
          </span>
        </Button>
      </div>
    </div>
  );
}

const CARD_SHELL =
  'sd-card-paper flex min-w-0 flex-col rounded-lg border border-border-soft bg-surface p-3 shadow-panel hover:border-border-control';

/** 紧凑卡「更多」菜单：Token/导出/删除收进菜单，菜单项与原操作一致。 */
function ServerCardMenu({ server, actions }: { server: McpServer; actions: ServerCallbacks }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`更多操作：${server.name}`}
          data-testid={`action-more-server-${server.id}`}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => actions.onTools(server)}>
          <Wrench aria-hidden className="size-3.5" />
          工具
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.onTokens(server)}>
          <KeyRound aria-hidden className="size-3.5" />
          Token
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.onExport(server)}>
          <Download aria-hidden className="size-3.5" />
          导出
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          destructive
          aria-label={`删除 ${server.name}`}
          onSelect={() => actions.onDelete(server)}
        >
          <Trash2 aria-hidden className="size-3.5" />
          删除
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CompactServerCard({ server, actions, checking, feedback, className, style }: CardProps) {
  const status = serverStatus(server);
  return (
    <article
      className={cn(CARD_SHELL, className)}
      data-sd-spotlight="true"
      data-compact="true"
      style={style}
      data-testid={`mcp-server-card-${server.id}`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <TypeBadge code={server.transport} />
        <Badge tone={server.enabled ? 'success' : 'neutral'}>
          {server.enabled ? '已启用' : '已停用'}
        </Badge>
      </div>
      <h3
        className="mt-1 line-clamp-1 break-all text-title-sm font-semibold text-text"
        title={server.name}
      >
        {server.name}
      </h3>
      <div
        className="mt-1 line-clamp-2 break-all font-mono text-meta text-muted"
        title={server.url || server.directPath}
      >
        {server.url || server.directPath}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        <StatusLamp status={healthLamp(server.health?.status)} label={status.label} />
      </div>
      {feedback ? <CompactCheckFeedback outcome={feedback} /> : null}
      <div className="mt-auto pt-3">
        <div className="flex items-center gap-1 border-t border-border-soft pt-2">
          <Button size="sm" variant="ghost" onClick={() => actions.onEdit(server)}>
            <Pencil aria-hidden className="size-3.5" />
            编辑
          </Button>
          <Button
            size="sm"
            variant="ghost"
            loading={checking}
            onClick={() => actions.onCheck(server)}
          >
            <RefreshCw aria-hidden className="size-3.5" />
            检查
          </Button>
          <div className="ml-auto">
            <ServerCardMenu server={server} actions={actions} />
          </div>
        </div>
      </div>
    </article>
  );
}

function ServerCardHeader({
  server,
  actions,
  updating,
}: {
  server: McpServer;
  actions: ServerCallbacks;
  updating: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <TypeBadge code={server.transport} />
          <Badge tone={server.enabled ? 'success' : 'neutral'}>
            {server.enabled ? '已启用' : '已停用'}
          </Badge>
        </div>
        <h3 className="mt-1 break-all text-title-sm font-semibold text-text">{server.name}</h3>
        <div className="break-all font-mono text-meta text-muted">/mcp/s/{server.slug}</div>
      </div>
      <div>
        <Switch
          checked={server.enabled}
          disabled={updating}
          aria-label={`启用 ${server.name}`}
          onCheckedChange={(checked) => actions.onToggleEnabled(server, checked)}
        />
      </div>
    </div>
  );
}

export function McpServerCard({
  server,
  actions,
  checking,
  updating,
  compact,
  feedback,
  onDismissFeedback,
  className,
  style,
}: CardProps) {
  if (compact) {
    return (
      <CompactServerCard
        server={server}
        actions={actions}
        checking={checking}
        updating={updating}
        feedback={feedback}
        className={className}
        style={style}
      />
    );
  }
  return (
    <article
      className={cn(CARD_SHELL, className)}
      data-sd-spotlight="true"
      style={style}
      data-testid={`mcp-server-card-${server.id}`}
    >
      <ServerCardHeader server={server} actions={actions} updating={updating} />
      <div className="mt-2 flex min-w-0 items-center gap-1.5">
        <code className="min-w-0 break-all font-mono text-meta text-text-soft">
          {server.url || server.directPath}
        </code>
        {server.url ? (
          <CopyButton
            value={server.url}
            label="复制直连地址"
            objectLabel={server.name}
            stopPropagation
            size="icon-sm"
          />
        ) : (
          <Copy aria-hidden className="size-3.5 shrink-0 text-dim" />
        )}
      </div>
      <ServerCardHealth server={server} feedback={feedback} onDismissFeedback={onDismissFeedback} />
      <ServerCardFooter server={server} actions={actions} checking={checking} updating={updating} />
    </article>
  );
}

function BuiltinServerHeader({
  server,
  actions,
  updating,
}: {
  server: McpServer;
  actions: ServerCallbacks;
  updating: boolean;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="accent">内置</Badge>
          <Badge>只读</Badge>
          <TypeBadge code={server.transport} />
        </div>
        <h2 className="mt-1 text-title-sm font-semibold text-text">{server.name}</h2>
        <div className="break-all font-mono text-meta text-muted">{server.directPath}</div>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-meta text-muted">启用</span>
        <Switch
          checked={server.enabled}
          disabled={updating}
          aria-label="启用内置 MCP"
          onCheckedChange={(checked) => actions.onToggleEnabled(server, checked)}
        />
      </div>
    </div>
  );
}

export function BuiltinServerCard({
  server,
  actions,
  updating,
}: {
  server: McpServer;
  actions: ServerCallbacks;
  updating: boolean;
}) {
  return (
    <article
      className="rounded-lg border border-accent-border bg-accent-soft/20 p-3 shadow-panel"
      data-testid="mcp-builtin-card"
    >
      <BuiltinServerHeader server={server} actions={actions} updating={updating} />
      <div className="mt-2 flex flex-wrap items-center gap-2 text-meta">
        <code className="break-all font-mono text-text-soft">{server.url}</code>
        <CopyButton value={server.url} label="复制直连地址" size="sm" />
        <span className="text-dim">别名</span>
        <code className="break-all font-mono text-text-soft">
          {server.aliasUrl || server.aliasPath}
        </code>
        {server.aliasUrl ? (
          <CopyButton value={server.aliasUrl} label="复制别名地址" size="sm" />
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3 text-meta text-muted">
        <StatusLamp
          status={healthLamp(server.health?.status)}
          label={server.enabled ? '内置工具可用' : '内置 MCP 已停用'}
        />
        <span className="font-mono">
          可用 {formatNumber(server.availableToolCount)} / 暴露{' '}
          {formatNumber(server.exposedToolCount)} / 总计 {formatNumber(server.totalToolCount)}
        </span>
        <span className="font-mono">
          Token {formatNumber(server.activeTokenCount)}/{formatNumber(server.tokenCount)}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap gap-1 border-t border-border-soft pt-2">
        <Button size="sm" variant="ghost" onClick={() => actions.onTools(server)}>
          <Wrench aria-hidden className="size-3.5" />
          配置工具
        </Button>
        <Button size="sm" variant="ghost" onClick={() => actions.onTokens(server)}>
          <KeyRound aria-hidden className="size-3.5" />
          Token
        </Button>
        <Button size="sm" variant="ghost" onClick={() => actions.onExport(server)}>
          <Download aria-hidden className="size-3.5" />
          导出
        </Button>
      </div>
      {server.notice ? <p className="mt-1 text-meta text-dim">{server.notice}</p> : null}
    </article>
  );
}
