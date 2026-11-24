import { EditorBar } from './editor-bar';
import { DraftBanner, EditorMessages, OneTimeTokenBanner } from './editor-banners';
import {
  EditorDangerDialogs,
  EditorSaveDialogs,
  EditorSettingsDialogs,
} from './editor-page-dialogs';
import { EditorStatusBar } from './editor-status-bar';
import { EditorToolbar } from './editor-toolbar';
import { EditorWorkspace } from './editor-workspace';
import type { useEditorPage } from './hooks/use-editor-page';
import { supportsJsonFormat } from './editor-stats';
import { TvboxCheckPanel } from '../tvbox-check-panel';
import { BookSourceCheckPanel } from '../book-source-check-panel';
import type { ResourceDetail } from '@/lib/api-types';

export type EditorPageState = ReturnType<typeof useEditorPage>;

function editorWorkspaceSection({
  resource,
  page,
}: {
  resource: ResourceDetail;
  page: EditorPageState;
}) {
  const { dialogs, actions, guard } = page;
  return (
    <>
      <EditorWorkspace
        resource={resource}
        content={page.content}
        setContent={page.setContent}
        stats={page.stats}
        hasStoredToken={page.hasStoredToken}
        onOpenSettings={() => dialogs.setSettingsOpen(true)}
        onOpenVersions={() => dialogs.setVersionsOpen(true)}
        onSave={() => void page.save()}
      />
      <EditorStatusBar
        resource={resource}
        stats={page.stats}
        dirty={page.dirty}
        validationMessage={actions.validationMessage}
      />
      <EditorSaveDialogs
        resource={resource}
        conflict={page.conflict}
        saving={page.saving}
        onDismissConflict={page.dismissConflict}
        onReloadConflict={() => void page.reloadConflict()}
        onOverwrite={() => void page.overwrite()}
        guard={guard}
      />
    </>
  );
}

export function EditorPageView({
  resource,
  reload,
  page,
}: {
  resource: ResourceDetail;
  reload: () => Promise<unknown>;
  page: EditorPageState;
}) {
  const { dialogs } = page;
  return (
    <div
      data-testid={resource.kind === 'opml' ? 'page-opml' : 'page-editor'}
      className="flex flex-col"
    >
      <EditorPageChrome resource={resource} page={page} />
      {editorWorkspaceSection({ resource, page })}
      <EditorSettingsDialogs
        resource={resource}
        form={page.form}
        hasStoredToken={page.hasStoredToken}
        saving={page.saving}
        submitError={page.error}
        fieldErrors={page.fieldErrors}
        onSubmit={(patch, tokenAction) => page.save({ patch, tokenAction })}
        onSynced={reload}
        settingsOpen={dialogs.settingsOpen}
        onSettingsOpenChange={dialogs.setSettingsOpen}
        versionsOpen={dialogs.versionsOpen}
        onVersionsOpenChange={dialogs.setVersionsOpen}
        ruleFormatOpen={dialogs.ruleFormatOpen}
        onRuleFormatOpenChange={dialogs.setRuleFormatOpen}
      />
      <EditorDangerDialogs
        resource={resource}
        duplicateOpen={page.nav.duplicateOpen}
        onDuplicateOpenChange={page.nav.setDuplicateOpen}
        onConfirmDuplicate={page.nav.confirmDuplicate}
        deleteOpen={page.nav.deleteOpen}
        onDeleteOpenChange={page.nav.setDeleteOpen}
        deleteError={page.nav.deleteError}
        deleting={page.nav.deleting}
        onConfirmDelete={page.nav.confirmDelete}
      />
    </div>
  );
}

function pageBanners({ page }: { page: EditorPageState }) {
  const { actions, draft } = page;
  return (
    <>
      {draft.draft ? (
        <DraftBanner
          savedAt={draft.draft.savedAt}
          onRestore={draft.restore}
          onDiscard={draft.discard}
        />
      ) : null}
      <OneTimeTokenBanner token={page.oneTimeToken} onDismiss={page.dismissOneTimeToken} />
      <EditorMessages
        error={page.error}
        warnings={page.warnings}
        validationMessage={actions.validationMessage}
        onClear={page.clearError}
      />
    </>
  );
}

function checkPanels({ resource, page }: { resource: ResourceDetail; page: EditorPageState }) {
  const { dialogs } = page;
  return (
    <>
      {resource.kind === 'tvbox_json' && dialogs.tvboxOpen ? (
        <div className="mb-3">
          <TvboxCheckPanel resource={resource} />
        </div>
      ) : null}
      {resource.kind === 'legado_book_source' && dialogs.bookSourceOpen ? (
        <div className="mb-3">
          <BookSourceCheckPanel resource={resource} />
        </div>
      ) : null}
    </>
  );
}

function EditorPageChrome({ resource, page }: { resource: ResourceDetail; page: EditorPageState }) {
  const { dialogs, nav, actions } = page;
  const isTvbox = resource.kind === 'tvbox_json';
  const isBookSource = resource.kind === 'legado_book_source';
  const isProxyRules = resource.kind === 'rules' && resource.ruleType === 'proxy';
  return (
    <>
      <EditorBar
        resource={resource}
        dirty={page.dirty}
        saving={page.saving}
        enabled={page.form.enabled}
        onSave={() => void page.save()}
        onToggleEnabled={(enabled) => page.patch({ enabled })}
        onOpenVersions={() => dialogs.setVersionsOpen(true)}
        onOpenSettings={() => dialogs.setSettingsOpen(true)}
        onOpenRuleFormat={isProxyRules ? () => dialogs.setRuleFormatOpen(true) : undefined}
        onOpenTvboxChecks={isTvbox ? () => dialogs.setTvboxOpen(!dialogs.tvboxOpen) : undefined}
        onOpenBookSourceChecks={
          isBookSource ? () => dialogs.setBookSourceOpen(!dialogs.bookSourceOpen) : undefined
        }
        onDuplicate={nav.requestDuplicate}
        onDelete={nav.requestDelete}
      />
      <EditorToolbar
        resource={resource}
        content={page.content}
        canFormat={supportsJsonFormat(resource)}
        onValidate={actions.validate}
        onFormat={actions.format}
        onImport={actions.importContent}
        onDownload={actions.download}
        onOpenVersions={() => dialogs.setVersionsOpen(true)}
        onOpenSettings={() => dialogs.setSettingsOpen(true)}
        onOpenRuleFormat={isProxyRules ? () => dialogs.setRuleFormatOpen(true) : undefined}
        onOpenTvboxChecks={isTvbox ? () => dialogs.setTvboxOpen(!dialogs.tvboxOpen) : undefined}
        onOpenBookSourceChecks={
          isBookSource ? () => dialogs.setBookSourceOpen(!dialogs.bookSourceOpen) : undefined
        }
      />
      {pageBanners({ page })}
      {checkPanels({ resource, page })}
    </>
  );
}
