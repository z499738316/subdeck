import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

/*
 * 多 provider TTS 前端静态契约（01-requirements §4/§5、02-ui §3/§4/§10）。
 * 真实交互、响应式与主题由 ai-tts-browser.test.js 覆盖；这里锁定常量、
 * 动态字段、默认值、Key 掩码与 CSS 断点，避免后续改动静默破坏契约。
 */

const appJs = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8');

function expectIncludes(source, text, label = text) {
  assert.ok(source.includes(text), `缺少 ${label}`);
}

test('provider 常量：五选一、默认值与端点类型固定 audio-speech', () => {
  expectIncludes(
    appJs,
    "const AI_TTS_PROVIDERS = ['openai', 'azure', 'volcengine-v1', 'volcengine-v3', 'minimax'];"
  );
  expectIncludes(appJs, "const AI_TTS_ENDPOINT_TYPES = ['audio-speech'];");
  for (const [key, value] of [
    ['provider', "'openai'"],
    ['format', "'mp3'"],
    ['sampleRate', '24000'],
    ['cluster', "'volcano_tts'"],
    ['resourceId', "'seed-tts-2.0'"],
    ['authMode', "'new-console'"],
    ['protocol', "'http-chunked'"],
    ['apiVersion', "'2024-02-15-preview'"],
    ['v3Voice', "'zh_female_xiaohe_uranus_bigtts'"],
  ]) {
    expectIncludes(appJs, `${key}: ${value},`, `AI_TTS_DEFAULTS.${key}`);
  }

  const expected = {
    openai: { label: 'OpenAI 兼容', short: 'OpenAI', path: '/v1/audio/speech' },
    azure: {
      label: 'Azure OpenAI',
      short: 'Azure',
      path: '/openai/deployments/{model}/audio/speech',
    },
    'volcengine-v1': {
      label: '火山引擎 v1',
      short: '火山 v1',
      path: '/api/v1/tts',
    },
    'volcengine-v3': {
      label: '火山引擎 v3',
      short: '火山 v3',
      path: '/api/v3/tts/unidirectional',
    },
    minimax: { label: 'MiniMax', short: 'MiniMax', path: '/v1/t2a_v2' },
  };
  const uiStart = appJs.indexOf('const AI_TTS_PROVIDER_UI = {');
  assert.ok(uiStart > -1, '缺少 AI_TTS_PROVIDER_UI');
  for (const [provider, info] of Object.entries(expected)) {
    const start = Math.max(
      appJs.indexOf(`  ${provider}: {`, uiStart),
      appJs.indexOf(`  '${provider}': {`, uiStart)
    );
    assert.ok(start > -1, `缺少 AI_TTS_PROVIDER_UI.${provider}`);
    const end = appJs.indexOf('\n  },', start);
    const block = appJs.slice(start, end === -1 ? undefined : end);
    for (const value of [info.label, info.short, info.path]) {
      assert.ok(block.includes(value), `${provider} 缺少 ${value}`);
    }
  }

  // 旧单厂商端点类型不得再出现在对外常量/UI 中，仅允许读取归一。
  assert.equal(appJs.includes("AI_TTS_ENDPOINT_TYPES = ['audio-speech', 'volc-tts']"), false);
  assert.equal(appJs.includes('id="ai-tts-endpoint" hidden'), false);
  assert.equal(appJs.includes('data-endpoint-protocol'), false);
  assert.equal(appJs.includes('new-ai-endpoint-protocol'), false);
});

test('新建弹窗：provider 五选一、动态字段与提交 typeConfig', () => {
  expectIncludes(appJs, '<span>上游供应商</span>');
  expectIncludes(appJs, "ttsProviderSelectHtml('new-ai-tts-provider', 'openai')");
  expectIncludes(appJs, 'id="new-ai-tts-provider-hint"');
  expectIncludes(appJs, 'id="new-ai-tts-provider-fields"');
  expectIncludes(appJs, 'id="new-ai-tts-host-warning" role="status" hidden');
  expectIncludes(appJs, 'data-tts-provider-fields="${provider}"');
  expectIncludes(appJs, 'function ttsProviderFieldsHtml');
  expectIncludes(appJs, 'function readTtsProviderForm');
  expectIncludes(appJs, 'function switchTtsProviderDraft');
  expectIncludes(appJs, 'function validateTtsProviderFields');
  expectIncludes(appJs, 'function ttsTypeConfigFromForm');
  expectIncludes(appJs, 'ttsConfig = ttsTypeConfigFromForm(ttsResult.provider, ttsResult.draft)');
  expectIncludes(appJs, 'typeConfig: ttsConfig');
  expectIncludes(appJs, 'const currentTtsProvider = () => normalizeTtsProviderUi(aiTtsProvider.value)');
});

test('新建弹窗：各 provider 默认值/可见字段/高级折叠', () => {
  // v3：默认小何 2.0、resourceId/protocol/authMode、使用按钮与不匹配警告。
  expectIncludes(appJs, 'data-tts-use-v3-voice');
  expectIncludes(appJs, '使用小何 2.0');
  expectIncludes(appJs, '当前 Resource ID 为 2.0，但默认音色看起来是 1.0 音色');
  expectIncludes(appJs, '留空时服务端使用小何 2.0。');
  expectIncludes(appJs, "advanced: ['authMode', 'resourceId', 'protocol']");
  expectIncludes(appJs, "advanced: ['cluster']");
  expectIncludes(appJs, "advanced: ['apiVersion']");
  expectIncludes(appJs, 'id="${advancedId}"');
  expectIncludes(appJs, 'id="${prefix}default-voice"');
  expectIncludes(appJs, 'id="${prefix}format"');
  expectIncludes(appJs, 'id="${prefix}sample-rate"');
  expectIncludes(appJs, 'id="${prefix}api-version"');
  expectIncludes(appJs, 'id="${prefix}cluster"');
  expectIncludes(appJs, 'id="${prefix}auth-mode"');
  expectIncludes(appJs, 'id="${prefix}resource-id"');
  expectIncludes(appJs, 'id="${prefix}protocol"');
  expectIncludes(appJs, '<option value="sse"');
  expectIncludes(appJs, 'disabled>sse（暂不支持）');

  // azure 无默认地址、model 作为 deployment、apiVersion 默认值。
  expectIncludes(appJs, "baseUrl: ''");
  expectIncludes(appJs, '必填资源域名，例如 https://my-resource.openai.azure.com');
  expectIncludes(appJs, '作为 deployment 名拼进上游 URL，必填。');

  // 火山 v1/v3 必须填 Key；minimax/openai/azure 可勾选免鉴权。
  expectIncludes(appJs, 'noAuth: false');
  expectIncludes(appJs, '火山引擎必须填写 API Key，已关闭「不需要鉴权」');
});

test('编辑器：provider 表单、迁移重存提示与 Key 掩码', () => {
  expectIncludes(appJs, 'ttsProviderSelectHtml(');
  expectIncludes(appJs, "'ai-tts-provider', draft.provider, { dataTc: true }");
  expectIncludes(appJs, 'id="ai-tts-provider-fields"');
  expectIncludes(appJs, "advancedId: 'ai-tts-advanced'");
  // 旧 OpenAI 专用字段与兼容开关已整体删除。
  assert.equal(appJs.includes('renderLegacyOpenAiTtsFields'), false);
  assert.equal(appJs.includes('ttsProviderExplicit'), false);
  assert.equal(appJs.includes('ai-type-voices'), false);
  assert.equal(appJs.includes('ai-type-sample-rates'), false);
  expectIncludes(appJs, 'id="ai-tts-resave"');
  expectIncludes(appJs, 'data-tts-resave-reason');
  expectIncludes(appJs, 'function aiTtsProviderBadgeHtml');
  expectIncludes(appJs, 'data-tts-resave-badge');
  expectIncludes(appJs, 'tts-provider-badge');
  // TTS 隐藏 Key 小眼睛，避免页面回显已保存 Key。
  expectIncludes(appJs, 'TTS 资源隐藏小眼睛，避免通过“查看”把 Key 回显到页面。');
  expectIncludes(appJs, 'keyToggle.hidden = true;');
});

test('编辑器：字段校验、错误定位与高级折叠自动展开', () => {
  expectIncludes(appJs, 'const errors = validateTtsProviderFields({');
  expectIncludes(appJs, "startsWith('ai.typeConfig.')");
  expectIncludes(appJs, "'ai.typeConfig.'.length");
  expectIncludes(appJs, 'data-tc-error="${field.key}"');
  expectIncludes(appJs, "page.querySelector('#ai-tts-advanced')?.setAttribute('open', '')");
  expectIncludes(appJs, "new Set(['apiVersion', 'cluster', 'authMode', 'resourceId', 'protocol'])");
  expectIncludes(appJs, '火山 v1 的 Key 必须是 appid|access_token 两段');
  expectIncludes(appJs, '当前协议暂不支持，请选择 http-chunked');
  expectIncludes(appJs, '语音合成只允许「语音合成」端点');
});

test('聚合信息：provider 短名、默认音色与五 provider 统一说明', () => {
  expectIncludes(appJs, 'const ttsModel = models.find(');
  expectIncludes(appJs, 'ttsModel.ai?.typeConfig?.defaultVoice');
  expectIncludes(appJs, 'ttsModel.ai?.typeConfig?.format');
  expectIncludes(appJs, "AI_TTS_PROVIDER_UI[provider].short");
  expectIncludes(appJs, '当前 TTS：');
  expectIncludes(appJs, '最多 300 个 Unicode 码点（所有 provider）');
  expectIncludes(appJs, 'MiniMax 返回音频 URL 时返回 502，不返回 302');
  expectIncludes(appJs, '超时 120s；音频 32MB / 原始响应 48MB / 单行 8MB');
  expectIncludes(appJs, '计费按 <code>characters</code>');
  expectIncludes(appJs, '完整音频成功产出后计费一次');
  expectIncludes(appJs, '包含需重新保存的 TTS 模型');
  // 旧的 4096 / 302 / 兼容例外文案必须彻底消失。
  assert.equal(appJs.includes('最多 4096'), false);
  assert.equal(appJs.includes('旧 OpenAI 兼容资源保持 1.33.1'), false);
  assert.equal(appJs.includes('唯一非二进制例外'), false);
});

test('CSS：provider 表单样式、响应式与深浅主题变量', () => {
  const start = css.indexOf('.tts-provider-field {');
  assert.notEqual(start, -1, '缺少 .tts-provider-field 样式');
  const block = css.slice(start);
  for (const selector of [
    '.tts-provider-field',
    '.tts-provider-field > select',
    '.tts-provider-hint',
    '.tts-provider-badge',
    '.ai-tts-provider-fields',
    '.tts-default-voice-row',
    '.tts-voice-id',
    '.tts-warn',
    '.tts-advanced-grid',
    '.tts-alias-help .form-note',
  ]) {
    expectIncludes(block, selector, selector);
  }
  expectIncludes(block, '@media (max-width: 640px)');
  expectIncludes(block, '@media (max-width: 480px)');
  expectIncludes(block, 'grid-template-columns: minmax(0, 1fr)');
  assert.equal(block.includes('#fff'), false, '新增 TTS 样式不应硬编码白色');
});

test('连接测试试听：DOM/状态契约、延迟解码、释放与安全约束（02-ui §14）', () => {
  // 固定 id 与状态名。
  for (const id of [
    'ai-tts-audition',
    'ai-tts-audition-btn',
    'ai-tts-audition-hint',
    'ai-tts-audition-audio',
  ]) {
    expectIncludes(appJs, id, `#${id}`);
  }
  for (const state of ['idle', 'loading', 'playing', 'paused', 'error', 'too-large']) {
    expectIncludes(appJs, `'${state}'`, `状态 ${state}`);
  }
  expectIncludes(appJs, 'box.dataset.ttsAuditionState = state;', 'data-tts-audition-state');
  expectIncludes(appJs, "btn.setAttribute('aria-busy', 'true')", 'loading aria-busy');
  expectIncludes(appJs, "hintEl.setAttribute('role', alert ? 'alert' : 'status')");

  // 只播放本次测试音频：成功回调挂载骨架，点击后才解码创建播放器。
  expectIncludes(appJs, 'function mountTtsAudition(result)');
  expectIncludes(appJs, 'mountTtsAudition(result);');
  expectIncludes(appJs, "if (modelType !== 'tts' || !testResult.isConnected) return;");
  expectIncludes(appJs, 'function releaseTtsAudition({ clearSource = true } = {})');
  expectIncludes(appJs, 'releaseTtsAudition({ clearSource: true });');
  expectIncludes(appJs, 'registerCleanup(releaseTtsAudition);');
  expectIncludes(appJs, "window.addEventListener('pagehide', onPageHide)");
  expectIncludes(appJs, 'requestAnimationFrame');
  expectIncludes(appJs, 'const binary = atob(source.base64);');
  expectIncludes(appJs, 'new Blob([decoded]');
  expectIncludes(appJs, 'URL.createObjectURL(blob)');
  expectIncludes(appJs, 'URL.revokeObjectURL(auditionUrl)');
  expectIncludes(appJs, 'audio.removeAttribute(\'src\')');
  expectIncludes(appJs, 'audio.load()');
  expectIncludes(appJs, '超过 2MB 试听上限，已跳过。');
  expectIncludes(appJs, '试听音频不可用，请重新测试。');
  expectIncludes(appJs, '无法播放试听音频，请重新测试或检查浏览器音频支持。');
  expectIncludes(appJs, '浏览器已阻止自动播放，请点播放器上的播放按钮。');
  expectIncludes(appJs, 'function ttsTestErrorMessage(err)');
  expectIncludes(appJs, '连接失败：上游未返回音频（tts_test_audio_empty），请重新测试。');
  expectIncludes(
    appJs,
    '连接失败：上游音频数据无法解析（tts_test_audio_invalid），请检查格式设置后重试。'
  );

  // 成功回调不得自动播放/自动解码；播放器不能带 autoplay/data: URL/download。
  assert.equal(appJs.includes('autoplay'), false, '试听不得写 autoplay 属性');
  assert.equal(appJs.includes('data:audio'), false, '不得使用 data: URL');
  assert.equal(appJs.includes('audio.download'), false, '试听不得设置 download');
  assert.equal(appJs.includes("setAttribute('download'"), false, '试听不得设置 download 属性');
  assert.equal(appJs.includes('试听历史'), false, '不做试听历史');
  assert.equal(appJs.includes('保存音频'), false, '不做保存音频');
  assert.equal(appJs.includes('另存'), false, '不做另存');
  // Base64 只在闭包中流转，不写入 DOM 属性/存储/页面 URL。
  const auditionStart = appJs.indexOf('const AI_TTS_AUDITION_MAX_BYTES');
  const auditionEnd = appJs.indexOf('const onAuditionClick');
  assert.ok(auditionStart > -1 && auditionEnd > auditionStart, '缺少试听实现块');
  const auditionBlock = appJs.slice(auditionStart, auditionEnd);
  for (const forbidden of ['localStorage', 'sessionStorage', 'indexedDB', 'history.', 'location.']) {
    assert.equal(auditionBlock.includes(forbidden), false, `试听实现不得使用 ${forbidden}`);
  }
});

test('CSS：试听块整行、按钮 >=40px、播放器不溢出', () => {
  const start = css.indexOf('.ai-tts-audition {');
  assert.notEqual(start, -1, '缺少 .ai-tts-audition 样式');
  const block = css.slice(start, start + 2000);
  for (const selector of [
    '.ai-tts-audition {',
    '.ai-tts-audition-row {',
    '.ai-tts-audition-btn {',
    '.ai-tts-audition-hint {',
    '.ai-tts-audition audio {',
  ]) {
    expectIncludes(block, selector, selector);
  }
  expectIncludes(block, 'flex-basis: 100%');
  expectIncludes(block, 'min-height: 40px');
  expectIncludes(block, 'width: 100%');
  expectIncludes(block, 'max-width: 100%');
  expectIncludes(block, '@media (max-width: 480px)');
  assert.equal(block.includes('#fff'), false, '试听样式不应硬编码白色');
});
