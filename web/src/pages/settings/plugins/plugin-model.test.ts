import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/errors';
import {
  DRY_RUN_CONTENT_TYPES,
  DRY_RUN_FORMATS,
  FILE_TOO_LARGE_ERROR,
  OFFICIAL_EXAMPLE_ID,
  OFFICIAL_EXAMPLE_SCOPE_TEXT,
  PLUGIN_PACKAGE_MAX_BYTES,
  bindingErrorMessage,
  bindingListDescription,
  bindingsConfirmDescription,
  buildManifestSummary,
  buildUpdatePackageText,
  confirmErrorMessage,
  contentTypesForFormat,
  contentTypeHint,
  defaultContentTypeForFormat,
  dryRunFieldErrorsOf,
  dryRunRequestError,
  editorLanguageForContentType,
  errorCategoryLabel,
  hookDisplay,
  inspectPluginPackage,
  isContentTypeAllowed,
  isNotFoundError,
  isOfficialExamplePlugin,
  mapDryRunFieldErrors,
  mapInstallFieldErrors,
  officialPackageText,
  officialScopeText,
  packageRequestError,
  pluginStatusOf,
  resolveContentType,
  ruleTypeForFormat,
  ruleTypeLabel,
  sameBindingIds,
  sortedBindingIds,
  toBindingAggregateOption,
  truncateChars,
  truncatePreview,
  utf8ByteLength,
} from './plugin-model';
import { makeOfficialExample } from './plugin-fixtures';

function apiError(status: number, code: string, extra: Record<string, unknown> = {}) {
  return new ApiError({ message: '安全错误', status, code, ...extra });
}

function apiValidation(fieldErrors: Array<{ path: string; message: string }>) {
  return new ApiError({
    message: '参数校验失败',
    status: 422,
    code: 'validation_failed',
    fieldErrors,
  });
}

const minimal = {
  manifest: {
    id: 'demo-plugin',
    name: '示例',
    version: '1.0.0',
    apiVersion: 1,
    entry: 'index.mjs',
    description: '描述',
    hook: 'rules.output.transform',
  },
  source: 'return input.content;',
};

describe('plugin-model 状态与标签', () => {
  it('状态优先级：启用 > 自动停用 > 停用，文案不带已', () => {
    expect(pluginStatusOf({ enabled: true, autoDisabled: true })).toMatchObject({
      status: 'enabled',
      label: '启用',
      tone: 'success',
    });
    expect(pluginStatusOf({ enabled: false, autoDisabled: true })).toMatchObject({
      status: 'auto-disabled',
      label: '自动停用',
      tone: 'warn',
      title: '连续失败后自动停用',
    });
    expect(pluginStatusOf({ enabled: false, autoDisabled: false })).toMatchObject({
      status: 'disabled',
      label: '停用',
      tone: 'neutral',
    });
  });

  it('错误类别 7+1 中文映射', () => {
    const cases: Record<string, string> = {
      timeout: '执行超时',
      crash: '执行崩溃',
      invalid_output: '输出无效',
      output_too_large: '输出过大',
      input_too_large: '输入过大',
      busy: '并发繁忙',
      runner_error: '运行器异常',
    };
    for (const [key, label] of Object.entries(cases)) {
      expect(errorCategoryLabel(key)).toBe(label);
    }
    expect(errorCategoryLabel('unknown')).toBe('执行失败');
    expect(errorCategoryLabel(null)).toBe('执行失败');
    expect(errorCategoryLabel('')).toBe('执行失败');
  });

  it('规则类型标签兼容两套枚举', () => {
    expect(ruleTypeLabel('proxy')).toBe('代理规则');
    expect(ruleTypeLabel('replace')).toBe('书源净化');
    expect(ruleTypeLabel('replacerule')).toBe('书源净化');
    expect(ruleTypeLabel('toc')).toBe('书源目录');
    expect(ruleTypeLabel('tocrule')).toBe('书源目录');
    expect(ruleTypeLabel('other')).toBe('规则聚合');
    expect(ruleTypeLabel('')).toBe('规则聚合');
  });

  it('官方示例范围与 id 判断', () => {
    expect(isOfficialExamplePlugin(OFFICIAL_EXAMPLE_ID)).toBe(true);
    expect(isOfficialExamplePlugin('other')).toBe(false);
    const text = officialScopeText();
    expect(text).toBe(OFFICIAL_EXAMPLE_SCOPE_TEXT);
    expect(text).toContain('纯文本代理规则');
    expect(text).toContain('proxy-list + text/plain');
    expect(text).toContain('YAML、sing-box、AdGuard、Legado 原样返回');
  });
});

describe('plugin-model 试运行格式与内容类型', () => {
  it('五种格式合法内容类型、默认值与 hint', () => {
    const cases = {
      'proxy-list': {
        types: ['text/plain', 'text/yaml'],
        def: 'text/plain',
        hint: '默认纯文本，可选 YAML',
      },
      'proxy-sing-box': {
        types: ['application/json'],
        def: 'application/json',
        hint: '由输出格式决定',
      },
      'proxy-adguard': { types: ['text/plain'], def: 'text/plain', hint: '由输出格式决定' },
      'replacerule-legado': {
        types: ['application/json'],
        def: 'application/json',
        hint: '由输出格式决定',
      },
      'tocrule-legado': {
        types: ['application/json'],
        def: 'application/json',
        hint: '由输出格式决定',
      },
    } as const;
    for (const format of DRY_RUN_FORMATS) {
      expect(contentTypesForFormat(format)).toEqual(cases[format].types);
      expect(defaultContentTypeForFormat(format)).toBe(cases[format].def);
      expect(contentTypeHint(format)).toBe(cases[format].hint);
    }
    expect(DRY_RUN_CONTENT_TYPES).toEqual(['text/plain', 'text/yaml', 'application/json']);
  });

  it('切换格式保持合法内容类型或回落默认值', () => {
    expect(resolveContentType('proxy-list', 'text/yaml')).toBe('text/yaml');
    expect(resolveContentType('proxy-sing-box', 'text/plain')).toBe('application/json');
    expect(resolveContentType('proxy-sing-box', 'application/json')).toBe('application/json');
    expect(resolveContentType('proxy-adguard', 'text/plain')).toBe('text/plain');
    expect(resolveContentType('proxy-adguard', 'text/yaml')).toBe('text/plain');
    expect(resolveContentType('replacerule-legado', 'application/json')).toBe('application/json');
    expect(resolveContentType('tocrule-legado', 'text/plain')).toBe('application/json');
    expect(resolveContentType('proxy-list', 'application/json')).toBe('text/plain');
    expect(isContentTypeAllowed('proxy-list', 'text/yaml')).toBe(true);
    expect(isContentTypeAllowed('proxy-adguard', 'text/yaml')).toBe(false);
  });

  it('format 推导 ruleType 与编辑器语言', () => {
    expect(ruleTypeForFormat('proxy-list')).toBe('proxy');
    expect(ruleTypeForFormat('proxy-sing-box')).toBe('proxy');
    expect(ruleTypeForFormat('proxy-adguard')).toBe('proxy');
    expect(ruleTypeForFormat('replacerule-legado')).toBe('replacerule');
    expect(ruleTypeForFormat('tocrule-legado')).toBe('tocrule');
    expect(editorLanguageForContentType('application/json')).toBe('json');
    expect(editorLanguageForContentType('text/yaml')).toBe('yaml');
    expect(editorLanguageForContentType('text/plain')).toBe('text');
  });
});

describe('plugin-model 包预检与摘要', () => {
  it('manifest 摘要：缺失字段、已知/未知 hook、截断与源码大小', () => {
    const missing = buildManifestSummary({}, undefined);
    expect(missing).toMatchObject({
      name: '—',
      id: '—',
      version: '—',
      hookText: '—',
      sourceBytes: undefined,
      sourceTooLarge: false,
    });
    expect(missing.description).toBeUndefined();
    const longHook = `custom.hook.${'x'.repeat(80)}`;
    const summary = buildManifestSummary(
      { id: 'a', name: 'n', version: '1.0.0', hook: longHook, description: 'd' },
      'x'.repeat(262145),
    );
    expect(summary.hookText).toHaveLength(49);
    expect(summary.hookText.endsWith('…')).toBe(true);
    expect(summary.hookTitle).toBe(longHook);
    expect(summary.sourceBytes).toBe(262145);
    expect(summary.sourceTooLarge).toBe(true);
    expect(hookDisplay('rules.output.transform').text).toBe(
      '规则输出转换（rules.output.transform）',
    );
    expect(truncateChars('abcdef', 4)).toBe('abcd…');
    expect(truncateChars('abc', 4)).toBe('abc');
  });
});

describe('plugin-model 包预检与摘要（2）', () => {
  it('包预检：空、非 JSON、非对象、缺 manifest、超 1 MiB、source 超限标注', () => {
    expect(inspectPluginPackage('')).toMatchObject({ state: 'empty', bytes: 0 });
    expect(inspectPluginPackage('   ')).toMatchObject({ state: 'empty' });
    expect(inspectPluginPackage('{bad')).toMatchObject({
      state: 'invalid-json',
      error: '包内容不是有效 JSON',
    });
    expect(inspectPluginPackage('null')).toMatchObject({ state: 'missing-manifest' });
    expect(inspectPluginPackage('[]')).toMatchObject({ state: 'missing-manifest' });
    expect(inspectPluginPackage(JSON.stringify({ manifest: [] }))).toMatchObject({
      state: 'missing-manifest',
      error: '包内容缺少 manifest',
    });
    expect(inspectPluginPackage(JSON.stringify({ source: 'x' }))).toMatchObject({
      state: 'missing-manifest',
    });
    const huge = `${JSON.stringify(minimal)}${' '.repeat(PLUGIN_PACKAGE_MAX_BYTES)}`;
    expect(inspectPluginPackage(huge)).toMatchObject({
      state: 'too-large',
      error: '包内容超过 1 MiB 上限',
    });
    const ok = inspectPluginPackage(JSON.stringify(minimal));
    expect(ok.state).toBe('ok');
    if (ok.state === 'ok') {
      expect(ok.parsed.extra).toBeUndefined();
      expect(ok.summary.id).toBe('demo-plugin');
      expect(ok.summary.sourceTooLarge).toBe(false);
    }
    const bigSource = inspectPluginPackage(
      JSON.stringify({ ...minimal, source: 's'.repeat(262145), unknownKey: 1 }),
    );
    expect(bigSource.state).toBe('ok');
    if (bigSource.state === 'ok') {
      expect(bigSource.parsed.unknownKey).toBe(1);
      expect(bigSource.summary.sourceTooLarge).toBe(true);
    }
    const nonStringSource = inspectPluginPackage(
      JSON.stringify({ manifest: minimal.manifest, source: 123 }),
    );
    expect(nonStringSource.state).toBe('ok');
    if (nonStringSource.state === 'ok') {
      expect(nonStringSource.summary.sourceBytes).toBeUndefined();
    }
  });
});

describe('plugin-model 包预检与摘要（3）', () => {
  it('预填包文本：更新与官方示例', () => {
    const text = buildUpdatePackageText({
      id: 'demo',
      name: '示例',
      version: '1.0.0',
      description: '描述',
      hook: 'rules.output.transform',
      source: 'src',
    });
    expect(JSON.parse(text)).toEqual({
      manifest: {
        id: 'demo',
        name: '示例',
        version: '1.0.0',
        apiVersion: 1,
        entry: 'index.mjs',
        description: '描述',
        hook: 'rules.output.transform',
      },
      source: 'src',
    });
    const official = makeOfficialExample().data;
    expect(JSON.parse(officialPackageText(official))).toEqual(official);
  });
});

describe('plugin-model 422 字段映射与固定错误文案', () => {
  it('安装/更新 fieldErrors 中文化且不暴露原始 path', () => {
    const error = apiValidation([
      { path: 'body.manifest.id', message: '格式错误' },
      { path: 'body.manifest.name', message: '过长' },
      { path: 'body.manifest.version', message: '版本错误' },
      { path: 'body.manifest.apiVersion', message: '版本不支持' },
      { path: 'body.manifest.entry', message: '入口错误' },
      { path: 'body.manifest.description', message: '描述错误' },
      { path: 'body.manifest.hook', message: '扩展点错误' },
      { path: 'body.source', message: '源码错误' },
      { path: 'body.manifest.extra', message: '不支持的字段' },
    ]);
    const items = mapInstallFieldErrors(error);
    expect(items.map((item) => item.label)).toEqual([
      '插件 ID',
      '名称',
      '版本',
      '接口版本',
      '入口文件',
      '描述',
      '扩展点',
      '源码',
      '其他参数',
    ]);
    expect(items.some((item) => item.label.includes('body.'))).toBe(false);
    expect(mapInstallFieldErrors(apiValidation([]))).toEqual([
      { field: 'body', label: '请求体', message: '参数校验失败' },
    ]);
    expect(
      mapInstallFieldErrors(apiValidation([{ path: 'body.manifest', message: '清单错误' }]))[0],
    ).toMatchObject({ label: '清单' });
    expect(
      mapInstallFieldErrors(apiValidation([{ path: 'body.acknowledgeRisk', message: '确认' }]))[0],
    ).toMatchObject({ label: '风险确认' });
    expect(
      mapInstallFieldErrors(apiValidation([{ path: 'body', message: '请求体错误' }]))[0],
    ).toMatchObject({ label: '请求体' });
  });
});

describe('plugin-model 422 字段映射与固定错误文案（2）', () => {
  it('试运行 fieldErrors 映射与字段错误提取', () => {
    const error = apiValidation([
      { path: 'body.content', message: '内容错误' },
      { path: 'body.contentType', message: '类型错误' },
      { path: 'body.format', message: '格式错误' },
      { path: 'body.extra', message: '未知错误' },
    ]);
    expect(mapDryRunFieldErrors(error).map((item) => item.label)).toEqual([
      '样例内容',
      '内容类型',
      '输出格式',
      '其他参数',
    ]);
    expect(dryRunFieldErrorsOf(error)).toEqual({
      content: '内容错误',
      contentType: '类型错误',
      format: '格式错误',
    });
    expect(dryRunFieldErrorsOf(apiValidation([{ path: 'body', message: '请求体错误' }]))).toEqual({
      content: undefined,
      contentType: undefined,
      format: undefined,
    });
  });

  it('安装/更新错误固定文案与 429 秒数', () => {
    expect(packageRequestError(apiError(409, 'plugin_exists'), 'install')).toBe(
      '同 ID 插件存在，可在详情中更新',
    );
    expect(packageRequestError(apiError(409, 'plugin_limit_reached'), 'install')).toBe(
      '插件数量达到 20 个上限，请先卸载不用的插件',
    );
    expect(packageRequestError(apiError(413, 'payload_too_large'), 'install')).toBe(
      '包内容超过 1 MiB 上限',
    );
    expect(packageRequestError(apiError(415, 'unsupported_media_type'), 'install')).toBe(
      '仅支持 JSON 包',
    );
    expect(
      packageRequestError(apiError(429, 'rate_limited', { retryAfterSeconds: 7 }), 'install'),
    ).toBe('操作过于频繁，请 7 秒后重试');
    expect(packageRequestError(apiError(429, 'rate_limited'), 'install')).toBe(
      '操作过于频繁，请稍后重试',
    );
    expect(packageRequestError(apiError(404, 'plugin_not_found'), 'update')).toBe(
      '插件不存在，可能在其他页面删除',
    );
    expect(packageRequestError(apiError(404, 'plugin_not_found'), 'install')).toBe('安全错误');
    expect(packageRequestError(apiError(500, 'internal'), 'install')).toBe('安全错误');
    expect(FILE_TOO_LARGE_ERROR).toBe('文件超过 1 MiB 上限');
  });
});

describe('plugin-model 422 字段映射与固定错误文案（3）', () => {
  it('确认/绑定/试运行错误文案', () => {
    expect(confirmErrorMessage(apiError(404, 'plugin_not_found'))).toBe(
      '插件不存在，可能在其他页面删除',
    );
    expect(confirmErrorMessage(apiError(409, 'plugin_no_bindings'))).toBe(
      '先绑定至少一个规则聚合再启用',
    );
    expect(confirmErrorMessage(apiError(429, 'rate_limited', { retryAfterSeconds: 3 }))).toBe(
      '操作过于频繁，请 3 秒后重试',
    );
    expect(bindingErrorMessage(apiError(409, 'plugin_aggregate_conflict'))).toBe(
      '所选聚合中存在其他插件的绑定；每个聚合只能绑定一个插件，请调整后重试。',
    );
    expect(
      bindingErrorMessage(apiValidation([{ path: 'body.aggregateIds', message: '数量超限' }])),
    ).toBe('绑定：数量超限');
    expect(bindingErrorMessage(apiValidation([]))).toBe('绑定选择无效，请重新选择。');
    expect(bindingErrorMessage(apiError(404, 'plugin_not_found'))).toBe(
      '插件不存在，可能在其他页面删除',
    );
    expect(bindingErrorMessage(apiError(429, 'rate_limited'))).toBe('操作过于频繁，请稍后重试');
    expect(dryRunRequestError(apiError(413, 'payload_too_large'))).toBe(
      '样例内容超过 256 KiB 上限',
    );
    expect(dryRunRequestError(apiError(415, 'unsupported_media_type'))).toBe('仅支持 JSON 请求');
    expect(dryRunRequestError(apiError(404, 'plugin_not_found'))).toBe(
      '插件不存在，可能在其他页面删除',
    );
    expect(dryRunRequestError(apiError(429, 'rate_limited', { retryAfterSeconds: 5 }))).toBe(
      '操作过于频繁，请 5 秒后重试',
    );
    expect(dryRunRequestError(apiError(500, 'internal'))).toBe('安全错误');
    expect(isNotFoundError(apiError(404, 'plugin_not_found'))).toBe(true);
    expect(isNotFoundError(apiError(500, 'internal'))).toBe(false);
  });
});

describe('plugin-model 预览截断与绑定辅助', () => {
  it('64 KiB 与 400 行边界、UTF-8 码点安全', () => {
    expect(truncatePreview('hello')).toEqual({ text: 'hello', truncated: false });
    expect(truncatePreview('')).toEqual({ text: '', truncated: false });
    const exact = 'a'.repeat(65536);
    expect(truncatePreview(exact)).toEqual({ text: exact, truncated: false });
    const over = truncatePreview('a'.repeat(65537));
    expect(over.truncated).toBe(true);
    expect(over.text).toHaveLength(65536);
    expect(utf8ByteLength(over.text)).toBe(65536);

    const chinese = truncatePreview('中'.repeat(30000));
    expect(chinese.truncated).toBe(true);
    expect(chinese.text).toBe('中'.repeat(21845));
    expect(utf8ByteLength(chinese.text)).toBe(65535);

    const emoji = truncatePreview('😀'.repeat(20000));
    expect(emoji.truncated).toBe(true);
    expect(emoji.text).toBe('😀'.repeat(16384));
    expect(utf8ByteLength(emoji.text)).toBe(65536);
    expect(emoji.text.length).toBe(32768);

    const lines = Array.from({ length: 401 }, (_, index) => `line-${index}`).join('\n');
    const limited = truncatePreview(lines);
    expect(limited.truncated).toBe(true);
    expect(limited.text.split('\n')).toHaveLength(400);
    expect(limited.text.endsWith('line-399')).toBe(true);
    const okLines = Array.from({ length: 400 }, (_, index) => `line-${index}`).join('\n');
    expect(truncatePreview(okLines).truncated).toBe(false);
    expect(truncatePreview(okLines).text).toBe(okLines);

    const content = `${'a'.repeat(65536)}X`;
    const output = `${'a'.repeat(65536)}Y`;
    expect(output !== content).toBe(true);
    expect(truncatePreview(content).text).toBe(truncatePreview(output).text);
    expect(truncatePreview(content).truncated).toBe(true);
  });
});

describe('plugin-model 绑定辅助', () => {
  it('绑定 id 排序去重、比较、文案与聚合窄化', () => {
    expect(sortedBindingIds([3, 1, 3, 2, 0, -1, 1.5, 4])).toEqual([1, 2, 3, 4]);
    expect(sameBindingIds(new Set([2, 1]), [1, 2])).toBe(true);
    expect(sameBindingIds([1, 2], [1])).toBe(false);
    expect(bindingsConfirmDescription([1])).toBe(
      '插件当前启用；保存后后续公开请求立即按新绑定转换。',
    );
    expect(bindingsConfirmDescription([])).toBe(
      '插件当前启用；保存后后续公开请求立即按新绑定转换。 清空绑定后公开输出保持原文，插件保持启用。',
    );
    expect(bindingListDescription(0, '示例')).toBe('删除插件「示例」，无法恢复。');
    expect(bindingListDescription(3, '示例')).toBe(
      '删除插件「示例」和全部 3 个聚合绑定，无法恢复；绑定聚合的公开输出恢复原文。',
    );
    expect(
      toBindingAggregateOption({
        id: 7,
        name: '规则',
        enabled: true,
        config: { ruleType: 'replacerule' },
      }),
    ).toEqual({ id: 7, name: '规则', ruleType: 'replacerule', enabled: true });
    expect(toBindingAggregateOption({ id: 8, name: '规则', enabled: false, config: null })).toEqual(
      { id: 8, name: '规则', ruleType: '', enabled: false },
    );
  });
});
