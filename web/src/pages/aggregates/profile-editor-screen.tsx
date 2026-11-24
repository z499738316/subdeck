import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AggregateDetail, JsonObject } from '@/lib/api-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useDirtyGuard } from '@/hooks/use-dirty-guard';
import { useEnumParam } from '@/hooks/use-url-state';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import { PROFILE_SECTION_KEYS, type ProfileSection } from './aggregate-model';
import {
  ProfileEditorHeader,
  ProfileEditorGrid,
  ProfileEditorFooter,
  ProfileErrors,
  ProfileEditorDialogs,
} from './profile-editor-parts';
import { downloadProfile, useProfileDraft, useProfileSaveState } from './profile-editor-state';
import type { ProfileDraft } from './profile-editor-state';

function useProfileEditorData() {
  const resources = useQuery({ queryKey: queryKeys.resources, queryFn: () => api.resources() });
  const aggregates = useQuery({ queryKey: queryKeys.aggregates, queryFn: () => api.aggregates() });
  const subscriptions = useQuery({
    queryKey: queryKeys.subscriptions,
    queryFn: () => api.subscriptions(),
  });
  const subscriptionNames = ((subscriptions.data?.items || []) as JsonObject[])
    .map((item) => String(item.name || ''))
    .filter(Boolean);
  return {
    resources: resources.data?.items || [],
    aggregates: aggregates.data?.items || [],
    subscriptionNames,
  };
}

function ProfileEditorOverlays({
  aggregate,
  historyOpen,
  onHistoryOpenChange,
  wizardOpen,
  onWizardOpenChange,
  downloadOpen,
  onDownloadOpenChange,
  saveState,
  dirtyGuard,
  onRefresh,
}: {
  aggregate: AggregateDetail;
  historyOpen: boolean;
  onHistoryOpenChange: (open: boolean) => void;
  wizardOpen: boolean;
  onWizardOpenChange: (open: boolean) => void;
  downloadOpen: boolean;
  onDownloadOpenChange: (open: boolean) => void;
  saveState: ReturnType<typeof useProfileSaveState>;
  dirtyGuard: ReturnType<typeof useDirtyGuard>;
  onRefresh: () => void;
}) {
  return (
    <ProfileEditorDialogs
      aggregate={aggregate}
      historyOpen={historyOpen}
      onHistoryOpenChange={onHistoryOpenChange}
      wizardOpen={wizardOpen}
      onWizardOpenChange={onWizardOpenChange}
      downloadOpen={downloadOpen}
      onDownloadOpenChange={onDownloadOpenChange}
      conflictOpen={saveState.conflictOpen}
      onConflictOpenChange={saveState.setConflictOpen}
      saving={saveState.saving}
      onRestored={onRefresh}
      onConfirmDownload={() => {
        onDownloadOpenChange(false);
        downloadProfile(aggregate);
      }}
      onForceSave={() => {
        saveState.setConflictOpen(false);
        void saveState.save(true);
      }}
    >
      <DirtyGuardDialog
        open={dirtyGuard.open}
        onStay={dirtyGuard.stay}
        onDiscard={dirtyGuard.discard}
      />
    </ProfileEditorDialogs>
  );
}

/** 主区：错误提示、分区网格与固定保存条。 */
function profileEditorMain(options: {
  aggregate: AggregateDetail;
  draft: ProfileDraft;
  dirty: boolean;
  data: ReturnType<typeof useProfileEditorData>;
  saveState: ReturnType<typeof useProfileSaveState>;
  section: ProfileSection;
  onSectionChange: (section: ProfileSection) => void;
  onDraft: (next: Partial<ProfileDraft>) => void;
  onConfig: (config: ProfileDraft['config']) => void;
  onDownload: () => void;
}) {
  const {
    aggregate,
    draft,
    dirty,
    data,
    saveState,
    section,
    onSectionChange,
    onDraft,
    onConfig,
    onDownload,
  } = options;
  return (
    <>
      <ProfileEditorGrid
        section={section}
        onSectionChange={onSectionChange}
        aggregate={aggregate}
        draft={draft}
        resources={data.resources}
        aggregates={data.aggregates}
        subscriptionNames={data.subscriptionNames}
        onDraft={onDraft}
        onConfig={onConfig}
        onDownload={onDownload}
      />
      <ProfileEditorFooter
        draft={draft}
        dirty={dirty}
        errors={saveState.errors}
        saving={saveState.saving}
        onSave={() => void saveState.save()}
      />
    </>
  );
}

export function ProfileEditorScreen({
  aggregate,
  onRefresh,
}: {
  aggregate: AggregateDetail;
  onRefresh: () => void;
}) {
  const [section, setSection] = useEnumParam<ProfileSection>(
    'section',
    PROFILE_SECTION_KEYS,
    'base',
  );
  const data = useProfileEditorData();
  const draftState = useProfileDraft(aggregate);
  const saveState = useProfileSaveState(aggregate, draftState.draft, draftState.setDirty);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [wizardOpen, setWizardOpen] = React.useState(false);
  const [downloadOpen, setDownloadOpen] = React.useState(false);
  const dirtyGuard = useDirtyGuard(draftState.dirty);
  if (!draftState.draft) return null;
  return (
    <div data-testid="page-profile" className="flex flex-col gap-3 pb-20">
      <ProfileEditorHeader
        aggregate={aggregate}
        draft={draftState.draft}
        saving={saveState.saving}
        onHistory={() => setHistoryOpen(true)}
        onWizard={() => setWizardOpen(true)}
        onPreview={() => setSection('preview')}
        onSave={() => void saveState.save()}
      />
      <ProfileErrors errors={saveState.errors} />
      {profileEditorMain({
        aggregate,
        draft: draftState.draft,
        dirty: draftState.dirty,
        data,
        saveState,
        section,
        onSectionChange: setSection,
        onDraft: draftState.patch,
        onConfig: (config) => draftState.patch({ config }),
        onDownload: () => setDownloadOpen(true),
      })}
      <ProfileEditorOverlays
        aggregate={aggregate}
        historyOpen={historyOpen}
        onHistoryOpenChange={setHistoryOpen}
        wizardOpen={wizardOpen}
        onWizardOpenChange={setWizardOpen}
        downloadOpen={downloadOpen}
        onDownloadOpenChange={setDownloadOpen}
        saveState={saveState}
        dirtyGuard={dirtyGuard}
        onRefresh={onRefresh}
      />
    </div>
  );
}
