/*
 * 加密口令（R09）：只读注入 env 的 BACKUP_PASSPHRASE；12–128 字符、至少一个非空白、
 * 拒绝控制字符；不 trim。设置页只返回 configured / missing / invalid 三态。
 */
import { PASSPHRASE_ENV, PASSPHRASE_MAX, PASSPHRASE_MIN } from './constants.js';

// eslint-disable-next-line no-control-regex -- 有意拒绝 C0 控制字符与 DEL
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

export type PassphraseInspectionStatus = 'configured' | 'missing' | 'invalid';
export type PassphraseInspection = {
  status: PassphraseInspectionStatus;
  value: string | null;
  reason: string;
};
type EnvLike = { [key: string]: string | undefined };

export function inspectPassphrase(env: EnvLike = process.env): PassphraseInspection {
  const raw = env?.[PASSPHRASE_ENV];
  if (raw === undefined || raw === null || raw === '') {
    return { status: 'missing', value: null, reason: '未配置' };
  }
  const value = String(raw);
  if (value.length < PASSPHRASE_MIN) return { status: 'invalid', value: null, reason: '过短' };
  if (value.length > PASSPHRASE_MAX) return { status: 'invalid', value: null, reason: '过长' };
  if (CONTROL_PATTERN.test(value)) return { status: 'invalid', value: null, reason: '含控制字符' };
  if (!/\S/.test(value)) return { status: 'invalid', value: null, reason: '全为空白' };
  return { status: 'configured', value, reason: '' };
}

export function passphraseStatus(env: EnvLike = process.env): PassphraseInspectionStatus {
  return inspectPassphrase(env).status;
}
