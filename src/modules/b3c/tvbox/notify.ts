/*
 * TVBox 体检批次通知（3.0 注入版）：阈值/文案逐字对齐 2.x tvbox-checks。
 * 仅在批次正常 finish 且非 cancelled/timedOut/capReached 时调用；只在命中
 * 大面积疑似失效阈值时派发（默认 24h 去重），派发异常不影响体检结果。
 */
import { clampText } from './constants.js';

const SUSPECT_MIN_RESOLVED = 5;
const SUSPECT_RATIO = 0.3;

export function shouldNotifyTvboxRun({
  passed = 0,
  suspect = 0,
}: { passed?: unknown; suspect?: unknown } = {}): boolean {
  const resolved = Number(passed) + Number(suspect);
  if (resolved < SUSPECT_MIN_RESOLVED) return false;
  return Number(suspect) / resolved >= SUSPECT_RATIO;
}

export function buildTvboxNotification({
  checked,
  passed,
  suspect,
  resourceNames = [],
}: {
  checked?: unknown;
  passed?: unknown;
  suspect?: unknown;
  resourceNames?: unknown[];
}) {
  const resolved = Number(passed) + Number(suspect);
  const percent = resolved ? Math.round((Number(suspect) / resolved) * 100) : 0;
  const names = resourceNames
    .filter(Boolean)
    .slice(0, 3)
    .map((name) => clampText(name, 60));
  return {
    title: 'TVBox 源大面积疑似失效',
    message: [
      `本次体检 ${Number(checked) || 0} 个目标，通过 ${Number(passed) || 0} 个，疑似失效 ${Number(suspect) || 0} 个（${percent}%）。`,
      names.length ? `受影响资源：${names.join('、')}。` : '',
      '请到「TVBox 体检」看板查看。结果只代表网络可达，不代表内容可用。',
    ]
      .filter(Boolean)
      .join(''),
    eventType: 'tvbox_check_failed',
    eventKey: 'tvbox_check',
    objectName: 'TVBox 体检',
  };
}

/** 批次结束调用；未达阈值或未注入 dispatch 时静默跳过。 */
export function notifyTvboxRun(
  state: {
    passed?: unknown;
    suspect?: unknown;
    checked?: unknown;
    suspectNames?: unknown[];
  } | null,
  dispatch: unknown,
): unknown {
  try {
    // base 对 null state 在 shouldNotifyTvboxRun 解构时抛错并被本 catch 吞成 null；直接提前返回等价。
    if (typeof dispatch !== 'function' || !state || !shouldNotifyTvboxRun(state)) return null;
    return dispatch(
      buildTvboxNotification({
        ...state,
        resourceNames: state.suspectNames,
      }),
    );
  } catch {
    return null;
  }
}
