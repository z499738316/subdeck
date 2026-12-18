import { AlertTriangle } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import type { PluginInstallMode } from './plugin-install-form';

const RISK_TEXT =
  '插件运行第三方代码，会改写绑定规则聚合的公开输出。隔离环境不能访问网络、文件或密钥；请只安装可信来源，风险自担。';

function ackLabel(mode: PluginInstallMode): string {
  return mode === 'update' ? '我知晓风险，继续更新' : '我知晓风险，继续安装';
}

export function PluginRiskAck({
  mode,
  checked,
  onCheckedChange,
}: {
  mode: PluginInstallMode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2 rounded-sm border border-warn/50 bg-warn-soft p-3 text-meta text-warn">
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 break-words">{RISK_TEXT}</p>
      </div>
      <label
        htmlFor="plugin-risk-ack"
        className="flex min-h-11 cursor-pointer items-center gap-2 rounded-sm py-1 text-body text-text"
      >
        <Checkbox
          id="plugin-risk-ack"
          checked={checked}
          onCheckedChange={(value) => onCheckedChange(value === true)}
          data-testid="field-plugin-risk-ack"
        />
        <span>{ackLabel(mode)}</span>
      </label>
    </div>
  );
}
