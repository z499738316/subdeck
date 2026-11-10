import { SectionPanel } from '@/components/common/section-panel';
import { BudgetPanel } from '../budget-panel';
import { UpstreamKeysPanel } from '../upstream-keys-panel';
import type { AiModelEditor } from '../use-ai-model-editor';

export function BudgetKeysSection({ editor }: { editor: AiModelEditor }) {
  return (
    <div className="flex flex-col gap-4">
      <SectionPanel
        title="预算"
        meta="日/月 token 与费用 · 软阈值 · 硬限额动作"
        data-testid="section-budget"
      >
        <BudgetPanel budget={editor.budget} />
      </SectionPanel>
      <SectionPanel
        title="上游密钥"
        meta="最多 10 个 · 默认密钥沿用资源 Key"
        data-testid="section-upstream-keys"
      >
        <UpstreamKeysPanel editor={editor} />
      </SectionPanel>
    </div>
  );
}
