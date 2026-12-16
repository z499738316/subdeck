/*
 * AI 聚合接入信息弹窗（02-ui §5）：替代旧 AI 网关三 Tab 弹窗。
 * 地址/鉴权/模型列表/客户端片段/用量；不显示 priority/weight/内部 id/token，
 * 模型列表用聚合 targets + 已加载 AI 模型资源本地派生，不请求预览接口。
 */
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Waypoints } from 'lucide-react';
import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import { cn } from '@/lib/utils';
import { AI_MODEL_TYPES } from '@/lib/ai-models';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CopyButton } from '@/components/common/copy-button';
import type { ProtectedCopyController } from '@/components/common/use-protected-copy';
import { LoadingState } from '@/components/common/loading-state';
import { ErrorState } from '@/components/common/error-state';
import type { AggregateResourcesState } from './aggregate-model';
import { useAggregateLinkCopy } from './use-aggregate-link-copy';
import { aggregateHasEnabledKey, aggregateHasKeysButNoneEnabled } from './aggregate-token';
import {
  aiHealthText,
  aiPublicModels,
  aiTypeShort,
  createAiTargets,
  resolveAiTargets,
  type AiPublicModel,
} from './ai-aggregate-model';
import { aiCardSummary } from './ai-card-summary';
import { AiAccessSnippets } from './ai-access-snippets';
import { AuthActions } from './ai-access-auth-actions';
import { Alert } from './ui-bits';

export interface AiAccessDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregate: Aggregate | null;
  resources?: Resource[] | null;
  resourcesState?: AggregateResourcesState;
}

interface ModelGroup {
  type: string;
  label: string;
  items: AiPublicModel[];
}

/** 公开路径只消费服务端 `publicPath`，不在前端拼 `/ai/<slug>`。 */
function accessPath(aggregate: Aggregate): string {
  return aggregate.publicPath || '';
}

function absolutePath(aggregate: Aggregate): string {
  const path = accessPath(aggregate);
  if (!path) return '';
  if (/^https?:\/\//i.test(path)) return path;
  return `${window.location.origin.replace(/\/+$/, '')}${path}`;
}

function groupModels(models: AiPublicModel[]): ModelGroup[] {
  const groups = new Map<string, AiPublicModel[]>();
  for (const model of models) {
    groups.set(model.type, [...(groups.get(model.type) ?? []), model]);
  }
  const known = (AI_MODEL_TYPES as readonly string[]).filter((type) => groups.has(type));
  const extras = [...groups.keys()].filter((type) => !known.includes(type));
  return [...known, ...extras].map((type) => ({
    type,
    label: aiTypeShort(type),
    items: groups.get(type) ?? [],
  }));
}

function accessData(
  aggregate: Aggregate,
  resources?: Resource[] | null,
  state?: AggregateResourcesState,
) {
  const summary = aiCardSummary(aggregate, resources, state);
  const list = createAiTargets(aggregate.config);
  const models = summary.ready ? aiPublicModels(resolveAiTargets(list, resources)) : [];
  return { summary, models };
}

function accessStatus(aggregate: Aggregate, data: ReturnType<typeof accessData>) {
  const { summary } = data;
  const names = summary.ready ? `${summary.names} 个对外名` : '对外名 —';
  const health = summary.ready
    ? aiHealthText({ targets: summary.targets, healthy: summary.healthy ?? 0 })
    : '—';
  const unavailable = summary.ready && summary.healthy === 0;
  const parts = [summary.mode, `${summary.targets} 个目标`, names, `健康 ${health}`];
  if (!aggregate.enabled) parts.push('链接不可用');
  else if (unavailable) parts.push('无可用目标');
  return { text: parts.join(' · '), warn: !aggregate.enabled || unavailable };
}

function useAccessCopy(aggregate: Aggregate): ProtectedCopyController {
  const hasEnabledKey = aggregateHasEnabledKey(aggregate);
  const disabledReason = !aggregate.enabled
    ? '启用后可复制'
    : !hasEnabledKey
      ? '没有启用的密钥'
      : undefined;
  return useAggregateLinkCopy(aggregate, {
    disabledReason,
    protected: hasEnabledKey,
  });
}

function AccessRow({
  label,
  action,
  children,
}: {
  label: string;
  action: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2">
      <div className="min-w-0">
        <div className="text-meta text-muted">{label}</div>
        {children}
      </div>
      {action}
    </div>
  );
}

function authCopy(aggregate: Aggregate) {
  if (aggregateHasEnabledKey(aggregate)) {
    return {
      title: '访问密钥（必填）',
      description: '客户端用 x-api-key 或 Bearer；多密钥取第一枚启用密钥。',
    };
  }
  if (aggregateHasKeysButNoneEnabled(aggregate)) {
    return {
      title: '访问密钥（必填，全部密钥停用）',
      description: '公开请求将按鉴权失败返回 401；启用任一密钥后恢复。',
    };
  }
  return {
    title: '访问密钥（必填，尚未设置密钥）',
    description: '公开请求返回 404；新建并启用密钥后恢复访问。',
  };
}

function AuthRow({ aggregate }: { aggregate: Aggregate }) {
  const copy = useAccessCopy(aggregate);
  const text = authCopy(aggregate);
  return (
    <AccessRow label="鉴权" action={<AuthActions aggregate={aggregate} copy={copy} />}>
      <div className="text-body text-text">{text.title}</div>
      <div className="text-meta text-muted">{text.description}</div>
    </AccessRow>
  );
}

function AddressSection({ aggregate }: { aggregate: Aggregate }) {
  const path = accessPath(aggregate);
  const absolute = absolutePath(aggregate);
  const missing = !path;
  const disabled = !aggregate.enabled || missing;
  const disabledTitle = missing ? '暂无公开路径' : !aggregate.enabled ? '启用后可复制' : undefined;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-label font-semibold text-text">地址</h3>
      <AccessRow
        label="Base URL"
        action={
          <CopyButton
            value={absolute}
            label="复制 Base URL"
            variant="secondary"
            size="sm"
            disabled={disabled}
            title={disabledTitle}
          />
        }
      >
        <div className="truncate font-mono text-body text-text" title={path || '暂无公开路径'}>
          {path || '暂无公开路径'}
        </div>
      </AccessRow>
      <AccessRow
        label="OpenAI Base URL"
        action={
          <CopyButton
            value={`${absolute}/v1`}
            label="复制 OpenAI Base URL"
            variant="secondary"
            size="sm"
            disabled={disabled}
            title={disabledTitle}
          />
        }
      >
        <div
          className="truncate font-mono text-body text-text"
          title={missing ? '暂无公开路径' : `${path}/v1`}
        >
          {missing ? '暂无公开路径' : `${path}/v1`}
        </div>
      </AccessRow>
      <AuthRow aggregate={aggregate} />
    </section>
  );
}

function groupList(groups: ModelGroup[], disabled: boolean) {
  return (
    <div data-testid="ai-access-models" className="flex flex-col gap-2">
      {groups.map((group) => (
        <section key={group.type} className="overflow-hidden rounded-sm border border-border-soft">
          <div className="flex items-center justify-between border-b border-border-soft bg-surface-sunken px-3 py-1.5">
            <h4 className="text-label font-medium text-text">{group.label}</h4>
            <span className="font-mono text-meta tabular-nums text-muted">
              {group.items.length}
            </span>
          </div>
          <ul className="divide-y divide-border-soft">
            {group.items.map((item) => (
              <li
                key={`${item.type}-${item.name}`}
                className="flex flex-wrap items-center gap-2 px-3 py-2"
              >
                <span
                  className="min-w-0 max-w-full truncate font-mono text-body text-text"
                  title={item.name}
                >
                  {item.name}
                </span>
                <span className="ml-auto text-meta text-muted">{group.label}</span>
                <span className="text-meta text-muted">{disabled ? '启用后可用' : '可用'}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function filterModels(models: AiPublicModel[], query: string): AiPublicModel[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return models;
  return models.filter(
    (model) =>
      model.name.toLowerCase().includes(keyword) ||
      model.type.includes(keyword) ||
      aiTypeShort(model.type).includes(keyword),
  );
}

function ModelList({ models, disabled }: { models: AiPublicModel[]; disabled: boolean }) {
  const [query, setQuery] = useState('');
  const filtered = filterModels(models, query);
  return (
    <>
      {models.length > 12 ? (
        <Input
          aria-label="搜索模型"
          placeholder="搜索对外名"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      ) : null}
      {filtered.length ? (
        groupList(groupModels(filtered), disabled)
      ) : (
        <p className="text-meta text-muted">没有匹配的模型。</p>
      )}
    </>
  );
}

function EmptyModels() {
  return (
    <div className="rounded-sm border border-border-soft bg-surface-sunken px-3 py-4 text-center">
      <p className="text-body text-text-soft">没有可用模型。</p>
      <p className="mt-1 text-meta text-muted">在编辑器中修复目标。</p>
    </div>
  );
}

function modelBody(
  data: ReturnType<typeof accessData>,
  state: AggregateResourcesState | undefined,
  disabled: boolean,
) {
  if (state?.loading) return <LoadingState variant="line" />;
  if (state?.error) {
    return (
      <ErrorState
        compact
        title="模型资源加载失败"
        message="模型资源未加载，无法列出可用模型。"
        onRetry={state.retry}
      />
    );
  }
  return data.models.length ? (
    <ModelList models={data.models} disabled={disabled} />
  ) : (
    <EmptyModels />
  );
}

function ModelSection({
  data,
  state,
  disabled,
}: {
  data: ReturnType<typeof accessData>;
  state?: AggregateResourcesState;
  disabled: boolean;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-label font-semibold text-text">模型列表</h3>
      {modelBody(data, state, disabled)}
    </section>
  );
}

function AccessHeader({
  aggregate,
  status,
}: {
  aggregate: Aggregate | null;
  status: { text: string; warn: boolean } | null;
}) {
  return (
    <div className="flex items-start gap-3">
      <span
        aria-hidden
        className="flex size-10 shrink-0 items-center justify-center rounded-sm bg-accent-soft text-accent"
      >
        <Waypoints className="size-5" />
      </span>
      <div className="min-w-0">
        <DialogTitle>AI 聚合接入</DialogTitle>
        <DialogDescription className="truncate" title={aggregate?.name}>
          {aggregate?.name || 'AI 聚合'}
        </DialogDescription>
        {status ? (
          <p className={cn('mt-0.5 text-meta', status.warn ? 'text-warn' : 'text-muted')}>
            {status.text}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function AiAccessDialog({
  open,
  onOpenChange,
  aggregate,
  resources,
  resourcesState,
}: AiAccessDialogProps) {
  const data = aggregate ? accessData(aggregate, resources, resourcesState) : null;
  const status = aggregate && data ? accessStatus(aggregate, data) : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="max-w-[1080px]" data-testid="ai-access-dialog">
        <DialogHeader>
          <AccessHeader aggregate={aggregate} status={status} />
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          {aggregate && data ? (
            <>
              {!aggregate.enabled ? <Alert tone="warn">聚合停用，公开地址返回 404。</Alert> : null}
              <AddressSection aggregate={aggregate} />
              <ModelSection data={data} state={resourcesState} disabled={!aggregate.enabled} />
              <section className="flex flex-col gap-2">
                <h3 className="text-label font-semibold text-text">客户端配置</h3>
                {absolutePath(aggregate) ? (
                  <AiAccessSnippets base={absolutePath(aggregate)} />
                ) : (
                  <p className="text-meta text-muted">暂无公开路径</p>
                )}
              </section>
            </>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Link
            to="/logs?tab=ai"
            data-testid="ai-access-usage"
            className="inline-flex min-h-10 items-center text-label text-accent hover:underline sm:mr-auto"
          >
            查看用量
          </Link>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
