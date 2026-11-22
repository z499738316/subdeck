/* S4-22 C2：通知构造与派发隔离（自 src/tvbox-checks.js 随迁，文案/阈值零改动）。 */
import { dispatchEvent } from '../../../notifications.js';
import { errText, moduleLogger } from '../../../infra/logger.js';

export function shouldNotifyTvboxRun({ passed = 0, suspect = 0 } = {}) {
  const resolved = Number(passed) + Number(suspect);
  if (resolved < 5) return false;
  return Number(suspect) / resolved >= 0.3;
}

export function buildTvboxNotification({ checked, passed, suspect, resourceNames = [] }, deps) {
  const resolved = Number(passed) + Number(suspect);
  const percent = resolved ? Math.round((Number(suspect) / resolved) * 100) : 0;
  const names = resourceNames
    .filter(Boolean)
    .slice(0, 3)
    // eslint-disable-next-line no-control-regex -- 有意把源名中的 C0 控制字符与 DEL 替换为空格
    .map((name) => deps.clampText(String(name).replace(/[\u0000-\u001f\u007f]+/g, ' '), 60));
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

export function notifyCompletedRun(
  state,
  { dispatch = dispatchEvent, logger = state.logger || deps.checkLogger } = {},
  deps,
) {
  try {
    if (!shouldNotifyTvboxRun(state)) return;
    dispatch(buildTvboxNotification({ ...state, resourceNames: state.suspectNames }, deps));
  } catch (err) {
    moduleLogger(deps.LOG_MODULE, logger).warn('TVBox 体检通知派发失败', {
      runId: state.runId,
      checked: Number(state.checked) || 0,
      suspect: Number(state.suspect) || 0,
      error: errText(err, { stripControl: true }),
    });
  }
}
