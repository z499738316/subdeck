import type { JsonObject } from './common';

export interface AccessLogItem {
  id: number;
  createdAt: string;
  method?: string;
  path?: string;
  status?: number;
  ip?: string;
  userAgent?: string;
  client?: string;
  durationMs?: number;
  [key: string]: unknown;
}

export interface AuditLogItem {
  id: number;
  createdAt: string;
  action: string;
  targetType: string | null;
  targetId: number | null;
  targetName: string | null;
  detail: JsonObject;
  username: string;
  ip: string;
  userAgent: string;
}
