import type { PatTokenView } from '@/lib/contracts/generated';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StatusChip } from '@/components/common/status-chip';
import { formatDateTime } from '@/lib/format';
import {
  ACCESS_TOKEN_MASK,
  PERMISSION_LABELS,
  PERMISSION_TONES,
  STATUS_LABELS,
  STATUS_TONES,
  activeCountOf,
  tokenStatusOf,
} from './access-token-model';

function tokenTime(expiresAt: string | null): string {
  return expiresAt ? formatDateTime(expiresAt) : '永不过期';
}

function TokenActions({
  item,
  revokingId,
  onRevoke,
  purgingId,
  onPurge,
}: {
  item: PatTokenView;
  revokingId: number | null;
  onRevoke: (item: PatTokenView) => void;
  purgingId: number | null;
  onPurge: (item: PatTokenView) => void;
}) {
  if (tokenStatusOf(item) === 'revoked') {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="text-danger"
        aria-label={`删除令牌「${item.name}」`}
        loading={purgingId === item.id}
        onClick={() => onPurge(item)}
      >
        删除
      </Button>
    );
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="text-danger"
      aria-label={`吊销令牌「${item.name}」`}
      loading={revokingId === item.id}
      onClick={() => onRevoke(item)}
    >
      吊销
    </Button>
  );
}

function TokenMeta({ item, expired }: { item: PatTokenView; expired: boolean }) {
  return (
    <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-meta">
      <div className="flex gap-1">
        <dt className="text-dim">创建</dt>
        <dd className="whitespace-nowrap text-text-soft">{formatDateTime(item.createdAt)}</dd>
      </div>
      <div className="flex gap-1">
        <dt className="text-dim">过期</dt>
        <dd
          className={expired ? 'whitespace-nowrap text-warn' : 'whitespace-nowrap text-text-soft'}
        >
          {tokenTime(item.expiresAt)}
          {expired ? ' · 仍占名额' : ''}
        </dd>
      </div>
      <div className="flex gap-1">
        <dt className="text-dim">最后使用</dt>
        <dd className="whitespace-nowrap text-text-soft">
          {item.lastUsedAt ? formatDateTime(item.lastUsedAt) : '从未使用'}
        </dd>
      </div>
    </dl>
  );
}

function AccessTokenRow({
  item,
  revokingId,
  onRevoke,
  purgingId,
  onPurge,
}: {
  item: PatTokenView;
  revokingId: number | null;
  onRevoke: (item: PatTokenView) => void;
  purgingId: number | null;
  onPurge: (item: PatTokenView) => void;
}) {
  const status = tokenStatusOf(item);
  const expired = status === 'expired';
  return (
    <li
      id={`access-token-row-${item.id}`}
      data-testid={`access-token-row-${item.id}`}
      tabIndex={-1}
      aria-label={`访问令牌「${item.name}」，状态：${STATUS_LABELS[status]}`}
      className="border-b border-border-soft px-4 py-3 last:border-b-0"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          className="min-w-0 basis-full truncate text-body font-semibold text-text md:basis-auto md:flex-1"
          title={item.name}
        >
          {item.name}
        </span>
        <StatusChip tone={STATUS_TONES[status]}>{STATUS_LABELS[status]}</StatusChip>
        <Badge tone={PERMISSION_TONES[item.permission] ?? 'neutral'}>
          {PERMISSION_LABELS[item.permission] ?? item.permission}
        </Badge>
        <code
          className="whitespace-nowrap font-mono text-meta text-muted"
          title="完整令牌只在创建时显示一次"
        >
          {ACCESS_TOKEN_MASK}
        </code>
        <div className="ml-auto">
          <TokenActions
            item={item}
            revokingId={revokingId}
            onRevoke={onRevoke}
            purgingId={purgingId}
            onPurge={onPurge}
          />
        </div>
      </div>
      <TokenMeta item={item} expired={expired} />
    </li>
  );
}

export function AccessTokenList({
  items,
  revokingId,
  onRevoke,
  purgingId,
  onPurge,
}: {
  items: PatTokenView[];
  revokingId: number | null;
  onRevoke: (item: PatTokenView) => void;
  purgingId: number | null;
  onPurge: (item: PatTokenView) => void;
}) {
  const active = activeCountOf(items);
  return (
    <ul
      aria-label="访问令牌列表"
      aria-busy={revokingId !== null || purgingId !== null}
      className="overflow-hidden rounded-lg border border-border-soft bg-surface"
      data-testid="access-token-list"
      data-active-count={active}
    >
      {items.map((item) => (
        <AccessTokenRow
          key={item.id}
          item={item}
          revokingId={revokingId}
          onRevoke={onRevoke}
          purgingId={purgingId}
          onPurge={onPurge}
        />
      ))}
    </ul>
  );
}
