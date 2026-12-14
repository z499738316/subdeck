import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { SectionPanel } from '@/components/common/section-panel';
import { StatusLamp } from '@/components/common/status-lamp';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import {
  VALIDATION_STATUS_META,
  readValidationView,
  validatedStatus,
  validationResultText,
  type ValidationPanelState,
} from './validation-model';

function issueTone(level: string | undefined): string {
  return level === 'warning' ? 'text-warn' : 'text-danger';
}

function ValidationIssues({ view }: { view: NonNullable<ValidationPanelState['view']> }) {
  if (!view.items.length) return null;
  return (
    <ul className="sd-scroll-x mt-3 max-h-[280px] divide-y divide-border-soft overflow-y-auto rounded-sm border border-border-soft">
      {view.items.map((item) => (
        <li key={String(item.id)} className="px-3 py-2" data-testid="validation-item">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-body text-text">{item.name}</span>
            <span className="font-mono text-meta text-dim">{item.kind}</span>
            {item.errors ? <span className="text-meta text-danger">{item.errors} 错误</span> : null}
            {item.warnings ? (
              <span className="text-meta text-warn">{item.warnings} 警告</span>
            ) : null}
          </div>
          <ul className="mt-1 flex flex-col gap-0.5">
            {item.issues.map((issue, index) => (
              <li
                key={`${issue.message ?? 'issue'}-${index}`}
                className={`text-meta ${issueTone(issue.level)}`}
              >
                {issue.message ?? '未知问题'}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function ValidationRunBar({
  checking,
  view,
  onRun,
}: {
  checking: boolean;
  view: ValidationPanelState['view'];
  onRun: () => void;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        size="sm"
        onClick={onRun}
        loading={checking}
        data-testid="action-run-validation"
      >
        <ShieldCheck aria-hidden className="size-3.5" />
        校验全部资源
      </Button>
      {view ? (
        <span className="text-meta text-muted" data-testid="validation-summary">
          {validationResultText(view)}
        </span>
      ) : null}
    </div>
  );
}

export function ValidationPanel() {
  const [state, setState] = useState<ValidationPanelState>({ status: 'unchecked' });
  const meta = VALIDATION_STATUS_META[state.status];

  const run = async () => {
    setState({ status: 'checking' });
    try {
      const response = await api.validateResources();
      const view = readValidationView(response);
      setState({ status: validatedStatus(view), view });
    } catch (error) {
      setState({ status: 'error', error: errorMessage(error) });
    }
  };

  return (
    <SectionPanel
      title="资源格式校验"
      meta={<StatusLamp status={meta.lamp} label={meta.label} />}
      data-testid="panel-validation"
    >
      <p className="text-meta text-muted">
        按当前保存规则重新扫描全部资源；只读，不修改任何内容。结果只显示资源名称与问题，不包含内容、来源链接或密钥。
      </p>
      <ValidationRunBar
        checking={state.status === 'checking'}
        view={state.view}
        onRun={() => void run()}
      />
      {state.status === 'error' ? (
        <div
          role="alert"
          className="mt-3 rounded-sm border border-danger/40 bg-danger-soft px-3 py-2"
        >
          <p className="text-meta text-danger">校验失败：{state.error}</p>
          <Button variant="ghost" size="sm" className="mt-1" onClick={() => void run()}>
            重试
          </Button>
        </div>
      ) : null}
      {state.status === 'checking' ? (
        <p role="status" aria-busy="true" className="mt-3 text-meta text-muted">
          正在校验全部资源…
        </p>
      ) : null}
      {state.view ? <ValidationIssues view={state.view} /> : null}
    </SectionPanel>
  );
}
