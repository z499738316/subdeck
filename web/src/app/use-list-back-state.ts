import { useLocation } from 'react-router-dom';

export interface ListBackState {
  from: { pathname: string; search: string };
}

/**
 * 列表页「编辑/管理」链接写入的来路 state（02-ui §4.2）。
 * 只存当前列表 location 的 pathname + search，不含任何密钥、地址或滚动参数。
 */
export function useListBackState(): ListBackState {
  const location = useLocation();
  return { from: { pathname: location.pathname, search: location.search } };
}
