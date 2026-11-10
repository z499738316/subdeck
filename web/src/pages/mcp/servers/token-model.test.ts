import { describe, expect, it } from 'vitest';
import type { McpToken } from '@/lib/api-types';
import {
  canRotateToken,
  defaultTokenValues,
  isLastActiveToken,
  tokenCreatePayload,
  validateTokenValues,
} from '@/components/mcp/token-model';

function token(id: number, status: string): McpToken {
  return { id, name: `t${id}`, profile: 'readonly', status, createdAt: '' };
}

describe('token model', () => {
  it('detects the last active token for strong confirm', () => {
    expect(isLastActiveToken([token(1, 'active')], token(1, 'active'))).toBe(true);
    expect(isLastActiveToken([token(1, 'active'), token(2, 'active')], token(1, 'active'))).toBe(
      false,
    );
    expect(isLastActiveToken([token(1, 'active'), token(2, 'revoked')], token(2, 'revoked'))).toBe(
      false,
    );
  });

  it('only rotates active tokens', () => {
    expect(canRotateToken(token(1, 'active'))).toBe(true);
    expect(canRotateToken(token(1, 'expired'))).toBe(false);
    expect(canRotateToken(token(1, 'revoked'))).toBe(false);
  });

  it('validates name, rate limit, profile and custom expiry', () => {
    expect(validateTokenValues(defaultTokenValues())).toEqual({ name: 'Token 名称不能为空' });
    const base = { ...defaultTokenValues(), name: 'ci' };
    expect(validateTokenValues(base)).toEqual({});
    expect(validateTokenValues({ ...base, rateLimit: 0 }).rateLimit).toContain('1–600');
    expect(validateTokenValues({ ...base, profile: '' }).profile).toContain('Profile');
    expect(
      validateTokenValues({ ...base, expiryMode: 'custom', customDays: 0 }).customDays,
    ).toContain('1–3650');
  });

  it('builds expiry payloads without leaking other state', () => {
    const base = { ...defaultTokenValues('readonly'), name: ' ci ' };
    expect(tokenCreatePayload(base)).toEqual({
      name: 'ci',
      profile: 'readonly',
      rateLimit: 60,
      expiresInDays: 365,
    });
    expect(tokenCreatePayload({ ...base, expiryMode: 'permanent' })).toEqual({
      name: 'ci',
      profile: 'readonly',
      rateLimit: 60,
      permanent: true,
    });
    expect(tokenCreatePayload({ ...base, expiryMode: 'custom', customDays: 30 })).toMatchObject({
      expiresInDays: 30,
    });
  });
});
