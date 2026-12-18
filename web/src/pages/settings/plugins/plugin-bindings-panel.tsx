import { EmptyState } from '@/components/common/empty-state';
import { SectionPanel } from '@/components/common/section-panel';
import { StatusChip } from '@/components/common/status-chip';
import { Button } from '@/components/ui/button';
import type { PluginBindingView } from '@/lib/contracts/generated';
import { ruleTypeLabel } from './plugin-model';

function BindingRow({ binding }: { binding: PluginBindingView }) {
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border-soft px-4 py-2.5 last:border-b-0">
      <span
        className="min-w-0 flex-1 truncate text-body font-medium text-text"
        title={binding.name}
      >
        {binding.name}
      </span>
      <span className="text-meta text-muted">{ruleTypeLabel(binding.ruleType)}</span>
      <StatusChip
        tone={binding.enabled ? 'success' : 'neutral'}
        testId={`plugin-binding-status-${binding.aggregateId}`}
      >
        {binding.enabled ? '启用' : '停用'}
      </StatusChip>
      <span className="font-mono text-hint text-dim">#{binding.aggregateId}</span>
    </li>
  );
}

export function PluginBindingsPanel({
  bindings,
  boundCount,
  onEdit,
}: {
  bindings: PluginBindingView[];
  boundCount: number;
  onEdit: () => void;
}) {
  return (
    <SectionPanel
      title="绑定规则聚合"
      meta={`${boundCount}/100`}
      actions={
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onEdit}
          data-testid="action-edit-bindings"
        >
          {boundCount === 0 ? '绑定聚合' : '编辑绑定'}
        </Button>
      }
      data-testid="panel-plugin-bindings"
    >
      {bindings.length === 0 ? (
        <EmptyState
          compact
          title="未绑定规则聚合"
          description="绑定规则聚合并启用后，公开输出按插件转换。"
          testId="plugin-bindings-empty"
        />
      ) : (
        <ul
          aria-label="绑定规则聚合列表"
          className="max-h-[360px] overflow-y-auto rounded-lg border border-border-soft bg-surface"
        >
          {bindings.map((binding) => (
            <BindingRow key={binding.aggregateId} binding={binding} />
          ))}
        </ul>
      )}
    </SectionPanel>
  );
}
