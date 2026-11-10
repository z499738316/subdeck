export interface TestEndpointResult {
  type?: string;
  label?: string;
  status?: number;
  latencyMs?: number;
  error?: string;
  errorCode?: string;
  [key: string]: unknown;
}

export interface TestAudioError {
  code?: string;
  [key: string]: unknown;
}

export interface TestResultPayload {
  ok?: boolean;
  protocol?: string;
  model?: string;
  latencyMs?: number;
  status?: number;
  results?: TestEndpointResult[];
  audio?: string;
  audioContentType?: string;
  audioBytes?: number;
  audioError?: TestAudioError;
  [key: string]: unknown;
}

export interface TestResponse {
  result: TestResultPayload;
  warnings?: string[];
}

export interface UpstreamKeyItem {
  id: number | string;
  name: string;
  mask: string;
  enabled: boolean;
  weight: number;
  isDefault: boolean;
  createdAt: string;
  lastUsedAt: string;
  cooldownUntil: string;
  cooling: boolean;
  failureCount: number;
  lastErrorCode: string;
  set?: boolean;
}

export interface UpstreamKeysData {
  strategy: 'rotate' | 'first';
  max: number;
  count: number;
  defaultKey: UpstreamKeyItem;
  items: UpstreamKeyItem[];
}

export interface UpstreamKeyInput {
  name: string;
  key?: string;
  weight: number;
  enabled: boolean;
}
