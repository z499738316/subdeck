import type {
  PluginBindingsRequest,
  PluginDetailResponse,
  PluginEnableRequest,
  PluginListResponse,
  PluginOfficialExampleResponse,
  PluginPackageRequest,
  PluginTestRequest,
  PluginTestResponse,
} from '../contracts/generated';
import { request } from './client';

/** 插件管理：列表/官方示例/安装/详情/更新/绑定/启停/卸载/试运行。 */
export const pluginsApi = {
  plugins: (signal?: AbortSignal) => request<PluginListResponse>('pluginsList', { signal }),
  pluginOfficialExample: (signal?: AbortSignal) =>
    request<PluginOfficialExampleResponse>('pluginsOfficialExample', { signal }),
  installPlugin: (input: PluginPackageRequest) =>
    request<PluginDetailResponse>('pluginsInstall', { method: 'POST', body: input }),
  plugin: (id: string, signal?: AbortSignal) =>
    request<PluginDetailResponse>('pluginsGet', { params: { id }, signal }),
  updatePlugin: (id: string, input: PluginPackageRequest) =>
    request<PluginDetailResponse>('pluginsUpdate', { method: 'PUT', params: { id }, body: input }),
  updatePluginBindings: (id: string, input: PluginBindingsRequest) =>
    request<PluginDetailResponse>('pluginsBindingsUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  enablePlugin: (id: string, input: PluginEnableRequest) =>
    request<PluginDetailResponse>('pluginsEnable', {
      method: 'POST',
      params: { id },
      body: input,
    }),
  disablePlugin: (id: string) =>
    request<PluginDetailResponse>('pluginsDisable', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  uninstallPlugin: (id: string) =>
    request<void>('pluginsUninstall', { method: 'DELETE', params: { id } }),
  testPlugin: (id: string, input: PluginTestRequest) =>
    request<PluginTestResponse>('pluginsTest', {
      method: 'POST',
      params: { id },
      body: input,
    }),
};
