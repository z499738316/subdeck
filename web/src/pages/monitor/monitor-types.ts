import type { FileResult } from '@/lib/api/client';
import type {
  B4HostCreate,
  B4HostInstallCommandResponse,
  B4HostInstallLinkResponse,
  B4HostListResponse,
  B4HostSummary,
  B4HostUpdate,
  B4HostView,
  B4MetricsResponse,
  B4MonitorCreate,
  B4MonitorDetailView,
  B4MonitorHeartbeat,
  B4MonitorListResponse,
  B4MonitorSummary,
  B4MonitorUpdate,
  B4MonitorView,
  B4StatusPageView,
} from '@/lib/contracts/generated';

/** 监控域页面内部别名：与生成契约同源，只补产品语义名，不手写响应字段形状。 */

export type HostItem = B4HostView;
export type HostStatus = B4HostView['status'];
export type HostVirt = NonNullable<B4HostView['last']>['virt'];
export type HostLastSample = NonNullable<B4HostView['last']>;
export type HostLastUpgrade = NonNullable<B4HostView['lastUpgrade']>;
export type HostsSummary = B4HostSummary;
export type HostsResponse = B4HostListResponse;
export type HostMutationInput = B4HostCreate & B4HostUpdate;
export type HostInstallCommand = B4HostInstallCommandResponse['data'];
export type HostInstallLink = B4HostInstallLinkResponse['data'];
export type HostFileDownload = FileResult;

export type MonitorType = B4MonitorView['type'];
export type MonitorStatus = B4MonitorView['status'];
export type MonitorItem = B4MonitorView;
export type MonitorHeartbeat = B4MonitorHeartbeat;
export type MonitorsSummary = B4MonitorSummary;
export type MonitorsResponse = B4MonitorListResponse;
export type MonitorMutationInput = B4MonitorCreate &
  B4MonitorUpdate & { confirmTargetChange?: boolean };
export type MonitorDetailResponse = B4MonitorDetailView;
export type MonitorChartPoint = B4MonitorDetailView['chart'][number];
export type MonitorLastNotification = B4MonitorDetailView['lastNotification'];

export type StatusPageState = B4StatusPageView;

export type MetricsResponse = B4MetricsResponse['data'];
export type MetricsRange = MetricsResponse['range'];
export type MetricsSeries = MetricsResponse['series'][number];
/** 契约的点是 `[ts, value]`；生成类型只声明 number[]，图表模型按二元组收窄。 */
export type MetricsPoint = [number, number];
