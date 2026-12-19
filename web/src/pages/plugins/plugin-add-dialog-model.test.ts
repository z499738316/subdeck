import { describe, expect, it } from 'vitest';
import { formatDetailDuration, pluginPagePath, pluginPathMatches } from './plugin-detail-model';
import { gitFieldsOf, validateFile } from './plugin-add-dialog-model';

function fileOf(name: string, size: number): File {
  const file = new File(['x'], name);
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

describe('添加插件与详情辅助', () => {
  it('validateFile：扩展名白名单与 20 MiB 上限', () => {
    expect(validateFile(fileOf('plugin.zip', 100))).toBeNull();
    expect(validateFile(fileOf('plugin.tar', 100))).toBeNull();
    expect(validateFile(fileOf('plugin.tar.gz', 100))).toBeNull();
    expect(validateFile(fileOf('plugin.TGZ', 100))).toBeNull();
    expect(validateFile(fileOf('plugin.rar', 100))).toBe('仅支持 zip、tar、tar.gz、tgz 插件包');
    expect(validateFile(fileOf('plugin.zip', 20 * 1024 * 1024 + 1))).toBe('文件超过 20 MiB 上限');
  });

  it('gitFieldsOf：trim 空字段省略', () => {
    expect(gitFieldsOf(' https://github.com/a/b ', ' plugins/demo ', ' main ')).toEqual({
      repoUrl: 'https://github.com/a/b',
      path: 'plugins/demo',
      ref: 'main',
    });
    expect(gitFieldsOf(' https://github.com/a/b ', ' ', '')).toEqual({
      repoUrl: 'https://github.com/a/b',
    });
  });

  it('详情路径与时长格式化', () => {
    expect(pluginPagePath('zz-id')).toBe('/plugins/zz-id');
    expect(pluginPathMatches('/plugins/zz-id', 'zz-id')).toBe(true);
    expect(pluginPathMatches('/plugins/zz-id/extra', 'zz-id')).toBe(false);
    expect(formatDetailDuration(null)).toBe('—');
    expect(formatDetailDuration(undefined)).toBe('—');
    expect(formatDetailDuration(90_000)).toMatch(/1|2/);
  });
});
