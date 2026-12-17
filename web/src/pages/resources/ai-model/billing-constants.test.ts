import { describe, expect, it } from 'vitest';
import { PRICING_VARIABLES } from './billing-constants';

describe('PRICING_VARIABLES 文案', () => {
  it('非对话变量描述注明口径，旧变量保持', () => {
    const byName = Object.fromEntries(
      PRICING_VARIABLES.map((item) => [item.name, item.description]),
    );
    expect(byName.chars).toBe('输入字符数（非对话）');
    expect(byName.audioSeconds).toBe('音频时长秒数（非对话）');
    expect(byName.images).toBe('图片张数（非对话）');
    expect(byName.videoSeconds).toBe('视频时长秒数（非对话）');
    expect(byName.units).toBe('命中行计费单位换算前用量（非对话）');
    expect(byName.requests).toBe('成功请求次数（非对话）');
    expect(byName.p).toBe('计费输入 token（百万）');
    expect(byName.c).toBe('输出 token（百万）');
    expect(byName.cr).toBe('缓存读取 token（百万）');
    expect(byName.cc).toBe('缓存写入 token（百万）');
    expect(byName.len).toBe('完整输入 token 数');
  });
});
