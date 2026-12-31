import { describe, expect, it } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
import {
  diffLanguageForFormat,
  diffLineTexts,
  formatFieldValue,
  hasVisibleDiff,
  type VersionDiffPayload,
} from './version-diff';
import {
  errorMessageOf,
  extensionForRuleFormat,
  filenameForResource,
  languageForResource,
  opmlFilenameForResource,
  sanitizeFilenameBase,
} from './editor-utils';
import { runDurationMs, runProgress, runScopeLabel, runStatusLabel } from './tvbox/types';
import { rateLimitLabel, statusTone, summaryStats } from './book-source/types';

function detail(partial: Partial<ResourceView> = {}): ResourceView {
  return {
    id: 1,
    slug: 'demo',
    name: 'demo',
    kind: 'raw',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 3600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: null,
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    stats: {},
    content: '',
    ...partial,
  };
}

describe('版本 diff 还原', () => {
  it('按 equal/add/del/gap 还原新旧文本', () => {
    const lines = [
      { type: 'equal' as const, text: 'keep' },
      { type: 'del' as const, text: 'old' },
      { type: 'add' as const, text: 'new' },
      { type: 'gap' as const },
      { type: 'equal' as const, text: 'tail' },
    ];
    expect(diffLineTexts(lines)).toEqual({
      oldText: 'keep\nold\n…\ntail',
      newText: 'keep\nnew\n…\ntail',
    });
    expect(diffLineTexts(undefined)).toEqual({ oldText: '', newText: '' });
  });

  it('hasVisibleDiff 只看 add/del', () => {
    expect(hasVisibleDiff({ identical: true, lines: [{ type: 'add' }] })).toBe(false);
    expect(hasVisibleDiff({ lines: [{ type: 'equal' }] })).toBe(false);
    expect(hasVisibleDiff({ lines: [{ type: 'del' }] })).toBe(true);
    const onlyFields: VersionDiffPayload = {
      fields: [{ key: 'name', label: '名称', oldValue: 1, newValue: 2 }],
    };
    expect(hasVisibleDiff(onlyFields)).toBe(false);
  });

  it('字段值与语言映射', () => {
    expect(formatFieldValue(null)).toBe('—');
    expect(formatFieldValue(undefined)).toBe('—');
    expect(formatFieldValue('x'.repeat(300))).toHaveLength(241);
    expect(formatFieldValue({ a: 1 })).toBe('{"a":1}');
    expect(diffLanguageForFormat('mihomo-yaml')).toBe('yaml');
    expect(diffLanguageForFormat('sing-box')).toBe('json');
    expect(diffLanguageForFormat('mihomo-text')).toBe('text');
  });
});

describe('编辑器工具', () => {
  it('按资源类型选择语言与扩展名', () => {
    expect(languageForResource(detail({ kind: 'opml' }))).toBe('xml');
    expect(languageForResource(detail({ kind: 'tvbox_json' }))).toBe('json');
    expect(languageForResource(detail({ kind: 'rules', format: 'yaml' }))).toBe('yaml');
    expect(languageForResource(detail({ kind: 'rules', format: 'text' }))).toBe('text');
    expect(extensionForRuleFormat('mihomo-yaml')).toBe('yaml');
    expect(extensionForRuleFormat('sing-box')).toBe('sing-box.json');
    expect(extensionForRuleFormat('adguard')).toBe('adguard.txt');
    expect(extensionForRuleFormat('quantumultx')).toBe('qx.txt');
    expect(extensionForRuleFormat('mihomo-text')).toBe('list');
  });

  it('下载文件名用 slug/名称 + 格式后缀，不读公开路径', () => {
    expect(filenameForResource(detail({ kind: 'opml' }))).toBe('demo.opml');
    expect(filenameForResource(detail({ kind: 'opml', slug: '', name: '我的清单' }))).toBe(
      '我的清单.opml',
    );
    expect(filenameForResource(detail({ kind: 'opml', slug: '', name: '' }))).toBe(
      'subscriptions.opml',
    );
    expect(filenameForResource(detail({ kind: 'tvbox_json' }))).toBe('demo.json');
    expect(filenameForResource(detail({ kind: 'legado_book_source' }))).toBe('demo.json');
    expect(filenameForResource(detail({ kind: 'ai_model' }))).toBe('demo.json');
    expect(filenameForResource(detail({ kind: 'rules', format: 'yaml' }))).toBe('demo.yaml');
    expect(filenameForResource(detail({ kind: 'rules', format: 'text' }))).toBe('demo.txt');
    expect(filenameForResource(detail({ kind: 'raw' }))).toBe('demo.txt');
    expect(filenameForResource(detail({ slug: '', name: '未命名资源', kind: 'raw' }))).toBe(
      '未命名资源.txt',
    );
  });

  it('OPML 文件名清洗路径分隔符、控制字符、首尾点号并限长', () => {
    expect(opmlFilenameForResource({ slug: '../a/b\\c', name: 'x' })).toBe('abc.opml');
    expect(opmlFilenameForResource({ slug: ' ..hidden.. ', name: '' })).toBe('hidden.opml');
    expect(opmlFilenameForResource({ slug: 'bad\x01name', name: '' })).toBe('badname.opml');
    expect(opmlFilenameForResource({ slug: '', name: '清单' })).toBe('清单.opml');
    expect(opmlFilenameForResource(null)).toBe('subscriptions.opml');
    expect(sanitizeFilenameBase('a'.repeat(120))).toHaveLength(80);
  });

  it('errorMessageOf 兜底', () => {
    expect(errorMessageOf(new Error('boom'))).toBe('boom');
    expect(errorMessageOf('x')).toBe('操作失败，请稍后重试');
  });
});

describe('TVBox 体检辅助函数', () => {
  it('进度取整并封顶', () => {
    expect(runProgress(null)).toBe(0);
    expect(runProgress({ runId: 'r', total: 3, checked: 1 })).toBe(33);
    expect(runProgress({ runId: 'r', total: 2, checked: 9 })).toBe(100);
  });

  it('状态标签覆盖完成/取消/超时/中断/部分完成', () => {
    expect(runStatusLabel(null)).toBe('未运行');
    expect(runStatusLabel({ runId: 'r' })).toBe('排队中');
    expect(runStatusLabel({ runId: 'r', checked: 2 })).toBe('进行中');
    expect(runStatusLabel({ runId: 'r', finished: true })).toBe('已完成');
    expect(runStatusLabel({ runId: 'r', finished: true, cancelled: true })).toBe('已取消');
    expect(runStatusLabel({ runId: 'r', finished: true, timedOut: true })).toBe('超时');
    expect(runStatusLabel({ runId: 'r', finished: true, interrupted: true })).toBe('已中断');
    expect(runStatusLabel({ runId: 'r', finished: true, notStarted: 1 })).toBe('部分完成');
  });

  it('耗时优先使用 durationMs，否则按起止时间计算', () => {
    expect(runDurationMs({ runId: 'r', durationMs: 5000 })).toBe(5000);
    expect(
      runDurationMs({
        runId: 'r',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:02.000Z',
      }),
    ).toBe(2000);
    expect(runDurationMs({ runId: 'r' })).toBe(0);
  });

  it('范围文案区分全部与选中', () => {
    expect(runScopeLabel({ runId: 'r' })).toBe('全部 TVBox 资源');
    expect(runScopeLabel({ runId: 'r', scopeMode: 'selected', scopeNames: ['A', 'B'] })).toBe(
      'A、B（2 个）',
    );
    expect(runScopeLabel({ runId: 'r', scopeMode: 'selected' })).toBe('选中资源');
  });
});

describe('书源体检辅助函数', () => {
  it('summaryStats 对缺失字段回退 0', () => {
    expect(summaryStats({})).toEqual({
      collections: 0,
      sourceTotal: 0,
      passed: 0,
      suspect: 0,
      unknown: 0,
      unchecked: 0,
      expired: 0,
      parseErrorCount: 0,
    });
    expect(summaryStats({ sourceTotal: 5, passed: 2 }).sourceTotal).toBe(5);
  });

  it('状态色与限速文案', () => {
    expect(statusTone('pass')).toBe('ok');
    expect(statusTone('suspect')).toBe('warn');
    expect(statusTone('unknown')).toBe('busy');
    expect(statusTone('unchecked')).toBe('busy');
    expect(statusTone('disabled')).toBe('idle');
    expect(rateLimitLabel(undefined)).toBe('可立即体检');
    expect(rateLimitLabel({ limited: true, retryAfterSeconds: 0, nextAllowedAt: '' })).toBe(
      '限速中，约 1 秒后可再次发起',
    );
  });
});
