/*
 * 设置 → 服务 → 节点测速探测目标（01 §3 做 5；security-threats T2）。
 * 只允许 https 且必须通过出站校验：后端保存时校验，拒绝按字段错误返回 422（不回显地址）。
 * 空串 = 恢复默认（与 settings 写路径口径一致）。
 */
import { useEffect, useState } from 'react';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { apiErrorMessages } from '../settings-errors';
import { queryKeys } from '@/lib/query-keys';
import { useQueryClient } from '@tanstack/react-query';
import type { SettingsView } from '@/lib/contracts/generated';

const DEFAULT_TARGET = 'https://www.gstatic.com/generate_204';

function describe(value: string): string {
  return value.trim() ? value.trim() : `默认（${DEFAULT_TARGET}）`;
}

export function SpeedtestTargetPanel({ settings }: { settings: SettingsView }) {
  const queryClient = useQueryClient();
  const stored = String(settings.speedtestTarget ?? '');
  const [value, setValue] = useState(stored);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null,
  );
  useEffect(() => setValue(stored), [stored]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      await api.saveSettings({ speedtestTarget: value.trim() });
      await queryClient.invalidateQueries({ queryKey: queryKeys.settings });
      setFeedback({ tone: 'success', text: '探测目标保存成功。' });
    } catch (error) {
      // 后端按字段错误拒绝（内网/非 https）：优先展示字段文案；只展示文案，不回显提交的地址。
      const messages = apiErrorMessages(error);
      setFeedback({
        tone: 'error',
        text: messages.length ? messages.join('；') : '探测目标保存失败。',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <SectionPanel title="节点测速" meta="测速时经代理访问的探测目标" data-testid="panel-speedtest">
      <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)} noValidate>
        <SpeedtestTargetFields
          value={value}
          stored={stored}
          saving={saving}
          errorText={feedback?.tone === 'error' ? feedback.text : undefined}
          onChange={setValue}
        />
        {feedback?.tone === 'success' ? (
          <p role="status" className="text-meta text-success">
            {feedback.text}
          </p>
        ) : null}
        <p className="text-meta text-muted">当前：{describe(stored)}</p>
      </form>
    </SectionPanel>
  );
}

function SpeedtestTargetFields({
  value,
  stored,
  saving,
  errorText,
  onChange,
}: {
  value: string;
  stored: string;
  saving: boolean;
  errorText: string | undefined;
  onChange: (value: string) => void;
}) {
  const dirty = value.trim() !== stored.trim();
  return (
    <>
      <FormField
        label="探测目标"
        htmlFor="speedtest-target"
        hint="只允许 https 地址，且必须通过出站校验；留空恢复默认。保存成功一次后对下一次测速生效。"
        error={errorText}
      >
        <Input
          id="speedtest-target"
          data-testid="field-speedtest-target"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          maxLength={2000}
          placeholder={DEFAULT_TARGET}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </FormField>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={saving || !stored.trim()}
          onClick={() => onChange('')}
          data-testid="action-reset-speedtest-target"
        >
          恢复默认
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="lg"
          loading={saving}
          disabled={!dirty}
          data-testid="action-save-speedtest-target"
        >
          保存
        </Button>
      </div>
    </>
  );
}
