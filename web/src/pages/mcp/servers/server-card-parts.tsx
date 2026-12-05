import { Server } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { StatusChip } from '@/components/common/status-chip';
import { IconPod } from '@/components/common/icon-pod';
import { CardFacts, type CardFact } from '@/components/common/card-facts';
import { TypeBadge } from '@/components/common/type-badge';
import { CardDescLines, CardHead, CardIdentity, CardMeta } from '@/components/common/card-frame';
import { CheckFeedbackPanel } from '@/components/mcp/check-feedback';
import { hasCheckFeedback, type CheckOutcome } from '@/components/mcp/check-model';
import { formatNumber } from '@/lib/format';
import type { McpServer } from '@/components/mcp/types';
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

/** MCP 卡标识行（统一骨架 ②）：图标 40 + 名称 + 对外 URL/直连路径。 */
export function ServerIdentity({ server }: { server: McpServer }) {
  const address = server.url || server.directPath;
  return (
    <CardIdentity
      icon={<IconPod kind="mcp" size={40} icon={Server} />}
      title={server.name}
      path={address}
      pathTitle={address}
    />
  );
}

/** 头部（统一骨架 ①）：transport 徽标 +（内置时）「内置」；启用 chip 在状态行。 */
export function ServerCardHead({ server, actions, updating }: ServerCardHeadProps) {
  return (
    <CardHead
      left={
        <>
          <TypeBadge code={server.transport} />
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

interface ServerCardStatus {
  label: string;
  tone: 'success' | 'warn' | 'neutral';
}

/** 外部 MCP 状态 chip（去「已」）：可用 / 直连未开启 / 停用。 */
function serverCardStatus(server: McpServer): ServerCardStatus {
  if (!server.enabled) return { label: '停用', tone: 'neutral' };
  if (!server.directEnabled) return { label: '直连未开启', tone: 'warn' };
  return { label: '可用', tone: 'success' };
}

/** 状态行（统一骨架 ⑤）：状态 chip + 右侧「直连」开关；工具/Token 计数在数据区。 */
export function ServerCardMeta({ server, actions, updating }: ServerCardHeadProps) {
  const status = serverCardStatus(server);
  const directText = server.directEnabled ? '直连启用' : '直连停用';
  return (
    <CardMeta title={`${status.label} · ${directText}`}>
      <StatusChip tone={status.tone}>{status.label}</StatusChip>
      <DirectSwitch server={server} actions={actions} updating={updating} />
    </CardMeta>
  );
}

/** 描述（统一骨架 ③）：第 1 行健康行，第 2 行错误/说明（无则保留空行）。 */
export function ServerCardDesc({ server }: { server: McpServer }) {
  const error = errorSummary(server, false);
  return (
    <CardDescLines title={error || undefined}>
      <span className="flex min-w-0 items-center">
        <ServerCardHealthLine server={server} />
      </span>
      {error ? <span className="block truncate text-warn">{error}</span> : null}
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

/** 内置 MCP 状态行：内置工具可用 / 内置 MCP 停用（去「已」）。 */
export function BuiltinServerMeta({ server }: { server: McpServer }) {
  return (
    <CardMeta
      title={`可用 ${formatNumber(server.availableToolCount)} / 暴露 ${formatNumber(server.exposedToolCount)} / 总计 ${formatNumber(server.totalToolCount)}`}
    >
      <StatusChip tone={server.enabled ? 'success' : 'neutral'}>
        {server.enabled ? '内置工具可用' : '内置 MCP 停用'}
      </StatusChip>
    </CardMeta>
  );
}

function builtinFacts(server: McpServer): CardFact[] {
  return [
    { label: '可用', value: formatNumber(server.availableToolCount) },
    { label: '暴露', value: formatNumber(server.exposedToolCount) },
    { label: '总计', value: formatNumber(server.totalToolCount) },
  ];
}

function externalFacts(server: McpServer): CardFact[] {
  return [
    { label: '工具', value: formatNumber(server.toolCount) },
    {
      label: 'Token',
      value: `${formatNumber(server.activeTokenCount)}/${formatNumber(server.tokenCount)}`,
    },
    { label: '直连', value: server.directEnabled ? '启用' : '停用' },
  ];
}

/** 数据区（统一骨架 ④）：外部 工具/Token/直连；内置 可用/暴露/总计。 */
export function ServerFacts({ server }: { server: McpServer }) {
  return (
    <CardFacts
      items={server.builtin ? builtinFacts(server) : externalFacts(server)}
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
    <div className="absolute inset-x-2 bottom-[calc(var(--sd-card-actions-h)+var(--space-2))] z-10 max-h-[calc(100%-var(--sd-card-actions-h)-var(--space-6))] overflow-auto rounded-sm bg-surface shadow-panel">
      <CheckFeedbackPanel outcome={outcome} onDismiss={onDismiss} />
    </div>
  );
}
