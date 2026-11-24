// 聚合表查询（S6-6b-1 自 src/aggregates.js 搬入）：SQL 经 db 私有子域，本域零 SQL。
import {
  findAggregateRowById,
  findAggregateRowBySlug,
  findAggregateRowBySlugAndKind,
  listAggregateRows,
} from '../../../db.js';
import { rowToAggregate } from './rows.js';

export function listAggregates() {
  return listAggregateRows().map(rowToAggregate);
}

export function findAggregateById(id) {
  return rowToAggregate(findAggregateRowById(id));
}

export function findAggregateBySlug(slug) {
  return rowToAggregate(findAggregateRowBySlug(slug));
}

export function findAggregateBySlugAndKind(slug, kind) {
  return rowToAggregate(findAggregateRowBySlugAndKind(slug, kind));
}
