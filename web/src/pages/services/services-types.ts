export const FAMILY_NAME_MAX = 60;
export const FAMILY_GROUP_MAX = 40;
export const FAMILY_INTERVAL_MIN = 60;
export const FAMILY_INTERVAL_MAX = 3600;
export const FAMILY_INTERVAL_DEFAULT = 300;
export const STATUS_SLUG_MAX = 56;
export const CLIENT_LABEL_MAX = 20;
export const CHECK_ALL_COOLDOWN_SECONDS = 60;
export const CLIENT_TARGET_TYPE_MAX = 5;

export type FamilyServiceStatus = 'online' | 'auth' | 'error' | 'offline' | 'unknown';

export interface FamilyServiceRow {
  id: number;
  name: string;
  group: string;
  host: string;
  enabled: boolean;
  allowPrivate: boolean;
  intervalSeconds: number;
  lastStatus: FamilyServiceStatus;
  lastElapsedMs: number;
  lastErrorCode: string;
  lastCheckedAt: string;
  updatedAt: string;
}

export interface StatusPageConfig {
  enabled: boolean;
  slug: string;
  hasToken: boolean;
  maskedToken: string;
  publicPath: string;
}

export interface FamilyListData {
  items: FamilyServiceRow[];
  probeEnabled: boolean;
  statusPage: StatusPageConfig;
}

export interface FamilySummary {
  probeEnabled: boolean;
  statusPage: StatusPageConfig;
  overall: string;
  updatedAt: string;
  total: number;
  counts: Record<FamilyServiceStatus | 'disabled', number>;
}

export interface FamilyCheckRow {
  status: FamilyServiceStatus;
  httpStatus: number;
  elapsedMs: number;
  errorCode: string;
  checkedAt: string;
}

export interface ClientTargetType {
  type: string;
  label: string;
  count: number;
}

export interface ClientRow {
  family: string;
  displayName: string;
  confirmed: boolean;
  requestCount: number;
  latestAt: string;
  lastStatus: number;
  statusClass: string;
  targetTypes: ClientTargetType[];
}

export interface ClientStatusData {
  days: number;
  updatedAt: string;
  totalRequests: number;
  entries: ClientRow[];
}

export interface ClientLabelRow {
  family: string;
  defaultLabel: string;
  label: string;
  confirmed: boolean;
  customized: boolean;
}

export interface FamilyFormValues {
  name: string;
  group: string;
  url: string;
  intervalSeconds: string;
  allowPrivate: boolean;
  enabled: boolean;
}

export type FamilyFormField = 'name' | 'group' | 'url' | 'intervalSeconds';
export type FamilyFormErrors = Partial<Record<FamilyFormField, string>>;
