/*
 * MCP 窄端口类型契约（Phase 4 批 7 / F9）：组合根把 b5b MCP 模块的端口注入工作台运行时；
 * 工作台只消费该端口的投影/调用结果，不直读 MCP 表、不引用解密函数或上游实现。
 * 端口投影只含显示/资格判定所需的有界字段（无 URL/host/headers/env/cipher/slug/命令）。
 */

export type ExternalCacheState = 'ready' | 'missing' | 'empty';

export interface ExternalServerProjection {
  serverId: number;
  /** 服务器显示名（未清洗；工作台按 Q-16 清洗 ≤60）。 */
  name: string;
  transport: string;
  enabled: boolean;
  cacheState: ExternalCacheState;
}

export interface ExternalToolProjection {
  /** 缓存清洗后的工具名（授权键 / prefs 键 / 映射输入）。 */
  toolName: string;
  /** 上游实际调用名 originalName || name。 */
  callName: string;
  /** 名称超长截断标记（原始值超过投影上限时置 true → name_invalid）。 */
  identityTruncated: boolean;
  title: string;
  description: string;
  /** 严格布尔注解语义：annotations 为对象且对应字段严格 === true 才为 true。 */
  readOnlyHint: boolean;
  destructiveHint: boolean;
  prefEnabled: boolean;
  /** 满足基础边界时为原始 schema 对象，否则为 null（schema_invalid）。 */
  inputSchema: unknown | null;
  schemaWithinBounds: boolean;
  /** 服务器/开关状态指纹（prefs 行缺失时为 null）。 */
  stateFingerprint: string | null;
}

export interface ExternalServerTools {
  server: ExternalServerProjection;
  tools: ExternalToolProjection[];
}

export interface ExternalCallRequest {
  serverId: number;
  callName: string;
  args: unknown;
  /** min(15s, 资源配置 timeout, 运行剩余预算) 毫秒；端口再与配置 timeout 取小。 */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type ExternalCallFailureCode =
  'timeout' | 'ssrf_blocked' | 'upstream_error' | 'result_blocked';

export type ExternalCallOutcome =
  | { attempted: true; ok: true; result: unknown }
  | { attempted: true; ok: false; code: ExternalCallFailureCode }
  | { attempted: false; ok: false; code: 'unavailable' };

export interface ExternalMcpPort {
  /** 资源层外部服务器（id>0 且 builtin=0，含停用），按 serverId 升序；零外呼/零解密/零写库。 */
  listServers(serverId?: number): ExternalServerProjection[];
  /** 单个资源层外部服务器投影；不存在/内置/聚合返回 null。 */
  getServer(serverId: number): ExternalServerProjection | null;
  /** 指定服务器的缓存工具投影（只读缓存，不刷新不写库）。 */
  listTools(serverId: number): ExternalToolProjection[];
  /** 受控只读调用（端口内解码、强制 allowPrivate=false、配置字面量剥离/复检、固定错误码）。 */
  callTool(request: ExternalCallRequest): Promise<ExternalCallOutcome>;
}
