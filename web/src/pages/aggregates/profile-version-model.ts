import type { JsonObject } from '@/pages/aggregates/aggregate-types';
import { asRecord } from './aggregate-model';

export interface VersionMeta {
  id: number;
  versionNo: number;
  createdAt: string;
  sourceLabel: string;
  actor: string;
  contentBytes: number;
  isCurrent: boolean;
  restoredFromVersionNo: number | null;
}

export function toVersion(input: unknown): VersionMeta {
  const value: JsonObject = asRecord(input);
  return {
    id: Number(value.id) || 0,
    versionNo: Number(value.versionNo) || 0,
    createdAt: String(value.createdAt || ''),
    sourceLabel: String(value.sourceLabel || '保存'),
    actor: String(value.actor || ''),
    contentBytes: Number(value.contentBytes) || 0,
    isCurrent: value.isCurrent === true,
    restoredFromVersionNo:
      value.restoredFromVersionNo === null || value.restoredFromVersionNo === undefined
        ? null
        : Number(value.restoredFromVersionNo),
  };
}
