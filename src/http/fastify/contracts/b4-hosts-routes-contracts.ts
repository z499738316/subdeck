/* 3.0-B4 hosts 管理路由 registry（与运行期路由同源；不含 schema 定义）。 */

const ID_PATH = '/:id';

const COMMON_ERRORS = [401, 403, 405, 413, 415, 422, 500];

type RouteContract = {
  method: string;
  path: string;
  operationId: string;
  summary: string;
  query?: string;
  params?: string;
  body?: string;
  success: { status: number; schema?: string | null; contentType?: string };
  errors: number[];
};

export const ROUTES: RouteContract[] = [
  {
    method: 'GET',
    path: '/api/v1/hosts',
    operationId: 'hostsList',
    summary: '主机列表（分页 + 搜索/筛选/排序 + 汇总）',
    query: 'B4HostListQuery',
    success: { status: 200, schema: 'B4HostListResponse' },
    errors: COMMON_ERRORS,
  },
  {
    method: 'POST',
    path: '/api/v1/hosts',
    operationId: 'hostsCreate',
    summary: '创建主机',
    query: 'EmptyQuery',
    body: 'B4HostCreate',
    success: { status: 201, schema: 'B4HostResponse' },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500, 503],
  },
  {
    method: 'GET',
    path: `/api/v1/hosts${ID_PATH}`,
    operationId: 'hostsGet',
    summary: '主机详情',
    query: 'EmptyQuery',
    params: 'B4IdParams',
    success: { status: 200, schema: 'B4HostResponse' },
    errors: COMMON_ERRORS,
  },
  {
    method: 'PUT',
    path: `/api/v1/hosts${ID_PATH}`,
    operationId: 'hostsUpdate',
    summary: '更新主机',
    query: 'EmptyQuery',
    params: 'B4IdParams',
    body: 'B4HostUpdate',
    success: { status: 200, schema: 'B4HostResponse' },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'DELETE',
    path: `/api/v1/hosts${ID_PATH}`,
    operationId: 'hostsDelete',
    summary: '删除主机（confirmName）',
    query: 'B4HostDeleteQuery',
    params: 'B4IdParams',
    success: { status: 204, schema: null },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'POST',
    path: `/api/v1/hosts${ID_PATH}/actions/rotate-token`,
    operationId: 'hostsRotateToken',
    summary: '轮换主机 token',
    query: 'EmptyQuery',
    params: 'B4IdParams',
    body: 'EmptyBody',
    success: { status: 200, schema: 'B4HostRotateResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500, 503],
  },
  {
    method: 'POST',
    path: `/api/v1/hosts${ID_PATH}/secrets/token/reveal`,
    operationId: 'hostsRevealToken',
    summary: '读取主机 token 明文（审计 + no-store）',
    query: 'EmptyQuery',
    params: 'B4IdParams',
    body: 'EmptyBody',
    success: { status: 200, schema: 'B4HostTokenRevealResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500, 503],
  },
  {
    method: 'POST',
    path: `/api/v1/hosts${ID_PATH}/actions/install-command`,
    operationId: 'hostsInstallCommand',
    summary: '生成主机安装命令',
    query: 'EmptyQuery',
    params: 'B4IdParams',
    body: 'B4HostInstallCommandRequest',
    success: { status: 200, schema: 'B4HostInstallCommandResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500, 503],
  },
  {
    method: 'POST',
    path: `/api/v1/hosts${ID_PATH}/actions/install-link`,
    operationId: 'hostsInstallLink',
    summary: '生成一次性安装短链',
    query: 'EmptyQuery',
    params: 'B4IdParams',
    body: 'B4HostInstallCommandRequest',
    success: { status: 200, schema: 'B4HostInstallLinkResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500, 503],
  },
  {
    method: 'GET',
    path: `/api/v1/hosts${ID_PATH}/install-script`,
    operationId: 'hostsInstallScript',
    summary: '下载主机安装脚本',
    query: 'EmptyQuery',
    params: 'B4IdParams',
    success: { status: 200, contentType: 'text/x-shellscript', schema: null },
    errors: [401, 403, 405, 422, 429, 500, 503],
  },
  {
    method: 'GET',
    path: `/api/v1/hosts${ID_PATH}/offline-package`,
    operationId: 'hostsOfflinePackage',
    summary: '下载主机离线安装包',
    query: 'EmptyQuery',
    params: 'B4IdParams',
    success: { status: 200, contentType: 'application/gzip', schema: null },
    errors: [401, 403, 405, 422, 429, 500, 503],
  },
  {
    method: 'GET',
    path: `/api/v1/hosts${ID_PATH}/metrics`,
    operationId: 'hostsMetrics',
    summary: '主机长期指标',
    query: 'B4MetricsQuery',
    params: 'B4IdParams',
    success: { status: 200, schema: 'B4MetricsResponse' },
    errors: [401, 403, 405, 422, 500, 503],
  },
];
