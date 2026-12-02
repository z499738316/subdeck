import type { ColumnDef } from '@tanstack/react-table';
import { Eye, RefreshCw, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/common/data-table';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import type { McpProfile, McpToken } from '@/lib/api-types';
import { formatDateTime } from '@/lib/format';
import { TokenScopeCell } from './token-scope-cell';
import {
  TOKEN_STATUS_LABELS,
  canRotateToken,
  formatExpiry,
  tokenTone,
  tokenToolCountLabel,
} from './token-model';

type TokenColumn = ColumnDef<typeof dataTableFeatures, McpToken>;

export interface TokenTableProps {
  tokens: McpToken[];
  profiles: McpProfile[];
  builtin: boolean;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  onRotate: (token: McpToken) => void;
  onRevoke: (token: McpToken) => void;
  onPreview: (token: McpToken) => void;
}

function profileName(token: McpToken, profiles: McpProfile[]): string {
  return profiles.find((item) => item.key === token.profile)?.name || token.profile;
}

function TokenActions({
  token,
  builtin,
  onRotate,
  onRevoke,
  onPreview,
}: {
  token: McpToken;
  builtin: boolean;
  onRotate: (token: McpToken) => void;
  onRevoke: (token: McpToken) => void;
  onPreview: (token: McpToken) => void;
}) {
  const active = canRotateToken(token);
  const revoked = token.status === 'revoked';
  return (
    <div className="flex flex-wrap items-center gap-1">
      {builtin ? (
        <Button size="sm" variant="ghost" onClick={() => onPreview(token)} aria-label="预览工具">
          <Eye aria-hidden className="size-3.5" />
          预览
        </Button>
      ) : null}
      {active ? (
        <Button size="sm" variant="ghost" onClick={() => onRotate(token)} aria-label="轮换 Token">
          <RefreshCw aria-hidden className="size-3.5" />
          轮换
        </Button>
      ) : null}
      {revoked ? (
        <span className="text-meta text-dim">已撤销</span>
      ) : (
        <Button
          size="sm"
          variant="danger-outline"
          onClick={() => onRevoke(token)}
          aria-label="撤销 Token"
        >
          <Trash2 aria-hidden className="size-3.5" />
          撤销
        </Button>
      )}
    </div>
  );
}

function basicTokenColumns(profiles: McpProfile[], builtin: boolean): TokenColumn[] {
  const columns: TokenColumn[] = [
    {
      header: '名称',
      meta: { mobileLabel: '名称' },
      cell: ({ row }) => (
        <div className="min-w-0">
          <div className="truncate text-label font-medium text-text">{row.original.name}</div>
          <div className="truncate font-mono text-meta text-muted">
            {String(row.original.tokenPrefix ?? row.original.prefix ?? '—')}…
          </div>
        </div>
      ),
    },
    {
      header: '状态',
      meta: { mobileLabel: '状态' },
      cell: ({ row }) => (
        <Badge tone={tokenTone(row.original.status)}>
          {TOKEN_STATUS_LABELS[row.original.status ?? 'active'] || row.original.status}
        </Badge>
      ),
    },
  ];
  if (builtin) {
    columns.push(
      {
        header: 'Profile',
        meta: { mobileLabel: 'Profile' },
        cell: ({ row }) => profileName(row.original, profiles),
      },
      {
        header: 'Scope',
        meta: { mobileLabel: 'Scope' },
        cell: ({ row }) => (
          <span className="font-mono text-meta">{String(row.original.scope || 'read')}</span>
        ),
      },
    );
  } else {
    columns.push({
      header: '工具范围',
      meta: { mobileLabel: '工具范围' },
      cell: ({ row }) => <TokenScopeCell token={row.original} />,
    });
  }
  return columns;
}

function usageTokenColumns(builtin: boolean, profileCounts: Record<string, number>): TokenColumn[] {
  const columns: TokenColumn[] = [
    {
      header: '限流',
      meta: { mobileLabel: '限流', align: 'right' },
      cell: ({ row }) => (
        <span className="font-mono text-meta">{String(row.original.rateLimit ?? '—')}/分</span>
      ),
    },
    {
      header: '到期',
      meta: { mobileLabel: '到期' },
      cell: ({ row }) =>
        formatExpiry(row.original.expiresAt, row.original.permanent as boolean | undefined),
    },
    {
      header: '最后使用',
      meta: { mobileLabel: '最后使用' },
      cell: ({ row }) => (
        <span className="font-mono text-meta">
          {row.original.lastUsedAt ? formatDateTime(row.original.lastUsedAt) : '从未'}
        </span>
      ),
    },
  ];
  if (builtin) {
    columns.push({
      header: '可见工具',
      meta: { mobileLabel: '可见工具', align: 'right' },
      cell: ({ row }) => (
        <span className="font-mono text-meta">
          {tokenToolCountLabel(row.original, profileCounts)}
        </span>
      ),
    });
  }
  return columns;
}

function actionTokenColumn(props: TokenTableProps): TokenColumn {
  return {
    header: '操作',
    meta: { mobileLabel: '操作', align: 'right' },
    cell: ({ row }) => (
      <TokenActions
        token={row.original}
        builtin={props.builtin}
        onRotate={props.onRotate}
        onRevoke={props.onRevoke}
        onPreview={props.onPreview}
      />
    ),
  };
}

function tokenColumns(props: TokenTableProps): TokenColumn[] {
  const profileCounts: Record<string, number> = {};
  for (const profile of props.profiles) profileCounts[profile.key] = profile.toolCount;
  return [
    ...basicTokenColumns(props.profiles, props.builtin),
    ...usageTokenColumns(props.builtin, profileCounts),
    actionTokenColumn(props),
  ];
}

export function TokenTable(props: TokenTableProps) {
  const columns = tokenColumns(props);
  return (
    <DataTable
      columns={columns}
      data={props.tokens}
      isLoading={props.loading}
      error={props.error}
      onRetry={props.onRetry}
      empty={<span className="text-meta text-muted">还没有 Token，创建后客户端才能接入。</span>}
      ariaLabel="MCP Token 列表"
      tableClassName={props.builtin ? undefined : 'min-w-[820px]'}
      testId="mcp-token-table"
    />
  );
}
