/**
 * 事件流附着 hook（批次 4，02-ui §5.4/§5.5）：选中会话后对进行中的运行附着流；
 * 首次从头回放、重连带游标续接；切换会话/卸载整体丢弃（R5）并清全部定时器。
 * 回调组装拆分为模块级 attachLiveStream（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import {
  attachRunStream,
  type ConnectionPhase,
  type StreamFrame,
  type StreamSession,
} from '@/lib/api/event-stream';
import {
  initialLiveRun,
  reduceTimeline,
  type LiveRunState,
  type ToolRow,
} from './use-timeline-reducer';

export interface RunStreamState {
  live: LiveRunState | null;
  phase: ConnectionPhase;
  /** 「连接恢复」提示：2 秒无新事件移除。 */
  resumed: boolean;
}

interface Options {
  runId: number | null;
  /** 事件入队回调（含 proposal.created 时触发提案列表重取）。 */
  onFrames(frames: StreamFrame[], live: LiveRunState): void;
  /** 游标失配：调用方整段重取。 */
  onCursorExpired(): void;
  /** 连接数超限降级：调用方起 5 秒轮询运行详情。 */
  onStreamLimit(): void;
  /** 需要播报的常规事件文本。 */
  onAnnounce(text: string, urgent: boolean): void;
}

interface LiveStreamDeps {
  optionsRef: React.RefObject<Options>;
  liveRef: React.RefObject<LiveRunState | null>;
  setPhase(phase: ConnectionPhase): void;
  setResumed(resumed: boolean): void;
  bump(): void;
}

/** 组装事件流回调并附着（R3 回放静默：回放结束只播一次运行进行中）。 */
function attachLiveStream(runId: number, deps: LiveStreamDeps): StreamSession {
  const live = initialLiveRun(runId);
  deps.liveRef.current = live;
  return attachRunStream(runId, {
    onPhase(next) {
      deps.setPhase(next);
    },
    onResume() {
      deps.setResumed(true);
    },
    onFrame(frames) {
      const current = deps.liveRef.current;
      if (current === null) return;
      const replaying = current.replaying;
      const result = reduceTimeline(current, { type: 'frames', frames, runId });
      // R3：回放期间零播报；回放结束（首批实时帧到达）只播一次运行进行中。
      if (replaying && !result.state.replaying) {
        deps.optionsRef.current.onAnnounce(`运行进行中，轮次 ${result.state.rounds}`, false);
      }
      // 回放结束条件：第一批帧应用后，游标达到服务端已落库位置即转实时。
      deps.liveRef.current = replaying ? { ...result.state, replaying: false } : result.state;
      deps.setResumed(false);
      deps.optionsRef.current.onFrames(frames, deps.liveRef.current);
      deps.bump();
    },
    onCursorExpired() {
      deps.optionsRef.current.onCursorExpired();
    },
    onStreamLimit() {
      deps.optionsRef.current.onStreamLimit();
    },
  });
}

export function useRunStream(options: Options): RunStreamState & { reconnect(): void } {
  const { runId } = options;
  const optionsRef = React.useRef(options);
  optionsRef.current = options;
  const sessionRef = React.useRef<StreamSession | null>(null);
  const liveRef = React.useRef<LiveRunState | null>(null);
  const [phase, setPhase] = React.useState<ConnectionPhase>('idle');
  const [resumed, setResumed] = React.useState(false);
  const [, forceTick] = React.useReducer((count: number) => count + 1, 0);

  React.useEffect(() => {
    // R5：切换运行/卸载时丢弃整份状态并中断连接。
    sessionRef.current?.dispose();
    sessionRef.current = null;
    liveRef.current = null;
    setResumed(false);
    if (runId === null) {
      setPhase('idle');
      return;
    }
    const session = attachLiveStream(runId, {
      optionsRef,
      liveRef,
      setPhase,
      setResumed,
      bump: forceTick,
    });
    sessionRef.current = session;
    return () => {
      session.dispose();
      sessionRef.current = null;
      liveRef.current = null;
    };
  }, [runId]);

  return {
    live: liveRef.current,
    phase,
    resumed,
    reconnect() {
      sessionRef.current?.reconnect();
    },
  };
}

export type { ToolRow };
