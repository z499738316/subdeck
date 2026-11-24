import { Link } from 'react-router-dom';
import { Blocks, Copy, KeyRound, Pencil, Radar, ScrollText, Sparkles, Trash2 } from 'lucide-react';
import type { Aggregate } from '@/lib/api-types';
import { api } from '@/lib/api';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { Badge } from '@/components/ui/badge';
import { TypeBadge } from '@/components/common/type-badge';
import { StatusLamp } from '@/components/common/status-lamp';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import { useProtectedCopy } from '@/components/common/use-protected-copy';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  CardActions,
  CardDesc,
  CardHead,
  CardMeta,
  CardPath,
  CardShell,
  CardTitle,
} from '@/components/common/card-frame';
import { formatRelative } from '@/lib/format';
import { aggregateMeta, aggregateUrl, withToken } from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';

export interface AggregateCardProps {
  aggregate: Aggregate;
  onEdit: (aggregate: Aggregate) => void;
  onWizard: (aggregate: Aggregate) => void;
  onFormats: (aggregate: Aggregate) => void;
  onTvboxCheck: (aggregate: Aggregate) => void;
  onAiInfo: (aggregate: Aggregate) => void;
  onDelete: (aggregate: Aggregate) => void;
  onToggle: (aggregate: Aggregate, enabled: boolean) => void;
  toggling?: boolean;
}

/** 顶部徽标：类型 → 受保护（最多 3 个，超出由槽位裁掉）。 */
function CardTags({ aggregate }: { aggregate: Aggregate }) {
  return (
    <>
      <TypeBadge code={aggregate.kind} />
      {aggregateHasStoredToken(aggregate) ? (
        <Badge tone="success">
          <KeyRound aria-hidden className="size-3" />
          受保护
        </Badge>
      ) : null}
    </>
  );
}

function aggregateStatus(aggregate: Aggregate): {
  status: 'ok' | 'warn' | 'idle';
  label: string;
  cache: string;
} {
  if (!aggregate.enabled) return { status: 'idle', label: '已停用', cache: '链接不可用' };
  if (aggregate.cachedBytes) return { status: 'ok', label: '已发布', cache: '缓存正常' };
  return { status: 'warn', label: '已发布', cache: '暂无缓存' };
}

function useCardCopy(aggregate: Aggregate) {
  const key = aggregateSecretKey(aggregate.id);
  return useProtectedCopy({
    objectKey: key,
    getToken: () => secretVault.get(key),
    refresh: async () => {
      await api.aggregate(aggregate.id);
    },
    buildUrl: (token) => withToken(aggregateUrl(aggregate.publicPath), token),
    hasToken: aggregateHasStoredToken(aggregate),
  });
}

function profileEditorAction(aggregate: Aggregate) {
  return (
    <Button
      asChild
      variant="ghost"
      size="icon-sm"
      aria-label={`打开整包配置编辑器 ${aggregate.name}`}
      title="编辑器"
    >
      <Link to={`/profile/${aggregate.id}`} data-testid={`action-edit-profile-${aggregate.id}`}>
        <Pencil aria-hidden className="size-4" />
      </Link>
    </Button>
  );
}

function substoreFormatsAction(aggregate: Aggregate, onFormats: (aggregate: Aggregate) => void) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`查看聚合格式 ${aggregate.name}`}
      title="格式"
      onClick={() => onFormats(aggregate)}
      data-testid={`action-formats-${aggregate.id}`}
    >
      <Copy aria-hidden className="size-4" />
    </Button>
  );
}

function AggregateTypeAction({
  aggregate,
  onFormats,
  onTvboxCheck,
  onAiInfo,
}: Pick<AggregateCardProps, 'aggregate' | 'onFormats' | 'onTvboxCheck' | 'onAiInfo'>) {
  if (aggregate.kind === 'profile') {
    return profileEditorAction(aggregate);
  }
  if (aggregate.kind === 'substore') {
    return substoreFormatsAction(aggregate, onFormats);
  }
  if (aggregate.kind === 'rules' && aggregate.config?.ruleType === 'proxy') {
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`查看规则格式 ${aggregate.name}`}
        title="规则格式"
        onClick={() => onFormats(aggregate)}
        data-testid={`action-formats-${aggregate.id}`}
      >
        <ScrollText aria-hidden className="size-4" />
      </Button>
    );
  }
  if (aggregate.kind === 'tvbox') {
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`体检 TVBox 聚合 ${aggregate.name}`}
        title="体检"
        onClick={() => onTvboxCheck(aggregate)}
        data-testid={`action-check-${aggregate.id}`}
      >
        <Radar aria-hidden className="size-4" />
      </Button>
    );
  }
  if (aggregate.kind === 'ai') {
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`查看网关信息 ${aggregate.name}`}
        title="网关信息"
        onClick={() => onAiInfo(aggregate)}
        data-testid={`action-gateway-${aggregate.id}`}
      >
        <Sparkles aria-hidden className="size-4" />
      </Button>
    );
  }
  return null;
}

function CardContentActions({
  aggregate,
  onWizard,
  onFormats,
  onTvboxCheck,
  onAiInfo,
}: Omit<AggregateCardProps, 'onEdit' | 'onDelete' | 'onToggle' | 'toggling'>) {
  const copy = useCardCopy(aggregate);
  return (
    <>
      <ProtectedCopyButton
        copy={copy}
        protectedLabel="复制受保护链接"
        publicLabel="复制链接"
        objectLabel={aggregate.name}
        iconOnly
        hideReason
        variant="ghost"
        size="icon-sm"
        data-testid={`action-copy-${aggregate.id}`}
      />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`接入聚合 ${aggregate.name}`}
        title="接入"
        onClick={() => onWizard(aggregate)}
        data-testid={`action-connect-${aggregate.id}`}
      >
        <Blocks aria-hidden className="size-4" />
      </Button>
      <AggregateTypeAction
        aggregate={aggregate}
        onFormats={onFormats}
        onTvboxCheck={onTvboxCheck}
        onAiInfo={onAiInfo}
      />
    </>
  );
}

/** 卡片右上启停：40×40 命中区，写操作中禁用。 */
function AggregateToggle({
  aggregate,
  onToggle,
  toggling,
}: Pick<AggregateCardProps, 'aggregate' | 'onToggle' | 'toggling'>) {
  return (
    <Switch
      hitArea="card"
      checked={aggregate.enabled}
      disabled={toggling}
      aria-label={`${aggregate.enabled ? '停用聚合' : '启用聚合'} ${aggregate.name}`}
      onCheckedChange={(checked) => onToggle(aggregate, checked === true)}
    />
  );
}

/** 底部右固定：删除与编辑。 */
function CardDangerActions({
  aggregate,
  onDelete,
  onEdit,
}: Pick<AggregateCardProps, 'aggregate' | 'onDelete' | 'onEdit'>) {
  return (
    <>
      <Button
        variant="danger-outline"
        size="icon-sm"
        aria-label={`删除聚合 ${aggregate.name}`}
        title={`删除聚合 ${aggregate.name}`}
        onClick={() => onDelete(aggregate)}
        data-testid={`action-delete-${aggregate.id}`}
      >
        <Trash2 aria-hidden className="size-4" />
      </Button>
      <Button
        variant="secondary"
        size="sm"
        className="max-lg:w-10 max-lg:px-0"
        aria-label={`编辑聚合 ${aggregate.name}`}
        title={`编辑聚合 ${aggregate.name}`}
        onClick={() => onEdit(aggregate)}
        data-testid={`action-edit-${aggregate.id}`}
      >
        <Pencil aria-hidden className="size-3.5" />
        <span className="max-lg:sr-only">编辑</span>
      </Button>
    </>
  );
}

/** 聚合卡：普通 6 类共用固定外框，内容操作 ≤3，删除/编辑固定在底部右。 */
export function AggregateCard({
  aggregate,
  onEdit,
  onWizard,
  onFormats,
  onTvboxCheck,
  onAiInfo,
  onDelete,
  onToggle,
  toggling,
}: AggregateCardProps) {
  const status = aggregateStatus(aggregate);
  const desc = aggregateMeta(aggregate).join(' · ');
  const meta = `更新于 ${formatRelative(aggregate.updatedAt)} · ${status.cache}`;
  return (
    <CardShell
      label={`${aggregate.name} 聚合`}
      testId={`card-${aggregate.kind}-${aggregate.id}`}
      kind={aggregate.kind}
    >
      <CardHead
        left={<CardTags aggregate={aggregate} />}
        right={<AggregateToggle aggregate={aggregate} onToggle={onToggle} toggling={toggling} />}
      />
      <CardTitle title={aggregate.name}>{aggregate.name}</CardTitle>
      <CardPath title={aggregate.publicPath || '暂无公开路径'}>
        {aggregate.publicPath || '暂无公开路径'}
      </CardPath>
      <CardDesc title={desc}>{desc}</CardDesc>
      <CardMeta title={`${status.label} · ${meta}`}>
        <StatusLamp status={status.status} label={status.label} />
        <span className="truncate">{meta}</span>
      </CardMeta>
      <CardActions
        testId={`card-actions-${aggregate.id}`}
        left={
          <CardContentActions
            aggregate={aggregate}
            onWizard={onWizard}
            onFormats={onFormats}
            onTvboxCheck={onTvboxCheck}
            onAiInfo={onAiInfo}
          />
        }
        right={<CardDangerActions aggregate={aggregate} onDelete={onDelete} onEdit={onEdit} />}
      />
    </CardShell>
  );
}
