import * as React from 'react';
import { Download, KeyRound, Pencil, RefreshCw, Trash2, Wrench } from 'lucide-react';
import { CopyButton } from '@/components/common/copy-button';
import { CardActions, CardIconAction, CardShell } from '@/components/common/card-frame';
import type { McpServer } from '@/components/mcp/types';
import type { CheckOutcome } from '@/components/mcp/check-model';
import {
  BuiltinCardDesc,
  BuiltinServerMeta,
  CheckFeedbackOverlay,
  ServerCardDesc,
  ServerCardHead,
  ServerCardMeta,
  ServerFacts,
  ServerIdentity,
  type ServerCallbacks,
} from './server-card-parts';

export type { ServerCallbacks } from './server-card-parts';

/** MCP 卡内容操作（工具/Token/导出/检查）与资源/AI 卡同一 icon-only 规格。 */
function BuiltinContentActions({
  server,
  actions,
}: {
  server: McpServer;
  actions: ServerCallbacks;
}) {
  return (
    <>
      <CardIconAction
        label="配置工具"
        hint={`配置工具 ${server.name}`}
        icon={Wrench}
        onClick={() => actions.onTools(server)}
      />
      <CardIconAction
        label="Token"
        hint={`Token ${server.name}`}
        icon={KeyRound}
        onClick={() => actions.onTokens(server)}
      />
      <CardIconAction
        label="导出"
        hint={`导出 ${server.name}`}
        icon={Download}
        onClick={() => actions.onExport(server)}
      />
    </>
  );
}

function ExternalContentActions({
  server,
  actions,
  checking,
}: {
  server: McpServer;
  actions: ServerCallbacks;
  checking: boolean;
}) {
  return (
    <>
      <CardIconAction
        label="工具"
        hint={`工具 ${server.name}`}
        icon={Wrench}
        onClick={() => actions.onTools(server)}
      />
      <CardIconAction
        label="Token"
        hint={`Token ${server.name}`}
        icon={KeyRound}
        onClick={() => actions.onTokens(server)}
      />
      <CardIconAction
        label="导出"
        hint={`导出 ${server.name}`}
        icon={Download}
        onClick={() => actions.onExport(server)}
      />
      <CardIconAction
        label="检查"
        hint={`检查 ${server.name}`}
        icon={RefreshCw}
        loading={checking}
        onClick={() => actions.onCheck(server)}
      />
    </>
  );
}

function ServerContentActions({
  server,
  actions,
  checking,
}: {
  server: McpServer;
  actions: ServerCallbacks;
  checking: boolean;
}) {
  return (
    <>
      {server.url && !server.builtin ? (
        <CopyButton
          value={server.url}
          label="复制直连地址"
          objectLabel={server.name}
          size="icon-sm"
        />
      ) : null}
      {server.builtin ? (
        <BuiltinContentActions server={server} actions={actions} />
      ) : (
        <ExternalContentActions server={server} actions={actions} checking={checking} />
      )}
    </>
  );
}

function ServerManageActions({ server, actions }: { server: McpServer; actions: ServerCallbacks }) {
  if (server.builtin) return null;
  return (
    <>
      <CardIconAction
        danger
        label={`删除 ${server.name}`}
        icon={Trash2}
        onClick={() => actions.onDelete(server)}
      />
      <CardIconAction
        label="编辑"
        hint={`编辑 ${server.name}`}
        icon={Pencil}
        onClick={() => actions.onEdit(server)}
        variant="secondary"
        testId={`action-edit-server-${server.id}`}
      />
    </>
  );
}

/** 外部 MCP server 卡：统一 6 槽骨架（head → identity → desc → facts → meta → actions）。 */
export function McpServerCard({
  server,
  actions,
  checking,
  updating,
  feedback,
  onDismissFeedback,
  style,
}: {
  server: McpServer;
  actions: ServerCallbacks;
  checking: boolean;
  updating: boolean;
  feedback?: CheckOutcome | null;
  onDismissFeedback?: () => void;
  style?: React.CSSProperties;
}) {
  return (
    <CardShell
      label={`${server.name} MCP 服务`}
      testId={`mcp-server-card-${server.id}`}
      kind="mcp"
      style={style}
      container
    >
      <ServerCardHead server={server} actions={actions} updating={updating} />
      <ServerIdentity server={server} />
      <ServerCardDesc server={server} />
      <ServerFacts server={server} />
      <ServerCardMeta server={server} actions={actions} updating={updating} />
      <CardActions
        left={<ServerContentActions server={server} actions={actions} checking={checking} />}
        right={<ServerManageActions server={server} actions={actions} />}
      />
      {feedback && onDismissFeedback ? (
        <CheckFeedbackOverlay outcome={feedback} onDismiss={onDismissFeedback} />
      ) : null}
    </CardShell>
  );
}

/** 内置 MCP 卡：同一 6 槽骨架，补「可用/暴露/总计」数据区，只保留工具/Token/导出与启停。 */
export function BuiltinServerCard({
  server,
  actions,
  updating,
  style,
}: {
  server: McpServer;
  actions: ServerCallbacks;
  updating: boolean;
  style?: React.CSSProperties;
}) {
  return (
    <CardShell
      label={`${server.name} 内置 MCP 服务`}
      testId="mcp-builtin-card"
      kind="mcp"
      style={style}
      container
    >
      <ServerCardHead server={server} actions={actions} updating={updating} />
      <ServerIdentity server={server} />
      <BuiltinCardDesc server={server} />
      <ServerFacts server={server} />
      <BuiltinServerMeta server={server} />
      <CardActions
        left={<ServerContentActions server={server} actions={actions} checking={false} />}
        right={<ServerManageActions server={server} actions={actions} />}
      />
    </CardShell>
  );
}
