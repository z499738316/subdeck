/*
 * 工具层依赖端口（Phase 1 批次 2，T7-06）：
 * - 只声明工具实际用到的只读方法；执行器只拿到自己需要的端口，
 *   不暴露原始 db、通用设置读取或解密函数（db 仅用于能力行查询与
 *   声明为仓储只读函数的执行器：资源、本地订阅登记、访问汇总）。
 * - 组合根从已构建的域服务注入（结构最小接口，运行期同一实例）：
 *   aggregates ← b3b.aggregates、hosts ← b4.hosts、monitors ← b4.monitors、
 *   checkRuns ← b3c.checkRuns、logs ← b3a.logsQueryService、traffic ← b3a.trafficStatsService。
 * - 维护窗口 / 状态页事件 / AI 用量在分发器内以 db 直读工厂构造（工厂本身只依赖 db）。
 */
import type { PlatformDatabase } from '../../../types/db.js';

export interface AggregatesToolPort {
  list(query?: Record<string, unknown>): unknown;
  get(id: unknown): unknown;
}

export interface HostsToolPort {
  list(query: Record<string, unknown>): unknown;
}

export interface MonitorsToolPort {
  list(query: Record<string, unknown>): unknown;
}

export interface CheckRunsToolPort {
  list(query?: Record<string, unknown>): unknown;
}

export interface LogsToolPort {
  listAuditLogs(options?: Record<string, unknown>): unknown;
  getAccessLogAttribution(id: unknown): unknown;
}

export interface TrafficToolPort {
  computeTrafficStats(query?: Record<string, unknown>): unknown;
}

/**
 * 组合根注入端口：六个域服务端口可选（未接线的工具在分发时按
 * not_dispatchable 失败关闭，不影响其余工具）；组合根按 RuntimeServices
 * 同一实例接线：aggregates ← b3b.aggregates、hosts ← b4.hosts、
 * monitors ← b4.monitors、checkRuns ← b3c.checkRuns、logs ← b3a.logsQueryService、
 * traffic ← b3a.trafficStatsService。
 */
import type { WriteToolPort } from './dispatcher.js';
import type { ToolDispatchInput } from './types.js';
import type { ConfigHistoryPort } from '../forensics/config-types.js';
import type { ClientSimulationPorts } from '../forensics/client-simulation-types.js';
import type { ChaosDrillPorts } from '../forensics/chaos-types.js';
import type { NotificationChannelsPort } from '../forensics/notification-channels.js';

export interface ToolDispatcherDeps {
  db: PlatformDatabase;
  aggregates?: AggregatesToolPort;
  hosts?: HostsToolPort;
  monitors?: MonitorsToolPort;
  checkRuns?: CheckRunsToolPort;
  logs?: LogsToolPort;
  traffic?: TrafficToolPort;
  /** 时钟 seam（默认 Date.now），测试可注入。 */
  clock?: () => number;
  /** 知识检索执行器（批次 3）：返回 { ready, message, hits }；未注入时该工具 not_dispatchable。 */
  knowledgeSearch?: (query: string) => unknown;
  /** 写 / 删除能力的提案端口（批次 3）；未注入时写能力失败关闭（T11-01-2）。 */
  writeTools?: WriteToolPort;
  /** 配置版本历史端口（Phase 4 批 1）：资源 diff 经 b3b 资源服务解密，工作台不读密文。 */
  configHistory?: ConfigHistoryPort;
  /** 虚拟客户端模拟端口（Phase 4 批 2）：组合根装配，请求端口晚绑定。 */
  clientSimulation?: ClientSimulationPorts;
  /** 混沌自检端口（Phase 4 批 3）：组合根装配；缺失时按 sandbox_unavailable 失败关闭。 */
  chaosDrill?: ChaosDrillPorts;
  /** 通知渠道窄投影端口（Phase 4 批 6）：解密封装在通知模块，组合根注入。 */
  notificationChannels?: NotificationChannelsPort;
  /** 外部 MCP 分发端口（Phase 4 批 7）：组合根注入外部服务；缺失时 ext_* 失败关闭。 */
  externalMcp?: { dispatch(input: ToolDispatchInput): Promise<unknown> };
}
