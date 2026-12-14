import { tableFeatures } from '@tanstack/react-table';

export interface DataTableColumnMeta {
  mobileLabel?: string;
  align?: 'left' | 'right' | 'center';
  hideOnMobile?: boolean;
  className?: string;
  /** 骨架形态：两行（名称）、单行、操作组；仅 isLoading 时使用。 */
  skeleton?: 'two-line' | 'line' | 'actions';
  /** 单行骨架宽度类，例如 `w-14`；默认占满。 */
  skeletonWidth?: string;
}

/** v9 类型槽：列 meta 统一在这里声明，页面列定义直接复用。 */
export const dataTableFeatures = tableFeatures({
  columnMeta: {} as DataTableColumnMeta,
});
