/*
 * B3b 分页契约（01 §5.2/§6.5）：page 1–1,000,000、pageSize 1–200、默认 50；
 * 空集合 totalPages = 1、hasMore = false。schema 已做第一层校验，这里再做
 * 服务层兜底，保证任何调用方都拿到同一语义。
 */
import { HttpError } from '../../infra/errors.js';

export const PAGE_MAX = 1_000_000;
export const PAGE_SIZE_MAX = 200;
export const PAGE_SIZE_DEFAULT = 50;

export interface PageQuery {
  page?: unknown;
  pageSize?: unknown;
}

export interface PaginationParams {
  page: number;
  pageSize: number;
  offset: number;
}

export interface PaginationInput {
  page: number;
  pageSize: number;
  total: unknown;
}

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

interface IntegerBounds {
  field: string;
  min: number;
  max: number;
}

function invalid(field: string, message: string): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: `query.${field}`, message }],
  });
}

function readInteger(value: unknown, fallback: number, { field, min, max }: IntegerBounds): number {
  if (value === undefined || value === null || value === '') return fallback;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw invalid(field, `必须是 ${min} 到 ${max} 的整数`);
  }
  return number;
}

/** 解析 page/pageSize；返回 { page, pageSize, offset }。 */
export function readPagination(query: PageQuery = {}): PaginationParams {
  const page = readInteger(query.page, 1, { field: 'page', min: 1, max: PAGE_MAX });
  const pageSize = readInteger(query.pageSize, PAGE_SIZE_DEFAULT, {
    field: 'pageSize',
    min: 1,
    max: PAGE_SIZE_MAX,
  });
  return { page, pageSize, offset: (page - 1) * pageSize };
}

/** 统一分页对象；空集合 totalPages 固定 1。 */
export function paginationOf({ page, pageSize, total }: PaginationInput): PaginationMeta {
  const safeTotal = Math.max(0, Number(total) || 0);
  const totalPages = safeTotal === 0 ? 1 : Math.ceil(safeTotal / pageSize);
  return {
    page,
    pageSize,
    total: safeTotal,
    totalPages,
    hasMore: page * pageSize < safeTotal,
  };
}
