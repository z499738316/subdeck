import * as React from 'react';
import { Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { EmptyState } from '@/components/common/empty-state';
import { StatusLamp } from '@/components/common/status-lamp';
import { TypeBadge } from '@/components/common/type-badge';
import { formatNumber } from '@/lib/format';
import {
  checkTimeLabel,
  errorText,
  healthLamp,
  memberError,
  memberPrefix,
  memberStatus,
  type AggregationMember,
} from './aggregation-model';

export interface MemberCallbacks {
  onEdit: (member: AggregationMember) => void;
  onDelete: (member: AggregationMember) => void;
  onCheck: (member: AggregationMember) => void;
  onToggleEnabled: (member: AggregationMember, enabled: boolean) => void;
}

function MemberError({ message }: { message: string }) {
  const [expanded, setExpanded] = React.useState(false);
  if (!message) return null;
  const long = message.length > 200;
  return (
    <div className="rounded-sm border border-danger/30 bg-danger-soft/50 px-2 py-1.5">
      <p className="break-all text-meta text-danger">
        {expanded ? message : errorText(message, 200)}
      </p>
      {long ? (
        <button
          type="button"
          className="mt-0.5 text-meta text-accent hover:underline"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? '收起' : '展开全部'}
        </button>
      ) : null}
    </div>
  );
}

function MemberRowActions({
  member,
  checking,
  callbacks,
}: {
  member: AggregationMember;
  checking: boolean;
  callbacks: MemberCallbacks;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        size="sm"
        variant="ghost"
        loading={checking}
        onClick={() => callbacks.onCheck(member)}
      >
        <RefreshCw aria-hidden className="size-3.5" />
        检查
      </Button>
      <Button size="sm" variant="ghost" onClick={() => callbacks.onEdit(member)}>
        <Pencil aria-hidden className="size-3.5" />
        编辑
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label={`删除成员 ${member.name}`}
        onClick={() => callbacks.onDelete(member)}
      >
        <Trash2 aria-hidden className="size-3.5 text-danger" />
      </Button>
    </div>
  );
}

function MemberRow({
  member,
  checking,
  updating,
  callbacks,
}: {
  member: AggregationMember;
  checking: boolean;
  updating: boolean;
  callbacks: MemberCallbacks;
}) {
  const status = memberStatus(member);
  return (
    <div
      className="rounded-md border border-border-soft bg-surface-sunken p-3"
      data-testid={`mcp-member-row-${member.id}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <TypeBadge code={member.transport} />
            <Badge tone={member.enabled ? 'success' : 'neutral'}>
              {member.enabled ? '已启用' : '已停用'}
            </Badge>
            <StatusLamp status={healthLamp(member.health?.status)} label={status.label} />
          </div>
          <h3 className="mt-1 break-all text-body font-semibold text-text">{member.name}</h3>
          <p className="mt-0.5 break-all font-mono text-meta text-muted">
            {member.slug} · 工具前缀 {memberPrefix(member)}
          </p>
        </div>
        <Switch
          checked={member.enabled}
          disabled={updating}
          aria-label={`启用成员 ${member.name}`}
          onCheckedChange={(checked) => callbacks.onToggleEnabled(member, checked)}
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-meta text-muted">
        <span>工具 {formatNumber(member.toolCount)}</span>
        <span>最近检查 {checkTimeLabel(member.health?.lastCheckAt || member.lastCheckAt)}</span>
      </div>
      <div className="mt-2">
        <MemberError message={memberError(member)} />
      </div>
      <div className="mt-2 border-t border-border-soft pt-2">
        <MemberRowActions member={member} checking={checking} callbacks={callbacks} />
      </div>
    </div>
  );
}

export function MemberList({
  members,
  callbacks,
  checking,
  updating,
  onAdd,
}: {
  members: AggregationMember[];
  callbacks: MemberCallbacks;
  checking: (member: AggregationMember) => boolean;
  updating: (member: AggregationMember) => boolean;
  onAdd: () => void;
}) {
  if (!members.length) {
    return (
      <EmptyState
        compact
        title="还没有成员"
        description="聚合至少需要一个内联新建的 MCP 成员；不支持选择已有资源。"
        primary={
          <Button variant="primary" size="sm" onClick={onAdd}>
            添加第一个 MCP
          </Button>
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {members.map((member) => (
        <MemberRow
          key={member.id}
          member={member}
          checking={checking(member)}
          updating={updating(member)}
          callbacks={callbacks}
        />
      ))}
    </div>
  );
}
