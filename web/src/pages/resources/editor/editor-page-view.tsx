import { DraftBanner, EditorMessages } from './editor-banners';
import {
  EditorDangerDialogs,
  EditorSaveDialogs,
  EditorSettingsDialogs,
} from './editor-page-dialogs';
import { EditorPageHeader } from './editor-page-header';
import { EditorToolbar } from './editor-toolbar';
import { EditorWorkspace } from './editor-workspace';
import { supportsJsonFormat } from './editor-stats';
import type { useEditorPage } from './hooks/use-editor-page';
import { useSourceSync, type SourceSync } from './hooks/use-source-sync';
import { BookSourceCheckPanel } from '../book-source-check-panel';
import { TvboxCheckPanel } from '../tvbox-check-panel';
import { ResourceEditorShell, type ResourceEditorSection } from '../shell/resource-editor-shell';
import { useEditorSection } from '../shell/use-editor-section';
import type { ResourceView } from '@/lib/contracts/generated';

export type EditorPageState = ReturnType<typeof useEditorPage>;

const CONTENT_ONLY = ['content'] as const;
const CONTENT_AND_CHECKS = ['content', 'checks'] as const;

function isChecksKind(resource: ResourceView): boolean {
  return resource.kind === 'tvbox_json' || resource.kind === 'legado_book_source';
}

function isProxyRules(resource: ResourceView): boolean {
  return resource.kind === 'rules' && resource.ruleType === 'proxy';
}

function pageBanners(page: EditorPageState) {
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
      <EditorMessages
        error={page.error}
        warnings={page.warnings}
        validationMessage={actions.validationMessage}
        onClear={page.clearError}
      />
    </>
  );
}

function contentRender(
  resource: ResourceView,
  page: EditorPageState,
  sync: SourceSync,
  onOpenChecks: () => void,
) {
  const { dialogs, actions } = page;
  const checks = isChecksKind(resource) ? onOpenChecks : undefined;
  const openSettings = () => dialogs.setSettingsOpen(true);
  const openVersions = () => dialogs.setVersionsOpen(true);
  return (
    <>
      <EditorToolbar
        resource={resource}
        content={page.content}
        canFormat={supportsJsonFormat(resource)}
        onValidate={actions.validate}
        onFormat={actions.format}
        onImport={actions.importContent}
        onImportError={actions.reportImportError}
        onDownload={actions.download}
        onOpenVersions={openVersions}
        onOpenSettings={openSettings}
        onOpenRuleFormat={
          isProxyRules(resource) ? () => dialogs.setRuleFormatOpen(true) : undefined
        }
        onOpenTvboxChecks={resource.kind === 'tvbox_json' ? checks : undefined}
        onOpenBookSourceChecks={resource.kind === 'legado_book_source' ? checks : undefined}
        onSync={resource.sourceUrl ? () => sync.setConfirmOpen(true) : undefined}
        syncing={sync.syncing}
      />
      <EditorWorkspace
        resource={resource}
        content={page.content}
        setContent={page.setContent}
        stats={page.stats}
        contentError={page.fieldErrors.content}
        importErrors={actions.importErrors}
        onDismissImportError={actions.clearImportErrors}
        onOpenVersions={openVersions}
        onSave={() => void page.save()}
      />
    </>
  );
}

function editorSections(
  resource: ResourceView,
  page: EditorPageState,
  sync: SourceSync,
  onOpenChecks: () => void,
): ResourceEditorSection[] {
  const sections: ResourceEditorSection[] = [
    {
      id: 'content',
      label: '内容',
      render: () => contentRender(resource, page, sync, onOpenChecks),
    },
  ];
  if (resource.kind === 'tvbox_json') {
    sections.push({
      id: 'checks',
      label: '体检',
      render: () => <TvboxCheckPanel resource={resource} />,
    });
  } else if (resource.kind === 'legado_book_source') {
    sections.push({
      id: 'checks',
      label: '体检',
      render: () => <BookSourceCheckPanel resource={resource} />,
    });
  }
  return sections;
}

function EditorPageDialogs({
  resource,
  reload,
  page,
  sync,
}: {
  resource: ResourceView;
  reload: () => Promise<unknown>;
  page: EditorPageState;
  sync: SourceSync;
}) {
  const { dialogs } = page;
  return (
    <>
      <EditorSaveDialogs
        resource={resource}
        conflict={page.conflict}
        saving={page.saving}
        onDismissConflict={page.dismissConflict}
        onReloadConflict={() => void page.reloadConflict()}
        onOverwrite={() => void page.overwrite()}
        onRetryConflict={() => void page.retryConflict()}
        guard={page.guard}
      />
      <EditorSettingsDialogs
        resource={resource}
        form={page.form}
        saving={page.saving}
        submitError={page.error}
        fieldErrors={page.fieldErrors}
        onSubmit={(patch) => page.save({ patch })}
        onSynced={reload}
        sync={sync}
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
    </>
  );
}

export function EditorPageView({
  resource,
  reload,
  page,
}: {
  resource: ResourceView;
  reload: () => Promise<unknown>;
  page: EditorPageState;
}) {
  const { dialogs } = page;
  const sync = useSourceSync(resource, reload);
  const sectionIds = isChecksKind(resource) ? CONTENT_AND_CHECKS : CONTENT_ONLY;
  const [activeSection, changeSection] = useEditorSection(sectionIds, 'content', page.dirty);
  const onOpenChecks = () => changeSection('checks');
  return (
    <>
      <ResourceEditorShell
        variant="page"
        testId={resource.kind === 'opml' ? 'page-opml' : 'page-editor'}
        header={
          <EditorPageHeader
            resource={resource}
            dirty={page.dirty}
            saving={page.saving}
            enabled={page.form.enabled}
            stats={page.stats}
            onSave={() => void page.save()}
            onToggleEnabled={(enabled) => page.patch({ enabled })}
            onOpenVersions={() => dialogs.setVersionsOpen(true)}
            onOpenSettings={() => dialogs.setSettingsOpen(true)}
            onOpenRuleFormat={
              isProxyRules(resource) ? () => dialogs.setRuleFormatOpen(true) : undefined
            }
            onOpenTvboxChecks={resource.kind === 'tvbox_json' ? onOpenChecks : undefined}
            onOpenBookSourceChecks={
              resource.kind === 'legado_book_source' ? onOpenChecks : undefined
            }
            onDuplicate={page.nav.requestDuplicate}
            onDelete={page.nav.requestDelete}
          />
        }
        messages={pageBanners(page)}
        navLabel="资源编辑分区"
        sections={editorSections(resource, page, sync, onOpenChecks)}
        activeSection={activeSection}
        onSectionChange={changeSection}
      />
      <EditorPageDialogs resource={resource} reload={reload} page={page} sync={sync} />
    </>
  );
}
