/**
 * 设置页「AI 工作台」分区（批次 4，01 N1 / 02-ui §8；Phase 4 批 5 末位新增角色管理）：
 * 模型配置、写能力开关、自动运行、对话保留期、网关推理全局覆盖、角色管理；
 * panel 深链定位后清参（替换方式）。
 */
import * as React from 'react';
import { useSearchParams } from 'react-router-dom';
import { ModelConfigPanel } from './model-config-panel';
import { CapabilityPanel } from './capability-panel';
import { AutomationPanel } from './automation-panel';
import { RetentionPanel } from './retention-panel';
import { ReasoningOverridePanel } from './reasoning-override-panel';
import { RolesPanel } from './roles-panel';
import { ExternalMcpPanel } from './external-mcp-panel';

const PANELS = [
  'model',
  'capabilities',
  'automation',
  'retention',
  'reasoning',
  'roles',
  'external-mcp',
] as const;
export type AiWorkbenchPanel = (typeof PANELS)[number];

export function AiWorkbenchSection(): React.ReactElement {
  const [params, setParams] = useSearchParams();
  const panelParam = params.get('panel');
  const requested: AiWorkbenchPanel | null = (PANELS as readonly string[]).includes(
    String(panelParam),
  )
    ? (panelParam as AiWorkbenchPanel)
    : null;
  React.useEffect(() => {
    if (requested === null) return;
    // 滚动到面板并把焦点移到面板标题，随后用替换方式清参（02-ui §8.1）。
    const node = document.querySelector(`[data-panel="${requested}"]`) as HTMLElement | null;
    node?.scrollIntoView({ block: 'start' });
    node?.querySelector('h3')?.focus();
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete('panel');
        return next;
      },
      { replace: true },
    );
  }, [requested, setParams]);
  return (
    <div className="space-y-6" data-testid="settings-ai-workbench">
      <ModelConfigPanel />
      <CapabilityPanel />
      <AutomationPanel />
      <RetentionPanel />
      <ReasoningOverridePanel />
      <RolesPanel />
      <ExternalMcpPanel />
    </div>
  );
}
