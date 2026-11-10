export interface FamilyService {
  id: number;
  name: string;
  enabled?: boolean;
  status?: string;
  url?: string;
  [key: string]: unknown;
}

export interface FamilyStatus {
  probeEnabled: boolean;
  statusPage: {
    enabled: boolean;
    slug: string;
    hasToken: boolean;
    maskedToken: string;
    publicPath: string;
  };
  overall: string;
  updatedAt: string;
  counts: {
    online: number;
    auth: number;
    error: number;
    offline: number;
    unknown: number;
    disabled: number;
  };
  total: number;
  services?: FamilyService[];
  [key: string]: unknown;
}

export interface FamilyServicesResponse {
  items: FamilyService[];
  probeEnabled: boolean;
  statusPage: FamilyStatus['statusPage'];
}

export interface ClientStatusEntry {
  id?: string;
  name?: string;
  label?: string;
  requests?: number;
  lastSeenAt?: string;
  [key: string]: unknown;
}

export interface ClientStatus {
  days: number;
  updatedAt: string;
  totalRequests: number;
  entries: ClientStatusEntry[];
}

export interface ClientLabel {
  family: string;
  defaultLabel: string;
  label: string;
  confirmed: boolean;
  customized: boolean;
  [key: string]: unknown;
}

export interface ClientLabelsResponse {
  labels: ClientLabel[];
  [key: string]: unknown;
}

export interface ClientGuide {
  type: string;
  id?: string;
  title?: string;
  [key: string]: unknown;
}
