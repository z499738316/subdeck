import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

/*
 * P0 前端静态契约：类型选择、能力面板、列表筛选、聚合场景与网关信息。
 * 真实交互由 ai-aggregate-ui.test.js 的真实 Chrome 用例覆盖；这里锁定
 * 选择器、文案与 CSS 断点，避免后续被动改坏 02-ui 的契约。
 */

const appJs = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8');

const TYPE_KEYS = [
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
];

const P0_CSS_START = css.indexOf('/* === AI 模型类型（P0）=== */');
const p0Css = P0_CSS_START === -1 ? '' : css.slice(P0_CSS_START);

function expectIncludes(source, text, label = text) {
  assert.ok(source.includes(text), `缺少 ${label}`);
}

test('前端类型常量：8 类模型、13 项能力、7 个场景与端点映射', () => {
  for (const key of TYPE_KEYS) {
    assert.match(appJs, new RegExp(`\\n  ${key}: \\{`), `缺少 AI_MODEL_TYPE_UI.${key}`);
  }
  assert.equal((appJs.match(/modelPlaceholder:/g) || []).length, 8);
  // 11 个端点协议 + 8 个模型类型都各自带地址占位（TTS 不再新增端点类型）。
  assert.equal((appJs.match(/basePlaceholder:/g) || []).length, 19);
  assert.equal((appJs.match(/allowedCapabilities:/g) || []).length, 8);
  for (const key of [
    'text',
    'vision',
    'audio_in',
    'video_in',
    'audio_out',
    'image_out',
    'video_out',
    'tool_call',
    'json',
    'stream',
    'reasoning',
    'search',
    'voice_clone',
  ]) {
    expectIncludes(appJs, `['${key}',`, `能力 ${key}`);
  }
  for (const scene of ['对话网关', '向量网关', '重排网关', '语音网关', '图像网关', '视频网关', '审核网关']) {
    expectIncludes(appJs, `label: '${scene}'`, scene);
  }
  expectIncludes(appJs, "modelTypes: ['tts', 'asr']", '语音场景接受 TTS/ASR');

  // 新端点协议只用于非对话类型，不进入对话端点候选。
  for (const [type, path] of [
    ['embeddings', '/v1/embeddings'],
    ['jina-rerank', '/v1/rerank'],
    ['audio-speech', '/v1/audio/speech'],
    ['audio-transcription', '/v1/audio/transcriptions'],
    ['image-generation', '/v1/images/generations'],
    ['openai-video', '/v1/videos'],
    ['moderation', '/v1/moderations'],
  ]) {
    expectIncludes(appJs, type.includes('-') ? `'${type}':` : `${type}:`, `端点 ${type}`);
    expectIncludes(appJs, path, `端点路径 ${path}`);
  }
  expectIncludes(appJs, 'const AI_ENDPOINT_TYPE_NAMES = [');
  expectIncludes(appJs, "const AI_CHAT_ENDPOINT_TYPES = AI_ENDPOINT_TYPE_NAMES;");
  for (const name of ['openai', 'openai-response', 'openai-response-compact', 'anthropic']) {
    expectIncludes(appJs, `  '${name}',`, `对话端点 ${name}`);
  }
});

test('新建 AI 弹窗：类型选择、非对话锁定端点与 Bearer 提示', () => {
  expectIncludes(appJs, 'id="new-ai-model-type" role="radiogroup"');
  expectIncludes(appJs, 'class="ai-type-card compact');
  expectIncludes(appJs, 'data-new-model-type="${type}" role="radio"');
  expectIncludes(appJs, 'id="new-ai-endpoint-lock"');
  expectIncludes(appJs, 'id="new-ai-endpoint-lock-text"');
  // 对话类型复用编辑器的端点列表与添加菜单。
  expectIncludes(appJs, 'id="new-ai-endpoint-list"');
  expectIncludes(appJs, 'id="new-ai-endpoint-add"');
  expectIncludes(appJs, 'id="new-ai-endpoint-add-menu"');
  expectIncludes(appJs, 'function aiEndpointRowErrors(');
  expectIncludes(appJs, 'function aiEndpointAddMenuHtml(');
  expectIncludes(appJs, '端点类型：');
  expectIncludes(appJs, '非对话类型只使用 1 个端点；创建后可在编辑器中调整路径。');
  expectIncludes(appJs, '非对话类型统一使用 Authorization: Bearer');
  expectIncludes(appJs, 'thinkingPolicy');
  expectIncludes(appJs, 'modelType: selectedAiModelType');
  expectIncludes(appJs, 'capabilities: []');
  expectIncludes(appJs, 'typeConfig: ttsConfig');
  expectIncludes(appJs, 'limits: {}');
});

test('编辑器：模型类型与能力面板、类型配置、摘要与通用限制', () => {
  expectIncludes(appJs, 'class="panel ai-type-panel" id="ai-type-panel"');
  expectIncludes(appJs, 'id="ai-type-grid" role="radiogroup"');
  expectIncludes(appJs, 'id="ai-type-capabilities"');
  expectIncludes(appJs, 'id="ai-type-cap-error" role="alert"');
  expectIncludes(appJs, 'id="ai-type-config"');
  expectIncludes(appJs, 'id="ai-type-advanced"');
  expectIncludes(appJs, 'id="ai-limit-context-window"');
  expectIncludes(appJs, 'id="ai-limit-max-output-tokens"');
  expectIncludes(appJs, 'id="ai-type-warning" role="alert"');
  expectIncludes(appJs, 'id="ai-type-summary"');
  expectIncludes(appJs, '模型类型与能力');
  expectIncludes(appJs, '类型是“任务场景”，端点是“调用协议”。一个模型只选一个类型，能力可以多选。');
  expectIncludes(appJs, '勾选任意输入/输出模态后显示「多模态」标签；保存时只提交类型允许的能力。');
  expectIncludes(appJs, '仅保存、回显与审计展示，不参与路由、限流或请求改写。');
  expectIncludes(appJs, '对话类型没有专属配置；可在预算与计费中设置 token 价格。');
  for (const id of [
    'ai-type-dimensions',
    'ai-type-max-input-tokens',
    'ai-type-max-documents',
    'ai-type-formats',
    'ai-type-languages',
    'ai-type-diarization',
    'ai-type-timestamps',
    'ai-type-sizes',
    'ai-type-max-images',
    'ai-type-durations',
    'ai-type-categories',
  ]) {
    expectIncludes(appJs, `id: '${id}'`, id);
  }
  // TTS 旧 OpenAI 兼容字段已删除，改为五 provider 动态表单与重存提示。
  for (const id of ['ai-type-voices', 'ai-type-sample-rates', 'ai-type-strict-voices']) {
    assert.equal(appJs.includes(`id="${id}"`), false, `旧字段仍在：${id}`);
  }
  expectIncludes(appJs, "ttsProviderSelectHtml('ai-tts-provider'");
  expectIncludes(appJs, 'id="ai-tts-provider-fields"');
  expectIncludes(appJs, 'id="ai-tts-resave"');
  expectIncludes(appJs, 'id="${prefix}default-voice"');
  expectIncludes(appJs, 'id="${prefix}format"');
  expectIncludes(appJs, '切换模型类型');
  expectIncludes(appJs, '不兼容');
  expectIncludes(appJs, '该类型只能配置 1 个端点。');
  expectIncludes(appJs, '该类型只允许');
  expectIncludes(appJs, 'data-endpoint-type-locked');
  expectIncludes(appJs, '替换为推荐端点');
});

test('资源列表：类型徽标、筛选与空态', () => {
  expectIncludes(appJs, 'function aiModelTypeBadgeHtml');
  expectIncludes(appJs, 'data-ai-model-type="${type}"');
  expectIncludes(appJs, 'aiTypeFilter');
  expectIncludes(appJs, 'id="ai-type-filter" role="group" aria-label="模型类型筛选"');
  expectIncludes(appJs, 'data-ai-type-filter="${key}" aria-pressed=');
  expectIncludes(appJs, '该类型下还没有模型');
  expectIncludes(appJs, '切换到「全部」查看其他模型，或新建一个「');
  expectIncludes(appJs, 'data-ai-empty-create');
  expectIncludes(appJs, "openCreateModal({\n        kind: 'ai_model',");
});

test('聚合场景：7 个选项、过滤、兼容警告与不兼容原因', () => {
  expectIncludes(appJs, 'id="agg-ai-scene"');
  expectIncludes(appJs, 'class="agg-ai-scene-grid" role="radiogroup" aria-label="网关场景"');
  expectIncludes(appJs, 'data-ai-scene="${scene}" role="radio"');
  expectIncludes(appJs, 'id="agg-ai-scene-hint"');
  expectIncludes(appJs, 'id="agg-ai-scene-warning" role="alert"');
  expectIncludes(appJs, 'function aiModalityBadgeHtml');
  expectIncludes(appJs, 'class="mini-badge ai-modality-badge"');
  expectIncludes(appJs, '有 ${incompatIds.length} 个模型与当前场景不兼容，请移除后再保存。');
  expectIncludes(appJs, 'agg-ai-incompat-reason');
  expectIncludes(appJs, '不能加入${escapeHtml(sceneInfo.label)}。');
  expectIncludes(appJs, '（不兼容：');
  expectIncludes(appJs, '没有兼容的可添加模型');
  expectIncludes(appJs, '该聚合还没有');
  expectIncludes(appJs, '/v1/audio/speech 只命中语音合成，/v1/audio/transcriptions 只命中语音识别。');
  expectIncludes(appJs, "scene: existing?.kind === 'ai' ? normalizeAiSceneUi(existing.config?.scene) : 'chat'");
});

test('网关信息：场景 pill、按场景入口与 $SUBDECK_KEY 占位', () => {
  expectIncludes(appJs, 'data-gateway-scene>场景：');
  expectIncludes(appJs, 'class="ai-gateway-config ai-gateway-endpoints"');
  expectIncludes(appJs, 'gatewayUrl)}/v1/models</code>');
  expectIncludes(appJs, '<strong>网关入口</strong>');
  expectIncludes(appJs, 'class="method-badge"');
  expectIncludes(appJs, '$SUBDECK_KEY');
  expectIncludes(appJs, '语音场景同时接受语音合成与语音识别模型');
  expectIncludes(appJs, '<code>{id}</code> 由 Subdeck 返回，客户端原样保存并回传，不要解析或拼接。');
  expectIncludes(appJs, '跨聚合、被篡改、格式错误、资源已移除或上游过期一律返回 404。');
  expectIncludes(appJs, '内容下载仅支持 <code>GET</code>，单次上限 512MB；不支持 <code>HEAD</code>/<code>Range</code>。');
  expectIncludes(appJs, '创建成功时计费一次；查询与下载不计费；后续失败不退款。');
  expectIncludes(appJs, 'OpenAI 兼容客户端环境变量');
  expectIncludes(appJs, 'gatewayUrl}/v1/messages');
  // 对话场景的旧文案逐字保留。
  expectIncludes(
    appJs,
    '网关同时兼容多种入站协议：Anthropic Messages（<code>/v1/messages</code>）、OpenAI Chat Completions（<code>/v1/chat/completions</code>）、OpenAI Responses（<code>/v1/responses</code>）与 Responses Compact（<code>/v1/responses/compact</code>）。Chat Completions 与 Anthropic Messages 互为上游时由服务端自动转换；Responses 只直通同类型端点。'
  );
  expectIncludes(appJs, 'Claude Code 环境变量');
  expectIncludes(appJs, 'OpenAI curl 测试');
});

test('连接测试：视频提示暂不支持，其他类型走类型化探测', () => {
  expectIncludes(appJs, '视频类型暂不支持连接测试；请用 /v1/videos 创建任务验证。');
  assert.ok(!appJs.includes('该类型暂不支持连接测试'), 'P1 不应再拦截全部非对话类型');
  const guard = appJs.indexOf("if (modelType === 'video') {\n      testResult.className = 'ai-test-result';");
  const probe = appJs.indexOf('api.testAiModel({ resourceId: resource.id, ai: collectAi() })');
  assert.ok(guard > -1, '缺少视频类型测试守卫');
  assert.ok(probe > -1, '缺少类型化探测调用');
  assert.ok(guard < probe, '视频守卫必须在调用探测之前');
});

test('类型相关 CSS 使用变量、具备 2 列/滚动断点，不硬编码 mockup 色', () => {
  assert.notEqual(P0_CSS_START, -1, '缺少 P0 CSS 区块');
  for (const selector of [
    '.ai-type-filter',
    '.ai-type-filter-chip',
    '.ai-type-badge',
    '.ai-type-picker',
    '.ai-type-panel',
    '.ai-type-layout',
    '.ai-type-grid',
    '.ai-type-card',
    '.ai-type-summary',
    '.ai-type-summary-row',
    '.ai-type-capability-box',
    '.ai-type-capability-label',
    '.cap-pill',
    '.ai-type-config',
    '.ai-type-tag-list',
    '.ai-type-tag',
    '.ai-type-advanced',
    '.ai-type-warning',
    '.ai-endpoint-locked',
    '.agg-ai-scene-box',
    '.agg-ai-scene-grid',
    '.agg-ai-scene-option',
    '.agg-ai-scene-hint',
    '.agg-ai-scene-warning',
    '.agg-ai-incompat-reason',
    '.ai-gateway-endpoints',
    '.method-badge',
  ]) {
    expectIncludes(p0Css, selector, selector);
  }
  expectIncludes(p0Css, '@media (max-width: 900px)');
  expectIncludes(p0Css, '@media (max-width: 720px)');
  expectIncludes(p0Css, 'grid-template-columns: repeat(2, minmax(0, 1fr))');
  expectIncludes(p0Css, 'overflow-x: auto');
  assert.equal(p0Css.includes('#fff'), false, 'P0 CSS 不应硬编码 #fff');
  assert.equal(p0Css.includes('rgba(47, 111, 237'), false, 'P0 CSS 不应硬编码 mockup 蓝');
});

test('锁定的既有契约未被本段改动', () => {
  // 非对话类型额外渲染「按单位」；chat 运行时仍严格 3 项（见 ai-pricing-ui）。
  assert.equal((appJs.match(/type="radio" name="ai-billing-mode"/g) || []).length, 4);
  assert.ok(appJs.includes("initialModelType === 'chat' ? '' : perUnitModeOptionMarkup"));
  // 聚合警告锁定文案。
  expectIncludes(appJs, '，网关会拒绝请求；请启用模型或补充 API Key。');
  // 对话端点列表只在 chat 类型渲染，非对话锁定。
  expectIncludes(appJs, 'const locked = modelType !== \'chat\';');
  // 旧版 4 个对话端点仍保留在常量中。
  for (const path of [
    '/v1/messages',
    '/v1/chat/completions',
    '/v1/responses',
    '/v1/responses/compact',
  ]) {
    expectIncludes(appJs, path, path);
  }
});
