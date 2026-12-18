import { accessTokensApi } from './api/access-tokens';
import { aggregatesApi } from './api/aggregates';
import { authApi } from './api/auth';
import { checksApi } from './api/checks';
import { logsApi } from './api/logs';
import { mcpApi } from './api/mcp';
import { resourcesApi } from './api/resources';
import { monitorApi } from './api/monitor';
import { pluginsApi } from './api/plugins';
import { settingsApi } from './api/settings';

export { setUnauthorizedHandler } from './api/client';

export const api = {
  ...authApi,
  ...accessTokensApi,
  ...resourcesApi,
  ...checksApi,
  ...aggregatesApi,
  ...settingsApi,
  ...mcpApi,
  ...monitorApi,
  ...logsApi,
  ...pluginsApi,
};

export type ApiClient = typeof api;
