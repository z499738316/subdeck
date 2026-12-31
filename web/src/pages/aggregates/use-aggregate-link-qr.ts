/*
 * 链接二维码状态机：点击（或确认后）请求链接 → 本地编码 → 弹层展示；关闭/卸载/聚合切换即清空。
 * 完整 URL 只存在于 buildQrOutcome() 的局部变量并作为 encodeQr 入参，不进入 state/缓存/storage/日志。
 */
import * as React from 'react';
import type { AggregateLinkRequest } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { encodeQr, QrCapacityError } from '@/lib/qr';
import type { LinkQrState, QrCodeDialogState } from '@/components/common/qr-code-dialog';
import type { Aggregate } from './aggregate-types';

export interface AggregateLinkQrOptions {
  /** 与相邻复制入口相同的链接请求参数（format + 选项 / full / {}）。 */
  request?: AggregateLinkRequest;
  /** 受保护模式；缺省按 `hasAccessToken`。 */
  protected?: boolean;
}

export interface AggregateLinkQrController {
  state: LinkQrState;
  open: boolean;
  loading: boolean;
  disabledReason: string;
  reasonId: string;
  start: () => void;
  retry: () => void;
  close: () => void;
}

const CAPACITY_TITLE = '链接过长，无法生成二维码';
const CAPACITY_MESSAGE = '请改用复制链接，或缩短公开地址后重试。';

interface QrOutcome {
  state: QrCodeDialogState;
  notifyError?: string;
}

/** 请求链接并在本地编码；失败返回固定错误态（不含 URL/token）；不修改任何外部状态。 */
async function buildQrOutcome(
  aggregateId: number,
  request: AggregateLinkRequest,
  protectedMode: boolean,
): Promise<QrOutcome> {
  let response;
  try {
    response = await api.aggregateLink(aggregateId, request);
  } catch (err) {
    const message = errorMessage(err);
    return {
      state: { status: 'error', title: '生成失败', message, retryable: true },
      notifyError: message,
    };
  }
  try {
    const matrix = encodeQr(response.data.url);
    return {
      state: {
        status: 'ready',
        matrix,
        protectedLink: protectedMode || response.data.hasAccessToken === true,
      },
    };
  } catch (err) {
    if (err instanceof QrCapacityError) {
      return {
        state: {
          status: 'error',
          title: CAPACITY_TITLE,
          message: CAPACITY_MESSAGE,
          retryable: false,
        },
      };
    }
    const message = errorMessage(err);
    return {
      state: { status: 'error', title: '生成失败', message, retryable: true },
      notifyError: message,
    };
  }
}

function useMountedRef() {
  const ref = React.useRef(true);
  React.useEffect(() => {
    ref.current = true;
    return () => {
      ref.current = false;
    };
  }, []);
  return ref;
}

export function useAggregateLinkQr(
  aggregate: Aggregate | null | undefined,
  options: AggregateLinkQrOptions = {},
): AggregateLinkQrController {
  const reasonId = React.useId();
  const mountedRef = useMountedRef();
  const seqRef = React.useRef(0);
  const [state, setState] = React.useState<LinkQrState>({ status: 'idle' });
  const protectedMode = options.protected ?? aggregate?.hasAccessToken === true;
  const request = options.request ?? {};
  const requestKey = JSON.stringify(request);

  React.useEffect(() => {
    seqRef.current += 1;
    setState({ status: 'idle' });
  }, [aggregate?.id, requestKey]);

  const run = React.useCallback(async () => {
    if (!aggregate) return;
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    setState({ status: 'loading' });
    const outcome = await buildQrOutcome(aggregate.id, request, protectedMode);
    if (!mountedRef.current || seqRef.current !== seq) return;
    setState(outcome.state);
    if (outcome.notifyError) toast.error('生成链接失败', outcome.notifyError);
  }, [aggregate, mountedRef, protectedMode, request]);

  const start = React.useCallback(() => {
    void run();
  }, [run]);

  const close = React.useCallback(() => {
    seqRef.current += 1;
    setState({ status: 'idle' });
  }, []);

  const loading = state.status === 'loading';
  const disabledReason = !aggregate ? '暂无可显示的链接' : loading ? '正在生成二维码…' : '';
  return {
    state,
    open: state.status !== 'idle',
    loading,
    disabledReason,
    reasonId,
    start,
    retry: start,
    close,
  };
}
