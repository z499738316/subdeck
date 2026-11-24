import type { ReactNode } from 'react';
import { AlertTriangle, Ban, Copy, KeyRound } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import {
  WIZARD_TABS,
  copyConfirmText,
  copyKindLabel,
  primaryTabLabel,
  type ClientGuideData,
  type GuideCopyKind,
  type WizardTabId,
} from './access-wizard-model';

export function AccessGuidePanel({
  guide,
  activeTab,
  copyingKind,
  onSwitchPrimary,
  onRequestCopy,
}: {
  guide: ClientGuideData;
  activeTab: WizardTabId;
  copyingKind: GuideCopyKind | null;
  onSwitchPrimary: () => void;
  onRequestCopy: (kind: GuideCopyKind) => void;
}) {
  if (activeTab !== guide.clientType) {
    return (
      <NonPrimaryPanel guide={guide} activeTab={activeTab} onSwitchPrimary={onSwitchPrimary} />
    );
  }
  if (!guide.available) {
    return <UnavailablePanel guide={guide} />;
  }
  return (
    <PrimaryGuidePanel guide={guide} copyingKind={copyingKind} onRequestCopy={onRequestCopy} />
  );
}

function NonPrimaryPanel({
  guide,
  activeTab,
  onSwitchPrimary,
}: {
  guide: ClientGuideData;
  activeTab: WizardTabId;
  onSwitchPrimary: () => void;
}) {
  const tab = WIZARD_TABS.find((item) => item.id === activeTab);
  const primary = primaryTabLabel(guide);
  return (
    <div className="flex flex-col items-start gap-2 rounded-md border border-border-soft bg-surface-sunken p-4">
      <Badge tone="warn">非主接入方式</Badge>
      <h3 className="text-title-sm font-semibold text-text">{tab?.label || activeTab}</h3>
      <p className="text-body text-text-soft">{tab?.scenario}</p>
      <p className="text-body text-warn">当前对象主接入方式是 {primary}，请切换。</p>
      <Button variant="secondary" size="sm" onClick={onSwitchPrimary}>
        切换到 {primary}
      </Button>
    </div>
  );
}

function UnavailablePanel({ guide }: { guide: ClientGuideData }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-md border border-warn/40 bg-warn-soft p-4">
      <Ban aria-hidden className="size-5 text-warn" />
      <h3 className="text-title-sm font-semibold text-text">暂不可直接接入</h3>
      <p className="text-body text-text-soft">
        {guide.notice || '该对象没有可用的客户端接入方式。'}
      </p>
      {guide.publicPath ? (
        <code className="font-mono text-meta text-muted">{guide.publicPath}</code>
      ) : null}
    </div>
  );
}

function GuideCopyActions({
  enabled,
  hasAccessToken,
  copyingKind,
  onRequestCopy,
}: {
  enabled: boolean;
  hasAccessToken: boolean;
  copyingKind: GuideCopyKind | null;
  onRequestCopy: (kind: GuideCopyKind) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      <GuideCopyButton
        kind="link"
        icon={<Copy aria-hidden className="size-3.5" />}
        copyingKind={copyingKind}
        disabled={!enabled}
        onRequestCopy={onRequestCopy}
      />
      {hasAccessToken ? (
        <GuideCopyButton
          kind="token"
          icon={<KeyRound aria-hidden className="size-3.5" />}
          copyingKind={copyingKind}
          disabled={!enabled}
          onRequestCopy={onRequestCopy}
        />
      ) : null}
      <GuideCopyButton
        kind="snippet"
        icon={<Copy aria-hidden className="size-3.5" />}
        copyingKind={copyingKind}
        disabled={!enabled}
        onRequestCopy={onRequestCopy}
      />
    </div>
  );
}

function PrimaryGuidePanel({
  guide,
  copyingKind,
  onRequestCopy,
}: {
  guide: ClientGuideData;
  copyingKind: GuideCopyKind | null;
  onRequestCopy: (kind: GuideCopyKind) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      {guide.enabled ? null : (
        <div
          role="status"
          className="flex items-start gap-2 rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-body text-text-soft"
        >
          <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
          对象已停用，复制会被拒绝；请先在对应页面启用后再接入。
        </div>
      )}
      <section>
        <h3 className="text-label font-semibold text-text-soft">场景说明</h3>
        <p className="mt-1 text-body text-text-soft">{guide.scenario || '—'}</p>
      </section>
      <section>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h3 className="text-label font-semibold text-text-soft">公开地址</h3>
          <span className="text-meta text-dim">
            {guide.hasAccessToken ? '含访问密钥，按掩码显示' : '未设置访问密钥'}
          </span>
        </div>
        <code className="mt-1 block break-all rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2 font-mono text-meta text-text-soft">
          {guide.maskedUrl || guide.publicPath || '—'}
        </code>
      </section>
      <GuideSteps steps={guide.steps} />
      <GuideSnippet snippet={guide.snippetMasked} />
      <GuideCopyActions
        enabled={guide.enabled}
        hasAccessToken={guide.hasAccessToken}
        copyingKind={copyingKind}
        onRequestCopy={onRequestCopy}
      />
      <p className="text-meta text-muted">完整值只进剪贴板，不写页面/存储/日志。</p>
    </div>
  );
}

function GuideSteps({ steps }: { steps: string[] }) {
  return (
    <section>
      <h3 className="text-label font-semibold text-text-soft">接入步骤</h3>
      <ol className="mt-1 list-decimal space-y-1 pl-5 text-body text-text-soft">
        {steps.map((step, index) => (
          <li key={`${index}-${step}`}>{step}</li>
        ))}
      </ol>
    </section>
  );
}

function GuideSnippet({ snippet }: { snippet: string }) {
  return (
    <section>
      <h3 className="text-label font-semibold text-text-soft">可复制片段（掩码预览）</h3>
      <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2 font-mono text-meta text-text-soft sd-scroll-x">
        {snippet || '—'}
      </pre>
    </section>
  );
}

function GuideCopyButton({
  kind,
  icon,
  copyingKind,
  disabled,
  onRequestCopy,
}: {
  kind: GuideCopyKind;
  icon: ReactNode;
  copyingKind: GuideCopyKind | null;
  disabled: boolean;
  onRequestCopy: (kind: GuideCopyKind) => void;
}) {
  const label = copyKindLabel(kind);
  return (
    <Button
      variant="secondary"
      size="sm"
      data-testid={`action-copy-guide-${kind}`}
      disabled={disabled || copyingKind !== null}
      loading={copyingKind === kind}
      title={disabled ? '对象已停用，请先启用' : undefined}
      onClick={() => onRequestCopy(kind)}
    >
      {icon}
      复制{label}
    </Button>
  );
}

export function WizardCopyConfirm({
  kind,
  onCancel,
  onConfirm,
}: {
  kind: GuideCopyKind | null;
  onCancel: () => void;
  onConfirm: (kind: GuideCopyKind) => void;
}) {
  return (
    <ConfirmDialog
      open={Boolean(kind)}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      title={`复制${kind ? copyKindLabel(kind) : ''}？`}
      description={kind ? copyConfirmText(kind) : ''}
      confirmLabel="复制"
      onConfirm={() => {
        if (kind) onConfirm(kind);
      }}
    />
  );
}
