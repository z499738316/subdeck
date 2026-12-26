/*
 * CSV 单元格与行的唯一规则（RFC 4180 + UTF-8 BOM + 公式注入防护）。
 * 引号/逗号/RFC 4180 转义由 csv-stringify 同步 API 负责，本模块只保留
 * 清洗、截断、公式注入前缀与数值格式等业务口径。
 * 操作日志导出与 AI 用量导出共用，避免出现两套转义口径。
 */
import { stringify } from 'csv-stringify/sync';

export const CSV_CELL_MAX = 8000;

// 控制字符（保留制表符，它在公式前缀检查里仍需可见；CR/LF 单独折叠）。
const CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 拒绝控制字符（保留 TAB，见上）

const CSV_ROW_OPTIONS = {
  record_delimiter: '',
  eof: false,
};

/**
 * 对象按 JSON 序列化后仍走同一清洗规则；CR/LF/孤立 CR 折叠为空格。
 * 结果尚未加引号，引号/转义由 csv-stringify 统一处理。
 */
function prepareCell(value: unknown): string {
  let text =
    value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  text = text
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(CONTROL_PATTERN, ' ')
    .slice(0, CSV_CELL_MAX);
  // 电子表格公式注入：以 = + - @ 或制表符/回车开头时前置单引号。
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return text;
}

function stringifyRow(cells: string[]): string {
  return stringify([cells], CSV_ROW_OPTIONS);
}

export function csvCell(value: unknown): string {
  return stringifyRow([prepareCell(value)]);
}

/**
 * 一行 CSV（不含行尾）；调用方统一用 CRLF。
 */
export function csvLine(values: ReadonlyArray<unknown>): string {
  return stringifyRow(values.map(prepareCell));
}

export const CSV_BOM = '﻿';

/**
 * 数值：不缩写、不带千分位；空值留空。
 */
export function csvNumber(value: unknown): string {
  return value === null || value === undefined || value === '' ? '' : String(Number(value));
}

/**
 * 费用/金额：最多 6 位小数并去尾零；空值留空。
 */
export function csvAmount(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const number = Number(value);
  if (!Number.isFinite(number)) return '';
  const text = number.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return text === '-0' ? '0' : text;
}

/**
 * 百分比：1 位小数；空值留空。
 */
export function csvPercent(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(1) : '';
}
