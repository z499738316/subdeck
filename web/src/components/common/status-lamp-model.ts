import type { LampStatus } from './status-lamp';

export function statusFromString(value: string | null | undefined): LampStatus {
  if (!value) return 'idle';
  if (
    ['ok', 'on', 'online', 'success', 'passed', 'enable', 'enabled', 'healthy', 'green'].includes(
      value,
    )
  )
    return 'ok';
  if (['warn', 'warning', 'attention', 'suspect', 'cooling', 'expired'].includes(value))
    return 'warn';
  if (['error', 'offline', 'failed', 'fail', 'disabled', 'revoked', 'red'].includes(value))
    return 'error';
  if (['running', 'busy', 'checking', 'pending', 'unknown', 'unchecked'].includes(value))
    return 'busy';
  return 'idle';
}
