import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { applySettingsResponse } from '../settings-cache';

function BudgetEnforcementToggle({
  enabled,
  onEnabledChange,
}: {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-sm border border-border-soft bg-surface-sunken px-3 py-3">
      <div>
        <p className="text-body font-semibold text-text">启用预算执行</p>
        <p className="mt-1 text-meta text-muted">
          关闭后不返回 429、不发送预算告警，但 token、费用与请求用量继续计数；重新开启立即恢复。
          这里不会删除任何聚合或模型的预算配置。
        </p>
      </div>
      <Switch
        checked={enabled}
        onCheckedChange={onEnabledChange}
        aria-label="启用预算执行"
        data-testid="field-ai-budget-enforcement"
      />
    </div>
  );
}

export function AiBudgetSection({ defaultEnabled }: { defaultEnabled: boolean }) {
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(defaultEnabled !== false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const save = async () => {
    setSaving(true);
    setNote(null);
    try {
      const saved = await api.saveSettings({ aiBudgetEnforcement: enabled });
      applySettingsResponse(queryClient, saved);
      setNote({ tone: 'success', text: '预算执行开关已保存' });
      toast.success('预算执行开关已保存');
    } catch (error) {
      setNote({ tone: 'error', text: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="section-ai-budget" className="flex flex-col gap-4">
      <SectionPanel title="预算执行开关（全局）" meta="默认开启" data-testid="panel-ai-budget">
        <BudgetEnforcementToggle enabled={enabled} onEnabledChange={setEnabled} />
        {note ? (
          <p
            role={note.tone === 'error' ? 'alert' : 'status'}
            className={
              note.tone === 'error' ? 'mt-2 text-meta text-danger' : 'mt-2 text-meta text-success'
            }
          >
            {note.text}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="primary"
            size="lg"
            loading={saving}
            onClick={() => void save()}
            data-testid="action-save-ai-budget"
          >
            保存
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link to="/logs?tab=ai" data-testid="link-ai-budget-logs">
              查看预算用量
              <ArrowRight aria-hidden className="size-3.5" />
            </Link>
          </Button>
        </div>
      </SectionPanel>
    </div>
  );
}
