import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Aggregate, AggregateDetail, Resource } from '@/lib/api-types';
import { History, KeyRound, Save, Sparkles, Wifi } from 'lucide-react';
import { IconPod } from '@/components/common/icon-pod';
import { PageHeader } from '@/components/common/page-header';
import { shouldInterceptBackClick } from '@/components/common/page-header-model';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import { useProtectedCopy } from '@/components/common/use-protected-copy';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Button } from '@/components/ui/button';
import { SectionNav } from '@/components/common/section-nav';
import { AccessWizard } from '@/components/access/access-wizard';
import { formatRelative } from '@/lib/format';
import { api } from '@/lib/api';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { aggregateHasStoredToken } from './aggregate-token';
import { useEditorBack } from '@/app/use-editor-back';
import { aggregateUrl, withToken, PROFILE_SECTIONS, type ProfileSection } from './aggregate-model';
import { profileStats, type ProfileConfig } from './profile-model';
import {
  ProfileBaseSection,
  ProfileFinalSection,
  ProfileSettingsSection,
} from './profile-sections';
import { ProfileRulesSection, ProfileSubscriptionsSection } from './profile-list-sections';
import { ruleOptions } from './profile-list-model';
import { ProfileGroupsSection } from './profile-groups-section';
import { ProfilePreviewSection } from './profile-preview-section';
import { ProfileVersionDialog } from './profile-version-dialog';
import { Alert, InlineNote } from './ui-bits';
import type { ProfileDraft } from './profile-editor-state';

function profileHeaderActions({
  copy,
  saving,
  onHistory,
  onWizard,
  onPreview,
  onSave,
}: {
  copy: ReturnType<typeof useProtectedCopy>;
  saving: boolean;
  onHistory: () => void;
  onWizard: () => void;
  onPreview: () => void;
  onSave: () => void;
}) {
  return (
    <>
      <Button variant="ghost" size="sm" onClick={onHistory}>
        <History aria-hidden className="size-4" />
        历史
      </Button>
      <Button variant="ghost" size="sm" onClick={onWizard}>
        <Wifi aria-hidden className="size-4" />
        接入
      </Button>
      <ProtectedCopyButton
        copy={copy}
        protectedLabel="复制受保护链接"
        publicLabel="复制受保护链接"
        variant="secondary"
        size="sm"
      />
      <Button variant="secondary" size="sm" onClick={onPreview}>
        <Sparkles aria-hidden className="size-3.5" />
        预览
      </Button>
      <Button variant="primary" size="sm" loading={saving} onClick={onSave}>
        <Save aria-hidden className="size-3.5" />
        保存
      </Button>
    </>
  );
}

export function ProfileEditorHeader({
  aggregate,
  draft,
  saving,
  onHistory,
  onWizard,
  onPreview,
  onSave,
}: {
  aggregate: Aggregate;
  draft: ProfileDraft;
  saving: boolean;
  onHistory: () => void;
  onWizard: () => void;
  onPreview: () => void;
  onSave: () => void;
}) {
  const vaultKey = aggregateSecretKey(aggregate.id);
  const back = useEditorBack('/aggregates?kind=profile');
  const copy = useProtectedCopy({
    objectKey: vaultKey,
    getToken: () => secretVault.get(vaultKey),
    refresh: async () => {
      await api.aggregate(aggregate.id);
    },
    buildUrl: (token) => withToken(aggregateUrl(aggregate.publicPath), token),
    hasToken: aggregateHasStoredToken(aggregate),
  });
  return (
    <PageHeader
      title={
        <span className="flex items-center gap-3">
          <IconPod kind="profile" size={40} icon={Sparkles} />
          <span className="min-w-0 truncate">{draft.name || aggregate.name}</span>
        </span>
      }
      description={
        <span className="flex flex-wrap items-center gap-2">
          <code className="font-mono">{aggregate.publicPath}</code>
          <span className="inline-flex items-center gap-1 text-success">
            <KeyRound aria-hidden className="size-3.5" />
            需要访问密钥
          </span>
          <span>{draft.enabled ? '已发布' : '停用'}</span>
          <span>更新于 {formatRelative(aggregate.updatedAt)}</span>
        </span>
      }
      back={{
        to: '/aggregates?kind=profile',
        label: '返回聚合列表',
        onClick: (event) => {
          if (!shouldInterceptBackClick(event)) return;
          event.preventDefault();
          back.go();
        },
      }}
      actions={profileHeaderActions({ copy, saving, onHistory, onWizard, onPreview, onSave })}
    />
  );
}

function profileSettingsSection(config: ProfileConfig, onConfig: (config: ProfileConfig) => void) {
  return (
    <ProfileSettingsSection
      config={config}
      onChange={(settings) => onConfig({ ...config, settings })}
    />
  );
}

/** 分区内容：订阅、规则、策略组、设置、最终规则与预览。 */
function profileConfigSection(options: {
  section: ProfileSection;
  config: ProfileConfig;
  aggregate: Aggregate;
  resources: Resource[];
  aggregates: Aggregate[];
  subscriptionNames: string[];
  onConfig: (config: ProfileConfig) => void;
  onDownload: () => void;
}) {
  const {
    section,
    config,
    aggregate,
    resources,
    aggregates,
    subscriptionNames,
    onConfig,
    onDownload,
  } = options;
  if (section === 'subscriptions') {
    return (
      <ProfileSubscriptionsSection
        config={config}
        subscriptionNames={subscriptionNames}
        onChange={(subscriptions) => onConfig({ ...config, subscriptions })}
      />
    );
  }
  if (section === 'rules') {
    return (
      <ProfileRulesSection
        config={config}
        options={ruleOptions(resources, aggregates)}
        onChange={(rules) => onConfig({ ...config, rules })}
      />
    );
  }
  if (section === 'groups') {
    return (
      <ProfileGroupsSection
        config={config}
        onChange={(groups) => onConfig({ ...config, groups })}
      />
    );
  }
  if (section === 'settings') {
    return profileSettingsSection(config, onConfig);
  }
  if (section === 'final') {
    return (
      <ProfileFinalSection config={config} onChange={(final) => onConfig({ ...config, final })} />
    );
  }
  return <ProfilePreviewSection aggregate={aggregate} active onDownload={onDownload} />;
}

function ProfileSectionContent({
  section,
  aggregate,
  draft,
  resources,
  aggregates,
  subscriptionNames,
  onDraft,
  onConfig,
  onDownload,
}: {
  section: ProfileSection;
  aggregate: Aggregate;
  draft: ProfileDraft;
  resources: Resource[];
  aggregates: Aggregate[];
  subscriptionNames: string[];
  onDraft: (next: Partial<ProfileDraft>) => void;
  onConfig: (config: ProfileConfig) => void;
  onDownload: () => void;
}) {
  const config = draft.config;
  if (section === 'base') {
    return (
      <ProfileBaseSection
        aggregate={aggregate}
        name={draft.name}
        enabled={draft.enabled}
        onName={(name) => onDraft({ name })}
        onEnabled={(enabled) => onDraft({ enabled })}
      />
    );
  }
  return profileConfigSection({
    section,
    config,
    aggregate,
    resources,
    aggregates,
    subscriptionNames,
    onConfig,
    onDownload,
  });
}

function profileSectionNavItems(stats: ReturnType<typeof profileStats>) {
  return PROFILE_SECTIONS.map((item) => ({
    ...item,
    count:
      item.key === 'subscriptions'
        ? stats.subscriptions
        : item.key === 'rules'
          ? stats.rules
          : item.key === 'groups'
            ? stats.groups
            : undefined,
  }));
}

export function ProfileEditorGrid({
  section,
  onSectionChange,
  aggregate,
  draft,
  resources,
  aggregates,
  subscriptionNames,
  onDraft,
  onConfig,
  onDownload,
}: {
  section: ProfileSection;
  onSectionChange: (section: ProfileSection) => void;
  aggregate: Aggregate;
  draft: ProfileDraft;
  resources: Resource[];
  aggregates: Aggregate[];
  subscriptionNames: string[];
  onDraft: (next: Partial<ProfileDraft>) => void;
  onConfig: (config: ProfileConfig) => void;
  onDownload: () => void;
}) {
  const stats = profileStats(draft.config);
  return (
    <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
      <SectionNav
        items={profileSectionNavItems(stats)}
        value={section}
        onChange={(key) => onSectionChange(key as ProfileSection)}
        sticky
        layout="xl"
        ariaLabel="整包配置分区"
      />
      <div className="min-w-0">
        <ProfileSectionContent
          section={section}
          aggregate={aggregate}
          draft={draft}
          resources={resources}
          aggregates={aggregates}
          subscriptionNames={subscriptionNames}
          onDraft={onDraft}
          onConfig={onConfig}
          onDownload={onDownload}
        />
        {section === 'subscriptions' ? (
          <div className="mt-3">
            <InlineNote>
              订阅名称来自 Sub-Store 当前列表；请先在聚合页的「管理订阅」中创建或修改。
            </InlineNote>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 整包固定保存条（01 AC-F3 · 02-ui §2）：portal 到 document.body，脱离
 * `.sd-page-enter` 入场动画的 transform 包含块，动画期间与结束后都相对视口定位；
 * 底边贴页脚上沿（<900 再让出底部导航，并按常驻页脚上限 72 预留），层级保持 --z-sticky(10)。
 */
export function ProfileEditorFooter({
  draft,
  dirty,
  errors,
  saving,
  onSave,
}: {
  draft: ProfileDraft;
  dirty: boolean;
  errors: string[];
  saving: boolean;
  onSave: () => void;
}) {
  const stats = profileStats(draft.config);
  return createPortal(
    <div
      data-testid="profile-save-bar"
      className="fixed inset-x-0 bottom-[calc(var(--layout-bottomnav)+var(--layout-footer-mobile-max)+env(safe-area-inset-bottom))] z-[var(--z-sticky)] min-h-[72px] border-t border-border-soft bg-surface px-4 py-2 lg:bottom-[calc(var(--layout-footer)+env(safe-area-inset-bottom))] lg:left-[var(--layout-shell-content-left)] lg:right-[var(--layout-shell-content-right)] lg:min-h-16"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-meta text-muted">
          {dirty ? '有未保存的修改' : '所有修改已保存'} · 订阅 {stats.subscriptions} · 规则集{' '}
          {stats.rules} · 策略组 {stats.groups}
        </span>
        <Button
          variant="primary"
          size="lg"
          className="h-11 max-lg:h-11"
          loading={saving}
          disabled={!dirty && !errors.length}
          onClick={onSave}
        >
          <Save aria-hidden className="size-4" />
          保存整包配置
        </Button>
      </div>
    </div>,
    document.body,
  );
}

export function ProfileErrors({ errors }: { errors: string[] }) {
  if (!errors.length) return null;
  return (
    <Alert tone="danger" title="请修正以下问题">
      <ul className="list-disc pl-4">
        {errors.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
    </Alert>
  );
}

function profileHistoryLayers({
  aggregate,
  historyOpen,
  onHistoryOpenChange,
  wizardOpen,
  onWizardOpenChange,
  onRestored,
}: {
  aggregate: AggregateDetail;
  historyOpen: boolean;
  onHistoryOpenChange: (open: boolean) => void;
  wizardOpen: boolean;
  onWizardOpenChange: (open: boolean) => void;
  onRestored: () => void;
}) {
  return (
    <>
      <ProfileVersionDialog
        open={historyOpen}
        onOpenChange={onHistoryOpenChange}
        aggregateId={aggregate.id}
        revision={aggregate.revision}
        onRestored={onRestored}
      />
      <AccessWizard
        open={wizardOpen}
        onOpenChange={onWizardOpenChange}
        targetType="aggregate"
        targetId={aggregate.id}
        targetName={aggregate.name}
        publicPath={aggregate.publicPath}
      />
    </>
  );
}

function profileConfirmLayers({
  downloadOpen,
  onDownloadOpenChange,
  conflictOpen,
  onConflictOpenChange,
  saving,
  onConfirmDownload,
  onForceSave,
}: {
  downloadOpen: boolean;
  onDownloadOpenChange: (open: boolean) => void;
  conflictOpen: boolean;
  onConflictOpenChange: (open: boolean) => void;
  saving: boolean;
  onConfirmDownload: () => void;
  onForceSave: () => void;
}) {
  return (
    <>
      <ConfirmDialog
        open={downloadOpen}
        onOpenChange={onDownloadOpenChange}
        title="下载完整 YAML？"
        description="文件包含所有订阅链接的明文访问密钥；请只保存在可信位置。"
        tone="danger"
        confirmLabel="下载 YAML"
        requireCheckbox="我了解下载文件包含明文密钥"
        onConfirm={onConfirmDownload}
      />
      <ConfirmDialog
        open={conflictOpen}
        onOpenChange={onConflictOpenChange}
        title="配置已在其他地方被修改"
        description="继续保存会覆盖其他人的修改。确认覆盖？"
        tone="danger"
        confirmLabel="覆盖并保存"
        loading={saving}
        onConfirm={onForceSave}
      />
    </>
  );
}

export function ProfileEditorDialogs({
  aggregate,
  historyOpen,
  onHistoryOpenChange,
  wizardOpen,
  onWizardOpenChange,
  downloadOpen,
  onDownloadOpenChange,
  conflictOpen,
  onConflictOpenChange,
  saving,
  onRestored,
  onConfirmDownload,
  onForceSave,
  children,
}: {
  aggregate: AggregateDetail;
  historyOpen: boolean;
  onHistoryOpenChange: (open: boolean) => void;
  wizardOpen: boolean;
  onWizardOpenChange: (open: boolean) => void;
  downloadOpen: boolean;
  onDownloadOpenChange: (open: boolean) => void;
  conflictOpen: boolean;
  onConflictOpenChange: (open: boolean) => void;
  saving: boolean;
  onRestored: () => void;
  onConfirmDownload: () => void;
  onForceSave: () => void;
  children?: ReactNode;
}) {
  return (
    <>
      {profileHistoryLayers({
        aggregate,
        historyOpen,
        onHistoryOpenChange,
        wizardOpen,
        onWizardOpenChange,
        onRestored,
      })}
      {profileConfirmLayers({
        downloadOpen,
        onDownloadOpenChange,
        conflictOpen,
        onConflictOpenChange,
        saving,
        onConfirmDownload,
        onForceSave,
      })}
      {children}
    </>
  );
}
