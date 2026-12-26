/**
 * 事件流客户端单测（批次 4，W7-4 / T17-06）：帧形状门、半截帧、坏帧丢弃、
 * 游标以 JSON seq 为准、退避序列。
 */
import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, parseFrameData, parseSseBuffer } from './event-stream';

function sseFrame(seq: number, type: string, data: Record<string, unknown> = {}): string {
  return `id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify({ seq, type, at: 1_700_000_000_000, data })}\n\n`;
}

describe('帧形状门（T17-06）', () => {
  it('合法帧四字段解析', () => {
    const frame = parseFrameData(JSON.stringify({ seq: 3, type: 'run.started', at: 1, data: {} }));
    expect(frame).not.toBeNull();
    expect(frame?.seq).toBe(3);
    expect(frame?.type).toBe('run.started');
  });
  it('多键/缺键/未知类型/非对象 data/负 seq 全部拒绝', () => {
    expect(
      parseFrameData(JSON.stringify({ seq: 1, type: 'run.started', at: 1, data: {}, extra: 1 })),
    ).toBeNull();
    expect(parseFrameData(JSON.stringify({ seq: 1, type: 'run.started', at: 1 }))).toBeNull();
    expect(
      parseFrameData(JSON.stringify({ seq: 1, type: 'unknown.kind', at: 1, data: {} })),
    ).toBeNull();
    expect(
      parseFrameData(JSON.stringify({ seq: 1, type: 'run.started', at: 1, data: [] })),
    ).toBeNull();
    expect(
      parseFrameData(JSON.stringify({ seq: 0, type: 'run.started', at: 1, data: {} })),
    ).toBeNull();
    expect(parseFrameData('not json')).toBeNull();
  });
  it('超大帧拒绝（256KB 上限）', () => {
    const big = JSON.stringify({
      seq: 1,
      type: 'message.delta',
      at: 1,
      data: { delta: 'x'.repeat(300_000) },
    });
    expect(parseFrameData(big)).toBeNull();
  });
  it('九类事件枚举与服务端逐字一致', () => {
    expect([...EVENT_TYPES].sort()).toEqual(
      [
        'run.started',
        'run.round',
        'tool.call.started',
        'tool.call.finished',
        'message.delta',
        'clarification',
        'run.status',
        'run.done',
        'proposal.created',
      ].sort(),
    );
  });
});

describe('SSE 缓冲解析（半包/注释行）', () => {
  it('完整帧解析、半截帧留缓冲', () => {
    const complete = sseFrame(1, 'run.started');
    const partial = `id: 2\nevent: run.round\ndata: {"seq":2,"type":"run.r`;
    const parsed = parseSseBuffer(complete + partial);
    expect(parsed.frames.length).toBe(1);
    expect(parsed.frames[0]?.seq).toBe(1);
    expect(parsed.consumed).toBe(complete.length);
  });
  it('心跳注释行忽略不进归约', () => {
    const parsed = parseSseBuffer(': ping\n\n' + sseFrame(2, 'message.delta', { delta: 'x' }));
    expect(parsed.frames.length).toBe(1);
    expect(parsed.frames[0]?.seq).toBe(2);
  });
  it('坏 JSON 帧丢弃并计数、不渲染原文', () => {
    const block = 'id: 3\nevent: message.delta\ndata: {broken\n\n';
    const parsed = parseSseBuffer(block);
    expect(parsed.frames.length).toBe(0);
    expect(parsed.invalid).toBe(1);
  });
  it('增量正文含伪造 SSE 行时按帧体 JSON 处理（T17-06 客户端半边）', () => {
    const delta = '第一行\ndata: 伪造\nevent: 伪造';
    const block = sseFrame(4, 'message.delta', { delta });
    const parsed = parseSseBuffer(block);
    expect(parsed.frames.length).toBe(1);
    expect((parsed.frames[0]?.data.delta as string).includes('data: 伪造')).toBe(true);
  });
  it('重复 seq 交给归约器 R1 丢弃（解析层不拦）', () => {
    const parsed = parseSseBuffer(sseFrame(5, 'run.round') + sseFrame(5, 'run.round'));
    expect(parsed.frames.length).toBe(2);
    expect(parsed.frames.every((frame) => frame.seq === 5)).toBe(true);
  });
});
