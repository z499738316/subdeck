import { recordAuditLog } from '../../../logs.js';

export function redactAuditText(value) {
  return String(value ?? '')
    .replace(/([?&](?:token|key|secret|password|access_token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(
      /((?:api[_-]?key|authorization|cookie|token|secret|password)\s*[:=]\s*)[^\s,;]+/gi,
      '$1[REDACTED]',
    )
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]');
}

export function describeArgsForAudit(args) {
  const value = args && typeof args === 'object' ? args : {};
  const summary = {};
  for (const key of ['url', 'query', 'resource_id', 'slug', 'kind', 'type', 'keyword']) {
    if (value[key] !== undefined && value[key] !== null && value[key] !== '') {
      summary[key] = redactAuditText(value[key]).slice(0, 200);
    }
  }
  return { keys: Object.keys(value).slice(0, 12), summary };
}

function auditDetail(ctx, extra = {}) {
  return {
    endpointType: ctx.endpoint.type,
    endpointId: ctx.endpoint.id,
    endpointSlug: ctx.endpoint.slug,
    token: ctx.token.name,
    tokenId: ctx.token.id,
    ...extra,
  };
}

export function auditCall(ctx, detail) {
  recordAuditLog({
    action: 'mcp.call',
    targetType: 'mcp',
    targetId: ctx.endpoint.id,
    targetName: ctx.endpoint.slug,
    detail: auditDetail(ctx, detail),
    username: `mcp:${ctx.token.name}`,
    ip: ctx.ip || '',
    userAgent: ctx.userAgent || '',
  });
}

export function auditDenied(ctx, detail) {
  recordAuditLog({
    action: 'mcp.denied',
    targetType: 'mcp',
    targetId: ctx.endpoint?.id ?? 0,
    targetName: ctx.endpoint?.slug || 'unknown',
    detail: {
      token: ctx.token?.name || '',
      tokenId: ctx.token?.id || 0,
      endpointType: ctx.endpoint?.type || '',
      endpointId: ctx.endpoint?.id ?? 0,
      endpointSlug: ctx.endpoint?.slug || '',
      ...detail,
    },
    username: `mcp:${ctx.token?.name || 'unknown'}`,
    ip: ctx.ip || '',
    userAgent: ctx.userAgent || '',
  });
}

export function auditRateLimited(ctx, detail) {
  recordAuditLog({
    action: 'mcp.rate_limited',
    targetType: 'mcp',
    targetId: ctx.endpoint.id,
    targetName: ctx.endpoint.slug,
    detail: auditDetail(ctx, detail),
    username: `mcp:${ctx.token.name}`,
    ip: ctx.ip || '',
    userAgent: ctx.userAgent || '',
  });
}
