import { useEffect, useRef, useState, type RefObject } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ErrorState } from '@/components/common/error-state';
import { InlineError } from '@/components/common/inline-error';
import { LoadingState } from '@/components/common/loading-state';
import { Button } from '@/components/ui/button';
import type { PluginDetail as PluginDetailData } from '@/lib/contracts/generated';
import { errorMessage } from '@/lib/errors';
import { PluginBindingsDialog } from './plugin-bindings-dialog';
import { PluginBindingsPanel } from './plugin-bindings-panel';
import { PluginDetailDialogs, type PluginConfirmAction } from './plugin-detail-dialogs';
import { PluginDryRunPanel } from './plugin-dry-run-panel';
import { isNotFoundError } from './plugin-model';
import { PluginOverviewPanel } from './plugin-overview-panel';
import { PluginSourcePanel } from './plugin-source-panel';
import { usePlugin } from './use-plugins';

export interface PluginDetailViewProps {
  id: string;
  focusRequest: 'title' | 'update' | null;
  onFocusHandled: () => void;
  onBack: () => void;
  onUpdate: (detail: PluginDetailData) => void;
  onUninstalled: () => void;
}

function BackToListLink({ onBack }: { onBack: () => void }) {
  return (
    <Button
      asChild
      variant="ghost"
      size="sm"
      className="min-h-10 w-fit self-start"
      data-testid="plugin-back-link"
    >
      <Link
        to="/settings?section=plugins"
        onClick={(event) => {
          event.preventDefault();
          onBack();
        }}
      >
        <ArrowLeft aria-hidden className="size-4" />
        返回插件列表
      </Link>
    </Button>
  );
}

function UninstallDangerStrip({ onUninstall }: { onUninstall: () => void }) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-label font-semibold text-text">卸载插件</p>
        <p className="text-meta text-text-soft">删除插件与全部绑定，绑定聚合的公开输出恢复原文。</p>
      </div>
      <Button
        type="button"
        variant="danger-outline"
        size="md"
        className="self-start sm:self-auto"
        onClick={onUninstall}
        data-testid="action-uninstall-plugin"
      >
        卸载插件
      </Button>
    </div>
  );
}

function DetailLoadingOrError({
  onBack,
  error,
  onRetry,
}: {
  onBack: () => void;
  error?: unknown;
  onRetry?: () => void;
}) {
  if (error && isNotFoundError(error)) {
    return (
      <div data-testid="plugin-not-found" className="flex flex-col gap-3">
        <ErrorState
          compact
          noRetry
          title="插件不存在"
          message="插件可能在其他页面删除；请返回列表查看。"
        />
        <BackToListLink onBack={onBack} />
      </div>
    );
  }
  if (error) {
    return (
      <>
        <BackToListLink onBack={onBack} />
        <ErrorState
          compact
          title="插件详情读取失败"
          message={errorMessage(error)}
          onRetry={onRetry}
        />
      </>
    );
  }
  return (
    <>
      <BackToListLink onBack={onBack} />
      <LoadingState variant="form" rows={6} label="正在读取插件详情" />
    </>
  );
}

function DetailPanels({
  detail,
  onOpenBindings,
  onEnable,
  onDisable,
  onUpdate,
  onUninstall,
  onNotFound,
}: {
  detail: PluginDetailData;
  onOpenBindings: () => void;
  onEnable: () => void;
  onDisable: () => void;
  onUpdate: () => void;
  onUninstall: () => void;
  onNotFound: () => void;
}) {
  return (
    <>
      <PluginOverviewPanel
        plugin={detail}
        onEnable={onEnable}
        onDisable={onDisable}
        onUpdate={onUpdate}
      />
      <PluginBindingsPanel
        bindings={detail.bindings}
        boundCount={detail.boundCount}
        onEdit={onOpenBindings}
      />
      <PluginDryRunPanel pluginId={detail.id} onNotFound={onNotFound} />
      <PluginSourcePanel
        name={detail.name}
        source={detail.source}
        sourceBytes={detail.sourceBytes}
      />
      <UninstallDangerStrip onUninstall={onUninstall} />
    </>
  );
}

function useDetailFocus(
  rootRef: RefObject<HTMLDivElement | null>,
  detail: PluginDetailData | undefined,
  focusRequest: 'title' | 'update' | null,
  onFocusHandled: () => void,
) {
  useEffect(() => {
    if (!detail || !focusRequest) return;
    const root = rootRef.current;
    if (!root) return;
    if (focusRequest === 'title') {
      const heading = root.querySelector<HTMLElement>('[data-testid="panel-plugin-detail"] h2');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
      }
    } else {
      root.querySelector<HTMLElement>('[data-testid="action-update-plugin"]')?.focus();
    }
    onFocusHandled();
  }, [detail, focusRequest, onFocusHandled, rootRef]);
}

function useBindingsFocus(
  rootRef: RefObject<HTMLDivElement | null>,
  focusBindings: boolean,
  onDone: () => void,
) {
  useEffect(() => {
    if (!focusBindings) return;
    rootRef.current?.querySelector<HTMLElement>('[data-testid="action-edit-bindings"]')?.focus();
    onDone();
  }, [focusBindings, onDone, rootRef]);
}

function useDetailDialogState(rootRef: RefObject<HTMLDivElement | null>) {
  const [bindingOpen, setBindingOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<PluginConfirmAction>(null);
  const [focusBindings, setFocusBindings] = useState(false);
  useBindingsFocus(rootRef, focusBindings, () => setFocusBindings(false));
  return { bindingOpen, setBindingOpen, confirmAction, setConfirmAction, setFocusBindings };
}

function DetailLoaded({
  detail,
  rootRef,
  showRefreshError,
  onRefetch,
  onBack,
  onUpdate,
  onUninstalled,
}: {
  detail: PluginDetailData;
  rootRef: RefObject<HTMLDivElement | null>;
  showRefreshError: boolean;
  onRefetch: () => void;
  onBack: () => void;
  onUpdate: (detail: PluginDetailData) => void;
  onUninstalled: () => void;
}) {
  const dialog = useDetailDialogState(rootRef);
  return (
    <>
      <BackToListLink onBack={onBack} />
      {showRefreshError ? (
        <InlineError
          testId="plugin-detail-inline-error"
          message="插件详情刷新失败，显示上次数据"
          onRetry={onRefetch}
        />
      ) : null}
      <DetailPanels
        detail={detail}
        onOpenBindings={() => dialog.setBindingOpen(true)}
        onEnable={() => dialog.setConfirmAction('enable')}
        onDisable={() => dialog.setConfirmAction('disable')}
        onUpdate={() => onUpdate(detail)}
        onUninstall={() => dialog.setConfirmAction('uninstall')}
        onNotFound={onRefetch}
      />
      <PluginBindingsDialog
        open={dialog.bindingOpen}
        plugin={detail}
        onOpenChange={dialog.setBindingOpen}
        onSaved={() => dialog.setFocusBindings(true)}
        onNotFound={onRefetch}
      />
      <PluginDetailDialogs
        plugin={detail}
        action={dialog.confirmAction}
        onOpenChange={dialog.setConfirmAction}
        onUninstalled={onUninstalled}
      />
    </>
  );
}

export function PluginDetailView({
  id,
  focusRequest,
  onFocusHandled,
  onBack,
  onUpdate,
  onUninstalled,
}: PluginDetailViewProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const query = usePlugin(id);
  const detail = query.data?.data;
  const onRefetch = () => void query.refetch();
  useDetailFocus(rootRef, detail, focusRequest, onFocusHandled);

  return (
    <div ref={rootRef} data-testid="section-plugins-detail" className="flex flex-col gap-4">
      {detail ? (
        <DetailLoaded
          detail={detail}
          rootRef={rootRef}
          showRefreshError={query.isError}
          onRefetch={onRefetch}
          onBack={onBack}
          onUpdate={onUpdate}
          onUninstalled={onUninstalled}
        />
      ) : (
        <DetailLoadingOrError
          onBack={onBack}
          error={query.isError ? query.error : undefined}
          onRetry={onRefetch}
        />
      )}
    </div>
  );
}
