import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import type { Aggregate } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { toast } from '@/lib/toast';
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
import { CopyButton, ProtectedCopyButton } from '@/components/common/copy-button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { LoadingState } from '@/components/common/loading-state';
import { ErrorState } from '@/components/common/error-state';
import { OneTimeSecret } from '@/components/common/one-time-secret';
import { useProtectedCopy } from '@/components/common/use-protected-copy';
import { BudgetFields } from './budget-fields';
import {
  AI_SCENES,
  aggregateUrl,
  budgetFromConfig,
  generateAccessToken,
  withToken,
  type BudgetForm,
} from './aggregate-model';
import { Alert, InlineNote } from './ui-bits';

function gatewayBase(aggregate: Aggregate): string {
  return `${window.location.origin.replace(/\/+$/, '')}/cc/${aggregate.slug}`;
}

function Snippet({ title, value }: { title: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-sm border border-border-soft bg-surface-sunken p-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-label font-medium text-text">{title}</span>
        <CopyButton value={value} label="复制" />
      </div>
      <pre className="max-h-40 overflow-auto break-all font-mono text-meta text-text-soft">
        {value}
      </pre>
    </div>
  );
}

function Snippets({ aggregate }: { aggregate: Aggregate }) {
  const base = gatewayBase(aggregate);
  const env = `ANTHROPIC_BASE_URL=${base}\nANTHROPIC_API_KEY=$SUBDECK_KEY`;
  const openaiEnv = `OPENAI_BASE_URL=${base}/v1\nOPENAI_API_KEY=$SUBDECK_KEY`;
  const curl = `curl ${base}/v1/messages \\\n  -H "x-api-key: $SUBDECK_KEY" \\\n  -H "content-type: application/json" \\\n  -d '{"model":"your-model","max_tokens":64,"messages":[{"role":"user","content":"hi"}]}'`;
  return (
    <div className="flex flex-col gap-2">
      <Snippet title="Claude Code 环境变量" value={env} />
      <Snippet title="OpenAI 兼容环境变量" value={openaiEnv} />
      <Snippet title="Anthropic curl 示例" value={curl} />
      <InlineNote>
        示例中的 <code>$SUBDECK_KEY</code>{' '}
        是占位符，真实密钥不会在页面显示；请使用「复制受保护链接」，需要新密钥时再轮换。
      </InlineNote>
    </div>
  );
}

interface GatewayModel {
  id: number;
  name: string;
  model: string;
  protocol: string;
  enabled: boolean;
  hasKey: boolean;
  weight: number;
}

function modelsTable(models: GatewayModel[]) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-left text-body">
        <thead className="text-meta text-muted">
          <tr>
            <th className="py-1 pr-3">名称</th>
            <th className="py-1 pr-3">模型</th>
            <th className="py-1 pr-3">协议</th>
            <th className="py-1 pr-3">权重</th>
            <th className="py-1">状态</th>
          </tr>
        </thead>
        <tbody>
          {models.map((model) => (
            <tr key={model.id} className="border-t border-border-soft">
              <td className="py-1.5 pr-3">{model.name}</td>
              <td className="py-1.5 pr-3 font-mono text-meta">{model.model}</td>
              <td className="py-1.5 pr-3 font-mono text-meta">{model.protocol}</td>
              <td className="py-1.5 pr-3 font-mono text-meta">{model.weight}</td>
              <td className="py-1.5 text-meta">
                {!model.enabled ? '已停用' : model.hasKey ? '可用' : '缺少 Key'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Models({ aggregate }: { aggregate: Aggregate }) {
  const preview = useQuery({
    queryKey: ['aggregate', aggregate.id, 'gateway-preview'],
    queryFn: () =>
      api.previewAggregate({
        kind: 'ai',
        name: aggregate.name,
        slug: aggregate.slug,
        config: aggregate.config,
      }),
  });
  const parsed = React.useMemo(() => {
    try {
      return JSON.parse(String(preview.data?.content || '{}')) as {
        models?: GatewayModel[];
        strategy?: string;
        failover?: boolean;
      };
    } catch {
      return {};
    }
  }, [preview.data]);
  if (preview.isPending) return <LoadingState variant="line" />;
  if (preview.isError) {
    return <ErrorState compact error={preview.error} onRetry={() => void preview.refetch()} />;
  }
  const models = parsed.models || [];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2 text-meta text-muted">
        <span>策略 {String(parsed.strategy || aggregate.config?.strategy || 'weighted')}</span>
        <span>故障转移 {parsed.failover === false ? '关闭' : '开启'}</span>
        <span>模型 {models.length}</span>
      </div>
      {models.length === 0 ? (
        <Alert tone="warn">当前没有可用模型，请先在编辑器中添加。</Alert>
      ) : (
        modelsTable(models)
      )}
    </div>
  );
}

function BudgetPanel({ aggregate }: { aggregate: Aggregate }) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['aggregate', String(aggregate.id), 'ai-budget'],
    queryFn: () => api.aggregateAiBudget(aggregate.id),
  });
  const [form, setForm] = React.useState<BudgetForm>(() =>
    budgetFromConfig(aggregate.config?.budget),
  );
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => {
    if (query.data?.budget) setForm(budgetFromConfig(query.data.budget));
  }, [query.data]);
  const save = async () => {
    setSaving(true);
    try {
      await api.saveAggregateAiBudget(aggregate.id, {
        budget: {
          enabled: form.enabled,
          dailyTokens: form.dailyTokens === '' ? null : Number(form.dailyTokens),
          monthlyTokens: form.monthlyTokens === '' ? null : Number(form.monthlyTokens),
          dailyCost: form.dailyCost === '' ? null : Number(form.dailyCost),
          monthlyCost: form.monthlyCost === '' ? null : Number(form.monthlyCost),
          softPercent: Number(form.softPercent) || 80,
          hardAction: form.hardAction,
        },
      });
      await queryClient.invalidateQueries({
        queryKey: ['aggregate', String(aggregate.id), 'ai-budget'],
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
      toast.success('预算已保存');
      void query.refetch();
    } catch (err) {
      toast.error('预算保存失败', errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  if (query.isPending) return <LoadingState variant="form" rows={4} />;
  if (query.isError) {
    return <ErrorState compact error={query.error} onRetry={() => void query.refetch()} />;
  }
  return (
    <div className="flex flex-col gap-3">
      <BudgetFields
        value={form}
        onChange={setForm}
        usage={(query.data?.usage as Record<string, unknown>) || null}
        idPrefix={`aggregate-${aggregate.id}-budget`}
      />
      <div>
        <Button variant="secondary" size="sm" loading={saving} onClick={() => void save()}>
          保存预算
        </Button>
      </div>
    </div>
  );
}

function useGatewayTokenRotation(aggregate: Aggregate) {
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [oneTime, setOneTime] = React.useState('');
  const rotate = async () => {
    setBusy(true);
    const token = generateAccessToken();
    try {
      await api.updateAggregate(aggregate.id, {
        name: aggregate.name,
        slug: aggregate.slug,
        kind: aggregate.kind,
        enabled: aggregate.enabled,
        accessToken: token,
        revision: aggregate.revision,
        config: aggregate.config,
      });
      secretVault.set(aggregateSecretKey(aggregate.id), token);
      setOneTime(token);
      await queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
      toast.success('网关密钥已轮换', '旧密钥立即失效；请从一次性面板复制新密钥或受保护链接');
    } catch (err) {
      toast.error('轮换失败', errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return { confirmOpen, setConfirmOpen, busy, oneTime, setOneTime, rotate };
}

function useGatewayCopy(aggregate: Aggregate) {
  const key = aggregateSecretKey(aggregate.id);
  return useProtectedCopy({
    objectKey: key,
    getToken: () => secretVault.get(key),
    refresh: async () => {
      await api.aggregate(aggregate.id);
    },
    buildUrl: (value) => withToken(aggregateUrl(aggregate.publicPath), value),
    hasToken: true,
    autoEnsure: true,
  });
}

function gatewayOneTimePanel({
  aggregate,
  oneTime,
  onClose,
}: {
  aggregate: Aggregate;
  oneTime: string;
  onClose: () => void;
}) {
  return (
    <OneTimeSecret
      title="新网关密钥（仅显示一次）"
      items={[
        {
          label: '新密钥',
          value: oneTime,
          masked: true,
          copyLabel: '复制密钥',
        },
        {
          label: '受保护链接',
          value: withToken(aggregateUrl(aggregate.publicPath), oneTime),
          masked: true,
          copyLabel: '复制受保护链接',
        },
      ]}
      description="旧密钥已立即失效；关闭后无法再次查看，请先复制需要的内容。"
      onClose={onClose}
    />
  );
}

function TokenPanel({ aggregate }: { aggregate: Aggregate }) {
  const token = useGatewayTokenRotation(aggregate);
  const key = aggregateSecretKey(aggregate.id);
  const copy = useGatewayCopy(aggregate);
  const hasToken = Boolean(aggregate.stats?.hasAccessToken) || secretVault.has(key);
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-label font-medium text-text">网关访问密钥</div>
          <div className="mt-1 font-mono text-body tracking-[0.2em] text-muted">
            {hasToken ? '••••••••' : '未设置'}
          </div>
          <div className="text-meta text-muted">
            已保存的密钥永不显示，只能轮换或复制受保护链接。
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-1.5">
          <ProtectedCopyButton
            copy={copy}
            protectedLabel="复制受保护链接"
            publicLabel="复制受保护链接"
            variant="secondary"
            size="sm"
          />
          <Button
            variant="danger-outline"
            size="sm"
            disabled={token.busy}
            onClick={() => token.setConfirmOpen(true)}
          >
            <RefreshCw aria-hidden className="size-3.5" />
            轮换
          </Button>
        </div>
      </div>
      {token.oneTime
        ? gatewayOneTimePanel({
            aggregate,
            oneTime: token.oneTime,
            onClose: () => token.setOneTime(''),
          })
        : null}
      <ConfirmDialog
        open={token.confirmOpen}
        onOpenChange={token.setConfirmOpen}
        title="轮换网关密钥？"
        description="旧密钥立即失效，已分发链接和客户端需要更新；新密钥只显示一次。"
        tone="danger"
        confirmLabel="轮换密钥"
        loading={token.busy}
        onConfirm={() => {
          token.setConfirmOpen(false);
          void token.rotate();
        }}
      />
    </div>
  );
}

function gatewayTabBar({
  tab,
  onTabChange,
}: {
  tab: 'connect' | 'models' | 'budget';
  onTabChange: (tab: 'connect' | 'models' | 'budget') => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {(
        [
          ['connect', '接入信息'],
          ['models', '模型列表'],
          ['budget', '预算与用量'],
        ] as const
      ).map(([key, label]) => (
        <Button
          key={key}
          size="sm"
          variant={tab === key ? 'primary' : 'secondary'}
          onClick={() => onTabChange(key)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}

export function AiGatewayDialog({
  open,
  onOpenChange,
  aggregate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregate: Aggregate | null;
}) {
  const scene = AI_SCENES.find((item) => item.value === aggregate?.config?.scene) || AI_SCENES[0];
  const [tab, setTab] = React.useState<'connect' | 'models' | 'budget'>('connect');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{aggregate?.name || 'AI 网关'}</DialogTitle>
          <DialogDescription>
            场景 {scene.label} · 策略 {String(aggregate?.config?.strategy || 'weighted')} · 故障转移{' '}
            {aggregate?.config?.failover === false ? '关闭' : '开启'} ·{' '}
            {Number(aggregate?.stats?.models) || 0} 个模型
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {aggregate ? (
            <>
              {!aggregate.enabled ? (
                <Alert tone="warn">聚合已停用，网关地址会返回 404。</Alert>
              ) : null}
              {gatewayTabBar({ tab, onTabChange: setTab })}
              {tab === 'connect' ? (
                <>
                  <Snippet title="网关 Base URL" value={gatewayBase(aggregate)} />
                  <Snippets aggregate={aggregate} />
                  <TokenPanel aggregate={aggregate} />
                </>
              ) : null}
              {tab === 'models' ? <Models aggregate={aggregate} /> : null}
              {tab === 'budget' ? <BudgetPanel aggregate={aggregate} /> : null}
            </>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
