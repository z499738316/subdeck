/*
 * 虚拟客户端模拟器报告端口与封闭文案表（Phase 4 批 2）：
 * - 报告字符串来源封闭：封闭枚举 ∪ 固定文案表 ∪ 库内目标名（URL/IPv4 归零）；
 * - 端口只接受服务端解析的 path + 封闭凭据形态枚举；请求头由组合根实现按固定常量构造；
 * - 凭据窄端口只在 b3b 域内解密；MCP seam 只接收端点标识。
 */

export interface SimulationAuthSpec {
  kind: 'none' | 'queryToken' | 'bearer' | 'anthropic';
  value?: string;
}

export interface SimulationQueryParam {
  name: string;
  value: string;
}

/** MCP 探针固定请求体（虚拟步骤与组合根 inject 端口共用唯一常量）。 */
export const MCP_PROBE_BODY = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {},
});

export interface SimulationRequestSpec {
  method: 'GET' | 'POST';
  path: string;
  query?: readonly SimulationQueryParam[];
  auth: SimulationAuthSpec;
  body?: string;
  signal: AbortSignal;
}

export interface SimulationResponse {
  status: number;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  body: string;
}

export type SimulationRequestFn = (spec: SimulationRequestSpec) => Promise<SimulationResponse>;

export type AggregateCredentialResult =
  { kind: 'secret'; value: string } | { kind: 'no_keys' } | { kind: 'unavailable' };

export type AggregateCredentialPort = (aggregateId: number) => AggregateCredentialResult;

export interface McpSimulationTargetInput {
  type: 'builtin' | 'server' | 'aggregation';
  id: number;
}

export interface McpSimulationStepError {
  code: string;
  httpStatus: number;
}

export interface McpSimulationOutcome {
  status: 'active' | 'disabled' | 'expired' | 'not_found' | 'invalid';
  name: string;
  path: string;
  credential: 'ok' | 'unavailable' | 'skipped';
  profile: string;
  scopeLimited: boolean;
  initialize?: {
    status: number;
    latencyMs: number;
    ok: boolean;
    protocolVersionOk: boolean;
    error?: McpSimulationStepError;
  };
  toolsList?: {
    status: number;
    latencyMs: number;
    ok: boolean;
    toolCount: number;
    truncated: boolean;
    error?: McpSimulationStepError;
  };
}

export type McpSimulationPort = (
  input: McpSimulationTargetInput,
) => McpSimulationOutcome | Promise<McpSimulationOutcome>;

/** 组合根装配的模拟端口集合：request 晚绑定（Fastify inject），测试可替换为桩。 */
export interface ClientSimulationPorts {
  request: SimulationRequestFn | null;
  credential: AggregateCredentialPort | null;
  mcp: McpSimulationPort | null;
}
