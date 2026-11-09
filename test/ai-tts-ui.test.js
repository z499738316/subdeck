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

test('编辑器：provider 切换、旧 OpenAI 字段保留、摘要与 Key 掩码', () => {
  expectIncludes(appJs, "ttsProviderSelectHtml('ai-tts-provider', provider, { dataTc: true })");
  expectIncludes(appJs, 'id="ai-tts-provider-fields"');
  expectIncludes(appJs, "advancedId: 'ai-tts-advanced'");
  expectIncludes(appJs, 'const renderLegacyOpenAiTtsFields = (draft) =>');
  expectIncludes(appJs, 'id="ai-type-voices"');
  expectIncludes(appJs, 'id="ai-type-sample-rates"');
  expectIncludes(appJs, "provider === 'openai'");
  expectIncludes(appJs, '旧 OpenAI 字段（voices/formats/sampleRates/strictVoices）已隐藏并保留');
  expectIncludes(appJs, 'let ttsProviderExplicit = Boolean(');
  expectIncludes(appJs, "if (key === 'provider' && !ttsProviderExplicit) return;");
  expectIncludes(appJs, '<span>上游供应商</span>');
  expectIncludes(appJs, 'AI_TTS_PROVIDER_UI[provider].short');
  expectIncludes(appJs, 'function aiTtsProviderBadgeHtml');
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

test('聚合信息：provider 短名、默认音色与五 provider 说明', () => {
  expectIncludes(appJs, 'const ttsModel = models.find(');
  expectIncludes(appJs, 'ttsModel.ai?.typeConfig?.defaultVoice');
  expectIncludes(appJs, 'ttsModel.ai?.typeConfig?.format');
  expectIncludes(appJs, 'AI_TTS_PROVIDER_UI[aiTtsProviderOf(ttsModel.ai)].short');
  expectIncludes(appJs, '当前 TTS：');
  expectIncludes(appJs, '新 provider 最多 300 个 Unicode 码点');
  expectIncludes(appJs, '旧 OpenAI 兼容资源最多 4096');
  expectIncludes(appJs, '超时 120s；音频 32MB / 原始响应 48MB / 单行 8MB');
  expectIncludes(appJs, 'MiniMax 可能返回 302 音频 URL（唯一非二进制例外）');
  expectIncludes(appJs, '计费按 <code>characters</code>');
  expectIncludes(appJs, 'azure 与新 provider 在完整音频成功后计费');
  expectIncludes(appJs, '旧 OpenAI 兼容资源保持 1.33.1');
  expectIncludes(appJs, 'v3(2.0) 的别名回落到默认音色（小何 2.0）');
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
