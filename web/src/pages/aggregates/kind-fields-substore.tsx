import type { AggregateFormState } from './aggregate-model';
import { asRecord, toText } from './aggregate-model';
import type { SubscriptionEngineEnvelope } from '@/lib/api/aggregates';
import type { SubscriptionSummary } from './subscription-model';
import { SelectorList, type SelectorOption } from './selector-list';
import { Alert, InlineNote } from './ui-bits';

export interface CommonKindProps {
  form: AggregateFormState;
  patch: (next: Partial<AggregateFormState>) => void;
}

export function SubstoreFields({
  form,
  patch,
  subscriptions,
  overview,
}: CommonKindProps & {
  subscriptions: SubscriptionSummary[];
  overview?: SubscriptionEngineEnvelope;
}) {
  const options: SelectorOption[] = subscriptions.map((raw) => {
    const item = asRecord(raw);
    const name = toText(item.name);
    const displayName = toText(item.displayName) || name;
    const tags = Array.isArray(item.tag) ? item.tag.map(String).join('、') : '';
    const host = toText(item.host);
    return {
      id: name,
      label: displayName,
      meta: host || undefined,
      disabledReason: item.enabled === false ? '订阅停用，启用后才能用于聚合' : undefined,
      detail:
        tags || host ? (
          <span className="block text-meta text-dim">
            {[host, tags].filter(Boolean).join(' · ')}
          </span>
        ) : undefined,
    };
  });
  const known = new Set(options.map((option) => String(option.id)));
  const missing = form.subscriptions.filter((name) => !known.has(name));
  const ready = overview ? overview.data.configured && overview.data.reachable : true;
  return (
    <div className="flex flex-col gap-3">
      {overview && !ready ? (
        <Alert tone="warn" title="订阅引擎不可用">
          {overview?.data.error ||
            '无法连接 Sub-Store，订阅类型暂时无法保存。请到设置检查引擎配置。'}
        </Alert>
      ) : null}
      {missing.length ? (
        <Alert tone="warn" title="有来源已缺失">
          {missing.join('、')} 不在当前订阅列表中，保存后会从聚合移除。
        </Alert>
      ) : null}
      <SelectorList
        options={options}
        selected={form.subscriptions}
        onChange={(next) => patch({ subscriptions: next.map(String) })}
        emptyText={ready ? '暂无可关联资源' : '订阅引擎不可用'}
        showId={false}
        testId="aggregate-subscriptions"
      />
      <InlineNote>订阅按内部标识关联，界面只显示名称；修改名称不会影响聚合。</InlineNote>
      <InlineNote>停用的订阅会被排除在聚合输出之外。</InlineNote>
    </div>
  );
}
