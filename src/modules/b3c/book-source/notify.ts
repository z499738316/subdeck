/*
 * 书源体检批次通知（3.0 注入版）：阈值/文案逐字对齐 2.x book-source-checks。
 * 仅在批次正常 finish 且非 cancelled/timedOut/capReached 时调用；只在命中
 * 大面积失效阈值时派发（默认 24h 去重），派发异常不影响体检结果。
 */
import { clampText } from './constants.js';
import { publishTriggerEvent } from '../../ai-workbench/triggers/event-publisher.js';

const SUSPECT_MIN_RESOLVED = 5;
const SUSPECT_RATIO = 0.3;

export function shouldNotifyBookSourceRun({
  passed = 0,
  suspect = 0,
}: { passed?: number; suspect?: number } = {}): boolean {
  const resolved = Number(passed) + Number(suspect);
  if (resolved < SUSPECT_MIN_RESOLVED) return false;
  return Number(suspect) / resolved >= SUSPECT_RATIO;
}

export function buildBookSourceNotification({
  checked,
  passed,
  suspect,
  collectionNames = [],
}: {
  checked?: number;
  passed?: number;
  suspect?: number;
  collectionNames?: unknown[];
}): {
  title: string;
  message: string;
  eventType: string;
  eventKey: string;
  objectName: string;
} {
  const resolved = Number(passed) + Number(suspect);
  const percent = resolved ? Math.round((Number(suspect) / resolved) * 100) : 0;
  const names = collectionNames
    .filter(Boolean)
    .slice(0, 3)
    .map((name) => clampText(name, 60));
  return {
    title: '书源大面积失效',
    message: [
      `本次体检 ${Number(checked) || 0} 条，通过 ${Number(passed) || 0} 条，疑似失效 ${Number(suspect) || 0} 条（${percent}%）。`,
      names.length ? `受影响合集：${names.join('、')}。` : '',
      '请到「书源体检」看板查看。通过只代表网络可达，不代表内容可用。',
    ]
      .filter(Boolean)
      .join(''),
    eventType: 'book_source_check_failed',
    eventKey: 'book_source_check',
    objectName: '书源体检',
  };
}

/** 批次结束调用；未达阈值或未注入 dispatch 时静默跳过。 */
export function notifyBookSourceRun(
  state: { passed?: number; suspect?: number; suspectCollections?: unknown[] },
  dispatch: ((payload: { [key: string]: unknown }) => unknown) | null,
): unknown {
  try {
    if (typeof dispatch !== 'function' || !shouldNotifyBookSourceRun(state)) return null;
    publishTriggerEvent({
      eventKey: 'book_source_check_failed',
      objectKey: 'book-source-check',
      objectName: '书源体检',
      fields: {
        checkedCount: Number(state.passed ?? 0) + Number(state.suspect ?? 0),
        suspectCount: Number(state.suspect ?? 0),
      },
    });
    return dispatch(
      buildBookSourceNotification({
        ...state,
        collectionNames: state.suspectCollections,
      }),
    );
  } catch {
    return null;
  }
}
