/* 3.0-B4 hosts 管理路由 registry（与运行期路由同源；不含 schema 定义）。 */
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
} from '../../../modules/ai-workbench/tools/schemas.js';

const ID_PATH = '/:id';

const COMMON_ERRORS = [401, 403, 405, 413, 415, 422, 500];

/** 首批 AI 能力声明常量在本文件导出，契约条目与路由 config 共用同一份。 */
const READ_ONLY_REASON = '只读业务查询：不含凭据与出站地址，出参经白名单投影后开放';

type AiCapability = {
  tool: string;
  description: string;
  risk: 'read';
  inputSchema: Record<string, unknown>;
};
type AiDeclEntry = { ai: AiCapability; aiReason: string };
export const HOSTS_AI_DECLS: Record<'hostsList', AiDeclEntry> = {
  hostsList: {
    ai: {
      tool: 'list_hosts',
      description: TOOL_DESCRIPTIONS.list_hosts,
      risk: 'read',
      inputSchema: TOOL_INPUT_SCHEMAS.list_hosts,
    },
    aiReason: READ_ONLY_REASON,
  },
};

type RouteContractAi = {
  tool: string;
  description: string;
  risk: string;
  inputSchema?: Record<string, unknown>;
};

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
  /** 认证声明镜像：仅公开认证端点显式 false（对应路由 config.auth === false）。 */
  auth?: boolean;
  ai?: boolean | RouteContractAi;
  aiReason?: string;
};

export const ROUTES: RouteContract[] = [
  {
    method: 'GET',
    path: '/api/v1/hosts',
    operationId: 'hostsList',
    ai: HOSTS_AI_DECLS.hostsList.ai,
    aiReason: HOSTS_AI_DECLS.hostsList.aiReason,
    summary: '主机列表（分页 + 搜索/筛选/排序 + 汇总）',
    query: 'B4HostListQuery',
    success: { status: 200, schema: 'B4HostListResponse' },
    errors: COMMON_ERRORS,
  },
  {
    method: 'POST',
    path: '/api/v1/hosts',
    operationId: 'hostsCreate',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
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
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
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
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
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
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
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
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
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
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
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
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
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
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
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
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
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
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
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
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '主机长期指标',
    query: 'B4MetricsQuery',
    params: 'B4IdParams',
    success: { status: 200, schema: 'B4MetricsResponse' },
    errors: [401, 403, 405, 422, 500, 503],
  },
];
