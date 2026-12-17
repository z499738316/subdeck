import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AggregateDetail } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useDirtyGuard } from '@/hooks/use-dirty-guard';
import { useEnumParam } from '@/hooks/use-url-state';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import { TruncationNote } from '@/components/common/truncation-note';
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
  const resources = useQuery({
    queryKey: queryKeys.resourceList({ pageSize: 200 }),
    queryFn: () => api.resources({ pageSize: 200 }),
  });
  const aggregates = useQuery({
    queryKey: queryKeys.aggregatesList({ pageSize: 200 }),
    queryFn: () => api.aggregates({ pageSize: 200 }),
  });
  const subscriptions = useQuery({
    queryKey: [...queryKeys.subscriptions, 'list', { pageSize: 200 }],
    queryFn: () => api.subscriptions({ pageSize: 200 }),
  });
  const subscriptionNames = (subscriptions.data?.data || [])
    .map((item) => String(item.name || ''))
    .filter(Boolean);
  return {
    resources: resources.data?.data || [],
    resourcesTotal: resources.data?.pagination.total ?? null,
    aggregates: (aggregates.data?.data || []).map(toAggregate),
    aggregatesTotal: aggregates.data?.pagination.total ?? null,
    subscriptionNames,
    subscriptionsTotal: subscriptions.data?.pagination.total ?? null,
  };
}

function profileEditorTruncationNotes(data: ReturnType<typeof useProfileEditorData>): string[] {
  const notes: string[] = [];
  if (data.resourcesTotal !== null && data.resourcesTotal > data.resources.length) {
    notes.push(
      `资源列表仅显示前 ${data.resources.length} 个（共 ${data.resourcesTotal} 个），可搜索缩小范围`,
    );
  }
  if (data.aggregatesTotal !== null && data.aggregatesTotal > data.aggregates.length) {
    notes.push(
      `聚合列表仅显示前 ${data.aggregates.length} 个（共 ${data.aggregatesTotal} 个），可搜索缩小范围`,
    );
  }
  if (data.subscriptionsTotal !== null && data.subscriptionsTotal > data.subscriptionNames.length) {
    notes.push(
      `订阅列表仅显示前 ${data.subscriptionNames.length} 个（共 ${data.subscriptionsTotal} 个），可搜索缩小范围`,
    );
  }
  return notes;
}

function ProfileEditorOverlays({
  aggregate,
  historyOpen,
  onHistoryOpenChange,
  draftDirty,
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
  draftDirty: boolean;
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
      draftDirty={draftDirty}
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

function useProfileEditorScreen(aggregate: AggregateDetail) {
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
  return {
    section,
    setSection,
    data,
    draftState,
    saveState,
    historyOpen,
    setHistoryOpen,
    downloadOpen,
    setDownloadOpen,
    downloading,
    setDownloading,
    dirtyGuard,
  };
}

export function ProfileEditorScreen({
  aggregate,
  onRefresh,
}: {
  aggregate: AggregateDetail;
  onRefresh: () => void;
}) {
  const screen = useProfileEditorScreen(aggregate);
  if (!screen.draftState.draft) return null;
  return (
    <div data-testid="page-profile" className="flex flex-col gap-3 pb-20">
      <ProfileEditorHeader
        aggregate={aggregate}
        draft={screen.draftState.draft}
        saving={screen.saveState.saving}
        onHistory={() => screen.setHistoryOpen(true)}
        onPreview={() => screen.setSection('preview')}
        onSave={() => void screen.saveState.save()}
      />
      <ProfileErrors errors={screen.saveState.errors} />
      {profileEditorTruncationNotes(screen.data).map((note) => (
        <TruncationNote key={note} testId="profile-truncated-note">
          {note}
        </TruncationNote>
      ))}
      {profileEditorMain({
        aggregate,
        draft: screen.draftState.draft,
        dirty: screen.draftState.dirty,
        data: screen.data,
        saveState: screen.saveState,
        section: screen.section,
        onSectionChange: screen.setSection,
        onDraft: screen.draftState.patch,
        onConfig: (config) => screen.draftState.patch({ config }),
        onDownload: () => screen.setDownloadOpen(true),
        downloading: screen.downloading,
      })}
      <ProfileEditorOverlays
        aggregate={aggregate}
        historyOpen={screen.historyOpen}
        onHistoryOpenChange={screen.setHistoryOpen}
        draftDirty={screen.draftState.dirty}
        downloadOpen={screen.downloadOpen}
        onDownloadOpenChange={screen.setDownloadOpen}
        onDownloadConfirm={() => runProfileDownload(aggregate, screen.setDownloading)}
        saveState={screen.saveState}
        dirtyGuard={screen.dirtyGuard}
        onRefresh={() => {
          screen.draftState.setDirty(false);
          onRefresh();
        }}
      />
    </div>
  );
}
