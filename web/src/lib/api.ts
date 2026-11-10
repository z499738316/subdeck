import { aggregatesApi } from './api/aggregates';
import { authApi } from './api/auth';
import { checksApi } from './api/checks';
import { logsApi } from './api/logs';
import { mcpApi } from './api/mcp';
import { resourcesApi } from './api/resources';
import { servicesApi } from './api/services';
import { settingsApi } from './api/settings';

export { setUnauthorizedHandler, withQuery } from './api/client';

export const api = {
  ...authApi,
  ...resourcesApi,
  ...checksApi,
  ...aggregatesApi,
  ...settingsApi,
  ...mcpApi,
  ...servicesApi,
  ...logsApi,
};

export type ApiClient = typeof api;
