import type {
  PluginHostDetailResponse,
  PluginHostPreview,
  PluginHostPreviewResponse,
} from '@/lib/contracts/generated';
import { api } from '@/lib/api';

export type AddSourceTab = 'git' | 'upload';

export interface AddDialogResult {
  kind: 'closed' | 'config' | 'logs';
  pluginId?: string;
}

export interface PluginAddDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  upgradeId?: string | null;
  onResult: (result: AddDialogResult) => void;
}

export interface GitSourceFields {
  repoUrl: string;
  path?: string;
  ref?: string;
}

export interface PreviewState {
  preview: PluginHostPreview;
  file?: File;
  git?: GitSourceFields;
}

export interface ResultState {
  kind: 'config' | 'logs';
  id: string;
  message?: string;
}

export interface AddDialogState {
  tab: AddSourceTab;
  repoUrl: string;
  repoPath: string;
  refValue: string;
  file: File | null;
  fileError: string | null;
  preview: PreviewState | null;
  ack: boolean;
  backup: boolean;
  result: ResultState | null;
  setTab: (next: AddSourceTab) => void;
  setRepoUrl: (value: string) => void;
  setRepoPath: (value: string) => void;
  setRefValue: (value: string) => void;
  setFile: (next: File | null) => void;
  setFileError: (next: string | null) => void;
  setPreview: (next: PreviewState | null) => void;
  setAck: (value: boolean) => void;
  setBackup: (value: boolean) => void;
  setResult: (next: ResultState | null) => void;
}

interface PreviewSourceInput {
  tab: AddSourceTab;
  file: File | null;
  repoUrl: string;
  repoPath: string;
  refValue: string;
}

interface SubmitSourceInput {
  preview: PreviewState | null;
  repoUrl: string;
  repoPath: string;
  refValue: string;
  backup: boolean;
}

const MAX_PACKAGE = 20 * 1024 * 1024;

export function validateFile(file: File): string | null {
  const name = file.name.toLowerCase();
  if (!(
    name.endsWith('.zip') ||
    name.endsWith('.tar') ||
    name.endsWith('.tar.gz') ||
    name.endsWith('.tgz')
  )) {
    return '仅支持 zip、tar、tar.gz、tgz 插件包';
  }
  if (file.size > MAX_PACKAGE) return '文件超过 20 MiB 上限';
  return null;
}

export function gitFieldsOf(repoUrl: string, repoPath: string, refValue: string): GitSourceFields {
  return {
    repoUrl: repoUrl.trim(),
    ...(repoPath.trim() ? { path: repoPath.trim() } : {}),
    ...(refValue.trim() ? { ref: refValue.trim() } : {}),
  };
}

export async function previewPluginSource(
  values: PreviewSourceInput,
): Promise<PluginHostPreviewResponse> {
  if (values.tab === 'upload') {
    if (!values.file) throw new Error('请选择插件包文件');
    const error = validateFile(values.file);
    if (error) throw new Error(error);
    return api.previewExtensionPluginUpload(values.file);
  }
  return api.previewExtensionPluginGit({
    sourceKind: 'git',
    ...gitFieldsOf(values.repoUrl, values.repoPath, values.refValue),
  });
}

function submitUpgrade(
  targetId: string,
  upgradeId: string | null | undefined,
  values: SubmitSourceInput,
  current: PreviewState,
): Promise<PluginHostDetailResponse> {
  if (current.preview.action !== 'upgrade' && !upgradeId) throw new Error('预览结果不允许升级');
  if (current.file && current.preview.sourceKind === 'upload') {
    return api.upgradePluginHostUpload(targetId, current.file, {
      sourceKind: 'upload',
      expectedSha256: current.preview.archiveSha256 || undefined,
      acknowledgeRisk: true,
      acknowledgePermissions: current.preview.permissionAdded.hasAdded,
      preUpgradeBackup: current.preview.needsMigrate ? true : values.backup,
    });
  }
  const git = current.git || gitFieldsOf(values.repoUrl, values.repoPath, values.refValue);
  return api.upgradePluginHostGit(targetId, {
    sourceKind: 'git',
    repoUrl: git.repoUrl,
    ...(git.path ? { path: git.path } : {}),
    ...(git.ref ? { ref: git.ref } : {}),
    ...(current.preview.resolvedCommit ? { expectedCommit: current.preview.resolvedCommit } : {}),
    acknowledgeRisk: true,
    acknowledgePermissions: current.preview.permissionAdded.hasAdded,
    preUpgradeBackup: current.preview.needsMigrate ? true : values.backup,
  });
}

function submitInstall(
  values: SubmitSourceInput,
  current: PreviewState,
): Promise<PluginHostDetailResponse> {
  if (current.file && current.preview.sourceKind === 'upload') {
    return api.installExtensionPluginUpload(current.file, {
      sourceKind: 'upload',
      expectedSha256: current.preview.archiveSha256 || undefined,
      acknowledgeRisk: true,
    });
  }
  const git = current.git || { repoUrl: values.repoUrl.trim() };
  return api.installExtensionPluginGit({
    sourceKind: 'git',
    repoUrl: git.repoUrl,
    ...(git.path ? { path: git.path } : {}),
    ...(git.ref ? { ref: git.ref } : {}),
    ...(current.preview.resolvedCommit ? { expectedCommit: current.preview.resolvedCommit } : {}),
    acknowledgeRisk: true,
  });
}

export async function submitPluginAdd(
  values: SubmitSourceInput,
  upgradeId?: string | null,
): Promise<PluginHostDetailResponse> {
  const current = values.preview;
  if (!current) throw new Error('请先预览插件');
  const targetId =
    upgradeId || (current.preview.action === 'upgrade' ? current.preview.existing?.id : null);
  if (targetId) return submitUpgrade(targetId, upgradeId, values, current);
  return submitInstall(values, current);
}
