import { describe, expect, it } from 'vitest';
import type { McpToken } from '@/components/mcp/types';
import {
  canRotateToken,
  defaultTokenValues,
  isLastActiveToken,
  isLastActiveTokenFromSummary,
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

  it('decides the last active token from the full server summary', () => {
    expect(isLastActiveTokenFromSummary({ active: 1 }, token(1, 'active'))).toBe(true);
    expect(isLastActiveTokenFromSummary({ active: 2 }, token(1, 'active'))).toBe(false);
    expect(isLastActiveTokenFromSummary({ active: 1 }, token(1, 'revoked'))).toBe(false);
    expect(isLastActiveTokenFromSummary(undefined, token(1, 'active'))).toBe(false);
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

describe('external token scope', () => {
  it('defaults to all enabled tools without a profile', () => {
    const values = { ...defaultTokenValues('readonly'), name: 'ex' };
    expect(values.scopeMode).toBe('all');
    expect(tokenCreatePayload(values, { builtin: false })).toEqual({
      name: 'ex',
      rateLimit: 60,
      expiresInDays: 365,
    });
    expect(validateTokenValues(values, { builtin: false })).toEqual({});
  });

  it('sends a deduped toolScope for custom mode only', () => {
    const values = {
      ...defaultTokenValues(),
      name: 'ex',
      scopeMode: 'custom' as const,
      selectedTools: ['b', 'a', 'b'],
    };
    expect(tokenCreatePayload(values, { builtin: false })).toEqual({
      name: 'ex',
      rateLimit: 60,
      expiresInDays: 365,
      toolScope: ['b', 'a'],
    });
    expect(
      tokenCreatePayload({ ...values, scopeMode: 'all' }, { builtin: false }),
    ).not.toHaveProperty('toolScope');
  });

  it('requires at least one selected tool and rejects stale selections', () => {
    const base = {
      ...defaultTokenValues(),
      name: 'ex',
      scopeMode: 'custom' as const,
    };
    expect(validateTokenValues({ ...base, selectedTools: [] }, { builtin: false }).toolScope).toBe(
      '请至少选择 1 个工具',
    );
    expect(
      validateTokenValues(
        { ...base, selectedTools: ['a', 'stale'] },
        { builtin: false, enabledToolNames: ['a', 'b'] },
      ).toolScope,
    ).toBe('所选工具中有 1 个已不再启用，请重新选择');
    expect(
      validateTokenValues(
        { ...base, selectedTools: ['a'] },
        { builtin: false, enabledToolNames: ['a'] },
      ),
    ).toEqual({});
  });

  it('keeps builtin validation and payload behavior unchanged', () => {
    const values = { ...defaultTokenValues('readonly'), name: 'ci' };
    expect(validateTokenValues(values)).toEqual({});
    expect(validateTokenValues({ ...values, profile: '' }).profile).toBe('请选择 Profile');
    expect(tokenCreatePayload(values)).toMatchObject({ profile: 'readonly' });
  });
});
