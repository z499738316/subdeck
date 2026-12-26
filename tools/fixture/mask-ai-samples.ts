// AI 请求采样表（A6）脱敏：007 白名单列全部保留，名称/模型/request_id 映射。
import { mapKnownNameColumn, mapNameColumn, newOutput, setColumn } from './mask-helpers.ts';
import type { MaskHelperContext, MaskOutput } from './mask-helpers.ts';

type Row = Record<string, unknown>;

type SampleContext = MaskHelperContext & {
  consistency: MaskHelperContext['consistency'] & { requestId(value: unknown): string };
};

export function maskAiRequestSample(row: Row, ctx: SampleContext): MaskOutput {
  const out = newOutput();
  // request_id 三表同一映射（access_logs / audit_logs / ai_request_samples）。
  if (row.request_id) {
    setColumn(row, out, 'request_id', ctx.consistency.requestId(row.request_id), 'M');
  }
  mapKnownNameColumn(row, out, 'aggregate_name', `sample-aggregate:${row.id}`, ctx);
  mapKnownNameColumn(row, out, 'resource_name', `sample-resource:${row.id}`, ctx);
  mapNameColumn(row, out, 'client_model', `sample-client-model:${row.id}`, ctx);
  mapNameColumn(row, out, 'upstream_model', `sample-upstream-model:${row.id}`, ctx);
  return out;
}
