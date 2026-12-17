import type { RefObject } from 'react';
import { Copy, ExternalLink, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { errorMessage } from '@/lib/errors';
import type {
  StatusPageDangerState,
  StatusPageLinkActions,
  StatusPageSettings,
} from './status-page-hooks';

function StatusPageDialogHeader() {
  return (
    <DialogHeader>
      <DialogTitle>状态页设置</DialogTitle>
      <DialogDescription>
        公开只读页面，默认关闭；只展示名称、分组、状态、可用率与心跳。
      </DialogDescription>
    </DialogHeader>
  );
}

function StatusPageLoadStates({
  isPending,
  isError,
  error,
  actionError,
  onRetry,
}: {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  actionError: string | null;
  onRetry: () => void;
}) {
  return (
    <>
      {isPending ? (
        <p role="status" className="text-meta text-muted">
          正在加载状态页设置…
        </p>
      ) : null}
      {isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-meta text-danger">
          状态页设置加载失败：{errorMessage(error)}
          <Button variant="secondary" size="sm" onClick={onRetry}>
            重试
          </Button>
        </div>
      ) : null}
      {actionError ? (
        <p
          role="alert"
          data-testid="status-page-error"
          className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
        >
          {actionError}
        </p>
      ) : null}
    </>
  );
}

function StatusPageSwitches({
  enabled,
  tokenRequired,
  savingField,
  isPending,
  hasStatusPage,
  onToggle,
}: {
  enabled: boolean;
  tokenRequired: boolean;
  savingField: boolean;
  isPending: boolean;
  hasStatusPage: boolean;
  onToggle: (field: 'enabled' | 'tokenRequired', value: boolean) => void;
}) {
  const disabled = savingField || isPending || !hasStatusPage;
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-label font-medium text-text-soft">启用公开状态页</div>
          <p className="text-hint text-dim">关闭后地址立即 404。</p>
        </div>
        <Switch
          checked={enabled}
          onCheckedChange={(value) => onToggle('enabled', value)}
          disabled={disabled}
          aria-label="启用公开状态页"
          data-testid="field-status-enabled"
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-label font-medium text-text-soft">使用访问 token</div>
          <p className="text-hint text-dim">开启后需带 token 访问；缺失或错误统一 404。</p>
        </div>
        <Switch
          checked={tokenRequired}
          onCheckedChange={(value) => onToggle('tokenRequired', value)}
          disabled={!enabled || disabled}
          aria-label="使用访问 token"
          data-testid="field-status-token"
        />
      </div>
    </>
  );
}

function StatusPageManualAddress({
  manualUrl,
  manualRef,
}: {
  manualUrl: string;
  manualRef: RefObject<HTMLTextAreaElement | null>;
}) {
  if (!manualUrl) return null;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor="status-page-manual" className="text-hint text-muted">
        请手动复制状态页地址
      </label>
      <Textarea
        id="status-page-manual"
        ref={manualRef}
        readOnly
        value={manualUrl}
        data-private
        data-testid="status-page-manual"
        className="min-h-20 font-mono text-meta"
      />
    </div>
  );
}

function StatusPageAddressSection({
  enabled,
  maskedAddress,
  savingField,
  copying,
  manualUrl,
  manualRef,
  onCopy,
  onOpen,
}: {
  enabled: boolean;
  maskedAddress: string;
  savingField: boolean;
  copying: boolean;
  manualUrl: string;
  manualRef: RefObject<HTMLTextAreaElement | null>;
  onCopy: () => void;
  onOpen: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-label font-medium text-text-soft">状态页地址</span>
      {enabled ? (
        <div className="msv-address" data-testid="status-page-address">
          {maskedAddress}
        </div>
      ) : (
        <div className="msv-address text-dim" data-testid="status-page-address">
          状态页已关闭
        </div>
      )}
      <p className="text-hint text-dim">地址含 token 时请勿公开截图；轮换后旧链接立即失效。</p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={onCopy}
          disabled={!enabled || savingField}
          loading={copying}
          data-testid="action-copy-status-address"
        >
          <Copy aria-hidden className="size-4" />
          复制地址
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={onOpen}
          disabled={!enabled}
          data-testid="action-open-status-page"
        >
          <ExternalLink aria-hidden className="size-4" />
          打开状态页
        </Button>
      </div>
      <StatusPageManualAddress manualUrl={manualUrl} manualRef={manualRef} />
    </div>
  );
}

export function StatusPageDangerZone({
  enabled,
  dangerSaving,
  onReset,
  onRotate,
}: {
  enabled: boolean;
  dangerSaving: boolean;
  onReset: () => void;
  onRotate: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-sm border border-danger/30 bg-danger-soft px-3 py-2 text-meta text-text-soft">
      <span className="min-w-0">
        重置地址后旧地址立即 404，无法恢复；轮换 token 后分发出去的链接失效。
      </span>
      <div className="ml-auto flex gap-2">
        <Button
          variant="danger-outline"
          size="sm"
          onClick={onReset}
          disabled={!enabled || dangerSaving}
          data-testid="action-reset-status-slug"
        >
          <RefreshCw aria-hidden className="size-4" />
          重置地址
        </Button>
        <Button
          variant="danger-outline"
          size="sm"
          onClick={onRotate}
          disabled={!enabled || dangerSaving}
          data-testid="action-rotate-status-token"
        >
          <RotateCcw aria-hidden className="size-4" />
          轮换 token
        </Button>
      </div>
    </div>
  );
}

function StatusPageDialogFooter({ onClose }: { onClose: () => void }) {
  return (
    <DialogFooter>
      <Button variant="secondary" size="lg" onClick={onClose}>
        关闭
      </Button>
    </DialogFooter>
  );
}

function StatusPageDialogBody({
  actionError,
  maskedAddress,
  hasStatusPage,
  manualRef,
  settings,
  link,
  danger,
  load,
}: {
  actionError: string | null;
  maskedAddress: string;
  hasStatusPage: boolean;
  manualRef: RefObject<HTMLTextAreaElement | null>;
  settings: StatusPageSettings;
  link: StatusPageLinkActions;
  danger: StatusPageDangerState;
  load: { isPending: boolean; isError: boolean; error: unknown; onRetry: () => void };
}) {
  return (
    <DialogBody className="flex flex-col gap-4">
      <StatusPageLoadStates {...load} actionError={actionError} />
      <StatusPageSwitches
        enabled={settings.enabled}
        tokenRequired={settings.tokenRequired}
        savingField={settings.savingField !== null}
        isPending={load.isPending}
        hasStatusPage={hasStatusPage}
        onToggle={settings.toggle}
      />
      <StatusPageAddressSection
        enabled={settings.enabled}
        maskedAddress={maskedAddress}
        savingField={settings.savingField !== null}
        copying={link.copying}
        manualUrl={link.manualUrl}
        manualRef={manualRef}
        onCopy={() => void link.copyAddress()}
        onOpen={() => void link.openAddress()}
      />
      <StatusPageDangerZone
        enabled={settings.enabled}
        dangerSaving={danger.dangerSaving}
        onReset={() => danger.setConfirmAction('reset')}
        onRotate={() => danger.setConfirmAction('rotate')}
      />
      <p className="text-meta text-dim" data-testid="status-page-rate-limit-hint">
        每 IP 120 次/分钟；超限返回 429 与 <code className="font-mono">Retry-After</code>
        （等待秒数）。
      </p>
      <p className="text-meta text-dim">
        没有监控项时状态页显示「暂无监控」；暂停与环境不支持的监控不显示。
      </p>
    </DialogBody>
  );
}

export function StatusPageDialogContent({
  open,
  onClose,
  actionError,
  maskedAddress,
  hasStatusPage,
  manualRef,
  settings,
  link,
  danger,
  load,
}: {
  open: boolean;
  onClose: () => void;
  actionError: string | null;
  maskedAddress: string;
  hasStatusPage: boolean;
  manualRef: RefObject<HTMLTextAreaElement | null>;
  settings: StatusPageSettings;
  link: StatusPageLinkActions;
  danger: StatusPageDangerState;
  load: { isPending: boolean; isError: boolean; error: unknown; onRetry: () => void };
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent data-testid="dialog-status-page" size="md">
        <StatusPageDialogHeader />
        <StatusPageDialogBody
          actionError={actionError}
          maskedAddress={maskedAddress}
          hasStatusPage={hasStatusPage}
          manualRef={manualRef}
          settings={settings}
          link={link}
          danger={danger}
          load={load}
        />
        <StatusPageDialogFooter onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}
