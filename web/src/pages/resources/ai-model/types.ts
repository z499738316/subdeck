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
  /** 有序列表位置（sort ASC, id ASC）；#1 即第一个启用优先。 */
  sort: number;
  createdAt: string;
  lastUsedAt: string;
  cooldownUntil: string;
  cooling: boolean;
  failureCount: number;
  lastErrorCode: string;
}

export interface UpstreamKeysData {
  max: number;
  count: number;
  enabledCount: number;
  items: UpstreamKeyItem[];
}

export interface UpstreamKeyInput {
  name: string;
  key?: string;
  /** 新密钥默认启用；行内 Switch 负责启停。 */
  enabled?: boolean;
}

/** 单密钥测试失败的稳定类别（服务端只回类别/状态码，不含上游文案）。 */
export type UpstreamKeyTestErrorKind =
  '' | 'http_4xx' | 'http_5xx' | 'timeout' | 'network' | 'invalid_response';

/** 单密钥测试结果（AC-09～AC-13）：通过时附带最新密钥行。 */
export interface UpstreamKeyTestResult {
  ok: boolean;
  latencyMs: number;
  status: number;
  errorKind: UpstreamKeyTestErrorKind;
  key: UpstreamKeyItem | null;
}
