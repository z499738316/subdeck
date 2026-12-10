/*
 * 全局安全头常量（单一来源）：http 层与 3.0 外部面共用，避免模块反向依赖 http。
 */
export const PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()';

export const HSTS_VALUE = 'max-age=15552000';
