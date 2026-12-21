import type {
  PluginHostCheckUpdatesRequest,
  PluginHostCheckUpdatesResponse,
  PluginHostConfigRequest,
  PluginHostConfigResponse,
  PluginHostDetailResponse,
  PluginHostDisplayNameRequest,
  PluginHostListResponse,
  PluginHostLogsResponse,
  PluginHostPreviewRequest,
  PluginHostPreviewResponse,
  PluginHostRollbackRequest,
  PluginHostSettingsRequest,
  PluginHostTokenResponse,
  PluginHostUninstallRequest,
  PluginHostUpgradeRequest,
} from '../contracts/generated';
import { request, requestFile, requestMultipart } from './client';

export interface UploadSourceFields {
  sourceKind: 'upload';
  expectedSha256?: string;
  acknowledgeRisk?: boolean;
  acknowledgePermissions?: boolean;
  preUpgradeBackup?: boolean;
  sha256?: string;
}

function formOf(fields: Record<string, string | boolean | undefined>, file: File): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) form.append(key, typeof value === 'boolean' ? String(value) : value);
  }
  form.append('package', file);
  return form;
}

export const extensionsPluginsApi = {
  extensionsPlugins: (signal?: AbortSignal) =>
    request<PluginHostListResponse>('pluginHostList', { signal }),
  extensionPlugin: (id: string, signal?: AbortSignal) =>
    request<PluginHostDetailResponse>('pluginHostGet', { params: { id }, signal }),
  previewExtensionPluginGit: (input: PluginHostPreviewRequest) =>
    request<PluginHostPreviewResponse>('pluginHostPreview', { method: 'POST', body: input }),
  previewExtensionPluginUpload: (
    file: File,
    fields: UploadSourceFields = { sourceKind: 'upload' },
  ) =>
    requestMultipart<PluginHostPreviewResponse>(
      'pluginHostPreview',
      formOf({ sourceKind: fields.sourceKind, sha256: fields.sha256 }, file),
      { timeoutMs: 60_000 },
    ),
  installExtensionPluginGit: (input: Record<string, unknown>) =>
    request<PluginHostDetailResponse>('pluginHostInstall', {
      method: 'POST',
      body: input,
      timeoutMs: 240_000,
    }),
  installExtensionPluginUpload: (file: File, fields: UploadSourceFields) =>
    requestMultipart<PluginHostDetailResponse>(
      'pluginHostInstall',
      formOf(
        {
          sourceKind: 'upload',
          expectedSha256: fields.expectedSha256,
          acknowledgeRisk: fields.acknowledgeRisk,
        },
        file,
      ),
      { timeoutMs: 240_000 },
    ),
  checkPluginUpdates: (input: PluginHostCheckUpdatesRequest = {}) =>
    request<PluginHostCheckUpdatesResponse>('pluginHostCheckUpdates', {
      method: 'POST',
      body: input,
      timeoutMs: 60_000,
    }),
  startPluginHost: (id: string) =>
    request<PluginHostDetailResponse>('pluginHostStart', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  stopPluginHost: (id: string) =>
    request<PluginHostDetailResponse>('pluginHostStop', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  restartPluginHost: (id: string) =>
    request<PluginHostDetailResponse>('pluginHostRestart', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  enablePluginHost: (id: string) =>
    request<PluginHostDetailResponse>('pluginHostEnable', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  disablePluginHost: (id: string) =>
    request<PluginHostDetailResponse>('pluginHostDisable', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  pluginHostConfig: (id: string, signal?: AbortSignal) =>
    request<PluginHostConfigResponse>('pluginHostConfigGet', { params: { id }, signal }),
  savePluginHostConfig: (id: string, input: PluginHostConfigRequest) =>
    request<PluginHostConfigResponse>('pluginHostConfigUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
      timeoutMs: 60_000,
    }),
  upgradePluginHostGit: (id: string, input: PluginHostUpgradeRequest) =>
    request<PluginHostDetailResponse>('pluginHostUpgrade', {
      method: 'POST',
      params: { id },
      body: input,
      timeoutMs: 240_000,
    }),
  upgradePluginHostUpload: (id: string, file: File, fields: UploadSourceFields) =>
    requestMultipart<PluginHostDetailResponse>(
      'pluginHostUpgrade',
      formOf(
        {
          sourceKind: 'upload',
          expectedSha256: fields.expectedSha256,
          acknowledgeRisk: fields.acknowledgeRisk,
          acknowledgePermissions: fields.acknowledgePermissions,
          preUpgradeBackup: fields.preUpgradeBackup,
        },
        file,
      ),
      { params: { id }, timeoutMs: 240_000 },
    ),
  rollbackPluginHost: (id: string, input: PluginHostRollbackRequest) =>
    request<PluginHostDetailResponse>('pluginHostRollback', {
      method: 'POST',
      params: { id },
      body: input,
      timeoutMs: 60_000,
    }),
  updatePluginHostSettings: (id: string, input: PluginHostSettingsRequest) =>
    request<PluginHostDetailResponse>('pluginHostSettingsUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  updatePluginHostDisplayName: (id: string, input: PluginHostDisplayNameRequest) =>
    request<PluginHostDetailResponse>('pluginHostDisplayNameUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  uninstallPluginHost: (id: string, input: PluginHostUninstallRequest) =>
    request<void>('pluginHostUninstall', {
      method: 'DELETE',
      params: { id },
      body: input,
      timeoutMs: 60_000,
    }),
  pluginHostLogs: (
    id: string,
    query: { level?: string; limit?: number; before?: string } = {},
    signal?: AbortSignal,
  ) =>
    request<PluginHostLogsResponse>('pluginHostLogs', {
      params: { id },
      query: {
        ...(query.level ? { level: query.level } : {}),
        ...(query.limit ? { limit: query.limit } : {}),
        ...(query.before ? { before: query.before } : {}),
      },
      signal,
    }),
  downloadPluginHostLogs: (id: string) =>
    requestFile('pluginHostLogsDownload', { params: { id } }, `${id}-logs.txt`),
  pluginHostUiToken: (id: string) =>
    request<PluginHostTokenResponse>('pluginHostUiToken', { params: { id } }),
};
