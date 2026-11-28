import * as React from 'react';
import { Server } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { StatusChip } from '@/components/common/status-chip';
import { IconPod } from '@/components/common/icon-pod';
import { CardFacts } from '@/components/common/card-facts';
import { TypeBadge } from '@/components/common/type-badge';
import {
  CardDescLines,
  CardHead,
  CardMeta,
  CardPath,
  CardTitle,
} from '@/components/common/card-frame';
import { CheckFeedbackPanel } from '@/components/mcp/check-feedback';
import { hasCheckFeedback, type CheckOutcome } from '@/components/mcp/check-model';
import { formatNumber } from '@/lib/format';
import type { McpServer } from '@/lib/api-types';
import { errorSummary } from './server-model';
import { ServerCardHealthLine } from './server-card-health';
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

export interface ServerCardHeadProps {
  server: McpServer;
  actions: ServerCallbacks;
  updating: boolean;
}

/**
 * MCP 服务卡外框（02-ui §5.8）：明确例外，不复用 CardShell；保留同一 `sd-card` 材质、
 * 44 图标座、名称 18、transport chip、URL 13 mono 与事实区。
 */
export function ServerCardFrame({
  testId,
  label,
  style,
  children,
}: {
  testId: string;
  label: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  return (
    <article
      aria-label={label}
      data-testid={testId}
      data-kind="mcp"
      className="sd-card sd-card-paper @container rounded-md border border-border-soft hover:border-border-control"
      style={style}
    >
      {children}
    </article>
  );
}

export function ServerIdentity({ server }: { server: McpServer }) {
  const address = server.url || server.directPath;
  return (
    <div className="flex min-w-0 items-start gap-3">
      <IconPod kind="mcp" size={40} className="size-11" icon={Server} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <CardTitle title={server.name}>{server.name}</CardTitle>
        <CardPath title={address}>{address}</CardPath>
      </div>
    </div>
  );
}

export function ServerCardHead({ server, actions, updating }: ServerCardHeadProps) {
  return (
    <CardHead
      left={
        <>
          <TypeBadge code={server.transport} />
          <StatusChip tone={server.enabled ? 'success' : 'neutral'}>
            {server.enabled ? '已启用' : '已停用'}
          </StatusChip>
          {server.builtin ? <Badge tone="accent">内置</Badge> : null}
        </>
      }
      right={
        <Switch
          hitArea="card"
          checked={server.enabled}
          disabled={updating}
          aria-label={server.builtin ? '启用内置 MCP' : `启用 ${server.name}`}
          onCheckedChange={(checked) => actions.onToggleEnabled(server, checked)}
        />
      }
    />
  );
}

function DirectSwitch({ server, actions, updating }: ServerCardHeadProps) {
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5">
      <span>直连</span>
      <Switch
        checked={server.directEnabled}
        disabled={updating}
        aria-label={`直连 ${server.name}`}
        onCheckedChange={(checked) => actions.onToggleDirect(server, checked)}
      />
    </span>
  );
}

export function ServerCardMeta({ server, actions, updating }: ServerCardHeadProps) {
  return (
    <CardMeta
      title={`工具 ${formatNumber(server.toolCount)} · Token ${formatNumber(server.activeTokenCount)}/${formatNumber(server.tokenCount)}`}
    >
      <span className="truncate">
        工具 {formatNumber(server.toolCount)} · Token {formatNumber(server.activeTokenCount)}/
        {formatNumber(server.tokenCount)}
      </span>
      <DirectSwitch server={server} actions={actions} updating={updating} />
    </CardMeta>
  );
}

export function ServerCardDesc({ server }: { server: McpServer }) {
  const error = errorSummary(server, false);
  return (
    <CardDescLines title={error || undefined}>
      {error ? (
        <span className="block truncate text-warn">{error}</span>
      ) : (
        <span className="flex min-w-0 items-center">
          <ServerCardHealthLine server={server} />
        </span>
      )}
    </CardDescLines>
  );
}

export function BuiltinCardDesc({ server }: { server: McpServer }) {
  const alias = server.aliasUrl || server.aliasPath || '';
  return (
    <CardDescLines title={[alias, server.notice].filter(Boolean).join('\n')}>
      <span className="flex h-[20px] min-w-0 items-center">
        <span className="truncate font-mono text-meta text-muted">
          {alias || server.notice || '内置 MCP 固定置顶，只能启停。'}
        </span>
      </span>
    </CardDescLines>
  );
}

export function BuiltinServerMeta({ server }: { server: McpServer }) {
  return (
    <CardMeta
      title={`可用 ${formatNumber(server.availableToolCount)} / 暴露 ${formatNumber(server.exposedToolCount)} / 总计 ${formatNumber(server.totalToolCount)}`}
    >
      <StatusChip tone={server.enabled ? 'success' : 'neutral'}>
        {server.enabled ? '内置工具可用' : '内置 MCP 已停用'}
      </StatusChip>
      <span className="truncate">
        可用 {formatNumber(server.availableToolCount)} / 暴露{' '}
        {formatNumber(server.exposedToolCount)} / 总计 {formatNumber(server.totalToolCount)}
      </span>
    </CardMeta>
  );
}

export function ServerFacts({ server }: { server: McpServer }) {
  return (
    <CardFacts
      items={[
        { label: '工具', value: formatNumber(server.toolCount) },
        {
          label: 'Token',
          value: `${formatNumber(server.activeTokenCount)}/${formatNumber(server.tokenCount)}`,
        },
        { label: '直连', value: server.directEnabled ? '已启用' : '已停用' },
      ]}
      testId={`mcp-server-facts-${server.id}`}
    />
  );
}

/** 手动检查结果：固定卡内浮层，保留完整 diff 与关闭按钮，不撑高卡片。 */
export function CheckFeedbackOverlay({
  outcome,
  onDismiss,
}: {
  outcome: CheckOutcome;
  onDismiss: () => void;
}) {
  if (!hasCheckFeedback(outcome)) return null;
  return (
    <div className="absolute inset-x-2 bottom-[calc(var(--sd-card-actions-h)+var(--space-2))] z-10 max-h-[calc(var(--sd-card-h)-var(--sd-card-actions-h)-var(--space-6))] overflow-auto rounded-sm bg-surface shadow-panel">
      <CheckFeedbackPanel outcome={outcome} onDismiss={onDismiss} />
    </div>
  );
}
