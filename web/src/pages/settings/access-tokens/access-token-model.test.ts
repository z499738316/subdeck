import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/errors';
import {
  activeCountOf,
  createErrorMessage,
  purgeDescription,
  purgeErrorMessage,
  revokeDescription,
  serverFieldErrors,
  statusLabel,
  toCreateInput,
  tokenStatusOf,
  validateExpiresDays,
  validateTokenName,
} from './access-token-model';
import type { PatTokenView } from '@/lib/contracts/generated';

const BASE: PatTokenView = {
  id: 1,
  name: 'CI',
  permission: 'readonly',
  mask: 'pat_****',
  status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z',
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
};

describe('访问令牌模型：输入校验', () => {
  it('名称校验：trim、1–40 字符、控制字符', () => {
    expect(validateTokenName('  CI  ')).toBeNull();
    expect(validateTokenName('')).toBe('名称不能为空');
    expect(validateTokenName('   ')).toBe('名称不能为空');
    expect(validateTokenName('好'.repeat(40))).toBeNull();
    expect(validateTokenName('好'.repeat(41))).toBe('名称需为 1–40 个字符');
    expect(validateTokenName('bad\u0007name')).toBe('名称不能包含控制字符');
  });

  it('过期天数：只接受 1–365 整数', () => {
    expect(validateExpiresDays('1')).toBeNull();
    expect(validateExpiresDays('365')).toBeNull();
    for (const value of ['', '0', '-1', '366', '1.5', '1e2']) {
      expect(validateExpiresDays(value)).toBe('有效天数需为 1–365 的整数');
    }
  });
});

describe('访问令牌模型：状态与提交', () => {
  it('状态推导 revoked > expired > active，并统计未吊销数量', () => {
    const now = Date.parse('2026-01-10T00:00:00.000Z');
    const active = { ...BASE, id: 1 };
    const expired = { ...BASE, id: 2, expiresAt: '2026-01-09T00:00:00.000Z' };
    const revoked = {
      ...BASE,
      id: 3,
      expiresAt: '2026-01-09T00:00:00.000Z',
      revokedAt: '2026-01-08T00:00:00.000Z',
    };
    expect(tokenStatusOf(active, now)).toBe('active');
    expect(tokenStatusOf(expired, now)).toBe('expired');
    expect(tokenStatusOf(revoked, now)).toBe('revoked');
    expect(statusLabel(expired)).toBe('已过期');
    expect(activeCountOf([active, expired, revoked])).toBe(2);
  });

  it('吊销文案区分有效与已过期', () => {
    expect(revokeDescription(BASE)).toContain('立即收到 401');
    expect(revokeDescription({ ...BASE, expiresAt: '2020-01-01T00:00:00.000Z' })).toContain(
      '释放 1 个未吊销名额',
    );
  });

  it('表单转换：trim 名称、关闭过期提交 null、开启提交整数', () => {
    const base = {
      name: '  CI  ',
      permission: 'readonly' as const,
      expiresEnabled: false,
      expiresInDays: '30',
    };
    expect(toCreateInput(base)).toEqual({
      name: 'CI',
      permission: 'readonly',
      expiresInDays: null,
    });
    expect(toCreateInput({ ...base, expiresEnabled: true })).toEqual({
      name: 'CI',
      permission: 'readonly',
      expiresInDays: 30,
    });
  });
});

describe('访问令牌模型：服务端错误映射', () => {
  it('服务端字段错误与 409/422 文案', () => {
    const error = new ApiError({
      message: '名称与未吊销的令牌重复',
      status: 409,
      code: 'conflict',
      fieldErrors: [{ path: 'body.name', message: '名称与未吊销的令牌重复' }],
    });
    expect(serverFieldErrors(error)).toEqual({ name: '名称与未吊销的令牌重复' });
    expect(createErrorMessage(error)).toBe('名称与未吊销的令牌重复');
    const limit = new ApiError({
      message: '令牌上限 50 枚；吊销不用的令牌后再新建。',
      status: 422,
      code: 'validation_failed',
    });
    expect(createErrorMessage(limit)).toContain('令牌上限 50 枚');
  });
});

describe('访问令牌模型：删除文案与错误', () => {
  it('purgeDescription 含名称/权限/永久移除/不可恢复/操作日志保留', () => {
    expect(purgeDescription(BASE)).toBe(
      '令牌「CI」· 只读。记录将从列表永久移除，不可恢复；操作日志保留。',
    );
    expect(purgeDescription({ ...BASE, name: '自动化', permission: 'readwrite' })).toBe(
      '令牌「自动化」· 读写。记录将从列表永久移除，不可恢复；操作日志保留。',
    );
  });

  it('purgeErrorMessage：404/409 固定文案，其他走通用错误', () => {
    expect(
      purgeErrorMessage(new ApiError({ message: '资源不存在', status: 404, code: 'not_found' })),
    ).toBe('令牌不存在，列表可能已更新');
    expect(
      purgeErrorMessage(
        new ApiError({ message: '仅吊销状态的令牌可删除', status: 409, code: 'conflict' }),
      ),
    ).toBe('仅吊销状态的令牌可删除');
    expect(purgeErrorMessage(new ApiError({ message: '网络错误', status: 0 }))).toBe('网络错误');
  });
});
