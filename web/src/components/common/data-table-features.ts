import { tableFeatures } from '@tanstack/react-table';

export interface DataTableColumnMeta {
  mobileLabel?: string;
  align?: 'left' | 'right' | 'center';
  hideOnMobile?: boolean;
  className?: string;
}

/** v9 类型槽：列 meta 统一在这里声明，页面列定义直接复用。 */
export const dataTableFeatures = tableFeatures({
  columnMeta: {} as DataTableColumnMeta,
});
