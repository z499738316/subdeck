/*
 * 契约类型骨架（前后端共享）：归属 contracts/openapi.json 与
 * src/http/fastify/contracts 的 registry；批次 3/6/7 填充实际类型。
 * 本文件只允许类型声明，不得有运行期 import、副作用或密钥。
 */
export type ApiContractVersion = string;

export type ApiOperationId = string;

export type ApiPath = `/api/v1${string}`;
