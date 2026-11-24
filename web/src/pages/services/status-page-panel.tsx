import * as React from 'react';
import { Eye, Link2, RefreshCw, Save, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { OneTimeSecret } from '@/components/common/one-time-secret';
import { SectionPanel } from '@/components/common/section-panel';
import { EmptyStateNotice } from './status-page-parts';
import { useStatusPageController, type useStatusPageForm } from './status-page-state';
import { STATUS_SLUG_MAX, type StatusPageConfig } from './services-model';

function statusProtectedUrl(publicPath: string, token: string): string {
  if (!token) return '';
  const url = new URL(publicPath, window.location.origin).toString();
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

interface StatusPagePanelProps {
  statusPage: StatusPageConfig;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
}

interface StatusPageLinkConfirmsProps {
  previewOpen: boolean;
  onPreviewOpenChange: (open: boolean) => void;
  copyOpen: boolean;
  onCopyOpenChange: (open: boolean) => void;
  onPreview: () => void;
  onCopy: () => void;
}

function StatusPageLinkConfirms(props: StatusPageLinkConfirmsProps) {
  return (
    <>
      <ConfirmDialog
        open={props.previewOpen}
        onOpenChange={props.onPreviewOpenChange}
        title="在浏览器中预览状态页？"
        description="预览地址包含访问密钥，会在新标签页地址栏中显示；请勿截图分享，预览后关闭标签页。"
        confirmLabel="打开预览"
        onConfirm={() => {
          props.onPreviewOpenChange(false);
          props.onPreview();
        }}
      />
      <ConfirmDialog
        open={props.copyOpen}
        onOpenChange={props.onCopyOpenChange}
        title="复制受保护的链接？"
        description="链接包含访问密钥，请勿公开分享；完整值只写入剪贴板。"
        confirmLabel="复制链接"
        onConfirm={() => {
          props.onCopyOpenChange(false);
          props.onCopy();
        }}
      />
    </>
  );
}

function StatusPagePanelMeta({ enabled }: { enabled: boolean }) {
  return <Badge tone={enabled ? 'success' : 'neutral'}>{enabled ? '已启用' : '未启用'}</Badge>;
}

interface StatusPageTokenConfirmsProps {
  rotateOpen: boolean;
  onRotateOpenChange: (open: boolean) => void;
  onRotate: () => void;
  clearOpen: boolean;
  onClearOpenChange: (open: boolean) => void;
  onClear: () => void;
}

function StatusPageTokenConfirms(props: StatusPageTokenConfirmsProps) {
  return (
    <>
      <ConfirmDialog
        open={props.rotateOpen}
        onOpenChange={props.onRotateOpenChange}
        title="轮换访问密钥？"
        description="旧 token 立即失效，已分发的状态页链接需要更新；新 token 只显示一次。"
        tone="danger"
        confirmLabel="轮换 token"
        onConfirm={() => {
          props.onRotateOpenChange(false);
          props.onRotate();
        }}
      />
      <ConfirmDialog
        open={props.clearOpen}
        onOpenChange={props.onClearOpenChange}
        title="清除访问密钥？"
        description="会删除访问密钥并停用公开状态页，此操作不可恢复。"
        tone="danger"
        confirmLabel="清除并停用"
        onConfirm={() => {
          props.onClearOpenChange(false);
          props.onClear();
        }}
      />
    </>
  );
}

export function StatusPagePanel({ statusPage, loading, error, onRetry }: StatusPagePanelProps) {
  const controller = useStatusPageController(statusPage);
  const [rotateOpen, setRotateOpen] = React.useState(false);
  const [clearOpen, setClearOpen] = React.useState(false);
  const [copyOpen, setCopyOpen] = React.useState(false);
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const { save, link } = controller;
  return (
    <>
      <SectionPanel
        data-testid="status-page-panel"
        title="公开状态页"
        meta={<StatusPagePanelMeta enabled={statusPage.enabled} />}
      >
        {loading ? (
          <div data-testid="state-loading">
            <LoadingState variant="form" rows={2} />
          </div>
        ) : error ? (
          <div data-testid="state-error">
            <ErrorState compact error={error} onRetry={onRetry} />
          </div>
        ) : (
          <StatusPageContent
            statusPage={statusPage}
            form={controller.form}
            savePending={save.isPending}
            linkPending={link.linkPending}
            oneTime={controller.oneTime}
            onSave={controller.saveAction}
            onRotate={() => setRotateOpen(true)}
            onClear={() => setClearOpen(true)}
            onCopy={() => setCopyOpen(true)}
            onPreview={() => setPreviewOpen(true)}
            onDismissToken={controller.dismissToken}
          />
        )}
      </SectionPanel>
      <StatusPageTokenConfirms
        rotateOpen={rotateOpen}
        onRotateOpenChange={setRotateOpen}
        onRotate={controller.rotateAction}
        clearOpen={clearOpen}
        onClearOpenChange={setClearOpen}
        onClear={controller.clearAction}
      />
      <StatusPageLinkConfirms
        previewOpen={previewOpen}
        onPreviewOpenChange={setPreviewOpen}
        copyOpen={copyOpen}
        onCopyOpenChange={setCopyOpen}
        onPreview={() => void link.runLink('preview')}
        onCopy={() => void link.runLink('copy')}
      />
    </>
  );
}

interface StatusPageContentProps {
  statusPage: StatusPageConfig;
  form: ReturnType<typeof useStatusPageForm>;
  savePending: boolean;
  linkPending: boolean;
  oneTime: { token: string; publicPath: string } | null;
  onSave: () => void;
  onRotate: () => void;
  onClear: () => void;
  onCopy: () => void;
  onPreview: () => void;
  onDismissToken: () => void;
}

function StatusPageActions({
  savePending,
  linkPending,
  canLink,
  onSave,
  onCopy,
  onPreview,
}: {
  savePending: boolean;
  linkPending: boolean;
  canLink: boolean;
  onSave: () => void;
  onCopy: () => void;
  onPreview: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 max-[390px]:flex-col max-[390px]:items-stretch">
      <Button
        variant="primary"
        loading={savePending}
        onClick={onSave}
        data-testid="action-save-status-page"
      >
        <Save aria-hidden className="size-3.5" />
        保存设置
      </Button>
      <Button
        variant="secondary"
        size="sm"
        data-testid="action-copy-status-link"
        disabled={!canLink || linkPending}
        onClick={onCopy}
      >
        <Link2 aria-hidden className="size-3.5" />
        复制访问链接
      </Button>
      <span className="text-meta text-muted">复制不会轮换密钥</span>
      <Button
        variant="secondary"
        size="sm"
        data-testid="action-preview-status-page"
        disabled={!canLink || linkPending}
        onClick={onPreview}
      >
        <Eye aria-hidden className="size-3.5" />
        预览
      </Button>
    </div>
  );
}

function StatusPageContent({
  statusPage,
  form,
  savePending,
  linkPending,
  oneTime,
  onSave,
  onRotate,
  onClear,
  onCopy,
  onPreview,
  onDismissToken,
}: StatusPageContentProps) {
  const canLink = statusPage.enabled && statusPage.hasToken;
  return (
    <div className="flex flex-col gap-3">
      <StatusPageConfigFields
        enabled={form.enabled}
        slug={form.slug}
        slugError={form.slugError}
        disabled={savePending}
        onEnabledChange={form.setEnabled}
        onSlugChange={form.changeSlug}
        onSlugBlur={form.blurSlug}
      />
      <StatusPageTokenBlock
        statusPage={statusPage}
        busy={savePending}
        onRotate={onRotate}
        onClear={onClear}
      />
      {oneTime ? <StatusPageOneTime oneTime={oneTime} onDismiss={onDismissToken} /> : null}
      <StatusPageActions
        savePending={savePending}
        linkPending={linkPending}
        canLink={canLink}
        onSave={onSave}
        onCopy={onCopy}
        onPreview={onPreview}
      />
      <EmptyStateNotice enabled={form.enabled} hasToken={statusPage.hasToken} />
    </div>
  );
}

function StatusPageOneTime({
  oneTime,
  onDismiss,
}: {
  oneTime: { token: string; publicPath: string } | null;
  onDismiss: () => void;
}) {
  if (!oneTime) return null;
  return (
    <OneTimeSecret
      title="状态页访问链接（仅显示一次）"
      items={[
        {
          label: '受保护链接',
          value: statusProtectedUrl(oneTime.publicPath, oneTime.token),
          masked: true,
          copyLabel: '复制链接',
        },
        {
          label: '状态页访问密钥',
          value: oneTime.token,
          masked: true,
          copyLabel: '复制密钥',
        },
      ]}
      description="用于访问公开状态页；关闭后无法再次查看。"
      onClose={onDismiss}
    />
  );
}

function StatusPageSlugField({
  slug,
  slugError,
  disabled,
  onSlugChange,
  onSlugBlur,
}: {
  slug: string;
  slugError: string | null;
  disabled: boolean;
  onSlugChange: (slug: string) => void;
  onSlugBlur: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor="status-page-slug" className="text-label font-medium text-text-soft">
          状态页路径
        </label>
        <span className="font-mono text-meta text-dim num">
          {slug.trim().length}/{STATUS_SLUG_MAX}
        </span>
      </div>
      <div className="flex items-stretch">
        <span className="inline-flex h-[34px] items-center rounded-l-sm border border-r-0 border-border-control bg-surface-active px-2 font-mono text-meta text-muted max-lg:h-11">
          /status/
        </span>
        <Input
          id="status-page-slug"
          value={slug}
          maxLength={STATUS_SLUG_MAX}
          placeholder="status"
          spellCheck={false}
          disabled={disabled}
          className="rounded-l-none font-mono"
          onChange={(event) => onSlugChange(event.target.value)}
          onBlur={onSlugBlur}
        />
      </div>
      {slugError ? (
        <p role="alert" className="text-meta text-danger">
          {slugError}
        </p>
      ) : (
        <p className="text-meta text-muted">
          留空使用默认 status；保存后旧路径立即 404。仅允许小写字母、数字和短横线。
        </p>
      )}
    </div>
  );
}

function StatusPageConfigFields({
  enabled,
  slug,
  slugError,
  disabled,
  onEnabledChange,
  onSlugChange,
  onSlugBlur,
}: {
  enabled: boolean;
  slug: string;
  slugError: string | null;
  disabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onSlugChange: (slug: string) => void;
  onSlugBlur: () => void;
}) {
  return (
    <>
      <label
        htmlFor="status-page-enabled"
        className="flex items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2"
      >
        <span>
          <span className="block text-label font-medium text-text-soft">启用公开状态页</span>
          <span className="mt-0.5 block text-meta text-muted">
            停用后旧地址立即 404，但访问密钥会保留，重新启用后可继续使用。
          </span>
        </span>
        <Switch
          id="status-page-enabled"
          checked={enabled}
          disabled={disabled}
          aria-label="启用公开状态页"
          onCheckedChange={onEnabledChange}
        />
      </label>
      <StatusPageSlugField
        slug={slug}
        slugError={slugError}
        disabled={disabled}
        onSlugChange={onSlugChange}
        onSlugBlur={onSlugBlur}
      />
    </>
  );
}

function StatusPageTokenBlock({
  statusPage,
  busy,
  onRotate,
  onClear,
}: {
  statusPage: StatusPageConfig;
  busy: boolean;
  onRotate: () => void;
  onClear: () => void;
}) {
  return (
    <div className="rounded-sm border border-border-soft bg-surface-sunken p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-label font-medium text-text-soft">访问密钥</span>
        {statusPage.hasToken ? (
          <Badge tone="success">已设置</Badge>
        ) : (
          <Badge tone="neutral">尚未生成</Badge>
        )}
      </div>
      <p className="mt-1 font-mono text-body tracking-[0.15em] text-muted">
        {statusPage.hasToken ? statusPage.maskedToken || '••••••••' : '尚未生成'}
      </p>
      <p className="mt-1 text-meta text-muted">
        明文只在生成或轮换时显示一次；停用状态页不会删除密钥。
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Button variant="secondary" size="sm" disabled={busy} onClick={onRotate}>
          <RefreshCw aria-hidden className="size-3.5" />
          {statusPage.hasToken ? '轮换 token' : '生成 token'}
        </Button>
        <Button
          variant="danger-outline"
          size="sm"
          disabled={busy || !statusPage.hasToken}
          onClick={onClear}
          data-testid="action-clear-status-token"
        >
          <Trash2 aria-hidden className="size-3.5" />
          清除访问密钥
        </Button>
      </div>
    </div>
  );
}
