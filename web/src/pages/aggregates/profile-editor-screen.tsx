import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AggregateDetail } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useDirtyGuard } from '@/hooks/use-dirty-guard';
import { useEnumParam } from '@/hooks/use-url-state';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import { toAggregate } from './aggregate-types';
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
  const subscriptionNames = (subscriptions.data?.data || [])
    .map((item) => String(item.name || ''))
    .filter(Boolean);
  return {
    resources: resources.data?.data || [],
    aggregates: (aggregates.data?.data || []).map(toAggregate),
    subscriptionNames,
  };
}

function ProfileEditorOverlays({
  aggregate,
  historyOpen,
  onHistoryOpenChange,
  downloadOpen,
  onDownloadOpenChange,
  onDownloadConfirm,
  saveState,
  dirtyGuard,
  onRefresh,
}: {
  aggregate: AggregateDetail;
  historyOpen: boolean;
  onHistoryOpenChange: (open: boolean) => void;
  downloadOpen: boolean;
  onDownloadOpenChange: (open: boolean) => void;
  onDownloadConfirm: () => void;
  saveState: ReturnType<typeof useProfileSaveState>;
  dirtyGuard: ReturnType<typeof useDirtyGuard>;
  onRefresh: () => void;
}) {
  return (
    <ProfileEditorDialogs
      aggregate={aggregate}
      historyOpen={historyOpen}
      onHistoryOpenChange={onHistoryOpenChange}
      downloadOpen={downloadOpen}
      onDownloadOpenChange={onDownloadOpenChange}
      conflictOpen={saveState.conflictOpen}
      onConflictOpenChange={saveState.setConflictOpen}
      saving={saveState.saving}
      onRestored={onRefresh}
      onConfirmDownload={() => {
        onDownloadOpenChange(false);
        onDownloadConfirm();
      }}
      onForceSave={() => {
        saveState.setConflictOpen(false);
        // 412 已触发详情刷新；再次保存使用最新 revision，不发送 force。
        void saveState.save();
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
  downloading?: boolean;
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
    downloading = false,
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
        downloading={downloading}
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

function runProfileDownload(
  aggregate: AggregateDetail,
  setDownloading: (value: boolean) => void,
): void {
  setDownloading(true);
  void downloadProfile(aggregate).finally(() => setDownloading(false));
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
  const [downloadOpen, setDownloadOpen] = React.useState(false);
  const [downloading, setDownloading] = React.useState(false);
  const dirtyGuard = useDirtyGuard(draftState.dirty);
  if (!draftState.draft) return null;
  return (
    <div data-testid="page-profile" className="flex flex-col gap-3 pb-20">
      <ProfileEditorHeader
        aggregate={aggregate}
        draft={draftState.draft}
        saving={saveState.saving}
        onHistory={() => setHistoryOpen(true)}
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
        downloading,
      })}
      <ProfileEditorOverlays
        aggregate={aggregate}
        historyOpen={historyOpen}
        onHistoryOpenChange={setHistoryOpen}
        downloadOpen={downloadOpen}
        onDownloadOpenChange={setDownloadOpen}
        onDownloadConfirm={() => runProfileDownload(aggregate, setDownloading)}
        saveState={saveState}
        dirtyGuard={dirtyGuard}
        onRefresh={onRefresh}
      />
    </div>
  );
}
