import { api } from './api.js';
import {
  icon,
  logoMark,
  escapeHtml,
  toast,
  mountModal,
  confirmDialog,
  copyText,
  formatBytes,
  formatDateTime,
  timeAgo,
  debounce,
  slugify,
  getThemeMode,
  cycleTheme,
  themeModeLabel,
  themeModeIcon,
  helpButtonHtml,
  openHelpDialog,
} from './ui.js';
import { openAiAssistant, mountAiAssistant } from './ai.js';
import { hasStoredAccessToken, subscriptionAccessKeyView } from './access-key.js';
import { renderLogsPage } from './stats.js';
import {
  applySubscriptionPageSearch,
  mountSubscriptionPage,
  reloadSubscriptionPage,
  unmountSubscriptionPage,
  updateSubscriptionPageSubscriptions,
} from './health.js';
import {
  applyBookSourceChecksSearch,
  bookSourceSkeletonHtml,
  mountBookSourceChecks,
  unmountBookSourceChecks,
} from './book-source-checks.js';
import {
  applyTvboxCheckSearch,
  mountTvboxCheckPanel,
  openTvboxCheckOverview,
  openTvboxTemplateDialog,
  unmountTvboxCheckPanel,
} from './tvbox-checks.js';
import {
  mountNotificationSettings,
  unmountNotificationSettings,
} from './notifications.js';
import { notifyResourceSaved, openVersionHistory } from './versions.js';
import { openRuleFormats } from './rule-formats.js';
import { renderOpmlEditor } from './opml-editor.js';
import { renderServicesPage } from './services-page.js';
import { mountMcpResourceGrid } from './mcp.js';
import {
  mountMcpAggregationGrid,
  mountMcpAggregationDetailSection,
  openMcpAggregationEditor,
} from './mcp-aggregations.js';
import { openClientGuide } from './client-guide.js';
import { renderProfileEditor } from './profile-editor.js';
import { errorBannerHtml, errorMessageFor } from './error-state.js';
import { cardSkeletonRow } from './card-shell.js';
import {
  aggregateSubscriptionSelection,
  publishBadgeHtml,
  subscriptionEnabledState,
  subscriptionPublishState,
} from './subscription-state.js';
import {
  aiBudgetPanelHtml,
  budgetFieldsHtml,
  budgetUnitLabel,
  budgetUsagePreviewHtml,
  confirmZeroQuota,
  mountAiBudgetPanel,
  readBudgetFields,
  tokenBudgetAppliesToModel,
  tokenBudgetAppliesToScene,
  zeroQuotaChanges,
} from './ai-budget.js';

/* ------------------------------------------------------------------ */
/* 常量                                                                 */
/* ------------------------------------------------------------------ */

const KIND_UI = {
  rules: {
    label: '规则',
    short: '规则',
    desc: '代理规则、书源净化规则或书源目录规则',
    icon: 'shield',
    theme: 'mihomo',
    ext: 'list',
  },
  tvbox_json: {
    label: 'TVBox 源',
    short: 'TVBox',
    desc: 'TVBox JSON 订阅配置（sites / lives）',
    icon: 'tv',
    theme: 'tvbox',
    ext: 'json',
  },
  legado_book_source: {
    label: '书源合集',
    short: '书源',
    desc: '单个或合集书源 JSON，按 bookSourceUrl 去重',
    icon: 'book',
    theme: 'book',
    ext: 'json',
  },
  opml: {
    label: '订阅清单',
    short: '订阅清单',
    desc: 'RSS / Atom / 播客订阅清单，发布为 OPML 2.0',
    icon: 'scroll',
    theme: 'opml',
    ext: 'xml',
  },
  raw: {
    label: '通用文件',
    short: '通用',
    desc: '任意文本、YAML 或 JSON 内容',
    icon: 'file',
    theme: 'raw',
    ext: 'txt',
  },
  ai_model: {
    label: 'AI 模型',
    short: 'AI 模型',
    desc: '单模型上游，可配置多种兼容端点',
    icon: 'sparkles',
    theme: 'ai',
    ext: 'json',
  },
};

/*
 * 「规则」资源的子类型。子类型创建后不可变更，公开路径也不同：
 * proxy → /rules/proxy/<slug>.list，replace / toc → /rules/replacerule|/rules/tocrule/<slug>.json。
 */
const RULE_TYPE_UI = {
  proxy: {
    label: '代理规则',
    short: '代理规则',
    desc: 'mihomo / Clash rule-provider 逐行规则',
    icon: 'shield',
    theme: 'mihomo',
    ext: 'list',
    importPrefix: '',
    publicPath: (slug) => `/rules/proxy/${slug}.list`,
  },
  replace: {
    label: '书源净化规则',
    short: '净化规则',
    desc: 'Legado 替换净化规则 JSON',
    icon: 'book',
    theme: 'book',
    ext: 'json',
    importPrefix: 'replaceRule',
    publicPath: (slug) => `/rules/replacerule/${slug}.json`,
  },
  toc: {
    label: '书源目录规则',
    short: '目录规则',
    desc: 'Legado TXT 目录规则 JSON',
    icon: 'list',
    theme: 'book',
    ext: 'json',
    importPrefix: 'txtTocRule',
    publicPath: (slug) => `/rules/tocrule/${slug}.json`,
  },
};

const RULE_TYPE_ORDER = ['proxy', 'replace', 'toc'];

function resourceRuleType(resource) {
  return resource?.kind === 'rules' ? resource.ruleType || 'proxy' : '';
}

function resourceUiInfo(resource) {
  if (resource?.kind === 'rules') {
    return RULE_TYPE_UI[resource.ruleType] || RULE_TYPE_UI.proxy;
  }
  return KIND_UI[resource?.kind] || KIND_UI.raw;
}

const AGGREGATE_KIND_UI = {
  substore: {
    label: '订阅聚合',
    short: '订阅',
    desc: '从资源配置中选择订阅，发布为固定订阅链接',
    icon: 'globe',
    theme: 'mihomo',
    path: (slug) => `/sub/${slug}.yaml`,
  },
  rules: {
    label: '规则聚合',
    short: '规则',
    desc: '合并同子类型的规则资源，发布为一条固定规则链接',
    icon: 'shield',
    theme: 'mihomo',
    path: (slug, ruleType = 'proxy') =>
      (RULE_TYPE_UI[ruleType] || RULE_TYPE_UI.proxy).publicPath(slug),
  },
  tvbox: {
    label: 'TVBox',
    short: 'TVBox',
    desc: '勾选 TVBox 源，发布为固定多仓索引',
    icon: 'tv',
    theme: 'tvbox',
    path: (slug) => `/tvbox/${slug}.json`,
  },
  book_source: {
    label: '书源订阅',
    short: '书源订阅',
    desc: '自动合并全部启用中的书源合集，发布可导入 Legado 的订阅',
    icon: 'book',
    theme: 'book',
    path: (slug) => `/booksource/${slug}.json`,
  },
  profile: {
    label: '整包配置',
    short: '整包',
    desc: '订阅 + 规则集 + 策略组生成 mihomo / Nikki 整包 YAML，强制访问密钥',
    icon: 'shield',
    theme: 'mihomo',
    path: (slug) => `/profile/${slug}.yaml`,
  },
  ai: {
    label: 'AI 模型',
    short: 'AI 模型',
    desc: '勾选多个 AI 模型并设置权重，发布按权重、首个生效或常规切换的 Anthropic 网关',
    icon: 'sparkles',
    theme: 'ai',
    path: (slug) => `/cc/${slug}`,
  },
  // 仅 UI 选项：底层仍保存为 book_source + config.healthFilter=reachable。
  book_source_reachable: {
    label: '网络可达书源',
    short: '网络可达书源',
    desc: '排除疑似失效，保留未知/未体检',
    icon: 'shield',
    theme: 'book',
    path: (slug) => `/booksource/${slug}.json`,
  },
};

/*
 * 端点类型与 new-api 的 Endpoint Type 对齐。四个内置类型的名称就是
 * new-api 的原始键名；类型也可以自定义，自定义类型的协议由端点路径
 * （或类型名关键词）决定。
 */
const AI_ENDPOINT_UI = {
  openai: {
    label: 'OpenAI Chat Completions',
    short: 'Chat',
    defaultPath: '/v1/chat/completions',
    defaultMethod: 'POST',
    basePlaceholder: 'https://api.openai.com',
    baseHint: '接口地址填服务根地址；端点配置可手填 JSON，默认 {"path":"/v1/chat/completions","method":"POST"}。',
  },
  'openai-response': {
    label: 'OpenAI Responses',
    short: 'Responses',
    defaultPath: '/v1/responses',
    defaultMethod: 'POST',
    basePlaceholder: 'https://api.openai.com',
    baseHint: '使用 OpenAI Responses 协议；端点配置可手填 JSON，网关只直通，不做 Chat Completions 转换。',
  },
  'openai-response-compact': {
    label: 'OpenAI Responses Compact',
    short: 'Responses Compact',
    defaultPath: '/v1/responses/compact',
    defaultMethod: 'POST',
    basePlaceholder: 'https://api.openai.com',
    baseHint: '使用 OpenAI Responses Compact 协议；只有配置了该端点的模型才接受 /v1/responses/compact。',
  },
  anthropic: {
    label: 'Anthropic Messages',
    short: 'Anthropic',
    defaultPath: '/v1/messages',
    defaultMethod: 'POST',
    basePlaceholder: 'https://api.anthropic.com',
    baseHint: '接口地址填服务根地址；DeepSeek 用 https://api.deepseek.com + {"path":"anthropic/v1/messages","method":"POST"}，也可填 https://api.deepseek.com/anthropic + {"path":"/v1/messages","method":"POST"}。',
  },
  embeddings: {
    label: 'Embeddings',
    short: 'Embeddings',
    defaultPath: '/v1/embeddings',
    defaultMethod: 'POST',
    basePlaceholder: 'https://api.siliconflow.cn',
    baseHint: '向量模型使用 OpenAI Embeddings 协议；接口地址填服务根地址，只配置 1 个端点。',
  },
  'jina-rerank': {
    label: 'Rerank',
    short: 'Rerank',
    defaultPath: '/v1/rerank',
    defaultMethod: 'POST',
    basePlaceholder: 'https://api.siliconflow.cn',
    baseHint: '重排模型走 /v1/rerank；接口地址填服务根地址，只配置 1 个端点。',
  },
  'audio-speech': {
    label: '语音合成',
    short: 'TTS',
    defaultPath: '/v1/audio/speech',
    defaultMethod: 'POST',
    basePlaceholder: 'https://api.openai.com',
    baseHint: '客户端入口固定 /v1/audio/speech；上游供应商、鉴权与路径由 TTS 专属配置决定。',
  },
  'audio-transcription': {
    label: '语音识别',
    short: 'ASR',
    defaultPath: '/v1/audio/transcriptions',
    defaultMethod: 'POST',
    basePlaceholder: 'https://dashscope.aliyuncs.com/compatible-mode',
    baseHint: '语音识别走 /v1/audio/transcriptions；只配置 1 个端点，请求体按 multipart 原样转发。',
  },
  'image-generation': {
    label: '图像生成',
    short: 'Images',
    defaultPath: '/v1/images/generations',
    defaultMethod: 'POST',
    basePlaceholder: 'https://api.openai.com',
    baseHint: '图像生成走 /v1/images/generations；只配置 1 个端点。',
  },
  'openai-video': {
    label: '视频生成',
    short: 'Videos',
    defaultPath: '/v1/videos',
    defaultMethod: 'POST',
    basePlaceholder: 'https://api.openai.com',
    baseHint: '视频生成走 /v1/videos，创建任务后按返回的 ID 查询/下载；只配置 1 个端点。',
  },
  moderation: {
    label: '内容审核',
    short: 'Moderations',
    defaultPath: '/v1/moderations',
    defaultMethod: 'POST',
    basePlaceholder: 'https://api.openai.com',
    baseHint: '内容审核走 /v1/moderations；只配置 1 个端点。',
  },
};

// 对话类型可选的端点协议；非对话类型端点由模型类型固定，不进入候选。
const AI_ENDPOINT_TYPE_NAMES = [
  'openai',
  'openai-response',
  'openai-response-compact',
  'anthropic',
];
const AI_CHAT_ENDPOINT_TYPES = AI_ENDPOINT_TYPE_NAMES;
// TTS 端点类型固定 audio-speech；上游供应商由 typeConfig.provider 决定。
const AI_TTS_ENDPOINT_TYPES = ['audio-speech'];
const AI_TTS_PROVIDERS = ['openai', 'azure', 'volcengine-v1', 'volcengine-v3', 'minimax'];
const AI_TTS_DEFAULTS = {
  provider: 'openai',
  format: 'mp3',
  sampleRate: 24000,
  cluster: 'volcano_tts',
  resourceId: 'seed-tts-2.0',
  authMode: 'new-console',
  protocol: 'http-chunked',
  apiVersion: '2024-02-15-preview',
  v3Voice: 'zh_female_xiaohe_uranus_bigtts',
};
const AI_TTS_SAMPLE_RATES = [8000, 16000, 22050, 24000, 32000, 44100, 48000];
const AI_TTS_PROVIDER_UI = {
  openai: {
    label: 'OpenAI 兼容',
    short: 'OpenAI',
    baseUrl: 'https://api.openai.com',
    path: '/v1/audio/speech',
    formatOptions: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
    formatHint: '原样透传 response_format，由上游校验。',
    sampleRate: false,
    advanced: [],
    hint: '上游 /v1/audio/speech · Authorization: Bearer；只配置 1 个端点。',
    keyHint: '统一使用 Authorization: Bearer；auth=none 时不发送。',
    baseHint: '填服务根地址；路径固定 /v1/audio/speech。也可填任意 OpenAI 兼容网关。',
    modelHint: '原样转发给上游。',
    noAuth: true,
  },
  azure: {
    label: 'Azure OpenAI',
    short: 'Azure',
    baseUrl: '',
    path: '/openai/deployments/{model}/audio/speech',
    formatOptions: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
    formatHint: '原样透传 response_format，由上游校验。',
    sampleRate: false,
    advanced: ['apiVersion'],
    hint: '上游 /openai/deployments/{model}/audio/speech?api-version=... · api-key；deployment 使用模型名称。',
    keyHint: '只发送 api-key 头；deployment 使用模型名称，api-version 在高级参数。',
    baseHint: '必填资源域名，例如 https://my-resource.openai.azure.com；不要包含 /openai/deployments。',
    modelHint: '作为 deployment 名拼进上游 URL，必填。',
    noAuth: true,
  },
  'volcengine-v1': {
    label: '火山引擎 v1',
    short: '火山 v1',
    baseUrl: 'https://openspeech.bytedance.com',
    path: '/api/v1/tts',
    formatOptions: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
    formatHint: 'aac/flac 上游按 mp3 发送；opus 按 ogg_opus 发送；未知值按 mp3。',
    sampleRate: true,
    advanced: ['cluster'],
    hint: '上游 /api/v1/tts · Authorization: Bearer;{access_token}；Key 必须为 appid|access_token。',
    keyHint: 'Key 格式必须为 appid|access_token（两段）；发送 Authorization: Bearer;{access_token}，并写入请求体 app。',
    baseHint: '默认 https://openspeech.bytedance.com；路径 /api/v1/tts。',
    modelHint: '仅用于聚合路由，不会发送给火山 v1。',
    noAuth: false,
  },
  'volcengine-v3': {
    label: '火山引擎 v3',
    short: '火山 v3',
    baseUrl: 'https://openspeech.bytedance.com',
    path: '/api/v3/tts/unidirectional',
    formatOptions: ['mp3', 'pcm', 'opus'],
    formatHint: 'opus 按 ogg_opus 发送；wav/flac/aac 不支持，请求会返回 400。',
    sampleRate: true,
    advanced: ['authMode', 'resourceId', 'protocol'],
    hint: '上游 /api/v3/tts/unidirectional · X-Api-Key 或 AppID+AccessKey；默认 resource seed-tts-2.0。',
    keyHint: '新版控制台填单个 Key，发送 X-Api-Key；两段格式请把鉴权模式切到 legacy。',
    legacyKeyHint: '旧版鉴权必须填 appid|access_key（两段），发送 X-Api-App-Id + X-Api-Access-Key。',
    baseHint: '默认 https://openspeech.bytedance.com；路径 /api/v3/tts/unidirectional。',
    modelHint: '仅用于聚合路由，不会发送给火山 v3。',
    noAuth: false,
  },
  minimax: {
    label: 'MiniMax',
    short: 'MiniMax',
    baseUrl: 'https://api.minimax.chat',
    path: '/v1/t2a_v2',
    formatOptions: ['mp3', 'pcm', 'flac', 'wav'],
    formatHint: 'opus/aac 不支持，请求会返回 400。',
    sampleRate: true,
    advanced: [],
    hint: '上游 /v1/t2a_v2 · Authorization: Bearer；voice_setting.voice_id 使用 voice/defaultVoice；请求级 speed 0.5–2.0，vol/pitch 固定。',
    keyHint: '统一使用 Authorization: Bearer。',
    baseHint: '默认 https://api.minimax.chat；路径 /v1/t2a_v2。',
    modelHint: '发送为上游 model，必填。',
    noAuth: true,
  },
};

/** 只接受五种受支持供应商；缺失或非法返回 ''，不回落 openai。 */
function normalizeTtsProviderUi(value) {
  const provider = String(value ?? '').trim().toLowerCase();
  return AI_TTS_PROVIDERS.includes(provider) ? provider : '';
}

/**
 * provider 下拉：合法值正常选中；空值显示占位；非法值原样保留并标注，
 * 保存前必须改成五值之一，不静默降级为 openai。
 */
function ttsProviderSelectHtml(id, value, { dataTc = false } = {}) {
  const raw = String(value ?? '').trim().toLowerCase();
  const active = normalizeTtsProviderUi(raw);
  const placeholder = raw && !active
    ? `<option value="${escapeHtml(raw)}" selected>${escapeHtml(raw)}（无效值，请重新选择）</option>`
    : `<option value="" ${active ? '' : 'selected'}>请选择上游供应商</option>`;
  return `<select id="${id}" ${dataTc ? 'data-tc-key="provider" data-tc-kind="select"' : ''} data-tts-provider>
    ${placeholder}${AI_TTS_PROVIDERS.map(
      (provider) =>
        `<option value="${provider}" ${provider === active ? 'selected' : ''}>${AI_TTS_PROVIDER_UI[provider].label}</option>`
    ).join('')}
  </select>`;
}

function ttsFormatLabel(format) {
  const labels = {
    mp3: 'mp3（audio/mpeg，推荐）',
    pcm: 'pcm（application/octet-stream）',
    opus: 'opus（audio/ogg）',
    ogg_opus: 'ogg_opus（audio/ogg）',
    wav: 'wav（audio/wav）',
    flac: 'flac（audio/flac）',
    aac: 'aac（audio/aac）',
  };
  return labels[format] || format;
}

function ttsVoiceLabel(voice) {
  const value = String(voice ?? '').trim();
  if (!value) return '';
  return value === AI_TTS_DEFAULTS.v3Voice ? '小何 2.0' : value;
}

function ttsVoicePlaceholder(provider) {
  return {
    openai: 'alloy / nova / shimmer 或上游音色 ID',
    azure: 'alloy / nova / shimmer 或上游音色 ID',
    'volcengine-v1': '留空则请求必须传 voice；如 alloy、zh_male_...',
    'volcengine-v3': 'zh_female_xiaohe_uranus_bigtts',
    minimax: 'male-qn-qingse / female-shaonv 等',
  }[provider] || '';
}

function ttsVoiceHint(provider) {
  return {
    openai: '留空时请求必须传 voice，否则返回 400。',
    azure: '留空时请求必须传 voice，否则返回 400。',
    'volcengine-v1': '留空时请求必须传 voice；六个 OpenAI 别名会自动映射到 1.0 音色。',
    'volcengine-v3': '留空时服务端使用小何 2.0。',
    minimax: '留空时请求必须传 voice，否则返回 400。',
  }[provider] || '';
}

function ttsProviderDisplayPath(provider) {
  if (provider === 'azure') return '/openai/deployments/{model}/audio/speech?api-version=...';
  const info = AI_TTS_PROVIDER_UI[provider];
  return info ? info.path : AI_ENDPOINT_UI['audio-speech'].defaultPath;
}

function ttsProviderDefaultValue(provider, key, draft = {}) {
  const raw = draft?.[key];
  if (raw !== undefined && raw !== null && raw !== '') return { value: raw, auto: false };
  if (key === 'defaultVoice') {
    return provider === 'volcengine-v3'
      ? { value: AI_TTS_DEFAULTS.v3Voice, auto: true }
      : { value: '', auto: false };
  }
  const defaults = {
    format: AI_TTS_DEFAULTS.format,
    sampleRate: AI_TTS_DEFAULTS.sampleRate,
    cluster: AI_TTS_DEFAULTS.cluster,
    resourceId: AI_TTS_DEFAULTS.resourceId,
    authMode: AI_TTS_DEFAULTS.authMode,
    protocol: AI_TTS_DEFAULTS.protocol,
    apiVersion: AI_TTS_DEFAULTS.apiVersion,
  };
  return key in defaults ? { value: defaults[key], auto: true } : { value: '', auto: false };
}

/**
 * 新建与编辑器共用的 TTS provider 字段。prefix 决定控件 id；
 * dataTc 为 true 时同时输出 captureTypeConfig 需要的 data-tc-* 属性。
 * 值缺失时按 provider 补默认并标记 data-tts-auto，切换 provider 时只替换自动值。
 */
function ttsProviderFieldsHtml(provider, draft, {
  prefix,
  containerId,
  advancedId,
  dataTc = false,
} = {}) {
  const info = AI_TTS_PROVIDER_UI[provider];
  if (!info) return '';
  const tc = (key, kind) =>
    [dataTc ? `data-tc-key="${key}" data-tc-kind="${kind}"` : '', `data-tts-field="${key}"`]
      .filter(Boolean)
      .join(' ');
  const autoAttr = (auto) => (auto ? ' data-tts-auto="1"' : '');
  const error = (key) =>
    dataTc ? `<small class="form-error" data-tc-error="${key}" role="alert" hidden></small>` : '';
  const fields = [];

  const voice = ttsProviderDefaultValue(provider, 'defaultVoice', draft);
  fields.push(`
    <label class="field">
      <span>默认音色（可选）</span>
      <div class="tts-default-voice-row">
        <input id="${prefix}default-voice" ${tc('defaultVoice', 'text')}${autoAttr(voice.auto)} maxlength="128" autocomplete="off" spellcheck="false" value="${escapeHtml(voice.value)}" placeholder="${ttsVoicePlaceholder(provider)}">
        ${provider === 'volcengine-v3' ? '<button type="button" class="btn small ghost" data-tts-use-v3-voice>使用小何 2.0</button>' : ''}
      </div>
      ${voice.value ? `<small class="tts-voice-id" title="${escapeHtml(voice.value)}">${escapeHtml(ttsVoiceLabel(voice.value))} · <code>${escapeHtml(voice.value)}</code></small>` : ''}
      <small class="form-note">请求带 voice 时以请求为准；此处仅作缺省回退。资源不保存音色列表，也不会自动拉取音色。${ttsVoiceHint(provider)}</small>
      ${error('defaultVoice')}
    </label>`);

  const format = ttsProviderDefaultValue(provider, 'format', draft);
  const current = String(format.value ?? '');
  const options = info.formatOptions;
  const invalid = options.includes(current)
    ? ''
    : `<option value="${escapeHtml(current)}" selected>${escapeHtml(current || '空值')}（当前值不受支持）</option>`;
  fields.push(`
    <label class="field">
      <span>默认格式</span>
      <select id="${prefix}format" ${tc('format', 'select')}${autoAttr(format.auto)}>
        ${invalid}${options
          .map(
            (item) =>
              `<option value="${item}" ${item === current ? 'selected' : ''}>${ttsFormatLabel(item)}</option>`
          )
          .join('')}
      </select>
      <small class="form-note">客户端可用 response_format 覆盖。${info.formatHint}</small>
      ${error('format')}
    </label>`);

  if (info.sampleRate) {
    const sampleRate = ttsProviderDefaultValue(provider, 'sampleRate', draft);
    const current = Number(sampleRate.value);
    const invalid = AI_TTS_SAMPLE_RATES.includes(current)
      ? ''
      : `<option value="${escapeHtml(String(current))}" selected>${escapeHtml(String(current))} Hz（当前值不受支持）</option>`;
    fields.push(`
      <label class="field">
        <span>默认采样率</span>
        <select id="${prefix}sample-rate" ${tc('sampleRate', 'select')} data-tc-value-type="number"${autoAttr(sampleRate.auto)}>
          ${invalid}${AI_TTS_SAMPLE_RATES.map(
            (rate) =>
              `<option value="${rate}" ${rate === current ? 'selected' : ''}>${rate} Hz${rate === 24000 ? '（默认）' : ''}</option>`
          ).join('')}
        </select>
        <small class="form-note">发送为 audio_params.sample_rate。</small>
        ${error('sampleRate')}
      </label>`);
  }

  const advanced = [];
  let customAdvanced = false;
  const advancedField = (provider, key) => {
    const state = ttsProviderDefaultValue(provider, key, draft);
    // 资源会显式保存默认值；只有值确实偏离默认时才展开高级区。
    if (String(state.value) !== String(AI_TTS_DEFAULTS[key])) customAdvanced = true;
    return state;
  };
  if (provider === 'azure') {
    const apiVersion = advancedField(provider, 'apiVersion');
    advanced.push(`
      <label class="field">
        <span>API 版本</span>
        <input id="${prefix}api-version" ${tc('apiVersion', 'text')}${autoAttr(apiVersion.auto)} maxlength="64" autocomplete="off" spellcheck="false" value="${escapeHtml(apiVersion.value)}">
        <small class="form-note">作为 api-version 查询参数发送，默认 2024-02-15-preview。</small>
        ${error('apiVersion')}
      </label>`);
  }
  if (provider === 'volcengine-v1') {
    const cluster = advancedField(provider, 'cluster');
    advanced.push(`
      <label class="field">
        <span>Cluster</span>
        <input id="${prefix}cluster" ${tc('cluster', 'text')}${autoAttr(cluster.auto)} maxlength="64" autocomplete="off" spellcheck="false" value="${escapeHtml(cluster.value)}">
        <small class="form-note">发送为 app.cluster，默认 volcano_tts。</small>
        ${error('cluster')}
      </label>`);
  }
  if (provider === 'volcengine-v3') {
    const authMode = advancedField(provider, 'authMode');
    const resourceId = advancedField(provider, 'resourceId');
    const protocol = advancedField(provider, 'protocol');
    advanced.push(`
      <label class="field">
        <span>鉴权模式</span>
        <select id="${prefix}auth-mode" ${tc('authMode', 'select')}${autoAttr(authMode.auto)}>
          <option value="new-console" ${authMode.value === 'new-console' ? 'selected' : ''}>new-console（单 Key，X-Api-Key）</option>
          <option value="legacy" ${authMode.value === 'legacy' ? 'selected' : ''}>legacy（appid|access_key）</option>
        </select>
        ${error('authMode')}
      </label>
      <label class="field">
        <span>Resource ID</span>
        <input id="${prefix}resource-id" ${tc('resourceId', 'text')}${autoAttr(resourceId.auto)} maxlength="64" autocomplete="off" spellcheck="false" value="${escapeHtml(resourceId.value)}">
        <small class="form-note">发送为 X-Api-Resource-Id；2.0 资源必须搭配 2.0 音色。</small>
        ${error('resourceId')}
      </label>
      <label class="field">
        <span>协议</span>
        <select id="${prefix}protocol" ${tc('protocol', 'select')}${autoAttr(protocol.auto)}>
          <option value="http-chunked" ${protocol.value === 'http-chunked' ? 'selected' : ''}>http-chunked（NDJSON）</option>
          <option value="sse" ${protocol.value === 'sse' ? 'selected' : ''} disabled>sse（暂不支持）</option>
        </select>
        ${protocol.value === 'sse' ? '<small class="form-error" role="alert">当前协议暂不支持，请选择 http-chunked</small>' : ''}
        ${error('protocol')}
      </label>`);
  }
  const advancedHtml = advanced.length
    ? `<details class="ai-type-advanced" id="${advancedId}" ${customAdvanced ? 'open' : ''}>
        <summary>高级参数${customAdvanced ? ' · 已自定义' : ''}</summary>
        <div class="tts-advanced-grid">${advanced.join('')}</div>
      </details>`
    : '';

  const resourceId = String(ttsProviderDefaultValue(provider, 'resourceId', draft).value || '');
  const voiceId = String(voice.value || '');
  let voiceWarning = '';
  if (provider === 'volcengine-v3') {
    if (/(^|[-_.])2\.0($|[-_.])/.test(resourceId) && /_mars_bigtts$/.test(voiceId)) {
      voiceWarning = '当前 Resource ID 为 2.0，但默认音色看起来是 1.0 音色；上游会拒绝，请改用 2.0 音色（如小何 2.0）。';
    } else if (/(^|[-_.])1\.0($|[-_.])/.test(resourceId) && /_uranus_bigtts$/.test(voiceId)) {
      voiceWarning = '1.0 Resource 不支持 2.0 音色；请改用 1.0 音色或切换 Resource ID。';
    }
  } else if (provider === 'volcengine-v1' && /_uranus_bigtts$/.test(voiceId)) {
    voiceWarning = '火山 v1 使用 1.0 音色族；小何 2.0 可能不可用。';
  }
  const aliasHelp = ['volcengine-v1', 'volcengine-v3'].includes(provider)
    ? `<details class="ai-type-advanced tts-alias-help" id="${prefix}alias-help">
        <summary>音色与别名说明</summary>
        <p class="form-note">alloy → zh_male_M392_conversation_wvae_bigtts；echo → zh_male_wenhao_mars_bigtts；fable → zh_female_tianmei_mars_bigtts；onyx → zh_male_zhibei_mars_bigtts；nova → zh_female_shuangkuaisisi_mars_bigtts；shimmer → zh_female_cancan_mars_bigtts。</p>
        <p class="form-note">${
          provider === 'volcengine-v3'
            ? 'v3 使用 1.0 Resource 时应用上述映射；使用 2.0 Resource（seed-tts-2.0 / seed-icl-2.0）时六个别名回落到默认音色，不会静默映射到 1.0 音色。未知音色原样透传。'
            : 'v1 始终应用上述映射；未知非别名 voice 原样透传。'
        }</p>
      </details>`
    : '';

  return `${fields.join('')}
    ${advancedHtml}
    ${aliasHelp}
    <small class="tts-warn" data-tts-voice-warning role="status" ${voiceWarning ? '' : 'hidden'}>${escapeHtml(voiceWarning)}</small>`;
}

/**
 * 读取 provider 专属字段。返回 { draft, auto }；auto 标记程序填充的默认值，
 * 切换 provider 时只允许替换 auto 或空值，不覆盖用户手填内容。
 */
function readTtsProviderForm(root, provider) {
  const els = new Map();
  root.querySelectorAll('[data-tts-field]').forEach((el) => {
    els.set(el.dataset.ttsField, el);
  });
  const read = (key, { number = false } = {}) => {
    const el = els.get(key);
    if (!el) return { present: false, value: '', auto: false };
    const raw = String(el.value ?? '').trim();
    const value = number && raw !== '' ? Number(raw) : raw;
    return { present: true, value, auto: el.dataset.ttsAuto === '1' };
  };
  const draft = {};
  const auto = {};
  for (const key of ['defaultVoice', 'format', 'cluster', 'resourceId', 'authMode', 'protocol', 'apiVersion']) {
    const item = read(key);
    if (!item.present) continue;
    if (item.value !== '') draft[key] = item.value;
    if (item.auto) auto[key] = true;
  }
  const sampleRate = read('sampleRate', { number: true });
  if (sampleRate.present && sampleRate.value !== '') {
    draft.sampleRate = sampleRate.value;
    if (sampleRate.auto) auto.sampleRate = true;
  }
  return { draft, auto };
}

/** 合并 provider 切换：保留用户手填值，丢弃上一 provider 自动填充的默认值。 */
function switchTtsProviderDraft(draft, provider, current) {
  const next = { ...(draft || {}), ...(current?.draft || {}) };
  for (const [key, isAuto] of Object.entries(current?.auto || {})) {
    if (isAuto) delete next[key];
  }
  next.provider = provider;
  return next;
}

/** 按 provider 校验 TTS 专属字段；返回阻止保存的字段级错误。 */
function validateTtsProviderFields({
  provider,
  rawProvider = '',
  draft,
  baseUrl,
  apiKey,
  hasKey,
  noAuth,
}) {
  const errors = [];
  const push = (field, message) => errors.push({ field, message });
  const normalized = normalizeTtsProviderUi(provider);
  const raw = String(rawProvider || draft?.provider || '').trim().toLowerCase();
  if (!raw) {
    push('provider', '请选择上游供应商');
    return errors;
  }
  if (!normalized) {
    push('provider', '当前供应商不是受支持的五种之一，请重新选择');
    return errors;
  }
  const info = AI_TTS_PROVIDER_UI[normalized];
  if (!String(baseUrl || '').trim()) {
    push(
      'baseUrl',
      normalized === 'azure'
        ? 'Azure OpenAI 必须填写资源域名，例如 https://my-resource.openai.azure.com'
        : '请填写接口地址'
    );
  }
  const voice = String(draft.defaultVoice ?? '').trim();
  if (Array.from(voice).length > 128) push('defaultVoice', '默认音色不能超过 128 个字符');
  if (/[\u0000-\u001f\u007f]/.test(voice)) push('defaultVoice', '默认音色不能包含控制字符');
  const format = String(draft.format ?? AI_TTS_DEFAULTS.format);
  if (!info.formatOptions.includes(format)) {
    push('format', `当前格式在${info.short}不受支持，请选择 ${info.formatOptions.join(' / ')}`);
  }
  if (info.sampleRate) {
    const rate = Number(draft.sampleRate ?? AI_TTS_DEFAULTS.sampleRate);
    if (!AI_TTS_SAMPLE_RATES.includes(rate)) {
      push('sampleRate', '采样率必须是 8000–48000 的预设值');
    }
  }
  if (normalized === 'azure') {
    const apiVersion = String(draft.apiVersion ?? AI_TTS_DEFAULTS.apiVersion).trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(apiVersion)) {
      push('apiVersion', 'api-version 格式应类似 2024-02-15-preview');
    }
  }
  if (normalized === 'volcengine-v1') {
    const cluster = String(draft.cluster ?? AI_TTS_DEFAULTS.cluster).trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(cluster)) {
      push('cluster', 'Cluster 只能包含字母、数字、点、下划线、短横线，最长 64 个字符');
    }
  }
  if (normalized === 'volcengine-v3') {
    const authMode = String(draft.authMode ?? AI_TTS_DEFAULTS.authMode);
    if (!['new-console', 'legacy'].includes(authMode)) {
      push('authMode', '请选择有效的鉴权模式');
    }
    const resourceId = String(draft.resourceId ?? AI_TTS_DEFAULTS.resourceId).trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(resourceId)) {
      push('resourceId', 'Resource ID 只能包含字母、数字、点、下划线、短横线，最长 64 个字符');
    }
    const protocol = String(draft.protocol ?? AI_TTS_DEFAULTS.protocol);
    if (protocol === 'sse' || !['http-chunked', 'sse'].includes(protocol)) {
      push('protocol', '当前协议暂不支持，请选择 http-chunked');
    }
  }
  if (!info.noAuth && noAuth) {
    push('noAuth', '火山引擎必须填写 API Key，已关闭「不需要鉴权」');
  }
  const key = String(apiKey || '').trim();
  if (!noAuth && !key && !hasKey) {
    push('apiKey', '请填写 API Key，或勾选「上游不需要鉴权」（仅 OpenAI/Azure/MiniMax）');
  }
  if (key) {
    const segments = key.split('|');
    if (normalized === 'volcengine-v1' && segments.length !== 2) {
      push('apiKey', '火山 v1 的 Key 必须是 appid|access_token 两段');
    }
    if (normalized === 'volcengine-v3') {
      const authMode = String(draft.authMode ?? AI_TTS_DEFAULTS.authMode);
      if (authMode === 'legacy' && segments.length !== 2) {
        push('apiKey', '旧版鉴权必须填写 appid|access_key 两段');
      }
      if (authMode === 'new-console' && segments.length > 1) {
        push('apiKey', '新版控制台只填单个 Key；两段格式请把鉴权模式切到 legacy');
      }
    }
  }
  return errors;
}

/**
 * 只提交当前 provider 白名单字段；voices/formats/sampleRates/strictVoices/
 * speaker 等旧字段不会写入 typeConfig。
 */
const AI_TTS_TYPE_CONFIG_KEYS = {
  openai: ['defaultVoice', 'format'],
  azure: ['defaultVoice', 'format', 'apiVersion'],
  'volcengine-v1': ['defaultVoice', 'format', 'sampleRate', 'cluster'],
  'volcengine-v3': [
    'defaultVoice',
    'format',
    'sampleRate',
    'authMode',
    'resourceId',
    'protocol',
  ],
  minimax: ['defaultVoice', 'format', 'sampleRate'],
};

function ttsTypeConfigFromForm(provider, draft) {
  const normalized = normalizeTtsProviderUi(provider);
  const config = { provider: normalized || String(provider || '').trim().toLowerCase() };
  for (const key of AI_TTS_TYPE_CONFIG_KEYS[normalized] || []) {
    const value = draft?.[key];
    if (value === undefined || value === null || value === '') continue;
    config[key] = key === 'sampleRate' ? Number(value) : value;
  }
  return config;
}

function ttsKeyHintForProvider(provider, draft = {}) {
  const info = AI_TTS_PROVIDER_UI[provider];
  if (!info) return '请先选择上游供应商。';
  if (provider === 'volcengine-v3' && draft.authMode === 'legacy') {
    return info.legacyKeyHint;
  }
  return info.keyHint;
}

const AI_MODEL_TYPE_UI = {
  chat: {
    label: '对话 / LLM',
    short: '对话',
    description: '文本对话、工具调用、推理与结构化输出',
    icon: 'sparkles',
    endpointType: 'anthropic',
    scene: 'chat',
    modelPlaceholder: '例如：claude-sonnet-5',
    basePlaceholder: 'https://api.anthropic.com',
    allowedCapabilities: [
      'text', 'vision', 'audio_in', 'video_in', 'audio_out', 'image_out', 'video_out',
      'tool_call', 'json', 'stream', 'reasoning', 'search', 'voice_clone',
    ],
  },
  embedding: {
    label: '向量 / Embedding',
    short: '向量',
    description: '文本向量化，供 RAG、语义检索与聚类',
    icon: 'database',
    endpointType: 'embeddings',
    scene: 'embedding',
    modelPlaceholder: '例如：bge-m3',
    basePlaceholder: 'https://api.siliconflow.cn',
    allowedCapabilities: ['text'],
  },
  rerank: {
    label: '重排 / Rerank',
    short: '重排',
    description: '对召回结果二次排序，提升检索精度',
    icon: 'list',
    endpointType: 'jina-rerank',
    scene: 'rerank',
    modelPlaceholder: '例如：bge-reranker-v2-m3',
    basePlaceholder: 'https://api.siliconflow.cn',
    allowedCapabilities: ['text'],
  },
  tts: {
    label: '语音合成 / TTS',
    short: '语音合成',
    description: '文本转语音，音色、格式与采样率',
    icon: 'play',
    endpointType: 'audio-speech',
    endpointTypes: AI_TTS_ENDPOINT_TYPES,
    scene: 'speech',
    modelPlaceholder: '例如：qwen3-tts-flash',
    basePlaceholder: 'https://dashscope.aliyuncs.com/compatible-mode',
    allowedCapabilities: ['text', 'audio_out', 'voice_clone'],
  },
  asr: {
    label: '语音识别 / ASR',
    short: '语音识别',
    description: '音频转文字、说话人分离与时间戳',
    icon: 'scroll',
    endpointType: 'audio-transcription',
    scene: 'speech',
    modelPlaceholder: '例如：fun-asr',
    basePlaceholder: 'https://dashscope.aliyuncs.com/compatible-mode',
    allowedCapabilities: ['audio_in', 'text'],
  },
  image: {
    label: '图像生成',
    short: '图像',
    description: '文生图、图生图与图像编辑',
    icon: 'folder',
    endpointType: 'image-generation',
    scene: 'image',
    modelPlaceholder: '例如：gpt-image-1',
    basePlaceholder: 'https://api.openai.com',
    allowedCapabilities: ['text', 'image_out'],
  },
  video: {
    label: '视频生成',
    short: '视频',
    description: '文生视频、图生视频与视频编辑',
    icon: 'tv',
    endpointType: 'openai-video',
    scene: 'video',
    modelPlaceholder: '例如：sora-2',
    basePlaceholder: 'https://api.openai.com',
    allowedCapabilities: ['text', 'image_out', 'video_out'],
  },
  moderation: {
    label: '内容审核',
    short: '审核',
    description: '文本安全分类与风险标签',
    icon: 'shield',
    endpointType: 'moderation',
    scene: 'moderation',
    modelPlaceholder: '例如：omni-moderation-latest',
    basePlaceholder: 'https://api.openai.com',
    allowedCapabilities: ['text'],
  },
};

const AI_MODEL_TYPE_ORDER = [
  'chat', 'embedding', 'rerank', 'tts', 'asr', 'image', 'video', 'moderation',
];

const AI_CAPABILITY_UI = [
  {
    group: '输入模态',
    items: [
      ['text', '文本'],
      ['vision', '图像'],
      ['audio_in', '音频'],
      ['video_in', '视频'],
    ],
  },
  {
    group: '输出模态',
    items: [
      ['audio_out', '音频输出'],
      ['image_out', '图像输出'],
      ['video_out', '视频输出'],
    ],
  },
  {
    group: '模型能力',
    items: [
      ['tool_call', '工具调用'],
      ['json', 'JSON 输出'],
      ['stream', '流式'],
      ['reasoning', '推理'],
      ['search', '联网搜索'],
      ['voice_clone', '音色克隆'],
    ],
  },
];

const AI_CAPABILITY_LABELS = Object.fromEntries(
  AI_CAPABILITY_UI.flatMap((group) => group.items)
);
const AI_MULTIMODAL_CAPABILITIES = [
  'vision', 'audio_in', 'video_in', 'audio_out', 'image_out', 'video_out',
];

const AI_SCENE_UI = {
  chat: {
    label: '对话网关',
    short: '对话',
    modelTypes: ['chat'],
    endpoints: ['/v1/messages', '/v1/chat/completions', '/v1/responses'],
  },
  embedding: {
    label: '向量网关',
    short: '向量',
    modelTypes: ['embedding'],
    endpoints: ['/v1/embeddings'],
  },
  rerank: {
    label: '重排网关',
    short: '重排',
    modelTypes: ['rerank'],
    endpoints: ['/v1/rerank'],
  },
  speech: {
    label: '语音网关',
    short: '语音',
    modelTypes: ['tts', 'asr'],
    endpoints: ['/v1/audio/speech', '/v1/audio/transcriptions'],
  },
  image: {
    label: '图像网关',
    short: '图像',
    modelTypes: ['image'],
    endpoints: ['/v1/images/generations'],
  },
  video: {
    label: '视频网关',
    short: '视频',
    modelTypes: ['video'],
    endpoints: ['/v1/videos'],
  },
  moderation: {
    label: '审核网关',
    short: '审核',
    modelTypes: ['moderation'],
    endpoints: ['/v1/moderations'],
  },
};

const AI_SCENE_ORDER = ['chat', 'embedding', 'rerank', 'speech', 'image', 'video', 'moderation'];

const AI_SCENE_BUDGET_UNIT_LABELS = {
  chat: 'tokens',
  embedding: 'tokens',
  rerank: 'tokens',
  speech: '字符 / 音频秒',
  image: '图片（张）',
  video: '视频秒',
  moderation: 'tokens',
};

/*
 * 非对话计量单位（P2，02-ui §3.0.4）：单位与模型类型强校验，
 * requests 是所有非对话类型的兜底单位；chat 不开放按单位计费。
 */
const AI_UNIT_UI = {
  tokens: { label: 'tokens', short: 'Token', defaultSize: 1_000_000, types: ['embedding', 'rerank', 'moderation'] },
  characters: { label: '字符', short: '字符', defaultSize: 10_000, types: ['tts'] },
  audio_seconds: { label: '音频秒', short: '秒', defaultSize: 60, types: ['asr'] },
  images: { label: '图片（张）', short: '张', defaultSize: 1, types: ['image'] },
  video_seconds: { label: '视频秒', short: '秒', defaultSize: 1, types: ['video'] },
  requests: { label: '请求（次）', short: '次', defaultSize: 1, types: ['embedding', 'rerank', 'tts', 'asr', 'image', 'video', 'moderation'] },
};
const AI_UNIT_ORDER = ['tokens', 'characters', 'audio_seconds', 'images', 'video_seconds', 'requests'];
const AI_MODEL_TYPE_DEFAULT_UNIT = {
  chat: 'tokens',
  embedding: 'tokens',
  rerank: 'tokens',
  tts: 'characters',
  asr: 'audio_seconds',
  image: 'images',
  video: 'video_seconds',
  moderation: 'tokens',
};

function aiUnitInfo(unit) {
  return Object.hasOwn(AI_UNIT_UI, unit) ? AI_UNIT_UI[unit] : null;
}

function aiUnitsForModelTypeUi(modelType) {
  const type = normalizeAiModelTypeUi(modelType);
  if (type === 'chat') return [];
  return AI_UNIT_ORDER.filter((unit) => aiUnitInfo(unit).types.includes(type));
}

function aiBillingUnitCompatibleUi(modelType, unit) {
  return aiUnitsForModelTypeUi(modelType).includes(unit);
}

function aiDefaultUnitForModelTypeUi(modelType) {
  const type = normalizeAiModelTypeUi(modelType);
  return AI_MODEL_TYPE_DEFAULT_UNIT[type] || (type === 'chat' ? 'tokens' : 'requests');
}

/** 单位分母展示：万字符 / 百万 tokens / 分钟 / 张 / 秒 / 次。 */
function formatBillingUnitLabel(unitSize, unit) {
  const n = Number(unitSize);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (unit === 'tokens' && n === 1_000_000) return '百万 tokens';
  if (unit === 'characters' && n === 10_000) return '万字符';
  if (unit === 'audio_seconds' && n === 60) return '分钟';
  if (unit === 'images' && n === 1) return '张';
  if (unit === 'video_seconds' && n === 1) return '秒';
  if (unit === 'requests' && n === 1) return '次';
  const names = { tokens: 'tokens', characters: '字符', audio_seconds: '秒', images: '张', video_seconds: '秒', requests: '次' };
  return `${n.toLocaleString('zh-CN')} ${names[unit] || aiUnitInfo(unit)?.label || ''}`.trim();
}

function aiUnitOptionsHtml(modelType, selectedUnit = '') {
  const units = aiUnitsForModelTypeUi(modelType);
  const current = units.includes(selectedUnit) ? selectedUnit : units[0];
  return units
    .map(
      (unit) =>
        `<option value="${unit}" ${unit === current ? 'selected' : ''}>${escapeHtml(aiUnitInfo(unit).label)}</option>`
    )
    .join('');
}

function aiModelTypeInfoUi(type) {
  return Object.hasOwn(AI_MODEL_TYPE_UI, type) ? AI_MODEL_TYPE_UI[type] : AI_MODEL_TYPE_UI.chat;
}

function normalizeAiModelTypeUi(value) {
  const type = String(value ?? '').trim().toLowerCase();
  return Object.hasOwn(AI_MODEL_TYPE_UI, type) ? type : 'chat';
}

function normalizeAiSceneUi(value) {
  const scene = String(value ?? '').trim().toLowerCase();
  return Object.hasOwn(AI_SCENE_UI, scene) ? scene : 'chat';
}

function aiSceneAcceptsModelTypeUi(scene, modelType) {
  const info = AI_SCENE_UI[normalizeAiSceneUi(scene)];
  return info.modelTypes.includes(normalizeAiModelTypeUi(modelType));
}

function aiModelTypeBadgeHtml(modelType, { className = 'ai-type-badge', title = '' } = {}) {
  const type = normalizeAiModelTypeUi(modelType);
  const info = AI_MODEL_TYPE_UI[type];
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  return `<span class="${className}" data-ai-model-type="${type}"${titleAttr}><i aria-hidden="true"></i>${escapeHtml(info.short)}</span>`;
}

/** 「多模态」是能力组合的计算标签，不落库、不单独提交。 */
function aiModalityBadgeHtml(capabilities) {
  const list = Array.isArray(capabilities) ? capabilities : [];
  const modes = list.filter((item) => AI_MULTIMODAL_CAPABILITIES.includes(item));
  if (!modes.length) return '';
  const labels = modes.map((key) => AI_CAPABILITY_LABELS[key] || key).join(' / ');
  return `<span class="mini-badge ai-modality-badge" title="多模态：${escapeHtml(labels)}">多模态</span>`;
}

const AI_ENDPOINT_MAX = 16;
const AI_ENDPOINT_TYPE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

/** 只认四个内置类型自身的属性，避免 constructor / __proto__ 等原型键。 */
function aiEndpointUiInfo(type) {
  return Object.hasOwn(AI_ENDPOINT_UI, type) ? AI_ENDPOINT_UI[type] : null;
}

/** 模型类型允许的端点协议；TTS 返回两种，其他类型固定一种。 */
function aiEndpointTypesForModelType(type) {
  const info = AI_MODEL_TYPE_UI[type];
  if (!info) return [];
  return Array.isArray(info.endpointTypes) ? info.endpointTypes : [info.endpointType];
}

/** 端点类型输入框共用的 new-api 候选名称。 */
function aiEndpointTypeListHtml() {
  return AI_ENDPOINT_TYPE_NAMES.map(
    (type) => `<option value="${type}">${AI_ENDPOINT_UI[type].label}</option>`
  ).join('');
}

/** 内置类型名统一成 new-api 的小写形式；自定义类型保留用户输入。 */
function canonicalAiEndpointType(value) {
  const type = String(value ?? '').trim();
  const lower = type.toLowerCase();
  return aiEndpointUiInfo(lower) ? lower : type;
}

function aiEndpointTypeError(value) {
  const type = String(value ?? '').trim();
  if (!type) return '端点类型不能为空';
  if (type.length > 64) return '端点类型不能超过 64 个字符';
  if (!AI_ENDPOINT_TYPE_RE.test(type)) {
    return '端点类型只能包含字母、数字、点、下划线、冒号与连字符';
  }
  return '';
}

/** 与后端 aiEndpointSemantic 保持一致：类型 → 入站协议语义。 */
function aiEndpointSemantic(type, path) {
  const value = String(type ?? '').trim();
  if (aiEndpointUiInfo(value)) return value;

  const rawPath = String(path ?? '').trim();
  const normalized = rawPath
    ? `/${rawPath.replace(/^\/+/, '').replace(/\/+$/, '')}`.toLowerCase()
    : '';
  if (normalized.endsWith('/responses/compact')) return 'openai-response-compact';
  if (normalized.endsWith('/responses')) return 'openai-response';
  if (normalized.endsWith('/audio/speech')) return 'audio-speech';
  if (normalized.endsWith('/audio/transcriptions')) return 'audio-transcription';
  if (normalized.endsWith('/embeddings')) return 'embeddings';
  if (normalized.endsWith('/rerank')) return 'jina-rerank';
  if (normalized.endsWith('/images/generations')) return 'image-generation';
  if (normalized.endsWith('/videos')) return 'openai-video';
  if (normalized.endsWith('/moderations')) return 'moderation';
  if (normalized.endsWith('/chat/completions')) return 'openai';
  if (normalized.endsWith('/messages/count_tokens')) return 'anthropic';
  if (normalized.endsWith('/messages')) return 'anthropic';

  const name = value.toLowerCase();
  if (name.includes('compact')) return 'openai-response-compact';
  if (name.includes('response')) return 'openai-response';
  if (name.includes('moderation')) return 'moderation';
  if (name.includes('rerank')) return 'jina-rerank';
  if (name.includes('embed')) return 'embeddings';
  if (name.includes('transcri') || name.includes('whisper') || name.includes('asr')) {
    return 'audio-transcription';
  }
  if (name.includes('speech') || name.includes('tts')) return 'audio-speech';
  if (name.includes('image')) return 'image-generation';
  if (name.includes('video') || name.includes('sora') || name.includes('veo')) {
    return 'openai-video';
  }
  if (
    name.includes('anthropic') ||
    name.includes('claude') ||
    name.includes('messages')
  ) {
    return 'anthropic';
  }
  if (
    name.includes('openai') ||
    name.includes('chat') ||
    name.includes('completion')
  ) {
    return 'openai';
  }
  return null;
}

function aiEndpointSemanticError(type, path) {
  if (aiEndpointSemantic(type, path)) return '';
  return `端点类型「${type}」无法判断协议；请把 path 设为 /v1/messages、/v1/chat/completions、/v1/responses、/v1/embeddings、/v1/rerank、/v1/audio/speech、/v1/audio/transcriptions、/v1/images/generations、/v1/videos 或 /v1/moderations 等标准端点`;
}

/** 端点配置 JSON 文本；path 可带或不带开头的 /，与 new-api 一致。 */
function aiEndpointConfigText(endpoint) {
  return JSON.stringify({
    path: endpoint?.path || '',
    method: endpoint?.method || 'POST',
  });
}

/** 解析端点配置 JSON；校验规则与后端 normalizeAiEndpointPath 保持一致。 */
function parseAiEndpointConfig(value) {
  const text = String(value ?? '').trim();
  if (!text) return { error: '端点配置不能为空' };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: '端点配置必须是合法 JSON' };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { error: '端点配置必须是 JSON 对象' };
  }
  const path = String(data.path ?? '').trim();
  if (!path) return { error: '端点配置缺少 path' };
  if (path.length > 512) return { error: '端点路径不能超过 512 个字符' };
  if (path.startsWith('//')) return { error: '端点路径不能以 // 开头' };
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) return { error: '端点路径不能包含协议' };
  if (/[\u0000- \u007f]/.test(path)) {
    return { error: '端点路径不能包含空白或控制字符' };
  }
  if (path.includes('?') || path.includes('#')) {
    return { error: '端点路径不能包含查询串或锚点' };
  }
  if (path.includes('\\')) return { error: '端点路径不能包含反斜杠' };
  if (path.split('/').some((segment) => segment === '..')) {
    return { error: '端点路径不能包含 ..' };
  }
  const method = String(data.method ?? 'POST').trim().toUpperCase();
  if (method !== 'POST' && method !== 'GET') {
    return { error: 'method 只支持 POST / GET' };
  }
  return { value: { path, method } };
}

/** 端点草稿状态：编辑器与新建弹窗共用的类型 / path / method / JSON 文本。 */
function aiEndpointDraft(item = {}) {
  const type = canonicalAiEndpointType(item.type);
  const info = aiEndpointUiInfo(type);
  const endpoint = {
    type,
    path: item.path || info?.defaultPath || '',
    method: item.method || info?.defaultMethod || 'POST',
  };
  return {
    ...endpoint,
    configText: aiEndpointConfigText(endpoint),
    lastAppliedType: info ? type : null,
  };
}

function aiEndpointBlankDraft() {
  return { type: '', path: '', method: 'POST', configText: '', lastAppliedType: null };
}

/** 同一模型内端点类型不能重复（大小写与内置别名归一后比较）。 */
function aiEndpointDuplicateType(endpoints, index, type) {
  const key = canonicalAiEndpointType(type).toLowerCase();
  return endpoints.some(
    (item, i) =>
      i !== index && canonicalAiEndpointType(item.type).toLowerCase() === key
  );
}

/**
 * 单行端点的类型与配置错误。新建弹窗和编辑器共用这一套规则，
 * 避免两处校验口径不一致；modelType 只影响非对话类型的单端点限制。
 */
function aiEndpointRowErrors(endpoints, index, modelType = 'chat') {
  const endpoint = endpoints[index];
  if (!endpoint) return { typeError: '', configError: '' };
  const type = canonicalAiEndpointType(endpoint.type);
  let typeError = aiEndpointTypeError(type);
  if (!typeError && aiEndpointDuplicateType(endpoints, index, type)) {
    typeError = '该端点类型已存在';
  }
  if (!typeError && modelType !== 'chat') {
    const allowed = aiEndpointTypesForModelType(modelType);
    if (index > 0) {
      typeError = '该类型只能配置 1 个端点';
    } else if (!allowed.includes(type)) {
      if (modelType === 'tts') {
        typeError = '语音合成只允许「语音合成」端点';
      } else {
        const expected = allowed[0];
        const info = aiEndpointUiInfo(expected);
        typeError = `该类型只允许 ${info ? info.label : expected} 端点`;
      }
    }
  }
  const parsed = parseAiEndpointConfig(endpoint.configText);
  let configError = '';
  if (!parsed.value) configError = parsed.error;
  else if (!typeError) configError = aiEndpointSemanticError(type, parsed.value.path);
  return { typeError, configError };
}

/** 「添加端点」菜单：四个内置类型（已添加的禁用）+ 自定义类型。 */
function aiEndpointAddMenuHtml(endpoints) {
  const used = new Set(
    endpoints.map((item) => canonicalAiEndpointType(item.type).toLowerCase())
  );
  return (
    AI_ENDPOINT_TYPE_NAMES.map((type) => {
      const info = AI_ENDPOINT_UI[type];
      const taken = used.has(type);
      return `<button type="button" class="ai-endpoint-add-option" role="menuitem" data-add-endpoint-type="${type}" ${
        taken ? 'disabled' : ''
      }>
          <span>${escapeHtml(info.label)}</span>
          <small>${taken ? '已添加' : escapeHtml(type)}</small>
        </button>`;
    }).join('') +
    `<button type="button" class="ai-endpoint-add-option ai-endpoint-add-custom" role="menuitem" data-add-endpoint-custom>
        <span>自定义类型…</span>
        <small>手动输入类型名称</small>
      </button>`
  );
}

/** 把单行端点错误写回 DOM（类型、配置与整行状态），编辑器与新建弹窗共用。 */
function applyAiEndpointRowErrors(row, { typeError = '', configError = '' } = {}) {
  if (!row) return;
  const typeErrorEl = row.querySelector('[data-endpoint-type-error]');
  const typeEl = row.querySelector('[data-endpoint-type]');
  if (typeErrorEl) {
    typeErrorEl.hidden = !typeError;
    typeErrorEl.textContent = typeError || '';
    typeEl?.setAttribute('aria-invalid', typeError ? 'true' : 'false');
  }
  const configErrorEl = row.querySelector('[data-endpoint-config-error]');
  const configEl = row.querySelector('[data-endpoint-config]');
  if (configErrorEl) {
    configErrorEl.hidden = !configError;
    configErrorEl.textContent = configError || '';
    configEl?.setAttribute('aria-invalid', configError ? 'true' : 'false');
  }
  const wrapper = row.querySelector('[data-endpoint-errors]');
  const hasError = Boolean(typeError || configError);
  if (wrapper) wrapper.hidden = !hasError;
  row.classList.toggle('invalid', hasError);
}

/** 接口地址占位与提示；多端点共用同一地址，由第一行决定协议提示。 */
function aiEndpointBaseHints(endpoints) {
  const info = aiEndpointUiInfo(canonicalAiEndpointType(endpoints[0]?.type || ''));
  return {
    placeholder: info?.basePlaceholder || 'https://api.example.com',
    hint:
      endpoints.length > 1
        ? '多条端点共用这个接口地址；完整路径分别写在各自的端点配置里。'
        : info?.baseHint ||
          '自定义端点类型的协议由 path 判断，例如 /v1/messages 或 /v1/chat/completions。',
  };
}

function aiEndpointTypesOf(ai) {
  if (Array.isArray(ai?.endpoints) && ai.endpoints.length) {
    return ai.endpoints.map((item) => item.type);
  }
  return [ai?.protocol === 'openai' ? 'openai' : 'anthropic'];
}

function aiEndpointShortList(ai) {
  return aiEndpointTypesOf(ai)
    .map((type) => aiEndpointUiInfo(type)?.short || type)
    .join(' / ');
}

/** 卡片右上角徽标只展示前两个类型，其余折叠成 +N，避免撑出卡片。 */
function aiEndpointBadgeText(ai, max = 2) {
  const types = aiEndpointTypesOf(ai).map(
    (type) => aiEndpointUiInfo(type)?.short || type
  );
  if (types.length <= max) return types.join(' / ');
  return `${types.slice(0, max).join(' / ')} +${types.length - max}`;
}

/** TTS provider 只来自 typeConfig；缺失/非法返回 ''，不从端点反推。 */
function aiTtsProviderOf(ai) {
  if (normalizeAiModelTypeUi(ai?.modelType) !== 'tts') return '';
  return normalizeTtsProviderUi(ai?.typeConfig?.provider);
}

/** 与后端 AI_TTS_RESAVE_REASON_TEXT 保持一致的固定文案。 */
const AI_TTS_RESAVE_REASON_TEXT = {
  missing_provider: '缺少上游供应商（provider）',
  invalid_provider: '上游供应商不是受支持的五种之一',
  missing_base_url: '缺少接口地址',
  missing_key: '需要鉴权但未保存 API Key',
  invalid_type_config: '类型配置不是有效 JSON 对象',
  missing_audio_speech_endpoint: '缺少 audio-speech 端点',
  legacy_single_provider: '含未发布的单厂商 volc-tts/speaker 结构',
};

/** 读取服务端只读 ai.ttsResave；字段缺失时仅按 provider 做保守推断。 */
function aiTtsResaveInfo(ai) {
  if (normalizeAiModelTypeUi(ai?.modelType) !== 'tts') {
    return { needed: false, reasons: [] };
  }
  const resave = ai?.ttsResave;
  if (resave && typeof resave === 'object') {
    const reasons = Array.isArray(resave.reasons)
      ? [...new Set(resave.reasons.filter((item) => AI_TTS_RESAVE_REASON_TEXT[item]))]
      : [];
    const needed =
      resave.needed === true || (!resave.needed && reasons.length > 0);
    return { needed, reasons };
  }
  const raw = String(ai?.typeConfig?.provider ?? '').trim().toLowerCase();
  if (!raw) return { needed: true, reasons: ['missing_provider'] };
  if (!AI_TTS_PROVIDERS.includes(raw)) return { needed: true, reasons: ['invalid_provider'] };
  return { needed: false, reasons: [] };
}

function renderTtsResaveBanner(ai) {
  const info = aiTtsResaveInfo(ai);
  if (!info.needed) return '';
  const reasons = info.reasons.length
    ? info.reasons
    : ['missing_provider', 'invalid_provider'];
  return `<div class="tts-resave-banner" id="ai-tts-resave" data-tts-resave role="alert">
      <strong>该 TTS 资源需要重新保存</strong>
      <ul>${reasons
        .map(
          (code) =>
            `<li data-tts-resave-reason="${escapeHtml(code)}">${escapeHtml(
              AI_TTS_RESAVE_REASON_TEXT[code] || '配置不完整'
            )}</li>`
        )
        .join('')}</ul>
      <p>原有配置已保留。补全后保存即可恢复；在此之前公开调用会返回 502（tts_resource_needs_resave）。</p>
    </div>`;
}

function aiTtsProviderBadgeHtml(ai) {
  if (normalizeAiModelTypeUi(ai?.modelType) !== 'tts') return '';
  if (aiTtsResaveInfo(ai).needed) {
    return '<span class="mini-badge tts-resave-badge" data-tts-resave-badge>需重新保存</span>';
  }
  const provider = aiTtsProviderOf(ai);
  if (!provider || provider === 'openai') return '';
  return `<span class="mini-badge tts-provider-badge">${escapeHtml(
    AI_TTS_PROVIDER_UI[provider].short
  )}</span>`;
}

const AI_STRATEGY_UI = {
  random: '随机切换',
  round_robin: '轮询',
  first: '首个生效',
  weighted: '权重',
  normal: '常规',
};

/**
 * 聚合当前策略的展示名。编辑器写 first / weighted / normal；旧枚举（random、
 * round_robin）和未知值在列表/网关信息里一律按「权重」展示，历史审计文案
 * 仍由 AI_STRATEGY_UI 保留。
 */
function aiStrategyLabel(value) {
  if (value === 'first') return AI_STRATEGY_UI.first;
  if (value === 'normal') return AI_STRATEGY_UI.normal;
  return AI_STRATEGY_UI.weighted;
}

const PUBLIC_PATH = {
  rules: (slug, ruleType) => (RULE_TYPE_UI[ruleType] || RULE_TYPE_UI.proxy).publicPath(slug),
  tvbox_json: (slug) => `/tvbox/${slug}.json`,
  legado_book_source: (slug) => `/booksource/${slug}.json`,
  opml: (slug) => `/opml/${slug}.xml`,
  raw: (slug) => `/raw/${slug}.txt`,
};

const RESOURCE_SLUG_FALLBACK = 'res';
const AGGREGATE_SLUG_FALLBACK = 'agg';

/**
 * 公开链接标识由名称自动生成：ASCII 名称直接转写，中文等无法转写时使用 res / agg 前缀 + 随机串。
 * 公开地址必须稳定可读，所以内部整数 id 不用于对外链接。
 */
function autoGenerateSlug(name, prefix = 'config') {
  const base = slugify(String(name || '').trim());
  if (base) return base;
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

function withRandomSlugSuffix(slug) {
  const base =
    String(slug || 'config')
      .replace(/^[-._]+|[-._]+$/g, '')
      .slice(0, 56) || 'config';
  return `${base}-${Math.random().toString(36).slice(2, 7)}`;
}

const TEMPLATES = {
  rules_proxy: `# mihomo / Clash 代理规则
# 每行一条规则，以 # 开头的是注释
# 示例：
# DOMAIN-SUFFIX,google.com,PROXY
# DOMAIN-KEYWORD,netflix,PROXY
# IP-CIDR,192.168.0.0/16,DIRECT,no-resolve
`,
  rules_replace: `[
  {
    "id": 1,
    "name": "示例：去除本章完",
    "group": "示例",
    "pattern": "（本章完）",
    "replacement": "",
    "scope": "",
    "isEnabled": true,
    "isRegex": false,
    "timeoutMillisecond": 3000,
    "order": 0
  }
]
`,
  rules_toc: `[
  {
    "id": 1,
    "name": "示例：匹配章节标题",
    "rule": "第\\\\S+章.*",
    "example": "第一章 开始",
    "serialNumber": 0,
    "enable": true
  }
]
`,
  opml: `{"version":1,"title":"我的订阅","feeds":[]}
`,
  tvbox_json: `{
  "sites": [
    {
      "key": "example",
      "name": "示例站点",
      "type": 3,
      "api": "https://example.com/api.php/provide/vod",
      "searchable": 1,
      "quickSearch": 1,
      "filterable": 1
    }
  ],
  "lives": [],
  "spider": "",
  "wallpaper": ""
}
`,
  legado_book_source: `[
  {
    "bookSourceName": "示例书源（请替换）",
    "bookSourceUrl": "https://www.example.com",
    "bookSourceType": 0,
    "bookSourceGroup": "示例",
    "bookSourceComment": "在编辑器中填写真实书源规则后再保存",
    "enabled": true,
    "enabledExplore": false,
    "searchUrl": "/search?q={{key}}",
    "ruleSearch": {
      "bookList": "",
      "name": "",
      "author": "",
      "bookUrl": ""
    },
    "ruleBookInfo": {
      "name": ""
    },
    "ruleToc": {
      "chapterList": "",
      "chapterName": "",
      "chapterUrl": ""
    },
    "ruleContent": {
      "content": ""
    }
  }
]
`,
  raw: '',
};

function templateFor(kind, ruleType = 'proxy') {
  if (kind === 'rules') {
    return TEMPLATES[`rules_${RULE_TYPE_UI[ruleType] ? ruleType : 'proxy'}`] || TEMPLATES.rules_proxy;
  }
  return TEMPLATES[kind] || '';
}

/* ------------------------------------------------------------------ */
/* 全局状态                                                             */
/* ------------------------------------------------------------------ */

const state = {
  me: null,
  settings: null,
  resources: [],
  aggregates: [],
  aggregateFormats: [],
  subscriptions: [],
  substoreLoaded: false,
  substoreLoading: false,
  substoreError: '',
  filter: 'all',
  aiTypeFilter: 'all',
  settingsFocus: '',
  logsFocus: '',
  search: '',
  route: null,
  leaveGuard: null,
  mcpLoaded: false,
  mcpTotal: 0,
  mcpError: '',
  loadErrors: { resources: '', settings: '', aggregates: '' },
  loaded: { resources: false, settings: false, aggregates: false },
  globalsAttempted: false,
};

let version = '1.34.1';
let cleanups = [];
let lastHash = '';
let skipGuard = false;
let substoreLoadPromise = null;
// 列表页重绘入口：冷启动先渲染骨架，全局数据到位后只重绘当前列表页，
// 避免整页 re-render 导致 MCP/订阅控制器卸载重建（重复请求、丢状态）。
let repaintList = null;
// 编辑器返回来源：仅保存在当前页面内存，刷新/直接打开/从 AI 页进入都不带来源。
let editorOrigin = null;
let pendingEditorOrigin = null;
let pendingBookChecksView = '';
// MCP 聚合详情 404 / 非法 id 回到列表时，在列表上方展示的内联错误条。
let pendingAggregatesNotice = '';

function registerCleanup(fn) {
  cleanups.push(fn);
}

function runCleanups() {
  for (const fn of cleanups) {
    try {
      fn();
    } catch {
      /* 忽略清理错误 */
    }
  }
  cleanups = [];
  state.leaveGuard = null;
}

function resetWorkspaceState() {
  state.settings = null;
  state.resources = [];
  state.aggregates = [];
  state.aggregateFormats = [];
  state.subscriptions = [];
  state.substoreLoaded = false;
  state.substoreLoading = false;
  state.substoreError = '';
  state.filter = 'all';
  state.settingsFocus = '';
  state.logsFocus = '';
  state.search = '';
  state.mcpLoaded = false;
  state.mcpTotal = 0;
  state.mcpError = '';
  state.loadErrors = { resources: '', settings: '', aggregates: '' };
  state.loaded = { resources: false, settings: false, aggregates: false };
  state.globalsAttempted = false;
  substoreLoadPromise = null;
}

function handleSessionExpired() {
  state.me = { ...(state.me || {}), authenticated: false };
  resetWorkspaceState();
  toast('登录已失效，请重新登录', 'warn');
  render();
}

async function performLogout() {
  if (state.leaveGuard && !state.leaveGuard()) return;
  try {
    await api.logout();
  } catch {
    /* 忽略网络错误，本地仍然退出 */
  }
  // 退出后重新读取公开的 /api/auth/me：备案信息可能刚在设置页改过，
  // 不能沿用登录期间缓存的 state.me，否则登录页页脚会显示旧值。
  state.me = await api.me().catch(() => ({ ...(state.me || {}), authenticated: false }));
  state.me.authenticated = false;
  resetWorkspaceState();
  history.replaceState(null, '', '#/login');
  render();
  toast('已退出登录', 'success');
}

function aiIsConfigured() {
  return Boolean(state.settings && state.settings.aiApiKeySet);
}

function publicPathFor(resource) {
  if (resource.kind === 'ai_model') return '';
  const builder = PUBLIC_PATH[resource.kind];
  if (!builder) return `/raw/${resource.slug}.txt`;
  return resource.kind === 'rules'
    ? builder(resource.slug, resourceRuleType(resource))
    : builder(resource.slug);
}

function resourceUrl(resource) {
  const base = ((state.settings && state.settings.publicBaseUrl) || location.origin).replace(/\/+$/, '');
  const token = resource.accessToken ? `?token=${encodeURIComponent(resource.accessToken)}` : '';
  return `${base}${publicPathFor(resource)}${token}`;
}

function syncResourceToState(resource) {
  const index = state.resources.findIndex((item) => item.id === resource.id);
  if (index >= 0) state.resources[index] = resource;
  else state.resources.unshift(resource);
}

/* 编辑器内的 AI 修改仍使用抽屉，方便直接回填未保存的编辑内容。 */
function openAiAssistantBridged(options = {}) {
  return openAiAssistant(options);
}

/* 工作台「AI 助手」与「AI 生成」统一进入独立页面。 */
function openGlobalAiCreate() {
  go('#/ai');
}

function legadoImportUrl(url) {
  return `legado://import/bookSource?src=${encodeURIComponent(url)}`;
}

function legadoRuleImportUrl(url, ruleType) {
  const prefix = (RULE_TYPE_UI[ruleType] || RULE_TYPE_UI.proxy).importPrefix;
  if (!prefix) return url;
  return `legado://import/${prefix}?src=${encodeURIComponent(url)}`;
}

/* 书源既可以复制订阅地址，也可以直接生成 Legado 的一键导入链接。 */
function openBookSourceLinks(name, url, options = {}) {
  const reachable = options.healthFilter === 'reachable';
  const rows = [
    {
      id: 'json',
      title: '书源 JSON 地址',
      desc: '返回书源 JSON 数组，可在 Legado 的「书源管理 → 网络导入」中使用。',
      value: url,
    },
    {
      id: 'legado',
      title: 'Legado 一键导入',
      desc: '在已安装 Legado / 阅读 3.x 的设备上打开此链接。',
      value: legadoImportUrl(url),
    },
    {
      id: 'yuedu',
      title: '阅读旧版导入',
      desc: '旧版「阅读」使用 yuedu:// 协议；新版 Legado 请使用上面的链接。',
      value: `yuedu://booksource/importonline?src=${encodeURIComponent(url)}`,
    },
  ];

  const modal = mountModal({
    title: '复制书源链接',
    subtitle: name ? `「${name}」的书源合集 / 订阅与客户端导入链接。` : '选择要复制的书源链接。',
    width: 720,
    bodyHtml: `
      <div class="format-list">
        ${rows
          .map(
            (row) => `
          <div class="format-row">
            <div class="format-main">
              <strong>${escapeHtml(row.title)}</strong>
              <small>${escapeHtml(row.desc)}</small>
              <code class="agg-preview-url">${escapeHtml(row.value)}</code>
            </div>
            <div class="format-actions">
              <button type="button" class="icon-btn" data-copy-book-link="${row.id}" title="复制 ${escapeHtml(row.title)}" aria-label="复制 ${escapeHtml(row.title)}">${icon('copy', 15)}</button>
            </div>
          </div>`
          )
          .join('')}
      </div>
      ${reachable ? '<p class="modal-note bs-link-health-note">该链接只排除最近 30 天内明确疑似失效的书源；未知、未体检、结果过期仍会保留。过滤后 0 条时公开链接返回 502，不会返回空数组。</p>' : ''}
      <p class="modal-note">Legado 会在导入时按 <code>bookSourceUrl</code> 识别和更新书源；重复导入不会产生多份相同书源。</p>`,
    footerHtml: `<button type="button" class="btn ghost" data-close>关闭</button>`,
  });

  modal.bodyEl.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-copy-book-link]');
    if (!button) return;
    const row = rows.find((item) => item.id === button.dataset.copyBookLink);
    if (!row) return;
    const ok = await copyText(row.value);
    toast(
      ok ? `已复制${row.title}` : `复制失败，请手动复制：${row.value}`,
      ok ? 'success' : 'error',
      ok ? 3200 : 8000
    );
  });
  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
  registerCleanup(() => modal.close());
}

/*
 * Legado 替换净化规则和 TXT 目录规则除了订阅地址，也提供一键导入链接。
 * 与书源链接弹窗保持同一套交互。
 */
function openLegadoRuleLinks(name, url, ruleType) {
  const info = RULE_TYPE_UI[ruleType] || RULE_TYPE_UI.replace;
  const rows = [
    {
      id: 'json',
      title: `${info.label}地址`,
      desc: '返回带唯一 ID 的 JSON 数组，可在 Legado 的规则管理中通过网络导入。',
      value: url,
    },
    {
      id: 'legado',
      title: 'Legado 一键导入',
      desc: '在已安装 Legado / 阅读 3.x 的设备上打开此链接。',
      value: legadoRuleImportUrl(url, ruleType),
    },
  ];

  const modal = mountModal({
    title: `复制${info.label}链接`,
    subtitle: name ? `「${name}」的规则地址与客户端导入链接。` : `选择要复制的${info.label}链接。`,
    width: 720,
    bodyHtml: `
      <div class="format-list">
        ${rows
          .map(
            (row) => `
          <div class="format-row">
            <div class="format-main">
              <strong>${escapeHtml(row.title)}</strong>
              <small>${escapeHtml(row.desc)}</small>
              <code class="agg-preview-url">${escapeHtml(row.value)}</code>
            </div>
            <div class="format-actions">
              <button type="button" class="icon-btn" data-copy-rule-link="${row.id}" title="复制 ${escapeHtml(row.title)}" aria-label="复制 ${escapeHtml(row.title)}">${icon('copy', 15)}</button>
            </div>
          </div>`
          )
          .join('')}
      </div>
      <p class="modal-note">输出会为每条规则补齐唯一正整数 ID，重复导入不会互相覆盖；聚合还会按规则内容去重。</p>`,
    footerHtml: `<button type="button" class="btn ghost" data-close>关闭</button>`,
  });

  modal.bodyEl.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-copy-rule-link]');
    if (!button) return;
    const row = rows.find((item) => item.id === button.dataset.copyRuleLink);
    if (!row) return;
    const ok = await copyText(row.value);
    toast(
      ok ? `已复制${row.title}` : `复制失败，请手动复制：${row.value}`,
      ok ? 'success' : 'error',
      ok ? 3200 : 8000
    );
  });
  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
  registerCleanup(() => modal.close());
}

async function copyResourceLink(resource) {
  if (resource.kind === 'ai_model') {
    toast('AI 模型不生成公开文件，请到聚合配置中发布网关', 'info', 4200);
    return;
  }
  if (resource.kind === 'legado_book_source') {
    openBookSourceLinks(resource.name, resourceUrl(resource));
    return;
  }
  if (resource.kind === 'rules' && resourceRuleType(resource) !== 'proxy') {
    openLegadoRuleLinks(resource.name, resourceUrl(resource), resourceRuleType(resource));
    return;
  }
  const ok = await copyText(resourceUrl(resource));
  if (ok) toast('公开链接已复制', 'success');
  else toast('复制失败，请手动复制：' + resourceUrl(resource), 'error', 6000);
}

/* 资源列表里的启停快捷操作：停用后公开链接仍保留，但不再参与任何聚合。 */
async function toggleResourceEnabled(resource, button) {
  if (button) button.disabled = true;
  try {
    if (resource.enabled) {
      const ok = await confirmDialog({
        title: '停用资源',
        message:
          resource.kind === 'ai_model'
            ? `「${resource.name}」停用后将不再参与任何 AI 聚合。确定停用吗？`
            : `「${resource.name}」停用后将不再参与任何聚合，公开链接仍然保留。确定停用吗？`,
        confirmText: '停用',
        danger: true,
      });
      if (!ok) return;
    }
    const result = await api.updateResource(resource.id, {
      enabled: !resource.enabled,
      revision: resource.revision,
    });
    if (result && result.resource) syncResourceToState(result.resource);
    toast(
      result?.resource?.enabled ? '资源已启用' : '资源已停用，将不参与聚合',
      'success'
    );
    render();
  } catch (err) {
    if (err.status === 401) return handleSessionExpired();
    if (err.status === 409) {
      toast('资源已在其他地方被修改，请刷新后重试', 'warn', 5200);
      return;
    }
    toast(err.message || '切换状态失败', 'error');
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}

/* 聚合列表里的启停快捷操作：停用后公开链接返回 404，配置本身保留。 */
async function toggleAggregateEnabled(aggregate, button) {
  if (button) button.disabled = true;
  try {
    if (aggregate.enabled) {
      const ok = await confirmDialog({
        title: '停用聚合',
        message: `「${aggregate.name}」停用后公开链接会返回 404，配置本身保留。确定停用吗？`,
        confirmText: '停用',
        danger: true,
      });
      if (!ok) return;
    }
    const result = await api.setAggregateEnabled(aggregate.id, {
      enabled: !aggregate.enabled,
      revision: aggregate.revision,
    });
    if (result?.aggregate) syncAggregateToState(result.aggregate);
    toast(
      result?.aggregate?.enabled ? '聚合已启用' : '聚合已停用，公开链接暂不可用',
      'success'
    );
    render();
  } catch (err) {
    if (err.status === 401) return handleSessionExpired();
    if (err.status === 409) {
      toast('聚合已在其他地方被修改，请刷新后重试', 'warn', 5200);
      return;
    }
    toast(err.message || '切换状态失败', 'error');
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* 启动与路由                                                           */
/* ------------------------------------------------------------------ */

async function boot() {
  try {
    state.me = await api.me();
  } catch {
    state.me = { authenticated: false, initialized: true, version: '1.34.1' };
  }
  version = state.me.version || version;

  window.addEventListener('hashchange', onRouteChange);
  bindCardSpotlight();

  if (state.me.authenticated) {
    const route = parseRoute();
    if (route.name === 'list') {
      // 列表页先渲染外壳与骨架，再异步填充资源/设置/聚合；
      // 慢接口不再阻塞首屏，数据到位后只重绘当前列表页。
      const globals = ensureGlobals(true).catch((err) => {
        if (err?.status === 401) {
          state.me.authenticated = false;
          handleSessionExpired();
        }
      });
      void render();
      void globals.then(() => {
        if (!state.me.authenticated) return;
        repaintList?.();
      });
      return;
    }
    // 编辑器/设置等深链依赖全局数据，保持原有阻塞加载，避免半成品表单。
    try {
      await ensureGlobals(true);
    } catch (err) {
      if (err.status === 401) state.me.authenticated = false;
    }
  }

  render();
}

/* 卡片聚光灯：跟随指针的柔光只写入 CSS 变量，动画全部交给合成层。 */
function bindCardSpotlight() {
  document.addEventListener(
    'pointermove',
    (event) => {
      const card = event.target?.closest?.('.resource-card, .aggregate-card');
      if (!card) return;
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--spot-x', `${event.clientX - rect.left}px`);
      card.style.setProperty('--spot-y', `${event.clientY - rect.top}px`);
    },
    { passive: true }
  );
}

async function loadGlobalPart(part) {
  if (part === 'resources') {
    const resources = await api.resources();
    state.resources = resources.items || [];
  } else if (part === 'settings') {
    const settings = await api.settings();
    state.settings = settings.settings;
  } else if (part === 'aggregates') {
    const aggregates = await api.aggregates();
    state.aggregates = aggregates.items || [];
    state.aggregateFormats = Array.isArray(aggregates.formats) ? aggregates.formats : [];
  }
  state.loaded[part] = true;
  state.loadErrors[part] = '';
  return { part, ok: true };
}

/**
 * 资源 / 设置 / 聚合独立加载：任一失败只标记该分区，不清空已成功的数据，
 * 也不在每次 render 时静默重发；列表页错误条的重试按钮才再次请求。
 */
async function ensureGlobals(force = false) {
  state.globalsAttempted = true;
  const parts = ['resources', 'settings', 'aggregates'].filter(
    (part) => force || !state.loaded[part]
  );
  if (!parts.length) return;
  const outcomes = await Promise.all(
    parts.map(async (part) => {
      try {
        return await loadGlobalPart(part);
      } catch (err) {
        if (err?.status === 401) return { part, unauthorized: true };
        state.loadErrors[part] = errorMessageFor(err);
        return { part, ok: false, error: err };
      }
    })
  );
  if (outcomes.some((item) => item.unauthorized)) {
    const error = new Error('登录已失效');
    error.status = 401;
    throw error;
  }
}

/* 资源配置列表筛选的 URL 映射（与 02-ui.md 2.2 节一致，解析/同步共用一份）。 */
const FILTER_HASH = {
  all: '#/',
  rules: '#/rules',
  'rules:proxy': '#/rules/proxy',
  'rules:replace': '#/rules/replace',
  'rules:toc': '#/rules/toc',
  tvbox_json: '#/tvbox',
  legado_book_source: '#/booksources',
  opml: '#/opml',
  ai_model: '#/ai-models',
  subscriptions: '#/subscriptions',
  raw: '#/generic',
  mcp: '#/mcp',
};

const HASH_FILTER = new Map(
  Object.entries(FILTER_HASH).map(([filter, hash]) => [hash, filter])
);

function filterToHash(filter) {
  return FILTER_HASH[filter] || '#/';
}

function hashToFilter(hash) {
  return HASH_FILTER.get(hash) ?? null;
}

/* 编辑器里点「返回资源列表」时的目标：有来源时后退精确回原筛选，否则按资源类型兜底。 */
function returnFilterForResource(resource) {
  const kind = resource && resource.kind;
  if (kind === 'rules') {
    const ruleType = resourceRuleType(resource);
    return RULE_TYPE_UI[ruleType] ? `rules:${ruleType}` : 'rules:proxy';
  }
  if (kind === 'tvbox_json' || kind === 'legado_book_source' || kind === 'opml' || kind === 'ai_model' || kind === 'raw') {
    return kind;
  }
  return 'all';
}

function editorBackPlan(resource, origin) {
  if (origin && Number(origin.editorId) === Number(resource && resource.id)) {
    return { mode: 'back' };
  }
  return { mode: 'push', hash: filterToHash(returnFilterForResource(resource)) };
}

function resolveEditorBack(resource) {
  return editorBackPlan(resource, editorOrigin);
}

/* 列表页进入编辑器：记录来源筛选，供页面内返回精确回到进入前的列表。 */
function openEditorFromList(id) {
  if (state.route && state.route.name === 'list') pendingEditorOrigin = state.filter;
  go(`#/r/${id}`);
}

function backToResourceList(resource) {
  const target = resolveEditorBack(resource);
  if (state.leaveGuard && !state.leaveGuard()) return;
  if (target.mode === 'back') {
    // 来源只对「前一条历史就是筛选列表」成立；先确认，再一次性跳过 onRouteChange 守卫。
    editorOrigin = null;
    skipGuard = true;
    history.back();
    return;
  }
  go(target.hash, { skipLeaveGuard: true });
}

function focusActiveFilter(page) {
  const activeRule = page.querySelector('#rule-subfilter:not([hidden]) [data-rule-filter].active');
  const activeTab = page.querySelector('#filter-tabs .tab.active');
  (activeRule || activeTab)?.focus({ preventScroll: true });
}

const AGGREGATE_KIND_KEYS = new Set([
  'substore',
  'rules',
  'tvbox',
  'book_source',
  'ai',
  'profile',
  'mcp',
]);
const MCP_AGGREGATES_HASH = '#/aggregates?kind=mcp';

function splitHashQuery(raw) {
  const text = String(raw || '');
  const index = text.indexOf('?');
  if (index < 0) return { path: text, params: new URLSearchParams() };
  return {
    path: text.slice(0, index),
    params: new URLSearchParams(text.slice(index + 1)),
  };
}

/* 聚合页 canonical 地址：详情 > 类型筛选 > 全部。 */
function aggregateRouteHash(route) {
  if (route && route.mcpId) return `#/aggregates/mcp/${route.mcpId}`;
  if (route && route.kind && route.kind !== 'all') return `#/aggregates?kind=${route.kind}`;
  return '#/aggregates';
}

function parseRoute(hash = location.hash) {
  const { path: raw, params } = splitHashQuery(
    String(hash || '').replace(/^#/, '') || '/'
  );
  if (raw === '/login') return { name: 'login' };
  if (raw === '/settings') return { name: 'settings' };
  if (raw === '/aggregates') {
    const requested = String(params.get('kind') || '').trim();
    return {
      name: 'aggregates',
      kind: AGGREGATE_KIND_KEYS.has(requested) ? requested : '',
    };
  }
  if (raw === '/aggregates/mcp' || raw.startsWith('/aggregates/mcp/')) {
    const match = raw.match(/^\/aggregates\/mcp\/(\d+)$/);
    const id = match ? Number(match[1]) : 0;
    if (Number.isSafeInteger(id) && id > 0) {
      return { name: 'aggregates', kind: 'mcp', mcpId: id };
    }
    return { name: 'aggregates', kind: 'mcp' };
  }
  if (raw === '/ai') return { name: 'ai' };
  if (raw === '/services' || raw === '/services/family') {
    return { name: 'services', section: 'family' };
  }
  if (raw === '/services/clients') return { name: 'services', section: 'clients' };
  if (raw === '/logs' || raw === '/stats') return { name: 'logs' };
  const filter = hashToFilter(`#${raw}`);
  if (filter) return { name: 'list', filter };
  const editor = raw.match(/^\/r\/(\d+)$/);
  if (editor) return { name: 'editor', id: Number(editor[1]) };
  const profile = raw.match(/^\/profile\/(\d+)$/);
  if (profile) return { name: 'profile', id: Number(profile[1]) };
  return { name: 'list', filter: 'all', unknown: true };
}

function go(hash, { skipLeaveGuard = false } = {}) {
  if (!skipLeaveGuard && state.leaveGuard && !state.leaveGuard()) return;
  if (location.hash === hash) {
    render();
    return;
  }
  skipGuard = true;
  location.hash = hash;
}

function onRouteChange() {
  if (!skipGuard && state.leaveGuard && !state.leaveGuard()) {
    // 浏览器后退被未保存确认取消后，前一条历史已被改写，来源不再可信。
    editorOrigin = null;
    if (lastHash) history.replaceState(null, '', lastHash);
    return;
  }
  skipGuard = false;
  render();
}

async function render() {
  runCleanups();
  const app = document.getElementById('app');
  if (!app || !state.me) return;

  if (!state.me.authenticated) {
    if (state.me.initialized === false) renderSetup(app);
    else renderLogin(app);
    return;
  }

  if (!state.globalsAttempted) {
    try {
      await ensureGlobals(true);
    } catch (err) {
      if (err.status === 401) {
        handleSessionExpired();
        return;
      }
    }
  }

  const route = parseRoute();
  if (route.name === 'login') {
    history.replaceState(null, '', '#/');
    return render();
  }
  const previousRoute = state.route;
  const hashChanged = location.hash !== lastHash;

  // 来源筛选只在页面内从列表进入编辑器时有效；刷新/直接打开/换到别的编辑器即失效。
  if (route.name === 'editor') {
    if (pendingEditorOrigin) {
      editorOrigin = { editorId: route.id, filter: pendingEditorOrigin };
    } else if (editorOrigin && Number(editorOrigin.editorId) !== Number(route.id)) {
      editorOrigin = null;
    }
  } else {
    editorOrigin = null;
  }
  pendingEditorOrigin = null;

  if (route.name === 'list') {
    // 空 hash、未知 hash 统一规范化为对应筛选的规范地址，不新增历史条目。
    const canonical = filterToHash(route.filter);
    if (location.hash !== canonical) history.replaceState(null, '', canonical);
    state.filter = route.filter;
    if (hashChanged) state.search = '';
  } else if (route.name === 'aggregates') {
    const canonical = aggregateRouteHash(route);
    if (location.hash !== canonical) history.replaceState(null, '', canonical);
  }
  state.route = route;
  lastHash = location.hash;

  app.innerHTML = shellHtml(route);
  bindShell(app);

  const page = app.querySelector('#page');
  try {
    if (route.name === 'editor') {
      page.classList.add('editor-mode');
      await renderEditor(page, route.id);
    } else if (route.name === 'profile') {
      await renderProfileEditor({
        page,
        id: route.id,
        go,
        registerCleanup,
        onSessionExpired: handleSessionExpired,
        resources: state.resources,
        aggregates: state.aggregates,
        publicBaseUrl: (state.settings && state.settings.publicBaseUrl) || '',
        setLeaveGuard: (guard) => {
          state.leaveGuard = guard;
        },
      });
    } else if (route.name === 'settings') {
      await renderSettings(page);
    } else if (route.name === 'aggregates') {
      if (route.mcpId) await renderMcpAggregationDetail(page, route);
      else await renderAggregates(page, route);
    } else if (route.name === 'ai') {
      await renderAiPage(page);
    } else if (route.name === 'services') {
      await renderServicesPage(page, {
        section: route.section || 'family',
        onSessionExpired: handleSessionExpired,
      });
    } else if (route.name === 'logs') {
      await renderLogsPage(page, {
        onSessionExpired: handleSessionExpired,
        initialTab: state.logsFocus,
        onOpenSettings: () => {
          state.settingsFocus = 'notify';
          go('#/settings');
        },
      });
      state.logsFocus = '';
    } else {
      await renderList(page);
      // 仅从编辑器回到列表时把焦点交给当前筛选控件，避免普通进入/切 tab 抢焦点。
      if (previousRoute && previousRoute.name === 'editor' && page.isConnected) {
        focusActiveFilter(page);
      }
    }
  } catch (err) {
    if (err.status === 401) {
      handleSessionExpired();
      return;
    }
    toast(err.message || '页面加载失败', 'error', 5200);
  }
}

/* ------------------------------------------------------------------ */
/* 登录页                                                               */
/* ------------------------------------------------------------------ */

/* 登录或首次初始化成功后进入应用。 */
async function enterAfterAuth() {
  state.me = await api.me();
  version = state.me.version || version;
  await ensureGlobals(true);
  history.replaceState(null, '', '#/');
  render();
}

function renderSetup(app) {
  document.title = '初始化 · Sub-Deck';
  app.innerHTML = `
    <div class="login-screen">
      <div class="login-halo"></div>
      <div class="login-card setup-card">
        <div class="login-brand">${logoMark(52)}</div>
        <h1>Sub-Deck</h1>
        <p class="login-sub">首次部署 · 创建管理员账号</p>
        <form id="setup-form" class="login-form" novalidate>
          <label class="field">
            <span>管理员账号</span>
            <input id="setup-username" type="text" autocomplete="username" placeholder="设置账号，例如 admin" spellcheck="false" maxlength="32">
          </label>
          <label class="field">
            <span>管理员密码</span>
            <input id="setup-password" type="password" autocomplete="new-password" placeholder="至少 6 个字符" maxlength="128">
          </label>
          <label class="field">
            <span>确认密码</span>
            <input id="setup-confirm" type="password" autocomplete="new-password" placeholder="再次输入密码" maxlength="128">
          </label>
          <button type="submit" class="btn primary block" id="setup-btn">创建管理员并登录</button>
          <p class="form-error login-error" id="setup-error" hidden></p>
        </form>
        <div class="login-hint">
          <p>这是首次启动的初始化入口，仅在尚未设置管理员时出现。</p>
          <p>账号 3 到 32 个字符；密码至少 6 个字符。请妥善保存，忘记密码需要通过 <code>ADMIN_PASSWORD</code> 重置。</p>
        </div>
      </div>
      <div class="login-foot">Sub-Deck · 安全登录</div>
      <div class="login-filing" aria-label="版权与备案信息">${footerContentHtml(state.me || {})}</div>
    </div>`;

  const form = app.querySelector('#setup-form');
  const usernameInput = app.querySelector('#setup-username');
  const passwordInput = app.querySelector('#setup-password');
  const confirmInput = app.querySelector('#setup-confirm');
  const button = app.querySelector('#setup-btn');
  const errorEl = app.querySelector('#setup-error');

  setTimeout(() => usernameInput.focus(), 40);

  const showError = (message, focusEl) => {
    errorEl.hidden = false;
    errorEl.textContent = message;
    const card = app.querySelector('.login-card');
    card.classList.remove('shake');
    void card.offsetWidth;
    card.classList.add('shake');
    focusEl?.focus();
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    const confirm = confirmInput.value;

    if (username.length < 3 || username.length > 32 || /\s/.test(username)) {
      showError('账号需要 3 到 32 个字符，且不能包含空格', usernameInput);
      return;
    }
    if (password.length < 6) {
      showError('密码至少需要 6 个字符', passwordInput);
      return;
    }
    if (password !== confirm) {
      showError('两次输入的密码不一致', confirmInput);
      return;
    }

    errorEl.hidden = true;
    button.disabled = true;
    button.textContent = '正在创建…';
    try {
      await api.setup(username, password);
      await enterAfterAuth();
    } catch (err) {
      if (err.status === 409) {
        // 已被其它页面完成初始化，切换到登录页。
        state.me = await api.me().catch(() => ({ ...state.me, initialized: true }));
        render();
        return;
      }
      showError(err.message || '初始化失败', passwordInput);
    } finally {
      if (document.body.contains(button)) {
        button.disabled = false;
        button.textContent = '创建管理员并登录';
      }
    }
  });
}

function renderLogin(app) {
  document.title = '登录 · Sub-Deck';
  app.innerHTML = `
    <div class="login-screen">
      <div class="login-halo"></div>
      <div class="login-card">
        <div class="login-brand">${logoMark(52)}</div>
        <h1>Sub-Deck</h1>
        <p class="login-sub">订阅聚合 · 规则发布 · 配置工作台</p>
        <form id="login-form" class="login-form" novalidate>
          <label class="field">
            <span>管理员账号</span>
            <input id="login-username" type="text" autocomplete="username" placeholder="输入账号" spellcheck="false">
          </label>
          <label class="field">
            <span>管理员密码</span>
            <input id="login-password" type="password" autocomplete="current-password" placeholder="输入密码">
          </label>
          <button type="submit" class="btn primary block" id="login-btn">登录</button>
          <p class="form-error login-error" id="login-error" hidden></p>
        </form>
        <div class="login-hint">
          <p>管理员账号和密码在首次部署时由您自行设置。</p>
          <p>忘记密码时，可通过 <code>ADMIN_PASSWORD</code> 环境变量重置。</p>
        </div>
      </div>
      <div class="login-foot">Sub-Deck · 安全登录</div>
      <div class="login-filing" aria-label="版权与备案信息">${footerContentHtml(state.me || {})}</div>
    </div>`;

  const form = app.querySelector('#login-form');
  const usernameInput = app.querySelector('#login-username');
  const passwordInput = app.querySelector('#login-password');
  const button = app.querySelector('#login-btn');
  const errorEl = app.querySelector('#login-error');
  setTimeout(() => usernameInput.focus(), 40);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    if (!username || !password) {
      errorEl.hidden = false;
      errorEl.textContent = '请输入管理员账号和密码';
      (username ? passwordInput : usernameInput).focus();
      return;
    }
    errorEl.hidden = true;
    button.disabled = true;
    button.textContent = '验证中…';
    try {
      await api.login(username, password);
      await enterAfterAuth();
    } catch (err) {
      errorEl.hidden = false;
      errorEl.textContent = err.message || '登录失败';
      const card = app.querySelector('.login-card');
      card.classList.remove('shake');
      void card.offsetWidth;
      card.classList.add('shake');
      passwordInput.select();
    } finally {
      button.disabled = false;
      button.textContent = '登录';
    }
  });
}

/* ------------------------------------------------------------------ */
/* 应用外壳                                                             */
/* ------------------------------------------------------------------ */

function matchesResourceFilter(resource, filter) {
  if (filter === 'all') return true;
  if (filter === 'rules') return resource.kind === 'rules';
  if (filter.startsWith('rules:')) {
    return (
      resource.kind === 'rules' &&
      resourceRuleType(resource) === filter.slice('rules:'.length)
    );
  }
  return resource.kind === filter;
}

function countByFilter(key) {
  if (key === 'mcp') return state.mcpLoaded ? state.mcpTotal : '—';
  if (key === 'all') return state.resources.length + state.subscriptions.length;
  if (key === 'subscriptions') return state.subscriptions.length;
  return state.resources.filter((r) => matchesResourceFilter(r, key)).length;
}

/* 代理订阅和资源配置共用页面，进入页面时按需从订阅引擎加载一次。 */
async function loadSubstoreLists(force = false) {
  if (state.substoreLoaded && !force) return;
  if (substoreLoadPromise) return substoreLoadPromise;
  state.substoreLoading = true;
  state.substoreError = '';
  substoreLoadPromise = (async () => {
    try {
      const [subscriptions, aggregates] = await Promise.all([
        api.subscriptions(),
        api.aggregates().catch(() => null),
      ]);
      state.subscriptions = Array.isArray(subscriptions.items) ? subscriptions.items : [];
      if (aggregates) {
        state.aggregates = aggregates.items || [];
        state.aggregateFormats = Array.isArray(aggregates.formats)
          ? aggregates.formats
          : state.aggregateFormats;
      }
      state.substoreLoaded = true;
    } catch (err) {
      if (err.status === 401) {
        handleSessionExpired();
        return;
      }
      state.substoreError = err.message || '订阅引擎暂时不可用';
    } finally {
      state.substoreLoading = false;
      substoreLoadPromise = null;
    }
  })();
  return substoreLoadPromise;
}

function filteredSubscriptions() {
  const keyword = state.search.trim().toLowerCase();
  return state.subscriptions.filter((item) => {
    if (!keyword) return true;
    return [
      item.name,
      item.displayName,
      item.remark,
      item.host,
      ...(Array.isArray(item.tag) ? item.tag : []),
    ]
      .join(' ')
      .toLowerCase()
      .includes(keyword);
  });
}

/* 页面底部备案信息：ICP 链接工信部系统，公安备案号提取编号后链接查询页。 */
function policeFilingUrl(number) {
  const code = String(number || '').replace(/[^0-9a-z]/gi, '');
  return code
    ? `https://beian.mps.gov.cn/#/query/webSearch?code=${encodeURIComponent(code)}`
    : 'https://beian.mps.gov.cn/';
}

const COPYRIGHT_TEXT = 'Copyright © 2026 Sub-Deck';

function filingLinksHtml({ icpNumber = '', policeNumber = '' } = {}) {
  const icp = String(icpNumber || '').trim();
  const police = String(policeNumber || '').trim();
  const parts = [];
  if (icp) {
    parts.push(
      `<a class="filing-link filing-icp" href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer" title="${escapeHtml(icp)}">${icon('filing', 14)}<span>${escapeHtml(icp)}</span></a>`
    );
  }
  if (police) {
    parts.push(
      `<a class="filing-link filing-police" href="${escapeHtml(policeFilingUrl(police))}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(police)}">${icon('police', 14)}<span>${escapeHtml(police)}</span></a>`
    );
  }
  return parts.join('<span class="filing-sep" aria-hidden="true">·</span>');
}

/* 版权始终显示；有备案号时用分隔点接在后面，登录页与页脚共用。 */
function footerContentHtml(values = {}) {
  const filings = filingLinksHtml(values || {});
  const copyright = `<span class="filing-copy">${escapeHtml(COPYRIGHT_TEXT)}</span>`;
  if (!filings) return copyright;
  return `${copyright}<span class="filing-sep" aria-hidden="true">·</span><span class="filing-links">${filings}</span>`;
}

function appFooterHtml(values = state.settings) {
  return `<footer class="app-footer" id="app-footer" aria-label="版权与备案信息">${footerContentHtml(values || {})}</footer>`;
}

function paintAppFooter(values = state.settings) {
  const footer = document.querySelector('#app-footer');
  if (!footer) return;
  footer.innerHTML = footerContentHtml(values || {});
  footer.classList.remove('is-empty');
}

function shellHtml(route) {
  const onResources = route.name === 'list' || route.name === 'editor';
  const onSettings = route.name === 'settings';
  const onAggregates = route.name === 'aggregates' || route.name === 'profile';
  const onAi = route.name === 'ai';
  const onServices = route.name === 'services';
  const onLogs = route.name === 'logs';
  const resourceCount = countByFilter('all');

  return `
    <div class="shell">
      <aside class="sidebar" id="sidebar">
        <div class="brand">
          <button type="button" class="brand-btn" data-home aria-label="回到资源配置">
            ${logoMark(42)}
            <span class="brand-text"><strong>Sub-Deck</strong><span>配置工作台</span></span>
            <span class="version-tag brand-version" title="当前版本">v${escapeHtml(version)}</span>
          </button>
        </div>
        <nav class="nav" aria-label="主导航">
          <button type="button" class="nav-item ${onResources ? 'active' : ''}" data-resources-nav>
            <span class="nav-icon">${icon('layers', 20)}</span>
            <span class="nav-text"><strong>资源配置</strong><small>规则 · TVBox · 书源 · 订阅 · MCP</small></span>
            <em id="nav-resource-count">${resourceCount}</em>
          </button>
          <button type="button" class="nav-item ${onAggregates ? 'active' : ''}" data-aggregates-nav>
            <span class="nav-icon">${icon('globe', 20)}</span>
            <span class="nav-text"><strong>聚合配置</strong><small>发布固定链接 · MCP 聚合</small></span>
            <em>${state.aggregates.length}</em>
          </button>
          <button type="button" class="nav-item ${onAi ? 'active' : ''}" data-ai-nav>
            <span class="nav-icon">${icon('sparkles', 20)}</span>
            <span class="nav-text"><strong>AI 助手</strong><small>生成与修改配置</small></span>
          </button>
          <button type="button" class="nav-item ${onServices ? 'active' : ''}" data-services-nav>
            <span class="nav-icon">${icon('filing', 20)}</span>
            <span class="nav-text"><strong>接入与状态</strong><small>家庭服务 · 客户端接入</small></span>
          </button>
          <button type="button" class="nav-item ${onLogs ? 'active' : ''}" data-logs-nav>
            <span class="nav-icon">${icon('chart', 20)}</span>
            <span class="nav-text"><strong>统计与日志</strong><small>流量 · 访问 · 操作</small></span>
          </button>
          <button type="button" class="nav-item ${onSettings ? 'active' : ''}" data-settings-nav>
            <span class="nav-icon">${icon('settings', 20)}</span>
            <span class="nav-text"><strong>设置</strong><small>服务、外观与账号</small></span>
          </button>
        </nav>
      </aside>
      <div class="sidebar-backdrop" id="sidebar-backdrop"></div>
      <main class="main">
        <div class="mobile-bar">
          <button type="button" class="icon-btn" id="mobile-menu" aria-label="打开菜单" aria-controls="sidebar" aria-expanded="false">${icon('menu', 19)}</button>
          <button type="button" class="mobile-brand" data-home>${logoMark(26)}<span>Sub-Deck</span><span class="mobile-version">v${escapeHtml(version)}</span></button>
          <button type="button" class="icon-btn" id="mobile-settings" aria-label="设置">${icon('settings', 18)}</button>
        </div>
        <div id="page" class="page"></div>
        ${appFooterHtml()}
      </main>
    </div>`;
}

function bindShell(app) {
  const sidebar = app.querySelector('#sidebar');
  const backdrop = app.querySelector('#sidebar-backdrop');
  const menuButton = app.querySelector('#mobile-menu');
  const setMenu = (open) => {
    sidebar.classList.toggle('open', open);
    backdrop.classList.toggle('show', open);
    menuButton?.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  const closeMenu = () => setMenu(false);
  const openMenu = () => setMenu(true);

  menuButton?.addEventListener('click', openMenu);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && sidebar.classList.contains('open')) closeMenu();
  });
  // 旋转屏幕或拉宽窗口后恢复桌面布局时，清掉抽屉状态，避免遮罩残留。
  window.matchMedia('(min-width: 901px)').addEventListener('change', (event) => {
    if (event.matches) closeMenu();
  });
  app.querySelector('#mobile-settings')?.addEventListener('click', () => go('#/settings'));
  backdrop?.addEventListener('click', closeMenu);

  // 品牌 logo 与「资源配置」统一回全部；在编辑器里交给 leaveGuard 决定是否离开。
  const goHome = () => {
    closeMenu();
    if (state.route && state.route.name === 'list') {
      state.filter = 'all';
      state.search = '';
    }
    go('#/');
  };

  app.querySelectorAll('[data-home]').forEach((el) =>
    el.addEventListener('click', goHome)
  );

  app.querySelectorAll('[data-resources-nav]').forEach((button) => {
    button.addEventListener('click', goHome);
  });

  app.querySelectorAll('[data-settings-nav]').forEach((button) => {
    button.addEventListener('click', () => {
      closeMenu();
      go('#/settings');
    });
  });

  app.querySelectorAll('[data-aggregates-nav]').forEach((button) => {
    button.addEventListener('click', () => {
      closeMenu();
      go('#/aggregates');
    });
  });

  app.querySelectorAll('[data-ai-nav]').forEach((button) => {
    button.addEventListener('click', () => {
      closeMenu();
      go('#/ai');
    });
  });

  app.querySelectorAll('[data-services-nav]').forEach((button) => {
    button.addEventListener('click', () => {
      closeMenu();
      go('#/services/family');
    });
  });

  app.querySelectorAll('[data-logs-nav]').forEach((button) => {
    button.addEventListener('click', () => {
      closeMenu();
      go('#/logs');
    });
  });
}

/* ------------------------------------------------------------------ */
/* 资源列表                                                             */
/* ------------------------------------------------------------------ */

function filteredResources() {
  const keyword = state.search.trim().toLowerCase();
  return state.resources.filter((resource) => {
    if (state.filter !== 'all' && !matchesResourceFilter(resource, state.filter)) return false;
    if (
      state.filter === 'ai_model' &&
      state.aiTypeFilter !== 'all' &&
      normalizeAiTypeFilter(resource.ai?.modelType) !== state.aiTypeFilter
    ) {
      return false;
    }
    if (!keyword) return true;
    return (
      resource.name.toLowerCase().includes(keyword) ||
      resource.slug.toLowerCase().includes(keyword) ||
      (resource.description || '').toLowerCase().includes(keyword)
    );
  });
}

function normalizeAiTypeFilter(value) {
  return normalizeAiModelTypeUi(value);
}

function aiTypeCounts() {
  const counts = { all: 0 };
  for (const type of AI_MODEL_TYPE_ORDER) counts[type] = 0;
  for (const resource of state.resources) {
    if (resource.kind !== 'ai_model') continue;
    counts.all += 1;
    counts[normalizeAiModelTypeUi(resource.ai?.modelType)] += 1;
  }
  return counts;
}

function aiTypeFilterHtml() {
  if (state.filter !== 'ai_model') return '';
  const counts = aiTypeCounts();
  const options = [['all', '全部']].concat(
    AI_MODEL_TYPE_ORDER.map((type) => [type, AI_MODEL_TYPE_UI[type].short])
  );
  return `
    <div class="ai-type-filter" id="ai-type-filter" role="group" aria-label="模型类型筛选">
      ${options
        .map(
          ([key, label]) => `
        <button type="button" class="ai-type-filter-chip ${state.aiTypeFilter === key ? 'active' : ''}" data-ai-type-filter="${key}" aria-pressed="${state.aiTypeFilter === key}">
          ${label}<span>${counts[key] || 0}</span>
        </button>`
        )
        .join('')}
    </div>`;
}

function cardStat(resource) {
  const stats = resource.stats || {};
  if (resource.kind === 'rules') {
    const ruleType = resourceRuleType(resource);
    if (ruleType !== 'proxy') {
      const info = RULE_TYPE_UI[ruleType] || RULE_TYPE_UI.replace;
      const extras = [
        stats.duplicates ? `${stats.duplicates} 个重复` : '',
        stats.missingName ? `${stats.missingName} 个缺名称` : '',
      ].filter(Boolean);
      return `${stats.rules || 0} 条${info.short}${extras.length ? ` · ${extras.join(' · ')}` : ''} · ${formatBytes(stats.bytes || 0)}`;
    }
    return `${stats.entries || 0} 条规则 · ${formatBytes(stats.bytes || 0)}`;
  }
  if (resource.kind === 'tvbox_json') {
    if (stats.multiRepo) {
      return `多仓 · ${stats.urls || 0} 个单资源 · ${formatBytes(stats.bytes || 0)}`;
    }
    return `${stats.sites || 0} 个站点${stats.lives ? ` · ${stats.lives} 个直播` : ''} · ${formatBytes(stats.bytes || 0)}`;
  }
  if (resource.kind === 'legado_book_source') {
    const extras = [
      stats.duplicates ? `${stats.duplicates} 个重复` : '',
      stats.missingName ? `${stats.missingName} 个缺名称` : '',
    ].filter(Boolean);
    return `${stats.bookSources || 0} 个书源${extras.length ? ` · ${extras.join(' · ')}` : ''} · ${formatBytes(stats.bytes || 0)}`;
  }
  if (resource.kind === 'opml') {
    const extras = stats.categories ? ` · ${stats.categories} 个分类` : '';
    return `${stats.feeds || 0} 个订阅${extras}`;
  }
  if (resource.kind === 'ai_model') {
    const protocols = (stats.endpointTypes || [stats.protocol])
      .map((type) => aiEndpointUiInfo(type)?.short || type)
      .join(' / ');
    return `${protocols} · ${stats.model || '未填写模型'} · ${stats.hasKey ? '已配置密钥' : '未配置密钥'}`;
  }
  return `${stats.entries || 0} 行 · ${formatBytes(stats.bytes || 0)}`;
}

function formatSourceInterval(seconds) {
  const n = Number(seconds) || 0;
  if (n >= 86400 && n % 86400 === 0) return `${n / 86400} 天`;
  if (n >= 3600) return `${Number((n / 3600).toFixed(1))} 小时`;
  return `${Math.max(1, Math.round(n / 60))} 分钟`;
}

function cardHtml(resource) {
  const info = resourceUiInfo(resource);
  const isAi = resource.kind === 'ai_model';
  const ai = resource.ai || {};
  const pathText = isAi
    ? `${aiEndpointShortList(ai)} · ${ai.baseUrl || '未填写接口地址'}`
    : resource.publicPath;
  const sourceBadge = isAi
    ? `<span class="mini-badge">${icon('key', 11)}${resource.stats?.hasKey ? '密钥已配置' : '未配置密钥'}</span>`
    : `<span class="mini-badge source-badge ${resource.sourceUrl ? 'remote' : 'custom'}">
        ${icon(resource.sourceUrl ? 'globe' : 'edit', 11)}${resource.sourceUrl ? '第三方链接' : '自定义'}
      </span>`;
  const pricingModeLabel = ai.pricing?.mode === 'per_unit'
    ? '按单位计费'
    : ai.pricing?.mode === 'per_request'
      ? '按次计费'
      : ai.pricing?.mode === 'expression'
        ? '表达式计费'
        : '按量计费';
  return `
    <article class="resource-card ${isAi ? 'ai-resource-card' : ''}" data-resource-id="${resource.id}" ${isAi ? `data-ai-pricing="${ai.pricing?.configured ? 'configured' : 'off'}" data-ai-pricing-mode="${escapeHtml(ai.pricing?.mode || 'usage')}"` : ''} tabindex="0" role="link" aria-label="${escapeHtml(resource.name)}，${escapeHtml(info.label)}">
      <div class="card-top">
        <span class="kind-chip kind-${info.theme}">${icon(info.icon, 14)}${info.label}</span>
        ${
          isAi
            ? `<span class="mini-badge ai-protocol-badge" title="${escapeHtml(aiEndpointShortList(ai))}"><span class="ai-protocol-badge-text">${escapeHtml(aiEndpointBadgeText(ai))}</span></span>`
            : `<button type="button" class="icon-btn card-copy" data-copy-link="${resource.id}" title="复制公开链接" aria-label="复制公开链接">${icon('link', 15)}</button>`
        }
      </div>
      <h3 class="card-title">${escapeHtml(resource.name)}</h3>
      <div class="card-path" title="${escapeHtml(pathText || '')}">${escapeHtml(pathText || '')}</div>
      <p class="card-desc">${escapeHtml(resource.description || '暂无描述')}</p>
      <div class="card-meta">
        ${isAi ? aiModelTypeBadgeHtml(ai.modelType, { title: `模型类型：${aiModelTypeInfoUi(ai.modelType).label}` }) : ''}
        ${isAi ? aiTtsProviderBadgeHtml(ai) : ''}
        ${isAi ? aiModalityBadgeHtml(ai.capabilities) : ''}
        <span>${cardStat(resource)}</span>
        <span class="meta-dot">·</span>
        <span title="${escapeHtml(timeAgo(resource.updatedAt))}">${formatDateTime(resource.updatedAt)}</span>
        ${
          resource.sourceUrl && resource.sourceError
            ? `<span class="meta-dot">·</span><span class="meta-warn" title="${escapeHtml(resource.sourceError)}">${icon('alert', 12)}更新失败</span>`
            : resource.sourceUrl && resource.sourceAutoUpdate
              ? `<span class="meta-dot">·</span><span title="每 ${formatSourceInterval(resource.sourceInterval)} 自动检查">自动更新</span>`
              : ''
        }
        ${
          isAi && ai.pricing?.configured
            ? `<span class="meta-dot">·</span><span class="ai-pricing-badge">${escapeHtml(
                pricingModeLabel
              )}</span>`
            : ''
        }
      </div>
      <div class="card-foot">
        <span class="card-foot-left">
          <button type="button" class="status-btn ${resource.enabled ? '' : 'off'}" data-toggle-resource="${resource.id}" aria-pressed="${resource.enabled ? 'true' : 'false'}" title="${isAi ? (resource.enabled ? '点击停用，停用后不参与 AI 聚合' : '点击启用，供 AI 聚合使用') : resource.enabled ? '点击停用，停用后不参与任何聚合' : '点击启用'}">
            <i></i>${isAi ? (resource.enabled ? '已启用' : '已停用') : resource.enabled ? '已发布' : '已停用'}
          </button>
        </span>
        <div class="card-foot-right">
          <span class="card-ops">
            ${
              isAi
                ? `<button type="button" class="avail-open-btn" data-availability="${resource.id}" title="查看当前可用率、延迟与历史趋势">${icon('chart', 13)}可用性</button>`
                : ''
            }
            ${
              resource.kind === 'raw'
                ? ''
                : `<button type="button" class="avail-open-btn card-guide-btn" data-guide-resource="${resource.id}" title="打开客户端接入向导">${icon('link', 13)}接入</button>`
            }
          </span>
          <span class="card-badges">
            ${sourceBadge}
            ${!isAi && resource.accessToken ? `<span class="mini-badge">${icon('lock', 11)}受保护</span>` : ''}
          </span>
          <span class="card-edit">编辑 ${icon('arrowRight', 13)}</span>
        </div>
      </div>
    </article>`;
}

/* ------------------------------------------------------------------ */
/* AI 模型可用性                                                        */
/* ------------------------------------------------------------------ */

const AVAILABILITY_RANGE_LABELS = { '24h': '24 小时', '7d': '7 天', '30d': '30 天' };

function formatCount(value) {
  return (Number(value) || 0).toLocaleString('zh-CN');
}

function formatLatency(ms) {
  const n = Math.max(0, Math.round(Number(ms) || 0));
  if (!n) return '—';
  if (n < 1000) return `${n} ms`;
  return `${(n / 1000).toFixed(n < 10_000 ? 2 : 1)} s`;
}

function formatLatencyAxis(ms) {
  const n = Math.max(0, Math.round(Number(ms) || 0));
  if (n < 1000) return `${n} ms`;
  return `${(n / 1000).toFixed(1)} s`;
}

function formatAvailability(rate) {
  return rate == null ? '—' : `${(rate * 100).toFixed(1)}%`;
}

function availabilityRateClass(rate) {
  if (rate == null) return '';
  return rate >= 0.99 ? 'good' : rate >= 0.95 ? 'warn' : 'bad';
}

function niceChartMax(value) {
  const n = Number(value) || 0;
  if (n <= 4) return 4;
  const exponent = Math.floor(Math.log10(n));
  const base = 10 ** exponent;
  const normalized = n / base;
  const step =
    normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 4 ? 4 : normalized <= 6 ? 6 : normalized <= 8 ? 8 : 10;
  return step * base;
}

function chartAxisHtml(series) {
  const total = series.length;
  return series
    .map((point, index) => {
      const show = index === 0 || index === total - 1 || index % Math.ceil(total / 6) === 0;
      return `<span>${show ? escapeHtml(point.label) : ''}</span>`;
    })
    .join('');
}

function chartRatio(value) {
  return Math.min(1, Math.max(0, Number(value) || 0));
}

/** 折线：跳过无数据的桶，缺口处断开，不用 0 值或直线填补。 */
function chartLineSvg(series, ratioOf) {
  const total = Math.max(1, series.length);
  const runs = [];
  let run = [];
  series.forEach((point, index) => {
    const ratio = ratioOf(point);
    if (ratio == null || !Number.isFinite(ratio)) {
      if (run.length > 1) runs.push(run);
      run = [];
      return;
    }
    const x = ((index + 0.5) / total) * 1000;
    const y = (1 - chartRatio(ratio)) * 100;
    run.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  });
  if (run.length > 1) runs.push(run);
  return runs.map((points) => `<path d="M${points.join(' L')}"></path>`).join('');
}

function trendChartHtml({
  series,
  ratioOf,
  stateOf,
  yLabels,
  tipOf,
  ariaOf,
  tableHead,
  tableBody,
  className = '',
}) {
  const columns = series
    .map((point) => {
      const ratio = ratioOf(point);
      const hasValue = ratio != null && Number.isFinite(ratio);
      const dot = hasValue
        ? `<span class="viz-point ${stateOf ? stateOf(point) : ''}" style="bottom:${(chartRatio(ratio) * 100).toFixed(2)}%"></span>`
        : '';
      return `
        <button type="button" class="viz-col viz-line-col" data-tip="${escapeHtml(tipOf(point))}"
          aria-label="${escapeHtml(ariaOf(point))}">
          ${dot}
        </button>`;
    })
    .join('');
  return `
    <figure class="viz avail-viz ${className}">
      <div class="viz-frame">
        <div class="viz-y" aria-hidden="true">${yLabels.map((label) => `<span>${escapeHtml(label)}</span>`).join('')}</div>
        <div class="viz-body">
          <div class="viz-grid" aria-hidden="true"><i></i><i></i><i></i></div>
          <svg class="viz-line" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
            ${chartLineSvg(series, ratioOf)}
          </svg>
          <div class="viz-cols viz-line-cols">${columns}</div>
        </div>
      </div>
      <div class="viz-x" aria-hidden="true">${chartAxisHtml(series)}</div>
      <details class="viz-data">
        <summary>查看数据表</summary>
        <div class="viz-data-scroll">
          <table>
            <thead><tr>${tableHead}</tr></thead>
            <tbody>${tableBody}</tbody>
          </table>
        </div>
      </details>
    </figure>`;
}

function availabilityChartHtml(series) {
  const rows = series
    .filter((point) => point.requests > 0)
    .map(
      (point) => `
      <tr>
        <td>${escapeHtml(point.label)}</td>
        <td class="num">${formatAvailability(point.availability)}</td>
        <td class="num">${formatCount(point.ok)}</td>
        <td class="num">${formatCount(point.fail)}</td>
        <td class="num">${formatCount(point.requests)}</td>
      </tr>`
    )
    .join('');
  return trendChartHtml({
    series,
    ratioOf: (point) => (point.attempted ? point.availability : null),
    stateOf: (point) => (point.availability >= 0.99 ? 'ok' : point.availability >= 0.95 ? 'warn' : 'bad'),
    yLabels: ['100%', '50%', '0%'],
    tipOf: (point) =>
      point.attempted
        ? `${point.label} · 可用率 ${formatAvailability(point.availability)}（成功 ${formatCount(point.ok)} / 失败 ${formatCount(point.fail)}）`
        : `${point.label} · 无有效请求`,
    ariaOf: (point) => `${point.label}，可用率 ${formatAvailability(point.availability)}`,
    tableHead:
      '<th>时间</th><th class="num">可用率</th><th class="num">成功</th><th class="num">失败</th><th class="num">请求</th>',
    tableBody: rows || '<tr><td colspan="5" class="viz-data-empty">无请求</td></tr>',
  });
}

function latencyChartHtml(series) {
  const scaleMax = niceChartMax(Math.max(0, ...series.map((point) => point.avgFirstByteMs)));
  const rows = series
    .filter((point) => point.latencySamples > 0)
    .map(
      (point) => `
      <tr>
        <td>${escapeHtml(point.label)}</td>
        <td class="num">${formatLatency(point.avgFirstByteMs)}</td>
        <td class="num">${formatCount(point.latencySamples)}</td>
      </tr>`
    )
    .join('');
  return trendChartHtml({
    series,
    ratioOf: (point) =>
      point.latencySamples ? (Number(point.avgFirstByteMs) || 0) / scaleMax : null,
    yLabels: [formatLatencyAxis(scaleMax), formatLatencyAxis(scaleMax / 2), '0 ms'],
    tipOf: (point) =>
      point.latencySamples
        ? `${point.label} · 平均首字 ${formatLatency(point.avgFirstByteMs)}（${formatCount(point.latencySamples)} 次采样）`
        : `${point.label} · 无首字采样`,
    ariaOf: (point) => `${point.label}，平均首字 ${formatLatency(point.avgFirstByteMs)}`,
    tableHead: '<th>时间</th><th class="num">平均首字</th><th class="num">采样</th>',
    tableBody: rows || '<tr><td colspan="3" class="viz-data-empty">无首字采样</td></tr>',
  });
}

function availabilityPanelHtml(data) {
  const current = data.current || {};
  const totals = data.totals || {};
  if (!totals.requests) {
    return `
      <div class="avail-empty">
        <div class="avail-empty-icon">${icon('chart', 24)}</div>
        <h3>所选窗口内没有调用记录</h3>
        <p>可用性按资源归属统计，只有经过 AI 聚合网关、且能识别到该模型的请求才会计入。升级后新产生的请求会优先按资源 ID 与 slug 归属。</p>
      </div>`;
  }
  const currentLatency = current.avgFirstByteMs || current.avgDurationMs;
  return `
    <div class="avail-summary">
      <div class="avail-summary-item">
        <span class="avail-summary-label">当前可用性</span>
        <strong class="avail-summary-value ${availabilityRateClass(current.availability)}">${formatAvailability(current.availability)}</strong>
        <small>${current.attempted ? `最近 1 小时 · 成功 ${formatCount(current.ok)} / 失败 ${formatCount(current.fail)}` : '最近 1 小时无有效请求'}</small>
      </div>
      <div class="avail-summary-item">
        <span class="avail-summary-label">当前延迟</span>
        <strong class="avail-summary-value">${formatLatency(currentLatency)}</strong>
        <small>${current.attempted ? (current.avgFirstByteMs ? `首字延迟 · ${formatCount(current.latencySamples)} 次采样` : '最近 1 小时平均响应耗时') : '最近 1 小时无调用'}</small>
      </div>
      <div class="avail-summary-item">
        <span class="avail-summary-label">窗口可用性</span>
        <strong class="avail-summary-value ${availabilityRateClass(totals.availability)}">${formatAvailability(totals.availability)}</strong>
        <small>${escapeHtml(AVAILABILITY_RANGE_LABELS[data.range] || data.range)} · 成功 ${formatCount(totals.ok)} / 失败 ${formatCount(totals.fail)}</small>
      </div>
      <div class="avail-summary-item">
        <span class="avail-summary-label">最近调用</span>
        <strong class="avail-summary-value avail-last-seen">${totals.lastSeenAt ? escapeHtml(timeAgo(totals.lastSeenAt)) : '—'}</strong>
        <small>${totals.lastSeenAt ? escapeHtml(formatDateTime(totals.lastSeenAt)) : '窗口内无调用'}</small>
      </div>
    </div>
    <section class="avail-chart-block">
      <header>
        <div><h3>可用性趋势</h3><p>5xx、429、上游拒绝与流式中途错误计为失败；本地校验错误和客户端断开不计入分母</p></div>
        <span class="avail-chart-total">${formatCount(totals.attempted)} 次有效请求</span>
      </header>
      ${availabilityChartHtml(data.buckets || [])}
    </section>
    <section class="avail-chart-block">
      <header>
        <div><h3>首字延迟趋势</h3><p>只统计采集到首字时间的请求（非流式为完整响应时间）；上游无响应或旧数据不参与平均</p></div>
        <span class="avail-chart-total">${formatCount(totals.latencySamples)} 次采样</span>
      </header>
      ${latencyChartHtml(data.buckets || [])}
    </section>`;
}

function availabilityRangeToolbar(range) {
  return `
    <div class="range-switch" role="group" aria-label="可用性时间范围">
      ${Object.entries(AVAILABILITY_RANGE_LABELS)
        .map(
          ([key, label]) => `
        <button type="button" class="range-btn ${range === key ? 'active' : ''}"
          data-avail-range="${key}" aria-pressed="${range === key}">${label}</button>`
        )
        .join('')}
    </div>`;
}

function openAvailabilityModal(resource) {
  const modal = mountModal({
    title: '模型可用性',
    subtitle: `${resource.name} · ${resource.ai?.model || '未填写模型'}`,
    width: 720,
    bodyHtml: `
      <div class="avail-modal">
        <div class="avail-toolbar" data-avail-toolbar>${availabilityRangeToolbar('24h')}</div>
        <div data-avail-content>
          <div class="logs-loading"><span class="agg-spinner"></span>正在读取可用性…</div>
        </div>
      </div>`,
    footerHtml: `<button type="button" class="btn ghost" data-avail-close>关闭</button>`,
  });
  modal.footerEl.querySelector('[data-avail-close]').addEventListener('click', () => modal.close());

  const toolbar = modal.bodyEl.querySelector('[data-avail-toolbar]');
  const content = modal.bodyEl.querySelector('[data-avail-content]');
  let range = '24h';
  let requestSeq = 0;

  const bindToolbar = () => {
    toolbar.querySelectorAll('[data-avail-range]').forEach((button) => {
      button.addEventListener('click', () => {
        const next = button.dataset.availRange;
        if (!next || next === range) return;
        toolbar.innerHTML = availabilityRangeToolbar(next);
        bindToolbar();
        void load(next);
      });
    });
  };

  const load = async (nextRange) => {
    range = nextRange;
    const seq = ++requestSeq;
    content.innerHTML = `<div class="logs-loading"><span class="agg-spinner"></span>正在读取可用性…</div>`;
    try {
      const data = await api.resourceAvailability(resource.id, {
        range,
        tz: -new Date().getTimezoneOffset(),
      });
      if (seq !== requestSeq || !content.isConnected) return;
      content.innerHTML = availabilityPanelHtml(data);
    } catch (err) {
      if (seq !== requestSeq || !content.isConnected) return;
      if (err.status === 401) {
        modal.close();
        handleSessionExpired();
        return;
      }
      content.innerHTML = `
        <div class="avail-empty">
          <div class="avail-empty-icon">${icon('alert', 24)}</div>
          <h3>可用性读取失败</h3>
          <p>${escapeHtml(err.message || '请稍后重试')}</p>
          <button type="button" class="btn ghost" data-avail-retry>${icon('refresh', 15)}<span>重试</span></button>
        </div>`;
      content.querySelector('[data-avail-retry]')?.addEventListener('click', () => void load(range));
    }
  };

  bindToolbar();
  void load('24h');
}

async function renderList(page) {
  document.title = state.filter === 'mcp' ? 'MCP · Sub-Deck' : 'Sub-Deck · 配置工作台';
  const tabs = [
    ['all', '全部'],
    ['rules', '规则'],
    ['tvbox_json', 'TVBox'],
    ['legado_book_source', '书源'],
    ['opml', '订阅清单'],
    ['ai_model', 'AI 模型'],
    ['subscriptions', '代理订阅'],
    ['raw', '通用'],
    ['mcp', 'MCP'],
  ];
  const activeTab = state.filter.startsWith('rules:') ? 'rules' : state.filter;
  if (!tabs.some(([key]) => key === activeTab)) state.filter = 'all';
  const ruleSubFilters = [
    ['rules', '全部规则'],
    ['rules:proxy', '代理规则'],
    ['rules:replace', '书源净化规则'],
    ['rules:toc', '书源目录规则'],
  ];
  const ruleFilterActive = state.filter === 'rules' || state.filter.startsWith('rules:');

  page.innerHTML = `
    <div class="page-inner">
      <header class="page-head resource-page-head">
        <div class="page-title">
          <div class="page-title-row">
            <h1>资源配置</h1>
            <button type="button" class="page-desc-toggle" id="page-desc-toggle" aria-expanded="false" aria-controls="list-page-desc">说明</button>
          </div>
          <p class="page-desc" id="list-page-desc">集中管理规则、TVBox 源、书源合集、订阅清单、AI 模型、通用配置和代理订阅。「规则」下分代理规则、书源净化规则与书源目录规则；AI 模型不直接公开，勾选多个模型、设置权重后可在聚合配置中发布按权重或首个生效切换的网关。MCP 服务在「MCP」页签管理直连地址、工具与 Token。</p>
        </div>
        <div class="page-actions" id="list-actions"></div>
      </header>

      <div class="list-toolbar">
        <div class="tabs" id="filter-tabs" role="tablist">
          ${tabs
            .map(([key, label]) => {
              const count = countByFilter(key);
              const countTitle =
                key === 'mcp' && !state.mcpLoaded
                  ? state.mcpError
                    ? 'MCP 列表加载失败'
                    : 'MCP 列表尚未加载'
                  : '';
              return `
            <button type="button" class="tab ${activeTab === key ? 'active' : ''}" id="filter-tab-${key}" data-tab="${key}" role="tab" aria-controls="resource-grid" aria-selected="${activeTab === key}">
              ${label}<span class="tab-count"${countTitle ? ` title="${countTitle}"` : ''}>${count}</span>
            </button>`;
            })
            .join('')}
        </div>
        <label class="search">
          ${icon('search', 16)}
          <input id="search-input" type="search" placeholder="搜索名称" value="${escapeHtml(state.search)}" aria-label="搜索资源">
        </label>
        <div class="rule-subfilter" id="rule-subfilter" role="group" aria-label="规则子类型" ${ruleFilterActive ? '' : 'hidden'}>
          <span class="rule-subfilter-label">规则子类型</span>
          ${ruleSubFilters
            .map(
              ([key, label]) => `
            <button type="button" class="rule-subfilter-btn ${state.filter === key ? 'active' : ''}" data-rule-filter="${key}" aria-pressed="${state.filter === key}">
              ${label}<span>${countByFilter(key)}</span>
            </button>`
            )
            .join('')}
        </div>
      </div>

      ${aiTypeFilterHtml()}

      <div id="list-load-errors" class="list-error-stack" role="status" aria-live="polite"></div>

      <div id="tvbox-check-root" class="tvbox-check-host" hidden></div>

      <div class="grid" id="resource-grid" role="tabpanel" aria-labelledby="filter-tab-${activeTab}"></div>
    </div>`;

  const grid = page.querySelector('#resource-grid');
  const loadErrorsEl = page.querySelector('#list-load-errors');
  const tvboxCheckRoot = page.querySelector('#tvbox-check-root');
  const searchInput = page.querySelector('#search-input');
  const tabsEl = page.querySelector('#filter-tabs');
  const descToggleEl = page.querySelector('#page-desc-toggle');
  const descEl = page.querySelector('#list-page-desc');
  descToggleEl?.addEventListener('click', () => {
    const open = descToggleEl.getAttribute('aria-expanded') !== 'true';
    descToggleEl.setAttribute('aria-expanded', String(open));
    descToggleEl.textContent = open ? '收起说明' : '说明';
    descEl?.classList.toggle('is-open', open);
    page.querySelector('.resource-page-head')?.classList.toggle('is-desc-open', open);
  });
  const ruleSubfilterEl = page.querySelector('#rule-subfilter');
  const actionsEl = page.querySelector('#list-actions');
  let subscriptionPageMounted = false;
  let bookChecksMounted = false;
  let bookChecksController = null;
  let tvboxChecksMounted = false;
  let tvboxChecksController = null;
  let mcpHostEl = null;
  let mcpController = null;

  registerCleanup(() => unmountSubscriptionPage());
  registerCleanup(() => unmountBookSourceChecks());
  registerCleanup(() => unmountTvboxCheckPanel());
  registerCleanup(() => {
    if (mcpController) mcpController.destroy();
    mcpController = null;
    mcpHostEl = null;
  });

  const isSubscriptions = () => state.filter === 'subscriptions';
  const isBookSources = () => state.filter === 'legado_book_source';
  const isTvbox = () => state.filter === 'tvbox_json';
  const isAll = () => state.filter === 'all';
  const isMcp = () => state.filter === 'mcp';

  const destroyMcpGrid = () => {
    if (mcpController) mcpController.destroy();
    mcpController = null;
    if (mcpHostEl) mcpHostEl.remove();
    mcpHostEl = null;
    // 只还原 MCP 自己设置的网格类，避免覆盖书源页等常驻宿主的类名。
    if (grid.classList.contains('mcp-resource-grid')) grid.className = 'grid resource-grid';
  };

  const ensureMcpGrid = () => {
    if (mcpController && mcpHostEl && mcpHostEl.isConnected) return mcpController;
    mcpHostEl = document.createElement('div');
    mcpHostEl.className = 'mcp-resource-host';
    mcpHostEl.dataset.mcpResourceHost = '';
    grid.appendChild(mcpHostEl);
    mcpController = mountMcpResourceGrid(mcpHostEl, {
      search: state.search,
      onSessionExpired: handleSessionExpired,
      onCountChange: ({ total = 0, loaded = false, error = '' } = {}) => {
        state.mcpLoaded = Boolean(loaded);
        state.mcpTotal = Number(total) || 0;
        state.mcpError = error || '';
        if (page.isConnected) paintTabs();
      },
    });
    return mcpController;
  };

  const syncHash = () => {
    const hash = filterToHash(state.filter);
    if (location.hash !== hash) {
      history.replaceState(null, '', hash);
      lastHash = hash;
    }
  };

  const openReachableAggregate = async (preset) => {
    try {
      const overview = await api.substoreOverview();
      if (!page.isConnected) return;
      openAggregateModal(null, overview, preset);
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      toast(err.message || '无法读取聚合来源', 'error');
    }
  };

  const openCreate = () => openCreateModal({}, afterSubstoreChange);
  const openAiCreate = openGlobalAiCreate;

  const afterSubstoreChange = async () => {
    await loadSubstoreLists(true);
    if (!page.isConnected) return;
    paintAll();
    if (isSubscriptions()) void reloadSubscriptionPage();
  };

  const createSubscription = () => openSubscriptionModal(null, afterSubstoreChange);
  const editSubscription = (name) => openSubscriptionModal(name, afterSubstoreChange);

  const removeSubscription = async (name) => {
    const item = state.subscriptions.find((entry) => entry.name === name);
    const ok = await confirmDialog({
      title: '删除代理订阅',
      message: `确定删除「${item?.displayName || name}」吗？引用它的聚合链接会暂时没有内容。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteSubscription(name);
      toast('代理订阅已删除', 'success');
      await afterSubstoreChange();
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      toast(err.message || '删除失败', 'error');
    }
  };

  const refreshSubstore = async () => {
    await loadSubstoreLists(true);
    if (!page.isConnected) return;
    paintAll();
    if (isSubscriptions()) await reloadSubscriptionPage();
    if (state.substoreError) toast(state.substoreError, 'error', 5200);
    else toast('代理订阅列表已刷新', 'success');
  };

  const paintActions = () => {
    if (isMcp()) {
      actionsEl.innerHTML = `<button type="button" class="btn primary" id="mcp-create-btn">${icon(
        'plus',
        16
      )}<span>新建 MCP</span></button>`;
      actionsEl.querySelector('#mcp-create-btn').addEventListener('click', () => {
        ensureMcpGrid().openCreate();
      });
      return;
    }
    if (isBookSources()) {
      actionsEl.innerHTML = `
        <button type="button" class="btn ghost" id="ai-new-btn">${icon('sparkles', 16)}<span>AI 生成</span></button>
        <button type="button" class="btn primary" id="list-create-book">${icon('book', 16)}<span>新建书源合集</span></button>`;
      actionsEl.querySelector('#ai-new-btn').addEventListener('click', openAiCreate);
      actionsEl.querySelector('#list-create-book').addEventListener('click', () =>
        openCreateModal({ kind: 'legado_book_source' })
      );
      return;
    }
    if (isSubscriptions()) {
      const readOnly = !state.substoreLoaded && Boolean(state.substoreError);
      actionsEl.innerHTML = `
        <button type="button" class="btn ghost" id="list-refresh" ${state.substoreLoading ? 'disabled' : ''}>${icon('refresh', 16)}<span>${state.substoreLoading ? '刷新中…' : '刷新'}</span></button>
        ${readOnly ? '' : `<button type="button" class="btn primary" id="list-create">${icon('plus', 16)}<span>新建代理订阅</span></button>`}`;
      actionsEl.querySelector('#list-refresh').addEventListener('click', refreshSubstore);
      actionsEl.querySelector('#list-create')?.addEventListener('click', createSubscription);
      return;
    }
    if (isAll()) {
      actionsEl.innerHTML = `
        <button type="button" class="btn ghost" id="ai-new-btn">${icon('sparkles', 16)}<span>AI 生成</span></button>
        <button type="button" class="btn primary" id="create-btn">${icon('plus', 16)}<span>新建资源</span></button>`;
      actionsEl.querySelector('#ai-new-btn').addEventListener('click', openAiCreate);
      actionsEl.querySelector('#create-btn').addEventListener('click', openCreate);
      return;
    }
    actionsEl.innerHTML = `
      <button type="button" class="btn ghost" id="ai-new-btn">${icon('sparkles', 16)}<span>AI 生成</span></button>
      <button type="button" class="btn primary" id="create-btn">${icon('plus', 16)}<span>新建资源</span></button>`;
    actionsEl.querySelector('#ai-new-btn').addEventListener('click', openAiCreate);
    actionsEl.querySelector('#create-btn').addEventListener('click', openCreate);
  };

  const paintTabs = () => {
    const active = state.filter.startsWith('rules:') ? 'rules' : state.filter;
    tabsEl.querySelectorAll('[data-tab]').forEach((el) => {
      const selected = el.dataset.tab === active;
      el.classList.toggle('active', selected);
      el.setAttribute('aria-selected', String(selected));
      const count = el.querySelector('.tab-count');
      if (count) {
        count.textContent = String(countByFilter(el.dataset.tab));
        const title =
          el.dataset.tab === 'mcp' && !state.mcpLoaded
            ? state.mcpError
              ? 'MCP 列表加载失败'
              : 'MCP 列表尚未加载'
            : '';
        if (title) count.title = title;
        else count.removeAttribute('title');
      }
    });
    grid.setAttribute('aria-labelledby', `filter-tab-${active}`);
    const ruleActive = state.filter === 'rules' || state.filter.startsWith('rules:');
    if (ruleSubfilterEl) {
      ruleSubfilterEl.hidden = !ruleActive;
      ruleSubfilterEl.querySelectorAll('[data-rule-filter]').forEach((el) => {
        const selected = el.dataset.ruleFilter === state.filter;
        el.classList.toggle('active', selected);
        el.setAttribute('aria-pressed', String(selected));
        const count = el.querySelector('span');
        if (count) count.textContent = String(countByFilter(el.dataset.ruleFilter));
      });
    }
  };

  const paintSearch = () => {
    if (isMcp()) {
      searchInput.placeholder = '搜索 MCP 名称或 slug';
      searchInput.setAttribute('aria-label', '搜索 MCP 名称或 slug');
    } else if (isBookSources()) {
      searchInput.placeholder = '搜索书源合集名称';
      searchInput.setAttribute('aria-label', '搜索书源合集');
    } else if (isSubscriptions()) {
      searchInput.placeholder = '搜索名称、备注、标签或 host';
      searchInput.setAttribute('aria-label', '搜索代理订阅名称、备注、标签或 host');
    } else if (isAll()) {
      searchInput.placeholder = '搜索名称、备注或标签';
      searchInput.setAttribute('aria-label', '搜索全部内容');
    } else if (state.filter === 'rules' || state.filter.startsWith('rules:')) {
      searchInput.placeholder = '搜索规则名称';
      searchInput.setAttribute('aria-label', '搜索规则');
    } else {
      searchInput.placeholder = '搜索名称';
      searchInput.setAttribute('aria-label', '搜索资源');
    }
  };

  const loadingHtml = () => cardSkeletonRow(6);

  const LOAD_ERROR_TITLES = {
    resources: '资源列表加载失败',
    settings: '设置加载失败',
    aggregates: '聚合数据加载失败',
  };

  const renderListLoadErrors = () => {
    if (!loadErrorsEl) return;
    const entries = Object.entries(state.loadErrors).filter(([, message]) => message);
    if (!entries.length) {
      loadErrorsEl.hidden = true;
      loadErrorsEl.innerHTML = '';
      return;
    }
    loadErrorsEl.hidden = false;
    loadErrorsEl.innerHTML = entries
      .map(([part, message]) =>
        errorBannerHtml({
          part,
          title: LOAD_ERROR_TITLES[part],
          message,
          detail: state.loaded[part]
            ? '当前显示上次成功加载的数据；可稍后重试刷新。'
            : '可先检查网络或稍后重试；已成功加载的分区不受影响。',
          testId: `list-error-${part}`,
        })
      )
      .join('');
  };

  loadErrorsEl?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-retry-part]');
    if (!button) return;
    const part = button.dataset.retryPart;
    if (!LOAD_ERROR_TITLES[part] || button.disabled) return;
    button.disabled = true;
    button.textContent = '重试中…';
    button.setAttribute('aria-busy', 'true');
    try {
      const outcome = await loadGlobalPart(part);
      if (!page.isConnected) return;
      if (!outcome.ok) {
        // 失败原因已写入 state.loadErrors，下方重绘会保留错误条。
      }
    } catch (err) {
      if (err.status === 401) {
        handleSessionExpired();
        return;
      }
      state.loadErrors[part] = errorMessageFor(err);
    }
    if (!page.isConnected) return;
    renderListLoadErrors();
    paintAll();
  });

  const subscriptionStatusHtml = () => {
    if (!isAll() || state.substoreLoaded) return '';
    if (state.substoreError) {
      return `
        <div class="grid-note error" role="status">
          <span class="grid-note-icon">${icon('alert', 17)}</span>
          <span class="grid-note-text"><strong>代理订阅暂时无法读取</strong><small>${escapeHtml(state.substoreError)}</small></span>
          <button type="button" class="btn small ghost" data-sub-retry>重试</button>
        </div>`;
    }
    return `
      <div class="grid-note" role="status">
        <span class="grid-note-icon spin">${icon('refresh', 17)}</span>
        <span class="grid-note-text"><strong>正在读取代理订阅…</strong><small>转换核心启动后会自动显示。</small></span>
      </div>`;
  };

  const renderAllGrid = () => {
    const resources = filteredResources();
    const subscriptions = state.substoreLoaded ? filteredSubscriptions() : [];
    const cards = [
      ...resources.map(cardHtml),
      ...subscriptions.map(subscriptionCardHtml),
    ];
    const hasKeyword = Boolean(state.search.trim());
    const status = subscriptionStatusHtml();

    if (!state.loaded.resources) {
      // 资源分区加载失败时不渲染“还没有任何内容”；已成功读取的订阅卡片保留。
      const resourceSkeletons = state.loadErrors.resources ? '' : cardSkeletonRow(6);
      const subSkeletons =
        !state.substoreLoaded && !state.substoreError ? cardSkeletonRow(2) : '';
      grid.innerHTML =
        resourceSkeletons + subscriptions.map(subscriptionCardHtml).join('') + subSkeletons;
      return;
    }

    if (!cards.length && !hasKeyword && !state.substoreLoaded && !state.substoreError) {
      grid.innerHTML = loadingHtml();
      return;
    }

    if (!cards.length) {
      const hasAny = state.resources.length + state.subscriptions.length > 0;
      grid.innerHTML =
        `
        <div class="empty">
          <div class="empty-icon">${icon(hasAny ? 'search' : 'layers', 26)}</div>
          <h2>${hasAny ? '没有匹配的内容' : '还没有任何内容'}</h2>
          <p>${hasAny ? '换个关键词或切换类型筛选试试。' : '规则、TVBox 源、书源合集、AI 模型、通用文件和代理订阅都会显示在这里。'}</p>
          ${
            hasAny
              ? ''
              : `<div class="empty-actions">
                  <button type="button" class="btn ghost" data-empty-ai>${icon('sparkles', 16)}AI 生成</button>
                  <button type="button" class="btn ghost" data-sub-empty-create>${icon('plus', 16)}新建代理订阅</button>
                  <button type="button" class="btn primary" data-empty-create>${icon('plus', 16)}新建资源</button>
                </div>`
          }
        </div>` + status;
      return;
    }

    const subscriptionSkeletons =
      !state.substoreLoaded && !state.substoreError ? cardSkeletonRow(2) : '';
    grid.innerHTML = cards.join('') + status + subscriptionSkeletons;
  };

  const renderGrid = () => {
    if (isMcp()) {
      if (subscriptionPageMounted) {
        subscriptionPageMounted = false;
        unmountSubscriptionPage();
      }
      if (bookChecksMounted) {
        bookChecksMounted = false;
        bookChecksController = null;
        unmountBookSourceChecks();
      }
      if (tvboxChecksMounted) {
        tvboxChecksMounted = false;
        tvboxChecksController = null;
        unmountTvboxCheckPanel();
      }
      tvboxCheckRoot.hidden = true;
      grid.className = 'grid resource-grid mcp-resource-grid';
      if (!mcpHostEl || !mcpHostEl.isConnected) {
        grid.innerHTML = '';
        ensureMcpGrid();
      } else {
        grid.appendChild(mcpHostEl);
      }
      mcpController?.setSearch(state.search);
      return;
    }

    destroyMcpGrid();

    if (!state.loaded.resources && isAll()) {
      // 「全部」由 renderAllGrid 统一处理骨架 + 已加载的订阅卡 + 错误态。
      grid.className = 'grid resource-grid';
      renderAllGrid();
      return;
    }

    if (!state.loaded.resources && !isSubscriptions()) {
      grid.className = isBookSources() ? 'bs-page-host' : 'grid resource-grid';
      grid.innerHTML = isBookSources()
        ? state.loadErrors.resources
          ? ''
          : bookSourceSkeletonHtml()
        : cardSkeletonRow(6);
      return;
    }
    if (isTvbox()) {
      if (subscriptionPageMounted) {
        subscriptionPageMounted = false;
        unmountSubscriptionPage();
      }
      if (bookChecksMounted) {
        bookChecksMounted = false;
        bookChecksController = null;
        unmountBookSourceChecks();
        grid.className = 'grid resource-grid';
      }
      const hasTvbox = state.resources.some(
        (resource) => resource.kind === 'tvbox_json'
      );
      if (!hasTvbox) {
        if (tvboxChecksMounted) {
          tvboxChecksMounted = false;
          tvboxChecksController = null;
          unmountTvboxCheckPanel();
        }
        tvboxCheckRoot.hidden = true;
      } else {
        tvboxCheckRoot.hidden = false;
        if (tvboxChecksMounted) {
          tvboxChecksController?.setResources(state.resources);
        } else {
          tvboxChecksMounted = true;
          void mountTvboxCheckPanel(tvboxCheckRoot, {
            search: state.search,
            resources: state.resources,
            onSessionExpired: handleSessionExpired,
            onEditResource: (id) => openEditorFromList(id),
          })
            .then((controller) => {
              if (!page.isConnected || !isTvbox()) {
                controller.destroy();
                return;
              }
              tvboxChecksController = controller;
              applyTvboxCheckSearch(state.search);
            })
            .catch((err) => {
              if (!page.isConnected || !isTvbox()) return;
              tvboxChecksMounted = false;
              if (err?.status === 401) handleSessionExpired();
              else toast(err.message || 'TVBox 体检状态加载失败', 'error');
            });
        }
      }
    } else if (tvboxChecksMounted) {
      tvboxChecksMounted = false;
      tvboxChecksController = null;
      unmountTvboxCheckPanel();
      tvboxCheckRoot.hidden = true;
    }
    if (isBookSources()) {
      if (subscriptionPageMounted) {
        subscriptionPageMounted = false;
        unmountSubscriptionPage();
      }
      if (bookChecksMounted) {
        bookChecksController?.setResources(state.resources);
        return;
      }
      bookChecksMounted = true;
      const initialView = pendingBookChecksView;
      pendingBookChecksView = '';
      grid.className = 'bs-page-host';
      grid.innerHTML = '';
      void mountBookSourceChecks(grid, {
        search: state.search,
        resources: state.resources,
        initialView,
        onSessionExpired: handleSessionExpired,
        onOpenAggregates: () => go('#/aggregates'),
        onEditCollection: (id) => openEditorFromList(id),
        onAiCreate: openAiCreate,
        onCreateBookSource: () => openCreateModal({ kind: 'legado_book_source' }),
        onCreateAggregate: (preset) => {
          void openReachableAggregate(preset);
        },
        onCopyResource: (id) => {
          const resource = state.resources.find((entry) => entry.id === Number(id));
          if (resource) copyResourceLink(resource);
        },
        onToggleResource: (id, button) => {
          const resource = state.resources.find((entry) => entry.id === Number(id));
          if (resource) toggleResourceEnabled(resource, button);
        },
        onClearSearch: () => {
          state.search = '';
          searchInput.value = '';
        },
      })
        .then((controller) => {
          if (!page.isConnected || !isBookSources()) return;
          bookChecksController = controller;
          applyBookSourceChecksSearch(state.search);
        })
        .catch((err) => {
          if (err?.status === 401) handleSessionExpired();
          else if (page.isConnected) toast(err.message || '书源合集加载失败', 'error');
        });
      return;
    }
    if (bookChecksMounted) {
      bookChecksMounted = false;
      bookChecksController = null;
      unmountBookSourceChecks();
      grid.className = 'grid resource-grid';
    }
    if (isSubscriptions()) {
      grid.className = 'grid sub-grid resource-grid';
      if (!subscriptionPageMounted) {
        subscriptionPageMounted = true;
        grid.innerHTML = '';
        void mountSubscriptionPage(grid, {
          subscriptions: state.subscriptions,
          substoreLoaded: state.substoreLoaded,
          substoreError: state.substoreError,
          search: state.search,
          onSessionExpired: handleSessionExpired,
          onEdit: editSubscription,
          publishState: (entry) => {
            const item = state.subscriptions.find((sub) => sub.name === entry.name);
            return item ? subscriptionPublishState(item, state.aggregates) : null;
          },
          onCreate: createSubscription,
          onRefresh: refreshSubstore,
          onCopyLink: (name) => {
            const item = state.subscriptions.find((entry) => entry.name === name);
            if (item) copySubscriptionLink(item);
          },
          onClearSearch: () => {
            state.search = '';
            searchInput.value = '';
          },
        }).catch((err) => {
          subscriptionPageMounted = false;
          if (err?.status === 401) handleSessionExpired();
          else if (page.isConnected) toast(err.message || '代理订阅加载失败', 'error');
        });
      } else {
        updateSubscriptionPageSubscriptions(state.subscriptions, {
          loaded: state.substoreLoaded,
          error: state.substoreError,
        });
      }
      return;
    }

    if (subscriptionPageMounted) {
      subscriptionPageMounted = false;
      unmountSubscriptionPage();
      grid.className = 'grid resource-grid';
    }

    if (isAll()) {
      grid.className = 'grid resource-grid';
      renderAllGrid();
      return;
    }

    grid.className = 'grid resource-grid';
    const items = filteredResources();
    if (!items.length) {
      if (state.filter === 'ai_model' && state.aiTypeFilter !== 'all') {
        const typeInfo = AI_MODEL_TYPE_UI[state.aiTypeFilter];
        grid.innerHTML = `
          <div class="empty">
            <div class="empty-icon">${icon('search', 26)}</div>
            <h2>该类型下还没有模型</h2>
            <p>切换到「全部」查看其他模型，或新建一个「${escapeHtml(typeInfo.label)}」模型。</p>
            <div class="empty-actions">
              <button type="button" class="btn primary" data-ai-empty-create>${icon('plus', 16)}新建 AI 模型</button>
            </div>
          </div>`;
        return;
      }
      const hasAny = state.resources.length > 0;
      grid.innerHTML = `
        <div class="empty">
          <div class="empty-icon">${icon(hasAny ? 'search' : 'layers', 26)}</div>
          <h2>${hasAny ? '没有匹配的资源' : '还没有任何资源'}</h2>
          <p>${hasAny ? '换个关键词或切换类型筛选试试。' : '创建第一份规则、TVBox 源、书源合集、AI 模型或通用文件，保存后即可使用。'}</p>
          ${
            hasAny
              ? ''
              : `<div class="empty-actions">
                  <button type="button" class="btn ghost" data-empty-ai>${icon('sparkles', 16)}AI 生成</button>
                  <button type="button" class="btn primary" data-empty-create>${icon('plus', 16)}新建资源</button>
                </div>`
          }
        </div>`;
      return;
    }
    grid.innerHTML = items.map(cardHtml).join('');
  };

  const paintAiTypeFilter = () => {
    const el = page.querySelector('#ai-type-filter');
    if (!el) return;
    const counts = aiTypeCounts();
    el.querySelectorAll('[data-ai-type-filter]').forEach((button) => {
      const key = button.dataset.aiTypeFilter;
      const selected = state.aiTypeFilter === key;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
      const count = button.querySelector('span');
      if (count) count.textContent = String(counts[key] || 0);
    });
  };

  const paintAll = () => {
    document.title = isMcp() ? 'MCP · Sub-Deck' : 'Sub-Deck · 配置工作台';
    paintTabs();
    paintAiTypeFilter();
    paintActions();
    paintSearch();
    renderListLoadErrors();
    renderGrid();
    const navCount = document.getElementById('nav-resource-count');
    if (navCount) {
      navCount.textContent = String(countByFilter('all'));
    }
  };

  // 全局数据加载完成后由 boot() 调用：当前列表页仍在屏幕上才重绘。
  repaintList = () => {
    if (page.isConnected) paintAll();
  };
  registerCleanup(() => {
    repaintList = null;
  });

  tabsEl.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    const active = state.filter.startsWith('rules:') ? 'rules' : state.filter;
    if (!tab || tab.dataset.tab === active) return;
    state.filter = tab.dataset.tab;
    state.search = '';
    searchInput.value = '';
    page.scrollTop = 0;
    syncHash();
    paintAll();
  });

  page.querySelector('#ai-type-filter')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-ai-type-filter]');
    if (!button || button.dataset.aiTypeFilter === state.aiTypeFilter) return;
    state.aiTypeFilter = button.dataset.aiTypeFilter;
    paintAll();
  });

  ruleSubfilterEl?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-rule-filter]');
    if (!button || button.dataset.ruleFilter === state.filter) return;
    state.filter = button.dataset.ruleFilter;
    state.search = '';
    searchInput.value = '';
    page.scrollTop = 0;
    syncHash();
    paintAll();
  });

  searchInput.addEventListener('input', () => {
    state.search = searchInput.value;
    if (isMcp()) mcpController?.setSearch(state.search);
    else if (isSubscriptions()) applySubscriptionPageSearch(state.search);
    else if (isBookSources()) applyBookSourceChecksSearch(state.search);
    else if (isTvbox()) applyTvboxCheckSearch(state.search);
    else renderGrid();
  });

  grid.addEventListener('click', (event) => {
    if (isMcp()) return;
    const deleteBtn = event.target.closest('[data-delete-subscription]');
    if (deleteBtn) {
      event.stopPropagation();
      removeSubscription(deleteBtn.dataset.deleteSubscription);
      return;
    }
    const subLinkBtn = event.target.closest('[data-sub-link]');
    if (subLinkBtn) {
      event.stopPropagation();
      const item = state.subscriptions.find((sub) => sub.name === subLinkBtn.dataset.subLink);
      if (item) copySubscriptionLink(item, subLinkBtn);
      return;
    }
    const subToggleBtn = event.target.closest('[data-toggle-subscription]');
    if (subToggleBtn) {
      event.stopPropagation();
      const item = state.subscriptions.find(
        (sub) => sub.name === subToggleBtn.dataset.toggleSubscription
      );
      if (item) toggleSubscriptionEnabled(item, subToggleBtn);
      return;
    }
    if (event.target.closest('[data-sub-empty-create]')) {
      // 代理订阅合并页由 health.js 控制器处理该按钮，避免重复打开弹窗。
      if (!isSubscriptions()) createSubscription();
      return;
    }
    if (event.target.closest('[data-sub-retry]')) {
      refreshSubstore();
      return;
    }
    const subCard = event.target.closest('[data-subscription-name]');
    if (subCard) {
      editSubscription(subCard.dataset.subscriptionName);
      return;
    }
    if (isSubscriptions()) return;
    // 书源合集页由 book-source-checks.js 自己处理内部交互，避免同一事件重复触发。
    if (isBookSources()) return;

    const emptyCreate = event.target.closest('[data-empty-create]');
    if (emptyCreate) {
      openCreate();
      return;
    }
    const emptyAi = event.target.closest('[data-empty-ai]');
    if (emptyAi) {
      openAiCreate();
      return;
    }
    const aiEmptyCreate = event.target.closest('[data-ai-empty-create]');
    if (aiEmptyCreate) {
      openCreateModal({
        kind: 'ai_model',
        modelType: state.aiTypeFilter === 'all' ? 'chat' : state.aiTypeFilter,
      });
      return;
    }
    const toggleBtn = event.target.closest('[data-toggle-resource]');
    if (toggleBtn) {
      event.stopPropagation();
      const resource = state.resources.find(
        (r) => r.id === Number(toggleBtn.dataset.toggleResource)
      );
      if (resource) toggleResourceEnabled(resource, toggleBtn);
      return;
    }
    const copyBtn = event.target.closest('[data-copy-link]');
    if (copyBtn) {
      event.stopPropagation();
      const resource = state.resources.find((r) => r.id === Number(copyBtn.dataset.copyLink));
      if (resource) copyResourceLink(resource);
      return;
    }
    const availabilityBtn = event.target.closest('[data-availability]');
    if (availabilityBtn) {
      event.stopPropagation();
      const resource = state.resources.find(
        (r) => r.id === Number(availabilityBtn.dataset.availability)
      );
      if (resource) openAvailabilityModal(resource);
      return;
    }
    const guideBtn = event.target.closest('[data-guide-resource]');
    if (guideBtn) {
      event.stopPropagation();
      openClientGuide({
        type: 'resource',
        id: Number(guideBtn.dataset.guideResource),
        onSessionExpired: handleSessionExpired,
      });
      return;
    }
    const card = event.target.closest('[data-resource-id]');
    if (card) openEditorFromList(card.dataset.resourceId);
  });

  grid.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (isMcp()) return;
    if (event.target.closest('button')) return;
    const subCard = event.target.closest('[data-subscription-name]');
    if (subCard) {
      event.preventDefault();
      editSubscription(subCard.dataset.subscriptionName);
      return;
    }
    if (isSubscriptions()) return;
    if (isBookSources()) return;
    const card = event.target.closest('[data-resource-id]');
    if (!card) return;
    event.preventDefault();
    openEditorFromList(card.dataset.resourceId);
  });

  if (!state.substoreLoaded) {
    void loadSubstoreLists().then(() => {
      if (page.isConnected) paintAll();
    });
  }
  paintAll();
}

/* ------------------------------------------------------------------ */
/* 新建资源弹窗                                                         */
/* ------------------------------------------------------------------ */

function openCreateModal(preset = {}, onSubscriptionSaved = null) {
  // 渲染顺序即对象键顺序：「通用」永远排最后。KIND_UI 原定义不动
  // （其余消费点都是按键查找、与顺序无关），在这里显式重排。
  const { raw: rawKind, ...restKinds } = KIND_UI;
  const createKinds = {
    ...restKinds,
    subscription: {
      label: '代理订阅',
      desc: '远程订阅或本地节点内容，由内置订阅引擎管理',
      icon: 'globe',
      theme: 'mihomo',
    },
    raw: rawKind,
  };
  const presetKind = preset.kind === 'mihomo_rules' ? 'rules' : preset.kind;
  let selectedKind = createKinds[presetKind] ? presetKind : 'rules';
  let selectedRuleType = RULE_TYPE_UI[preset.ruleType] ? preset.ruleType : 'proxy';
  let selectedAiModelType = normalizeAiModelTypeUi(preset.modelType);
  const bodyHtml = `
    <div class="kind-picker-wrap">
      <div class="kind-picker resource-kinds" role="radiogroup" aria-label="资源类型" aria-describedby="kind-selected-desc">
        ${Object.entries(createKinds)
          .map(
            ([key, info]) => `
          <button type="button" class="kind-option ${key === selectedKind ? 'active' : ''}" data-kind="${key}" role="radio" aria-checked="${key === selectedKind}">
            <span class="kind-option-icon kind-${info.theme}">${icon(info.icon, 17)}</span>
            <span class="kind-option-text"><strong>${info.label}</strong></span>
          </button>`
          )
          .join('')}
      </div>
      <p class="kind-selected-desc" id="kind-selected-desc">${createKinds[selectedKind].desc}</p>
    </div>
    <div class="rule-subpanel" id="new-rule-type-field" role="radiogroup" aria-label="规则子类型" ${selectedKind === 'rules' ? '' : 'hidden'}>
      <div class="rule-subpanel-head">
        <span class="rule-subpanel-title">规则子类型</span>
        <span class="rule-subpanel-badge">属于「规则」</span>
      </div>
      <div class="rule-subpanel-options">
        ${RULE_TYPE_ORDER.map(
          (key) => {
            const info = RULE_TYPE_UI[key];
            return `
          <button type="button" class="rule-suboption ${key === selectedRuleType ? 'active' : ''}" data-rule-type="${key}" role="radio" aria-checked="${key === selectedRuleType}" aria-label="${info.label}" title="${info.label}">
            <span class="rule-suboption-radio" aria-hidden="true"></span>
            <span class="rule-suboption-text"><strong>${info.short}</strong></span>
          </button>`;
          }
        ).join('')}
      </div>
      <p class="rule-subpanel-desc" id="new-rule-type-hint">${RULE_TYPE_UI[selectedRuleType].label} · ${RULE_TYPE_UI[selectedRuleType].desc}</p>
    </div>
    <div class="form-grid">
      <label class="field full">
        <span>名称</span>
        <input id="new-name" maxlength="80" placeholder="例如：私人代理规则" autocomplete="off">
        <small id="new-name-hint">公开链接会根据名称自动生成并保持固定。</small>
      </label>
    </div>
    <label class="field" id="new-source-field">
      <span>第三方链接（可选）</span>
      <input id="new-source-url" type="url" placeholder="https://example.com/config.json" autocomplete="off" spellcheck="false">
      <small>填写后创建时拉取该链接内容，也可以留空手动编写。链接会随资源保存，之后可在编辑器顶部点击「更新来源」重新拉取。</small>
    </label>
    <div class="new-ai-fields" id="new-ai-fields" hidden>
      <div class="ai-type-picker" id="new-ai-model-type" role="radiogroup" aria-label="模型类型">
        <span class="ai-type-picker-label">模型类型</span>
        <div class="ai-type-picker-grid">
          ${AI_MODEL_TYPE_ORDER.map((type) => {
            const info = AI_MODEL_TYPE_UI[type];
            return `
            <button type="button" class="ai-type-card compact ${type === selectedAiModelType ? 'on' : ''}" data-new-model-type="${type}" role="radio" aria-checked="${type === selectedAiModelType}">
              <span class="ai-type-card-icon">${icon(info.icon, 16)}</span>
              <span class="ai-type-card-text"><strong>${info.short}</strong><small>${info.label}</small></span>
            </button>`;
          }).join('')}
        </div>
      </div>
      <label class="field">
        <span>模型名称</span>
        <input id="new-ai-model" maxlength="200" placeholder="例如：claude-sonnet-5" autocomplete="off" spellcheck="false">
        <small id="new-ai-model-hint">转发给上游时使用的模型 ID。</small>
      </label>
      <div class="field" id="new-ai-endpoint-type-field">
        <span>端点类型与配置</span>
        <div class="ai-endpoint-list" id="new-ai-endpoint-list"></div>
        <datalist id="new-ai-endpoint-type-list">${aiEndpointTypeListHtml()}</datalist>
        <details class="ai-endpoint-add" id="new-ai-endpoint-add">
          <summary class="btn ghost" id="new-ai-endpoint-add-summary">${icon('plus', 14)}添加端点</summary>
          <div class="ai-endpoint-add-menu" id="new-ai-endpoint-add-menu" role="menu"></div>
        </details>
        <small>名称与 new-api 一致：openai / openai-response / openai-response-compact / anthropic，也可选择「自定义类型」输入任意名称。每个端点用 JSON 配置 path 与 method；重复类型会被阻止，最多 ${AI_ENDPOINT_MAX} 个端点。多端点共用下方的接口地址与 API Key。</small>
      </div>
      <div class="field tts-provider-field" id="new-ai-tts-endpoint" hidden>
        <span>上游供应商</span>
        ${ttsProviderSelectHtml('new-ai-tts-provider', 'openai')}
        <small class="tts-provider-hint" id="new-ai-tts-provider-hint"></small>
        <div id="new-ai-tts-provider-fields"></div>
        <small class="tts-warn" id="new-ai-tts-host-warning" role="status" hidden></small>
      </div>
      <div class="field" id="new-ai-endpoint-lock" hidden>
        <span>端点类型</span>
        <p class="ai-endpoint-lock" id="new-ai-endpoint-lock-text">端点类型：Embeddings · /v1/embeddings</p>
        <small>非对话类型只使用 1 个端点；创建后可在编辑器中调整路径。</small>
      </div>
      <label class="field">
        <span>接口地址</span>
        <input id="new-ai-base-url" placeholder="https://api.anthropic.com" autocomplete="off" spellcheck="false">
        <small id="new-ai-base-hint">接口地址填服务根地址即可。</small>
      </label>
      <label class="field">
        <span>API Key</span>
        <input id="new-ai-key" type="password" maxlength="4096" placeholder="粘贴 API Key" autocomplete="new-password" spellcheck="false">
        <small id="new-ai-key-hint">鉴权头按端点类型自动选择：Anthropic 用 x-api-key，OpenAI 用 Authorization: Bearer。</small>
      </label>
      <label class="switch-row">
        <input type="checkbox" id="new-ai-no-auth">
        <span>上游不需要鉴权（Ollama / LM Studio 等本地模型）</span>
      </label>
      <small class="tts-warn" id="new-ai-no-auth-hint" role="status" hidden></small>
      <label class="field" id="new-ai-thinking-field">
        <span>thinking 策略</span>
        <select id="new-ai-thinking-policy">
          <option value="auto">跟随全局阈值</option>
          <option value="always">总是注入 disabled</option>
          <option value="never">从不注入</option>
        </select>
        <small>Anthropic 上游专用。默认「跟随全局阈值」：只在预算过小或强制工具选择时补 thinking disabled。「从不注入」适合拒绝 disabled 的上游，「总是注入」适合开思考后过慢的模型。</small>
      </label>
      <label class="switch-row">
        <input type="checkbox" id="new-ai-private">
        <span>允许访问本机与局域网地址（Ollama / LM Studio 等）</span>
      </label>
      <p class="form-note">API Key 会加密保存。AI 模型不生成公开文件，创建后请在「聚合配置 → AI 模型」中发布网关地址。</p>
    </div>
    <p class="form-note" id="new-sub-note" hidden>代理订阅由内置订阅引擎管理。点击「下一步」后填写订阅地址或本地内容，并可设置 UA、标签和缓存选项。</p>
    <p class="form-note" id="new-import-note" hidden></p>
    <p class="form-error" id="new-error" hidden></p>`;

  // onMount 内注册的 AI 端点表单接口；提交逻辑在弹窗挂载后调用。
  let aiFormApi = null;
  // 新建弹窗的 TTS provider 草稿：provider 专属字段由 ttsProviderFieldsHtml 动态渲染。
  let newTtsDraft = { provider: 'openai' };
  const modal = mountModal({
    title: '新建资源',
    subtitle: '选择类型并命名，创建后进入编辑器。',
    bodyHtml,
    footerHtml: `<button type="button" class="btn ghost" data-cancel>取消</button><button type="button" class="btn primary" data-create>创建并编辑</button>`,
    width: 640,
    onMount(m) {
      const nameInput = m.bodyEl.querySelector('#new-name');
      const nameHint = m.bodyEl.querySelector('#new-name-hint');
      const sourceField = m.bodyEl.querySelector('#new-source-field');
      const ruleTypeField = m.bodyEl.querySelector('#new-rule-type-field');
      const subNote = m.bodyEl.querySelector('#new-sub-note');
      const kindDesc = m.bodyEl.querySelector('#kind-selected-desc');
      const ruleTypeHint = m.bodyEl.querySelector('#new-rule-type-hint');
      const aiFields = m.bodyEl.querySelector('#new-ai-fields');
      const aiBaseUrl = m.bodyEl.querySelector('#new-ai-base-url');
      const aiBaseHint = m.bodyEl.querySelector('#new-ai-base-hint');
      const aiKey = m.bodyEl.querySelector('#new-ai-key');
      const aiNoAuth = m.bodyEl.querySelector('#new-ai-no-auth');
      const aiModel = m.bodyEl.querySelector('#new-ai-model');
      const aiTypeRoot = m.bodyEl.querySelector('#new-ai-model-type');
      const aiEndpointTypeField = m.bodyEl.querySelector('#new-ai-endpoint-type-field');
      const aiEndpointList = m.bodyEl.querySelector('#new-ai-endpoint-list');
      const aiEndpointAdd = m.bodyEl.querySelector('#new-ai-endpoint-add');
      const aiEndpointAddSummary = m.bodyEl.querySelector('#new-ai-endpoint-add-summary');
      const aiEndpointAddMenu = m.bodyEl.querySelector('#new-ai-endpoint-add-menu');
      const aiEndpointLock = m.bodyEl.querySelector('#new-ai-endpoint-lock');
      const aiEndpointLockText = m.bodyEl.querySelector('#new-ai-endpoint-lock-text');
      const aiTtsEndpointField = m.bodyEl.querySelector('#new-ai-tts-endpoint');
      const aiTtsProvider = m.bodyEl.querySelector('#new-ai-tts-provider');
      const aiTtsFields = m.bodyEl.querySelector('#new-ai-tts-provider-fields');
      const aiTtsProviderHint = m.bodyEl.querySelector('#new-ai-tts-provider-hint');
      const aiTtsHostWarning = m.bodyEl.querySelector('#new-ai-tts-host-warning');
      const aiTtsNoAuthHint = m.bodyEl.querySelector('#new-ai-no-auth-hint');
      const aiModelHint = m.bodyEl.querySelector('#new-ai-model-hint');
      const aiKeyHint = m.bodyEl.querySelector('#new-ai-key-hint');
      const aiThinkingField = m.bodyEl.querySelector('#new-ai-thinking-field');
      const createBtn = m.footerEl.querySelector('[data-create]');

      // 对话类型可以保存多行端点草稿；切到非对话类型时草稿保留，
      // 非对话类型始终只提交由模型类型固定的一行（AC-04）。
      let newEndpoints = [aiEndpointDraft({ type: AI_MODEL_TYPE_UI.chat.endpointType })];

      const newProtocolEndpointType = () =>
        selectedAiModelType === 'tts'
          ? 'audio-speech'
          : AI_MODEL_TYPE_UI[selectedAiModelType].endpointType;

      const currentTtsProvider = () => normalizeTtsProviderUi(aiTtsProvider.value);

      const syncNewHostWarning = () => {
        if (!aiTtsHostWarning) return;
        if (selectedAiModelType !== 'tts') {
          aiTtsHostWarning.hidden = true;
          return;
        }
        const provider = currentTtsProvider();
        const info = AI_TTS_PROVIDER_UI[provider] || null;
        if (!info?.baseUrl) {
          aiTtsHostWarning.hidden = true;
          return;
        }
        let host = '';
        try {
          host = aiBaseUrl.value.trim() ? new URL(aiBaseUrl.value.trim()).hostname : '';
        } catch {
          host = '';
        }
        const defaultHost = new URL(info.baseUrl).hostname;
        aiTtsHostWarning.textContent = `地址与 ${info.short} 默认域名不同，请确认是兼容网关或代理。`;
        aiTtsHostWarning.hidden = !(host && host !== defaultHost);
      };

      const syncNewBaseHint = () => {
        if (selectedAiModelType === 'tts') {
          const info = AI_TTS_PROVIDER_UI[currentTtsProvider()] || null;
          // provider 缺失/非法时不能读 info.baseUrl；提示用户先补全供应商。
          aiBaseUrl.placeholder = info?.baseUrl || 'https://my-resource.openai.azure.com';
          aiBaseHint.textContent =
            info?.baseHint || '请选择上游供应商后填写接口地址。';
          syncNewHostWarning();
          return;
        }
        const preview =
          selectedAiModelType === 'chat'
            ? newEndpoints
            : [aiEndpointDraft({ type: newProtocolEndpointType() })];
        const { placeholder, hint } = aiEndpointBaseHints(preview);
        aiBaseUrl.placeholder = placeholder;
        aiBaseHint.textContent = hint;
        syncNewHostWarning();
      };

      const renderNewTtsFields = () => {
        const provider = currentTtsProvider();
        aiTtsFields.classList.add('ai-tts-provider-fields');
        aiTtsFields.dataset.ttsProviderFields = provider;
        aiTtsFields.innerHTML = ttsProviderFieldsHtml(provider, newTtsDraft, {
          prefix: 'new-ai-tts-',
          advancedId: 'new-ai-tts-advanced',
        });
      };

      const syncNewTtsUi = () => {
        if (!aiTtsProvider) return;
        const provider = currentTtsProvider();
        const info = AI_TTS_PROVIDER_UI[provider] || null;
        const { draft } = readTtsProviderForm(aiTtsFields, provider);
        aiTtsProviderHint.textContent =
          info?.hint || '请选择上游供应商后填写默认音色、格式与高级参数。';
        aiModelHint.textContent = info?.modelHint || '选择上游供应商后填写对应的模型名称。';
        aiKeyHint.textContent = ttsKeyHintForProvider(provider, draft);
        aiTtsNoAuthHint.hidden = !info || info.noAuth;
        aiTtsNoAuthHint.textContent =
          info && !info.noAuth ? '火山引擎必须填写 API Key，已关闭「不需要鉴权」' : '';
        if (info && !info.noAuth && aiNoAuth.checked) {
          aiNoAuth.checked = false;
          syncAiNoAuth();
        }
        syncNewBaseHint();
      };

      const renderNewEndpointMenu = () => {
        aiEndpointAddMenu.innerHTML = aiEndpointAddMenuHtml(newEndpoints);
        const full = newEndpoints.length >= AI_ENDPOINT_MAX;
        aiEndpointAddSummary.setAttribute('aria-disabled', full ? 'true' : 'false');
        aiEndpointAdd.classList.toggle('is-full', full);
      };

      const refreshNewEndpointErrors = (row, index) => {
        if (!row || !newEndpoints[index]) return;
        applyAiEndpointRowErrors(row, aiEndpointRowErrors(newEndpoints, index, 'chat'));
      };

      // 重复类型是行与行之间的关系，修改任意一行的类型后要刷新全部行。
      const refreshAllNewEndpointErrors = () => {
        aiEndpointList.querySelectorAll('[data-endpoint-index]').forEach((row) => {
          refreshNewEndpointErrors(row, Number(row.dataset.endpointIndex));
        });
        renderNewEndpointMenu();
      };

      const renderNewEndpoints = () => {
        const removeDisabled = newEndpoints.length <= 1;
        aiEndpointList.innerHTML = newEndpoints
          .map(
            (endpoint, index) => `
        <div class="ai-endpoint-row" data-endpoint-index="${index}">
          <input class="code-input" data-endpoint-type list="new-ai-endpoint-type-list" value="${escapeHtml(
            endpoint.type || ''
          )}" maxlength="64" placeholder="anthropic" autocomplete="off" spellcheck="false" aria-label="端点类型">
          <input class="code-input" data-endpoint-config value="${escapeHtml(
            endpoint.configText || aiEndpointConfigText(endpoint)
          )}" placeholder='{"path":"/v1/messages","method":"POST"}' autocomplete="off" spellcheck="false" aria-label="端点配置 JSON">
          <button type="button" class="icon-btn ai-endpoint-remove" data-endpoint-remove title="删除端点" aria-label="删除端点" ${
            removeDisabled ? 'disabled' : ''
          }>${icon('trash', 14)}</button>
          <div class="ai-endpoint-errors" data-endpoint-errors hidden>
            <small data-endpoint-type-error hidden></small>
            <small data-endpoint-config-error hidden></small>
          </div>
        </div>`
          )
          .join('');
        syncNewBaseHint();
        refreshAllNewEndpointErrors();
      };

      const appendNewEndpoint = (type) => {
        if (newEndpoints.length >= AI_ENDPOINT_MAX) return;
        newEndpoints.push(type ? aiEndpointDraft({ type }) : aiEndpointBlankDraft());
        aiEndpointAdd.open = false;
        renderNewEndpoints();
        const rows = aiEndpointList.querySelectorAll('[data-endpoint-index]');
        const typeInput = rows[rows.length - 1]?.querySelector('[data-endpoint-type]');
        typeInput?.focus();
        if (!type) typeInput?.select();
      };

      aiEndpointList.addEventListener('change', (event) => {
        if (!event.target.matches('[data-endpoint-type]')) return;
        const row = event.target.closest('[data-endpoint-index]');
        const index = Number(row?.dataset.endpointIndex);
        const endpoint = Number.isInteger(index) ? newEndpoints[index] : null;
        if (!endpoint) return;
        const canonical = canonicalAiEndpointType(event.target.value);
        endpoint.type = canonical;
        if (event.target.value !== canonical) event.target.value = canonical;
        const info = aiEndpointUiInfo(canonical);
        if (info) {
          // 内置类型切换后回到该类型的默认配置；用户随后仍可手填修改。
          if (endpoint.lastAppliedType !== canonical) {
            endpoint.path = info.defaultPath;
            endpoint.method = info.defaultMethod;
            endpoint.configText = aiEndpointConfigText(endpoint);
            const configEl = row.querySelector('[data-endpoint-config]');
            if (configEl) configEl.value = endpoint.configText;
          }
          endpoint.lastAppliedType = canonical;
        } else {
          // 自定义类型保留用户已经填好的配置，便于直接粘贴上游路径。
          endpoint.lastAppliedType = null;
        }
        refreshAllNewEndpointErrors();
        syncNewBaseHint();
      });
      aiEndpointList.addEventListener('input', (event) => {
        const row = event.target.closest('[data-endpoint-index]');
        const index = Number(row?.dataset.endpointIndex);
        const endpoint = Number.isInteger(index) ? newEndpoints[index] : null;
        if (!endpoint) return;
        if (event.target.matches('[data-endpoint-config]')) {
          endpoint.configText = event.target.value;
          const parsed = parseAiEndpointConfig(event.target.value);
          if (parsed.value) {
            endpoint.path = parsed.value.path;
            endpoint.method = parsed.value.method;
          }
          refreshNewEndpointErrors(row, index);
          return;
        }
        if (event.target.matches('[data-endpoint-type]')) {
          endpoint.type = event.target.value;
          refreshAllNewEndpointErrors();
          syncNewBaseHint();
        }
      });
      aiEndpointList.addEventListener('click', (event) => {
        const button = event.target.closest('[data-endpoint-remove]');
        if (!button) return;
        const row = button.closest('[data-endpoint-index]');
        const index = Number(row?.dataset.endpointIndex);
        if (!Number.isInteger(index) || newEndpoints.length <= 1) return;
        newEndpoints.splice(index, 1);
        renderNewEndpoints();
      });
      aiEndpointAdd.addEventListener('toggle', () => {
        if (aiEndpointAdd.open && newEndpoints.length >= AI_ENDPOINT_MAX) {
          aiEndpointAdd.open = false;
        }
      });
      aiEndpointAddMenu.addEventListener('click', (event) => {
        const option = event.target.closest(
          '[data-add-endpoint-type], [data-add-endpoint-custom]'
        );
        if (!option || option.disabled) return;
        appendNewEndpoint(option.dataset.addEndpointType || '');
      });

      const syncAiModelType = () => {
        const typeInfo = AI_MODEL_TYPE_UI[selectedAiModelType];
        const isChat = selectedAiModelType === 'chat';
        const isTts = selectedAiModelType === 'tts';
        const endpointInfo = aiEndpointUiInfo(newProtocolEndpointType()) || AI_ENDPOINT_UI.anthropic;
        aiEndpointTypeField.hidden = !isChat;
        aiThinkingField.hidden = !isChat;
        aiTtsEndpointField.hidden = !isTts;
        aiEndpointLock.hidden = isChat;
        if (isTts) {
          aiEndpointLockText.textContent = `端点类型：语音合成 · ${ttsProviderDisplayPath(
            currentTtsProvider()
          )}`;
        } else {
          aiEndpointLockText.textContent = `端点类型：${endpointInfo.label} · ${endpointInfo.defaultPath}`;
        }
        aiModel.placeholder = typeInfo.modelPlaceholder;
        if (isTts) {
          if (!aiTtsFields.dataset.ttsProviderFields) renderNewTtsFields();
          const info = AI_TTS_PROVIDER_UI[currentTtsProvider()];
          if (
            info?.baseUrl &&
            (!aiBaseUrl.value.trim() || aiBaseUrl.dataset.ttsAuto === '1')
          ) {
            aiBaseUrl.value = info.baseUrl;
            aiBaseUrl.dataset.ttsAuto = '1';
          }
          syncNewTtsUi();
        } else if (isChat) {
          aiKeyHint.textContent =
            '鉴权头按端点类型自动选择：Anthropic 用 x-api-key，OpenAI 用 Authorization: Bearer。';
          aiModelHint.textContent = '转发给上游时使用的模型 ID。';
          renderNewEndpoints();
        } else {
          aiKeyHint.textContent =
            '非对话类型统一使用 Authorization: Bearer；上游不需要鉴权时勾选下方选项。';
          aiModelHint.textContent = '转发给上游时使用的模型 ID。';
          syncNewBaseHint();
        }
        aiTypeRoot.querySelectorAll('[data-new-model-type]').forEach((el) => {
          const active = el.dataset.newModelType === selectedAiModelType;
          el.classList.toggle('on', active);
          el.setAttribute('aria-checked', String(active));
        });
      };

      aiTtsProvider?.addEventListener('change', () => {
        const previous = normalizeTtsProviderUi(
          aiTtsFields.dataset.ttsProviderFields || newTtsDraft.provider
        );
        const next = currentTtsProvider();
        if (!next || next === previous) return;
        const current = readTtsProviderForm(aiTtsFields, previous);
        newTtsDraft = switchTtsProviderDraft(newTtsDraft, next, current);
        const info = AI_TTS_PROVIDER_UI[next];
        if (!aiBaseUrl.value.trim() || aiBaseUrl.dataset.ttsAuto === '1') {
          if (info.baseUrl) {
            aiBaseUrl.value = info.baseUrl;
            aiBaseUrl.dataset.ttsAuto = '1';
          } else {
            aiBaseUrl.value = '';
            delete aiBaseUrl.dataset.ttsAuto;
          }
        }
        renderNewTtsFields();
        syncAiModelType();
        if (next === 'azure' && !aiBaseUrl.value.trim()) aiBaseUrl.focus();
      });

      aiTtsFields?.addEventListener('input', (event) => {
        const field = event.target.closest('[data-tts-field]');
        if (field) delete field.dataset.ttsAuto;
      });
      aiTtsFields?.addEventListener('change', (event) => {
        const field = event.target.closest('[data-tts-field]');
        if (field) delete field.dataset.ttsAuto;
        if (event.target.matches('[data-tts-field="authMode"]')) syncNewTtsUi();
      });
      aiTtsFields?.addEventListener('click', (event) => {
        if (!event.target.closest('[data-tts-use-v3-voice]')) return;
        const current = readTtsProviderForm(aiTtsFields, currentTtsProvider());
        newTtsDraft = {
          ...newTtsDraft,
          ...current.draft,
          defaultVoice: AI_TTS_DEFAULTS.v3Voice,
        };
        renderNewTtsFields();
        syncNewTtsUi();
      });

      aiBaseUrl.addEventListener('input', () => {
        delete aiBaseUrl.dataset.ttsAuto;
        syncNewHostWarning();
      });

      // 提交时统一校验并收集端点；新建对话模型与编辑器共用同一套校验规则。
      aiFormApi = {
        collectTtsResult: () => {
          if (selectedAiModelType !== 'tts') return { provider: 'openai', draft: {}, errors: [] };
          const provider = currentTtsProvider();
          const { draft } = readTtsProviderForm(aiTtsFields, provider);
          const errors = validateTtsProviderFields({
            provider,
            rawProvider: provider,
            draft,
            baseUrl: aiBaseUrl.value,
            apiKey: aiKey.value,
            hasKey: false,
            noAuth: aiNoAuth.checked,
          });
          return { provider, draft, errors };
        },
        collectAiEndpoints: () => {
          if (selectedAiModelType !== 'chat') {
            const endpointType = newProtocolEndpointType();
            const info = aiEndpointUiInfo(endpointType);
            const path =
              selectedAiModelType === 'tts'
                ? AI_TTS_PROVIDER_UI[currentTtsProvider()]?.path ||
                  AI_ENDPOINT_UI['audio-speech'].defaultPath
                : info?.defaultPath || '';
            return {
              error: '',
              endpoints: [
                {
                  type: endpointType,
                  path,
                  method: info?.defaultMethod || 'POST',
                },
              ],
            };
          }
          refreshAllNewEndpointErrors();
          const errors = [];
          newEndpoints.forEach((endpoint, index) => {
            const { typeError, configError } = aiEndpointRowErrors(
              newEndpoints,
              index,
              'chat'
            );
            if (typeError) errors.push(`端点 ${index + 1} 类型：${typeError}`);
            if (configError) errors.push(`端点 ${index + 1} 配置：${configError}`);
          });
          if (errors.length) return { error: errors.join('；'), endpoints: [] };
          return {
            error: '',
            endpoints: newEndpoints.map((endpoint) => {
              const type = canonicalAiEndpointType(endpoint.type);
              const parsed = parseAiEndpointConfig(endpoint.configText);
              return parsed.value
                ? { type, path: parsed.value.path, method: parsed.value.method }
                : {
                    type,
                    path: String(endpoint.path || '').trim(),
                    method: endpoint.method || 'POST',
                  };
            }),
          };
        },
      };

      const syncKind = () => {
        const isSubscription = selectedKind === 'subscription';
        const isAi = selectedKind === 'ai_model';
        const isRules = selectedKind === 'rules';
        sourceField.hidden = isSubscription || isAi || selectedKind === 'opml';
        aiFields.hidden = !isAi;
        ruleTypeField.hidden = !isRules;
        subNote.hidden = !isSubscription;
        kindDesc.textContent = createKinds[selectedKind].desc;
        ruleTypeHint.textContent = `${RULE_TYPE_UI[selectedRuleType].label} · ${RULE_TYPE_UI[selectedRuleType].desc}`;
        createBtn.textContent = isSubscription ? '下一步：填写代理订阅' : '创建并编辑';
        nameInput.placeholder = isSubscription
          ? '例如：main'
          : isAi
            ? '例如：Claude 官方'
            : isRules
              ? `例如：${RULE_TYPE_UI[selectedRuleType].label}`
              : '例如：私人配置';
        nameHint.textContent = isSubscription
          ? '代理订阅名称由内置订阅引擎管理，创建后可在编辑代理订阅时修改。'
          : isAi
            ? 'AI 模型不会生成公开文件；创建后可测试连接，并在聚合配置中引用。'
            : isRules
              ? `规则子类型创建后不可变更；${RULE_TYPE_UI[selectedRuleType].label}的公开链接会按名称自动生成并保持固定。`
              : '公开链接会根据名称自动生成并保持固定。';
        if (isAi) syncAiModelType();
      };

      const syncAiNoAuth = () => {
        aiKey.disabled = aiNoAuth.checked;
        if (aiNoAuth.checked) aiKey.value = '';
      };
      aiNoAuth.addEventListener('change', syncAiNoAuth);
      aiTypeRoot.querySelectorAll('[data-new-model-type]').forEach((option) => {
        option.addEventListener('click', () => {
          if (option.dataset.newModelType === selectedAiModelType) return;
          selectedAiModelType = option.dataset.newModelType;
          syncAiModelType();
        });
      });
      syncAiNoAuth();

      m.bodyEl.querySelectorAll('[data-kind]').forEach((option) => {
        option.addEventListener('click', () => {
          selectedKind = option.dataset.kind;
          m.bodyEl.querySelectorAll('[data-kind]').forEach((el) => {
            const active = el === option;
            el.classList.toggle('active', active);
            el.setAttribute('aria-checked', String(active));
          });
          syncKind();
        });
      });
      m.bodyEl.querySelectorAll('[data-rule-type]').forEach((option) => {
        option.addEventListener('click', () => {
          selectedRuleType = option.dataset.ruleType;
          m.bodyEl.querySelectorAll('[data-rule-type]').forEach((el) => {
            const active = el === option;
            el.classList.toggle('active', active);
            el.setAttribute('aria-checked', String(active));
          });
          syncKind();
        });
      });
      syncKind();
    },
  });

  modal.footerEl.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
  const createBtn = modal.footerEl.querySelector('[data-create]');
  createBtn.addEventListener('click', async () => {
    const nameInput = modal.bodyEl.querySelector('#new-name');

    if (selectedKind === 'subscription') {
      const presetName = nameInput.value.trim();
      modal.close();
      openSubscriptionModal(null, onSubscriptionSaved, { name: presetName });
      return;
    }

    const sourceInput = modal.bodyEl.querySelector('#new-source-url');
    const errorEl = modal.bodyEl.querySelector('#new-error');
    const importNote = modal.bodyEl.querySelector('#new-import-note');
    let name = nameInput.value.trim();
    // 切换到 AI 模型后，第三方链接字段会隐藏；不要复用之前输入框里残留的地址。
    const sourceUrl = selectedKind === 'ai_model' ? '' : sourceInput.value.trim();
    errorEl.hidden = true;
    importNote.hidden = true;
    createBtn.disabled = true;

    let imported = null;
    if (sourceUrl) {
      createBtn.textContent = '正在导入…';
      importNote.hidden = false;
      importNote.textContent = `正在从 ${sourceUrl} 拉取内容…`;
      try {
        imported = await api.importResource({
          url: sourceUrl,
          kind: selectedKind,
          ruleType: selectedKind === 'rules' ? selectedRuleType : '',
        });
      } catch (err) {
        if (err.status === 401) {
          modal.close();
          handleSessionExpired();
          return;
        }
        errorEl.hidden = false;
        errorEl.textContent = err.message || '导入失败';
        importNote.hidden = true;
        createBtn.disabled = false;
        createBtn.textContent = '创建并编辑';
        return;
      }
      if (!name && imported.suggestedName) {
        name = imported.suggestedName;
        nameInput.value = name;
      }
    }

    if (!name) {
      errorEl.hidden = false;
      errorEl.textContent = '请填写名称';
      createBtn.disabled = false;
      createBtn.textContent = '创建并编辑';
      nameInput.focus();
      return;
    }

    if (selectedKind === 'ai_model') {
      const isChatModel = selectedAiModelType === 'chat';
      const model = modal.bodyEl.querySelector('#new-ai-model').value.trim();
      const baseUrl = modal.bodyEl.querySelector('#new-ai-base-url').value.trim();
      const noAuth = modal.bodyEl.querySelector('#new-ai-no-auth').checked;
      const apiKey = modal.bodyEl.querySelector('#new-ai-key').value.trim();
      const allowPrivate = modal.bodyEl.querySelector('#new-ai-private').checked;
      const thinkingPolicy = isChatModel
        ? modal.bodyEl.querySelector('#new-ai-thinking-policy').value
        : 'auto';
      let ttsConfig = {};
      if (selectedAiModelType === 'tts') {
        const ttsResult = aiFormApi?.collectTtsResult?.() || {
          provider: 'openai',
          draft: {},
          errors: [{ field: 'provider', message: '表单尚未就绪，请重新打开弹窗' }],
        };
        if (ttsResult.errors.length) {
          const first = ttsResult.errors[0];
          errorEl.hidden = false;
          errorEl.textContent = first.message;
          createBtn.disabled = false;
          createBtn.textContent = '创建并编辑';
          const focusTarget =
            first.field === 'baseUrl'
              ? modal.bodyEl.querySelector('#new-ai-base-url')
              : first.field === 'apiKey'
                ? modal.bodyEl.querySelector('#new-ai-key')
                : first.field === 'provider'
                  ? modal.bodyEl.querySelector('#new-ai-tts-provider')
                  : modal.bodyEl.querySelector(`[data-tts-field="${first.field}"]`);
          focusTarget?.focus();
          return;
        }
        ttsConfig = ttsTypeConfigFromForm(ttsResult.provider, ttsResult.draft);
      }
      const endpointCollection = aiFormApi
        ? aiFormApi.collectAiEndpoints()
        : { error: '表单尚未就绪，请重新打开弹窗', endpoints: [] };
      if (endpointCollection.error) {
        errorEl.hidden = false;
        errorEl.textContent = endpointCollection.error;
        createBtn.disabled = false;
        createBtn.textContent = '创建并编辑';
        modal.bodyEl
          .querySelector('.ai-endpoint-row.invalid [data-endpoint-type], .ai-endpoint-row.invalid [data-endpoint-config]')
          ?.focus();
        return;
      }
      if (!model) {
        errorEl.hidden = false;
        errorEl.textContent = '请填写模型名称';
        createBtn.disabled = false;
        createBtn.textContent = '创建并编辑';
        return;
      }
      if (!baseUrl) {
        errorEl.hidden = false;
        errorEl.textContent = '请填写接口地址';
        createBtn.disabled = false;
        createBtn.textContent = '创建并编辑';
        return;
      }
      if (!noAuth && !apiKey) {
        errorEl.hidden = false;
        errorEl.textContent = '请填写 API Key，或勾选「上游不需要鉴权」';
        createBtn.disabled = false;
        createBtn.textContent = '创建并编辑';
        return;
      }
      const slugBase = autoGenerateSlug(name, RESOURCE_SLUG_FALLBACK);
      let slug = slugBase;
      createBtn.textContent = '创建中…';
      try {
        let result;
        for (let attempt = 0; ; attempt += 1) {
          try {
            result = await api.createResource({
              name,
              slug,
              kind: 'ai_model',
              description: '',
              enabled: true,
              ai: {
                modelType: selectedAiModelType,
                capabilities: [],
                typeConfig: ttsConfig,
                limits: {},
                endpoints: endpointCollection.endpoints,
                baseUrl,
                model,
                auth: noAuth ? 'none' : 'auto',
                apiKey,
                allowPrivate,
                thinkingPolicy,
                clearKey: false,
              },
            });
            break;
          } catch (err) {
            if (err.status === 409 && attempt < 4) {
              slug = withRandomSlugSuffix(slugBase);
              continue;
            }
            throw err;
          }
        }
        syncResourceToState(result.resource);
        modal.close();
        toast('AI 模型已创建', 'success');
        if (result.warnings && result.warnings.length) toast(result.warnings[0], 'warn', 5200);
        openEditorFromList(result.resource.id);
      } catch (err) {
        if (err.status === 401) {
          modal.close();
          handleSessionExpired();
          return;
        }
        errorEl.hidden = false;
        errorEl.textContent = err.message;
        createBtn.disabled = false;
        createBtn.textContent = '创建并编辑';
      }
      return;
    }

    const slugBase = autoGenerateSlug(name, RESOURCE_SLUG_FALLBACK);
    let slug = slugBase;
    createBtn.textContent = '创建中…';
    try {
      let result;
      for (let attempt = 0; ; attempt += 1) {
        try {
          result = await api.createResource({
            name,
            slug,
            kind: selectedKind,
            ruleType: selectedKind === 'rules' ? selectedRuleType : '',
            behavior: 'classical',
            format: 'text',
            interval: 86400,
            description: '',
            content: imported ? imported.content : templateFor(selectedKind, selectedRuleType),
            sourceUrl,
            accessToken: '',
            enabled: true,
          });
          break;
        } catch (err) {
          // 名称重复时生成带随机后缀的新标识，避免让用户回到弹窗手动改 slug。
          if (err.status === 409 && attempt < 4) {
            slug = withRandomSlugSuffix(slugBase);
            continue;
          }
          throw err;
        }
      }
      syncResourceToState(result.resource);
      modal.close();
      toast(
        imported ? `已导入并创建（${formatBytes(imported.bytes)}）` : '资源已创建',
        'success'
      );
      openEditorFromList(result.resource.id);
    } catch (err) {
      if (err.status === 401) {
        modal.close();
        handleSessionExpired();
        return;
      }
      errorEl.hidden = false;
      errorEl.textContent = err.message;
      createBtn.disabled = false;
      createBtn.textContent = '创建并编辑';
    }
  });
}

/* ------------------------------------------------------------------ */
/* 编辑器                                                               */
/* ------------------------------------------------------------------ */

async function renderEditor(page, id) {
  let resource;
  try {
    const data = await api.resource(id);
    resource = data.resource;
  } catch (err) {
    if (err.status === 401) {
      handleSessionExpired();
      return;
    }
    page.classList.remove('editor-mode');
    page.innerHTML = `
      <div class="page-inner">
        <div class="empty">
          <div class="empty-icon">${icon('alert', 26)}</div>
          <h2>无法打开资源</h2>
          <p>${escapeHtml(err.message)}</p>
          <div class="empty-actions"><button type="button" class="btn primary" id="back-notfound">返回资源列表</button></div>
        </div>
      </div>`;
    page.querySelector('#back-notfound').addEventListener('click', () => go('#/'));
    return;
  }

  document.title = `${resource.name} · Sub-Deck`;
  syncResourceToState(resource);

  if (resource.kind === 'ai_model') {
    page.classList.remove('editor-mode');
    await renderAiModelEditor(page, resource);
    return;
  }

  if (resource.kind === 'opml') {
    await renderOpmlEditor({
      page,
      resource,
      publicBaseUrl: ((state.settings && state.settings.publicBaseUrl) || location.origin).replace(
        /\/+$/,
        ''
      ),
      registerCleanup,
      setLeaveGuard: (guard) => {
        state.leaveGuard = guard;
      },
      onSaved: (next) => {
        syncResourceToState(next);
        notifyResourceSaved(next.id);
      },
      onDeleted: () => {
        state.resources = state.resources.filter((item) => item.id !== resource.id);
        go('#/opml', { skipLeaveGuard: true });
      },
      onSessionExpired: handleSessionExpired,
    });
    return;
  }

  const info = resourceUiInfo(resource);
  const ruleType = resourceRuleType(resource);
  const isRules = resource.kind === 'rules';
  const isMihomo = isRules && ruleType === 'proxy';
  const isLegadoRule = isRules && ruleType !== 'proxy';
  const isTvbox = resource.kind === 'tvbox_json';
  const isBookSource = resource.kind === 'legado_book_source';
  const isJsonContent = isTvbox || isBookSource || isLegadoRule;
  const draftKey = `subdeck:draft:${resource.id}`;
  let content = resource.content;
  let savedContent = resource.content;
  let revision = resource.revision;
  let metaDirty = false;
  let saving = false;

  const loadDraft = () => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return null;
      const draft = JSON.parse(raw);
      if (!draft || typeof draft.content !== 'string') return null;
      if (draft.baseRevision !== resource.revision) return null;
      if (draft.content === resource.content) {
        localStorage.removeItem(draftKey);
        return null;
      }
      return draft;
    } catch {
      return null;
    }
  };
  const draft = loadDraft();

  page.innerHTML = `
    <div class="editor-page">
      <header class="editor-head">
        <button type="button" class="icon-btn" id="back-btn" title="返回资源列表" aria-label="返回资源列表">${icon('chevronLeft', 18)}</button>
        <div class="editor-title">
          <div class="title-row">
            <h1 id="editor-name">${escapeHtml(resource.name)}</h1>
            <span class="kind-chip small kind-${info.theme}">${info.label}</span>
          </div>
          <div class="editor-sub">
            <code id="editor-path">${escapeHtml(publicPathFor(resource))}</code>
            <span class="sub-dot">·</span>
            <span id="save-sub">已保存</span>
          </div>
        </div>
        <div class="editor-actions">
          <button type="button" class="btn ghost" id="copy-link" title="复制公开链接">${icon('link', 15)}<span>链接</span></button>
          <button type="button" class="btn ghost" id="open-ai" title="打开 AI 助手">${icon('sparkles', 15)}<span>AI</span></button>
          <button type="button" class="btn ghost" id="refresh-source-btn" title="立即从第三方链接拉取最新内容" ${resource.sourceUrl ? '' : 'hidden'}>${icon('refresh', 15)}<span>更新来源</span></button>
          <button type="button" class="btn ghost" id="edit-settings-btn" title="资源设置">${icon('settings', 15)}<span>设置</span></button>
          <button type="button" class="btn ghost" id="version-history-btn" title="版本历史" aria-label="版本历史" aria-haspopup="dialog">${icon('clock', 15)}<span>历史</span></button>
          <button type="button" class="btn ghost" id="duplicate-btn" title="创建副本">${icon('copy', 15)}<span>副本</span></button>
          <button type="button" class="btn primary" id="save-btn" title="保存并发布（Ctrl+S）">${icon('save', 15)}<span>保存</span></button>
          <button type="button" class="icon-btn" id="delete-resource-btn" title="删除资源" aria-label="删除资源">${icon('trash', 18)}</button>
        </div>
      </header>

      <div class="editor-toolbar">
        <div class="tool-group">
          <button type="button" class="tool" id="import-btn">${icon('upload', 15)}导入</button>
          <button type="button" class="tool" id="download-btn">${icon('download', 15)}下载</button>
          <button type="button" class="tool" id="copy-content-btn">${icon('copy', 15)}复制</button>
          ${isJsonContent ? `<button type="button" class="tool" id="format-btn">${icon('code', 15)}格式化 JSON</button>` : ''}
          ${isMihomo ? `<button type="button" class="tool" id="snippet-btn">${icon('code', 15)}配置片段</button>` : ''}
          ${isMihomo ? `<button type="button" class="tool" id="more-formats-btn">${icon('layers', 15)}更多格式</button>` : ''}
          ${isTvbox ? `<button type="button" class="tool" id="tvbox-tools-btn">${icon('shield', 15)}体检与模板</button>` : ''}
        </div>
        <div class="tool-right" id="tool-stat"></div>
      </div>

      <div class="banner" id="draft-banner" hidden>
        <span>${icon('clock', 15)}<span>发现 <span id="draft-time"></span> 的未保存草稿</span></span>
        <span class="banner-actions">
          <button type="button" class="btn small" id="restore-draft">恢复</button>
          <button type="button" class="btn small ghost" id="discard-draft">丢弃</button>
        </span>
      </div>

      <div class="code-wrap">
        <div class="line-numbers" id="line-numbers" aria-hidden="true"></div>
        <textarea id="code" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="配置内容"></textarea>
      </div>

      <footer class="editor-foot">
        <span id="foot-stat"></span>
        <span id="foot-state">已保存</span>
        <span class="foot-hint">Ctrl / ⌘ + S 保存</span>
      </footer>
    </div>
    <input type="file" id="import-file" accept=".list,.txt,.yaml,.yml,.json,text/plain,application/json" hidden>`;

  const textarea = page.querySelector('#code');
  const lineNumbers = page.querySelector('#line-numbers');
  const saveBtn = page.querySelector('#save-btn');
  const saveSub = page.querySelector('#save-sub');
  const footState = page.querySelector('#foot-state');
  const footStat = page.querySelector('#foot-stat');
  const toolStat = page.querySelector('#tool-stat');
  const importFile = page.querySelector('#import-file');
  const draftBanner = page.querySelector('#draft-banner');

  textarea.value = content;
  let lastLineCount = 0;

  const isDirty = () => content !== savedContent || metaDirty;

  function updateLineNumbers() {
    const count = content.split('\n').length;
    if (count !== lastLineCount) {
      const numbers = new Array(count);
      for (let i = 0; i < count; i += 1) numbers[i] = i + 1;
      lineNumbers.textContent = numbers.join('\n');
      lastLineCount = count;
    }
    lineNumbers.scrollTop = textarea.scrollTop;
  }

  function updateStats() {
    let entries = 0;
    let text = '';
    const bytes = new Blob([content]).size;
    const lines = content ? content.split('\n').length : 0;

    if (isMihomo) {
      const ruleLines = content.split('\n').filter((line) => {
        const trimmed = line.trim();
        return trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('//') && !trimmed.startsWith(';');
      });
      entries = ruleLines.length;
      text = `${lines} 行 · ${entries} 条规则 · ${formatBytes(bytes)}`;
      toolStat.classList.remove('invalid');
    } else if (isLegadoRule) {
      let valid = false;
      let count = 0;
      let duplicates = 0;
      let missingName = 0;
      let invalidItems = 0;
      const requiredField = ruleType === 'replace' ? 'pattern' : 'rule';
      const requiredLabel = ruleType === 'replace' ? 'pattern' : 'rule / chapterRule';
      try {
        const parsed = JSON.parse(content || '[]');
        let list = null;
        if (Array.isArray(parsed)) {
          list = parsed;
        } else if (parsed && typeof parsed === 'object') {
          const wrappers =
            ruleType === 'replace'
              ? ['replaceRules', 'replaceRule', 'rules', 'data', 'items']
              : ['txtTocRules', 'txtTocRule', 'tocRules', 'rules', 'data', 'items'];
          const wrapper = wrappers.find((key) => Array.isArray(parsed[key]));
          if (wrapper) list = parsed[wrapper];
          else if (
            typeof parsed[requiredField] === 'string' ||
            (ruleType === 'replace' && typeof parsed.regex === 'string') ||
            (ruleType === 'toc' && typeof parsed.chapterRule === 'string') ||
            (ruleType === 'toc' && typeof parsed.volumeRule === 'string')
          ) {
            list = [parsed];
          }
        }
        valid = Boolean(list);
        if (list) {
          const seen = new Set();
          for (const item of list) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              invalidItems += 1;
              continue;
            }
            // 与后端保持一致：replace 兼容旧字段 regex，scope / isRegex 等使用默认值。
            const volumeRule = String(item.volumeRule || '').trim();
            const required =
              ruleType === 'replace'
                ? String(item.pattern || item.regex || '').trim()
                : String(item.chapterRule || item.rule || '').trim();
            if (!required) {
              // 与后端一致：目录规则允许只有 volumeRule；两者都为空的停用条目跳过。
              if (ruleType === 'toc' && volumeRule) {
                // 保留卷规则。
              } else if (ruleType === 'toc' && item.enable === false) {
                continue;
              } else {
                invalidItems += 1;
                continue;
              }
            }
            if (typeof item.name !== 'string' || !item.name.trim()) missingName += 1;
            const key =
              ruleType === 'replace'
                ? JSON.stringify([
                    required,
                    String(item.replacement ?? ''),
                    String(item.scope ?? item.useTo ?? '').trim(),
                    Boolean(item.scopeTitle),
                    typeof item.scopeContent === 'boolean' ? item.scopeContent : true,
                    String(item.excludeScope ?? '').trim(),
                    typeof item.isRegex === 'boolean'
                      ? item.isRegex
                      : typeof item.isregex === 'boolean'
                        ? item.isregex
                        : Boolean(String(item.pattern || '').trim()),
                  ])
                : JSON.stringify([required, volumeRule]);
            if (seen.has(key)) {
              duplicates += 1;
              continue;
            }
            seen.add(key);
            count += 1;
          }
        }
      } catch {
        valid = false;
      }
      entries = count;
      const extras = [
        duplicates ? `${duplicates} 个重复` : '',
        invalidItems ? `${invalidItems} 条缺 ${requiredLabel}` : '',
        missingName ? `${missingName} 个缺名称` : '',
      ].filter(Boolean);
      text = `${valid ? 'JSON 有效' : 'JSON 无效'} · ${count} 条${RULE_TYPE_UI[ruleType].short}${
        extras.length ? ` · ${extras.join(' · ')}` : ''
      } · ${formatBytes(bytes)}`;
      toolStat.classList.toggle('invalid', !valid || invalidItems > 0);
    } else if (isTvbox) {
      let valid = false;
      let sites = 0;
      let lives = 0;
      let urls = 0;
      try {
        const parsed = JSON.parse(content || '{}');
        valid = Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);
        if (valid) {
          urls = Array.isArray(parsed.urls) ? parsed.urls.length : 0;
          sites = Array.isArray(parsed.sites) ? parsed.sites.length : 0;
          lives = Array.isArray(parsed.lives) ? parsed.lives.length : 0;
        }
      } catch {
        valid = false;
      }
      entries = urls || sites + lives;
      const shape = urls
        ? `多仓 · ${urls} 个单资源`
        : `${sites} 个站点${lives ? ` · ${lives} 个直播` : ''}`;
      text = `${valid ? 'JSON 有效' : 'JSON 无效'} · ${shape} · ${formatBytes(bytes)}`;
      toolStat.classList.toggle('invalid', !valid);
    } else if (isBookSource) {
      let valid = false;
      let count = 0;
      let duplicates = 0;
      let missingUrl = 0;
      let missingName = 0;
      try {
        const parsed = JSON.parse(content || '[]');
        let list = null;
        if (Array.isArray(parsed)) {
          list = parsed;
        } else if (parsed && typeof parsed === 'object') {
          if (typeof parsed.bookSourceUrl === 'string' && parsed.bookSourceUrl.trim()) {
            list = [parsed];
          } else {
            const wrapper = ['bookSources', 'sources', 'data', 'items'].find((key) =>
              Array.isArray(parsed[key])
            );
            if (wrapper) list = parsed[wrapper];
          }
        }
        valid = Boolean(list);
        if (list) {
          const seen = new Set();
          for (const item of list) {
            const url =
              item && typeof item.bookSourceUrl === 'string' ? item.bookSourceUrl.trim() : '';
            if (!url) {
              missingUrl += 1;
              continue;
            }
            if (seen.has(url)) {
              duplicates += 1;
              continue;
            }
            seen.add(url);
            count += 1;
            if (typeof item.bookSourceName !== 'string' || !item.bookSourceName.trim()) {
              missingName += 1;
            }
          }
        }
      } catch {
        valid = false;
      }
      entries = count;
      const extras = [
        duplicates ? `${duplicates} 个重复` : '',
        missingUrl ? `${missingUrl} 个缺 bookSourceUrl` : '',
        missingName ? `${missingName} 个缺名称` : '',
      ].filter(Boolean);
      text = `${valid ? 'JSON 有效' : 'JSON 无效'} · ${count} 个书源${
        extras.length ? ` · ${extras.join(' · ')}` : ''
      } · ${formatBytes(bytes)}`;
      toolStat.classList.toggle('invalid', !valid || missingUrl > 0);
    } else {
      entries = content.split('\n').filter((line) => line.trim()).length;
      text = `${lines} 行 · ${formatBytes(bytes)}`;
      toolStat.classList.remove('invalid');
    }

    toolStat.textContent = text;
    footStat.textContent = text;
  }

  function updateSaveUi() {
    const dirty = isDirty();
    saveSub.textContent = dirty ? '有未保存的修改' : '已保存';
    saveSub.classList.toggle('dirty', dirty);
    footState.textContent = saving ? '保存中…' : dirty ? '未保存' : '已保存';
    footState.classList.toggle('dirty', dirty);
    saveBtn.classList.toggle('has-changes', dirty);
    saveBtn.disabled = saving || !dirty;
  }

  function updateHeader() {
    page.querySelector('#editor-name').textContent = resource.name;
    page.querySelector('#editor-path').textContent = publicPathFor(resource);
    document.title = `${resource.name} · Sub-Deck`;
  }

  const saveDraft = debounce(() => {
    if (!isDirty()) return;
    try {
      localStorage.setItem(
        draftKey,
        JSON.stringify({ content, baseRevision: revision, at: Date.now() })
      );
    } catch {
      /* 忽略存储失败 */
    }
  }, 700);

  function setContent(next) {
    content = next;
    textarea.value = next;
    updateStats();
    updateLineNumbers();
    updateSaveUi();
    saveDraft();
  }

  function markChanged() {
    content = textarea.value;
    updateStats();
    updateLineNumbers();
    updateSaveUi();
    saveDraft();
  }

  /** 版本恢复/来源同步后用服务器返回的完整资源重建编辑器基线。 */
  function applyResourceSnapshot(next) {
    resource = next;
    content = resource.content ?? '';
    savedContent = content;
    revision = resource.revision;
    metaDirty = false;
    textarea.value = content;
    saveDraft.cancel();
    localStorage.removeItem(draftKey);
    draftBanner.hidden = true;
    updateHeader();
    updateStats();
    updateLineNumbers();
    updateSaveUi();
    syncResourceToState(resource);
    const sourceBtn = page.querySelector('#refresh-source-btn');
    if (sourceBtn) sourceBtn.hidden = !resource.sourceUrl;
  }

  async function reloadResourceFromServer() {
    const data = await api.resource(resource.id);
    applyResourceSnapshot(data.resource);
    return data.resource;
  }

  function openHistory() {
    const panel = openVersionHistory({
      resourceId: resource.id,
      getResource: () => resource,
      getRevision: () => revision,
      isDirty,
      reloadResource: reloadResourceFromServer,
      onSessionExpired: handleSessionExpired,
    });
    // 路由切换/退出编辑器时关闭版本历史，避免旧资源的弹窗叠加到新页面。
    if (panel) registerCleanup(() => panel.closeImmediately());
  }

  textarea.addEventListener('input', markChanged);
  textarea.addEventListener('scroll', () => {
    lineNumbers.scrollTop = textarea.scrollTop;
  });
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      event.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.setRangeText('  ', start, end, 'end');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });

  const onGlobalKeydown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      save();
    }
  };
  document.addEventListener('keydown', onGlobalKeydown);
  registerCleanup(() => document.removeEventListener('keydown', onGlobalKeydown));

  const onBeforeUnload = (event) => {
    if (isDirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  registerCleanup(() => window.removeEventListener('beforeunload', onBeforeUnload));

  state.leaveGuard = () => !isDirty() || window.confirm('编辑器还有未保存的修改，确定离开吗？');
  registerCleanup(() => {
    state.leaveGuard = null;
  });

  updateStats();
  updateLineNumbers();
  updateSaveUi();

  if (draft) {
    draftBanner.hidden = false;
    page.querySelector('#draft-time').textContent = timeAgo(new Date(draft.at).toISOString());
  }

  page.querySelector('#restore-draft').addEventListener('click', () => {
    if (!draft) return;
    draftBanner.hidden = true;
    setContent(draft.content);
    toast('草稿已恢复', 'success');
  });
  page.querySelector('#discard-draft').addEventListener('click', () => {
    localStorage.removeItem(draftKey);
    draftBanner.hidden = true;
    toast('草稿已丢弃', 'info');
  });

  page.querySelector('#back-btn').addEventListener('click', () => backToResourceList(resource));
  page.querySelector('#copy-link').addEventListener('click', () => copyResourceLink(resource));

  page.querySelector('#open-ai').addEventListener('click', () => {
    openAiAssistantBridged({
      mode: 'edit',
      resource,
      aiConfigured: aiIsConfigured(),
      getContent: () => content,
      onApply: (newContent) => {
        setContent(newContent);
        textarea.focus();
      },
      onUpdated: (updated) => {
        syncResourceToState(updated);
        toast(`资源「${updated.name}」已更新`, 'success');
      },
    });
  });

  /* 保存 */
  async function save() {
    if (saving || !isDirty()) return;
    saving = true;
    saveBtn.disabled = true;
    const label = saveBtn.querySelector('span');
    const originalLabel = label.textContent;
    label.textContent = '保存中';
    updateSaveUi();

    let force = false;
    try {
      while (true) {
        try {
          const result = await api.updateResource(resource.id, {
            name: resource.name,
            slug: resource.slug,
            kind: resource.kind,
            behavior: resource.behavior,
            format: resource.format,
            interval: resource.interval,
            description: resource.description,
            accessToken: resource.accessToken,
            sourceUrl: resource.sourceUrl,
            sourceAutoUpdate: resource.sourceAutoUpdate,
            sourceInterval: resource.sourceInterval,
            enabled: resource.enabled,
            content,
            revision,
            force,
          });

          resource = result.resource;
          revision = resource.revision;
          savedContent = content;
          metaDirty = false;
          saving = false;
          saveDraft.cancel();
          localStorage.removeItem(draftKey);
          updateHeader();
          updateStats();
          updateSaveUi();
          syncResourceToState(resource);
          notifyResourceSaved(resource.id);
          toast('已保存并发布', 'success');
          if (result.warnings && result.warnings.length) {
            toast(result.warnings[0], 'warn', 5200);
          }
          return;
        } catch (err) {
          if (err.status === 401) {
            handleSessionExpired();
            return;
          }
          if (err.status === 409 && !force) {
            const serverResource =
              (err.data && (err.data.resource || (err.data.error && err.data.error.resource))) || null;
            const ok = await confirmDialog({
              title: '保存冲突',
              message: `该资源已在其他地方被修改（服务器版本 ${serverResource ? serverResource.revision : '未知'}）。要用当前编辑器的内容覆盖吗？`,
              confirmText: '覆盖保存',
              danger: true,
            });
            if (!ok) {
              toast('已取消保存', 'info');
              return;
            }
            force = true;
            if (serverResource) revision = serverResource.revision;
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      toast(err.message || '保存失败', 'error', 5200);
    } finally {
      saving = false;
      label.textContent = originalLabel;
      updateSaveUi();
    }
  }

  saveBtn.addEventListener('click', save);

  async function downloadResource() {
    try {
      const response = await fetch(resourceUrl(resource), { cache: 'no-store' });
      if (!response.ok) throw new Error('public fetch failed');
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = `${resource.slug}.${info.ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 3000);
      toast('已开始下载已发布版本', 'success');
    } catch {
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = `${resource.slug}.${info.ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 3000);
      toast('已下载编辑器中的内容', 'info');
    }
  }

  function showSnippet() {
    const base = ((state.settings && state.settings.publicBaseUrl) || location.origin).replace(/\/+$/, '');
    const token = resource.accessToken ? `?token=${encodeURIComponent(resource.accessToken)}` : '';
    const snippet = [
      'rule-providers:',
      `  ${resource.slug}:`,
      '    type: http',
      `    behavior: ${resource.behavior}`,
      `    format: ${resource.format}`,
      `    url: "${base}${publicPathFor(resource)}${token}"`,
      `    interval: ${resource.interval}`,
    ].join('\n');
    const modal = mountModal({
      title: 'mihomo / Nikki 配置片段',
      subtitle: '将片段合并到配置的 rule-providers 中，并在 rules 里引用它。',
      bodyHtml: `
        <pre class="code-block" id="snippet-code">${escapeHtml(snippet)}</pre>
        <p class="modal-note">在 <code>rules:</code> 中添加引用，例如 <code>RULE-SET,${escapeHtml(resource.slug)},PROXY</code>。策略组名称请按你的配置调整。</p>`,
      footerHtml: `<button type="button" class="btn ghost" data-close>关闭</button><button type="button" class="btn primary" data-copy>${icon('copy', 15)}复制片段</button>`,
      width: 680,
    });
    modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
    modal.footerEl.querySelector('[data-copy]').addEventListener('click', async () => {
      const ok = await copyText(snippet);
      toast(ok ? '配置片段已复制' : '复制失败，请手动选择复制', ok ? 'success' : 'error');
    });
    registerCleanup(() => modal.close());
  }

  async function duplicateResource() {
    if (isDirty()) {
      const ok = await confirmDialog({
        title: '存在未保存的修改',
        message: '副本将基于已保存的版本创建，当前未保存的修改不会包含在内。继续创建吗？',
        confirmText: '继续创建',
      });
      if (!ok) return;
    }
    try {
      const result = await api.duplicateResource(resource.id);
      syncResourceToState(result.resource);
      toast('副本已创建', 'success');
      const originFilter =
        editorOrigin && Number(editorOrigin.editorId) === Number(resource.id)
          ? editorOrigin.filter
          : null;
      state.leaveGuard = null;
      dirtyResetForLeave();
      if (originFilter) {
        // 有来源时替换当前历史条目：返回仍回原筛选，且后退不会回到旧编辑器。
        editorOrigin = { editorId: result.resource.id, filter: originFilter };
        history.replaceState(null, '', `#/r/${result.resource.id}`);
        lastHash = location.hash;
        render();
      } else {
        go(`#/r/${result.resource.id}`);
      }
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      toast(err.message, 'error');
    }
  }

  async function deleteResourceById() {
    const ok = await confirmDialog({
      title: '删除资源',
      message: `确定删除「${resource.name}」吗？公开链接会立即失效，此操作不可恢复。同时删除版本历史，无法恢复。`,
      confirmText: '删除资源',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteResource(resource.id);
      state.resources = state.resources.filter((item) => item.id !== resource.id);
      state.leaveGuard = null;
      dirtyResetForLeave();
      toast('资源已删除', 'success');
      go('#/');
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      toast(err.message, 'error');
    }
  }

  function dirtyResetForLeave() {
    savedContent = content;
    metaDirty = false;
    saving = false;
    updateSaveUi();
  }

  function openResourceSettings() {
    const tokenEnabled = hasStoredAccessToken(resource);
    const sourceStatus = resource.sourceError
      ? `上次同步失败：${resource.sourceError}`
      : resource.sourceSyncedAt
        ? `上次成功同步：${timeAgo(resource.sourceSyncedAt)}`
        : '尚未同步';
    const sourceIntervalMinutes = Math.max(
      5,
      Math.round((Number(resource.sourceInterval) || 21600) / 60)
    );
    const behaviorOptions = ['classical', 'domain', 'ipcidr']
      .map((value) => `<option value="${value}" ${resource.behavior === value ? 'selected' : ''}>${value}</option>`)
      .join('');
    const formatOptions = ['text', 'yaml']
      .map((value) => `<option value="${value}" ${resource.format === value ? 'selected' : ''}>${value}</option>`)
      .join('');

    const modal = mountModal({
      title: '资源设置',
      subtitle: '修改元信息。应用后还需点击「保存」才会发布。',
      width: 640,
      bodyHtml: `
        <label class="field">
          <span>名称</span>
          <input id="set-name" maxlength="80" value="${escapeHtml(resource.name)}">
          <small>修改名称不会改变已生成的公开链接。</small>
        </label>
        <label class="field">
          <span>描述</span>
          <textarea id="set-desc" rows="2" maxlength="500">${escapeHtml(resource.description)}</textarea>
        </label>
        <label class="field">
          <span>第三方链接（可选）</span>
          <input id="set-source-url" type="url" maxlength="2048" value="${escapeHtml(resource.sourceUrl || '')}" placeholder="https://example.com/config.json" autocomplete="off" spellcheck="false">
          <small>填写后可由服务端定时拉取；也可以随时点击编辑器顶部的「更新来源」立即拉取。</small>
        </label>
        <div class="source-sync-box" id="source-sync-box" ${resource.sourceUrl ? '' : 'hidden'}>
          <label class="switch-row">
            <input type="checkbox" id="set-auto-update" ${resource.sourceAutoUpdate !== false ? 'checked' : ''}>
            <span>定时从来源更新</span>
          </label>
          <label class="field compact">
            <span>自动检查间隔（分钟）</span>
            <input id="set-source-interval" type="number" min="5" max="43200" step="5" value="${sourceIntervalMinutes}">
            <small>最短 5 分钟，最长 30 天</small>
          </label>
          <small class="source-sync-status ${resource.sourceError ? 'has-error' : ''}">${escapeHtml(sourceStatus)}</small>
        </div>
        ${
          isMihomo
            ? `<div class="form-grid three">
                <label class="field"><span>规则 behavior</span><select id="set-behavior">${behaviorOptions}</select></label>
                <label class="field"><span>输出格式</span><select id="set-format">${formatOptions}</select></label>
                <label class="field"><span>客户端拉取间隔（秒）</span><input id="set-interval" type="number" min="60" value="${resource.interval}"></label>
              </div>`
            : ''
        }
        <div class="settings-divider"></div>
        <label class="switch-row">
          <input type="checkbox" id="set-enabled" ${resource.enabled ? 'checked' : ''}>
          <span>发布到公开链接</span>
        </label>
        <div class="secure-box">
          <label class="switch-row">
            <input type="checkbox" id="token-enabled" ${tokenEnabled ? 'checked' : ''}>
            <span>启用访问密钥</span>
          </label>
          <div class="token-row">
            <input id="set-token" value="${escapeHtml(resource.accessToken)}" placeholder="至少 6 个字符" spellcheck="false" autocomplete="off" ${tokenEnabled ? '' : 'disabled'}>
            <button type="button" class="btn small" id="gen-token">随机生成</button>
          </div>
          <small>启用后，公开链接需追加 <code>?token=密钥</code></small>
        </div>
        <p class="form-error" id="set-error" hidden></p>`,
      footerHtml: `<button type="button" class="btn ghost" data-cancel>取消</button><button type="button" class="btn primary" data-apply>应用设置</button>`,
    });

    const tokenCheckbox = modal.bodyEl.querySelector('#token-enabled');
    const tokenInput = modal.bodyEl.querySelector('#set-token');
    const errorEl = modal.bodyEl.querySelector('#set-error');
    const sourceUrlInput = modal.bodyEl.querySelector('#set-source-url');
    const sourceSyncBox = modal.bodyEl.querySelector('#source-sync-box');
    const autoUpdateInput = modal.bodyEl.querySelector('#set-auto-update');
    const sourceIntervalInput = modal.bodyEl.querySelector('#set-source-interval');

    const syncSourceVisibility = () => {
      sourceSyncBox.hidden = !sourceUrlInput.value.trim();
      sourceIntervalInput.disabled = !autoUpdateInput.checked;
    };
    sourceUrlInput.addEventListener('input', syncSourceVisibility);
    autoUpdateInput.addEventListener('change', syncSourceVisibility);
    syncSourceVisibility();

    tokenCheckbox.addEventListener('change', () => {
      tokenInput.disabled = !tokenCheckbox.checked;
      if (tokenCheckbox.checked && !tokenInput.value) {
        tokenInput.value = generateToken();
      }
    });

    modal.bodyEl.querySelector('#gen-token').addEventListener('click', () => {
      tokenInput.value = generateToken();
      tokenInput.disabled = false;
      tokenCheckbox.checked = true;
    });

    modal.footerEl.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
    modal.footerEl.querySelector('[data-apply]').addEventListener('click', () => {
      const name = modal.bodyEl.querySelector('#set-name').value.trim();
      const description = modal.bodyEl.querySelector('#set-desc').value.trim();
      const sourceUrl = modal.bodyEl.querySelector('#set-source-url').value.trim();
      const sourceAutoUpdate = modal.bodyEl.querySelector('#set-auto-update').checked;
      const sourceMinutes = Number(modal.bodyEl.querySelector('#set-source-interval').value);
      const enabled = modal.bodyEl.querySelector('#set-enabled').checked;
      const useToken = tokenCheckbox.checked;
      const token = useToken ? tokenInput.value.trim() : '';

      if (!name) {
        errorEl.hidden = false;
        errorEl.textContent = '名称不能为空';
        return;
      }
      if (useToken && token.length < 6) {
        errorEl.hidden = false;
        errorEl.textContent = '访问密钥至少需要 6 个字符';
        return;
      }

      resource.name = name;
      resource.description = description;
      if (sourceUrl !== resource.sourceUrl) {
        // 换了来源地址后旧同步记录不再适用，服务端保存时也会清空。
        resource.sourceSyncedAt = '';
        resource.sourceCheckedAt = '';
        resource.sourceError = '';
      }
      resource.sourceUrl = sourceUrl;
      resource.sourceAutoUpdate = sourceUrl ? sourceAutoUpdate : false;
      resource.sourceInterval = Number.isFinite(sourceMinutes)
        ? Math.min(30 * 24 * 3600, Math.max(300, Math.round(sourceMinutes * 60)))
        : 21600;
      resource.enabled = enabled;
      resource.accessToken = token;
      if (isMihomo) {
        resource.behavior = modal.bodyEl.querySelector('#set-behavior').value;
        resource.format = modal.bodyEl.querySelector('#set-format').value;
        const interval = Number(modal.bodyEl.querySelector('#set-interval').value);
        resource.interval = Number.isFinite(interval) && interval >= 60 ? Math.round(interval) : 86400;
      }
      metaDirty = true;
      const refreshSourceBtn = page.querySelector('#refresh-source-btn');
      if (refreshSourceBtn) refreshSourceBtn.hidden = !resource.sourceUrl;
      updateHeader();
      updateStats();
      updateSaveUi();
      modal.close();
      toast('设置已修改，点击「保存」后发布', 'info');
    });
  }

  async function refreshFromSource() {
    if (!resource.sourceUrl) return;
    if (isDirty()) {
      const ok = await confirmDialog({
        title: '从来源更新',
        message: '这会用第三方链接的最新内容替换编辑器中的内容，未保存的修改将丢失。',
        confirmText: '继续更新',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      let result;
      try {
        // 手动更新来源与自动同步同一口径：服务端拉取、落库并记录 sync 版本。
        result = await api.syncResource(resource.id, { revision });
      } catch (err) {
        if (err.status !== 409 || !err.data || !err.data.error || err.data.error.code !== 'revision_conflict') {
          throw err;
        }
        const ok = await confirmDialog({
          title: '来源更新冲突',
          message: '该资源已在其他地方被修改。继续会用第三方链接的最新内容覆盖服务器版本。',
          confirmText: '覆盖更新',
          danger: true,
        });
        if (!ok) return;
        result = await api.syncResource(resource.id, {});
      }
      const changed = Boolean(result.changed);
      applyResourceSnapshot(result.resource);
      if (changed) {
        notifyResourceSaved(resource.id);
        toast('已从来源更新并发布', 'success', 5200);
      } else {
        toast('来源内容没有变化', 'info');
      }
      if (result.warnings && result.warnings.length) {
        toast(result.warnings.join('；'), 'warn', 5200);
      }
    } catch (err) {
      if (err.status === 401) {
        handleSessionExpired();
        return;
      }
      toast(err.message || '从来源更新失败', 'error', 5200);
    }
  }

  // 常用操作直接放在保存按钮旁边；删除同样放在操作区，但会二次确认。
  page.querySelector('#refresh-source-btn').addEventListener('click', refreshFromSource);
  page.querySelector('#edit-settings-btn').addEventListener('click', openResourceSettings);
  page.querySelector('#version-history-btn').addEventListener('click', openHistory);
  page.querySelector('#duplicate-btn').addEventListener('click', duplicateResource);
  page.querySelector('#delete-resource-btn').addEventListener('click', deleteResourceById);

  page.querySelector('#download-btn').addEventListener('click', downloadResource);
  page.querySelector('#snippet-btn')?.addEventListener('click', showSnippet);
  page.querySelector('#more-formats-btn')?.addEventListener('click', () => {
    openRuleFormats({
      source: { type: 'resource', resource },
      publicBaseUrl: ((state.settings && state.settings.publicBaseUrl) || location.origin).replace(
        /\/+$/,
        ''
      ),
      onSessionExpired: handleSessionExpired,
    });
  });
  page.querySelector('#copy-content-btn').addEventListener('click', async () => {
    const ok = await copyText(content);
    toast(ok ? '内容已复制' : '复制失败，请手动选择', ok ? 'success' : 'error');
  });

  page.querySelector('#format-btn')?.addEventListener('click', () => {
    try {
      const formatted = JSON.stringify(JSON.parse(content), null, 2);
      setContent(formatted);
      toast('JSON 已格式化', 'success');
    } catch (err) {
      toast(`JSON 语法错误：${err.message}`, 'error', 5200);
    }
  });

  page.querySelector('#tvbox-tools-btn')?.addEventListener('click', () => {
    openTvboxTemplateDialog(resource, {
      onSessionExpired: handleSessionExpired,
      onSaved: (updated) => {
        // 模板保存会提升资源 revision；同步基线但保留编辑器里未保存的正文。
        resource.tvbox = updated.tvbox;
        resource.revision = updated.revision;
        revision = updated.revision;
        syncResourceToState(resource);
        if (isDirty()) {
          try {
            localStorage.setItem(
              draftKey,
              JSON.stringify({ content, baseRevision: revision, at: Date.now() })
            );
          } catch {
            /* 忽略存储失败 */
          }
        }
      },
    });
  });

  page.querySelector('#import-btn').addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', async () => {
    const file = importFile.files && importFile.files[0];
    importFile.value = '';
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      toast('文件超过 4 MB，无法导入', 'error');
      return;
    }
    let text;
    try {
      text = await file.text();
    } catch {
      toast('读取文件失败', 'error');
      return;
    }
    if (isDirty()) {
      const ok = await confirmDialog({
        title: '替换当前内容',
        message: '编辑器中有未保存的修改，导入会替换它们。继续吗？',
        confirmText: '导入并替换',
      });
      if (!ok) return;
    }
    setContent(text);
    toast(`已导入 ${file.name}`, 'success');
  });
}

/* ------------------------------------------------------------------ */
/* AI 模型资源编辑器                                                    */
/* ------------------------------------------------------------------ */

async function renderAiModelEditor(page, initialResource) {
  let resource = initialResource;
  let ai = resource.ai || {};
  let revision = resource.revision;
  let saving = false;

  // 按单位只对非对话类型开放；chat 严格保留现有三模式（测试锁定）。
  const initialModelType = normalizeAiModelTypeUi(ai.modelType);
  const perUnitModeOptionMarkup = `<label class="billing-mode-option">
                  <input type="radio" name="ai-billing-mode" value="per_unit">
                  <span class="billing-mode-body">
                    <strong>按单位</strong>
                    <small>按实际用量单位计价，例如万字符、分钟、张、秒。</small>
                  </span>
                </label>`;
  const perUnitModeOptionHtml = initialModelType === 'chat' ? '' : perUnitModeOptionMarkup;

  page.innerHTML = `
    <div class="page-inner ai-model-page">
      <header class="page-head ai-model-head">
        <div class="page-title">
          <div class="title-row ai-title-row">
            <button type="button" class="icon-btn" id="ai-back" title="返回资源列表" aria-label="返回资源列表">${icon('chevronLeft', 18)}</button>
            <h1 id="ai-title">${escapeHtml(resource.name)}</h1>
            <span class="kind-chip small kind-ai">${icon('sparkles', 13)}AI 模型</span>
            <span class="status-pill ${resource.enabled ? 'on' : ''}" id="ai-status-pill">${resource.enabled ? '已启用' : '已停用'}</span>
          </div>
          <p>单模型上游配置。保存后可在「聚合配置 → AI 模型」中勾选并设置权重，由聚合发布按权重或首个生效切换的网关地址。</p>
        </div>
        <div class="page-actions ai-editor-actions">
          <button type="button" class="btn ghost" id="ai-test">${icon('play', 15)}<span>测试连接</span></button>
          <button type="button" class="btn ghost" id="ai-version-history" title="版本历史" aria-label="版本历史" aria-haspopup="dialog">${icon('clock', 15)}<span>历史</span></button>
          <button type="button" class="btn ghost" id="ai-duplicate">${icon('copy', 15)}<span>副本</span></button>
          <button type="button" class="btn primary" id="ai-save">${icon('save', 15)}<span>保存</span></button>
          <button type="button" class="icon-btn" id="ai-delete" title="删除资源" aria-label="删除资源">${icon('trash', 18)}</button>
        </div>
      </header>

      <section class="panel ai-type-panel" id="ai-type-panel" aria-labelledby="ai-type-heading">
        <div class="panel-head">
          <span class="panel-icon">${icon('sparkles', 18)}</span>
          <div class="panel-heading">
            <h2 id="ai-type-heading">模型类型与能力</h2>
            <p>类型是“任务场景”，端点是“调用协议”。一个模型只选一个类型，能力可以多选。</p>
          </div>
        </div>
        <div class="panel-body">
          <div class="ai-type-layout">
            <div class="ai-type-main">
              <div class="ai-type-grid" id="ai-type-grid" role="radiogroup" aria-label="模型类型"></div>
              <div class="ai-type-capability-box" id="ai-type-capabilities"></div>
              <p class="form-error" id="ai-type-cap-error" role="alert" hidden></p>
              <p class="form-note">勾选任意输入/输出模态后显示「多模态」标签；保存时只提交类型允许的能力。</p>
              <section class="ai-type-config" id="ai-type-config"></section>
              <details class="ai-type-advanced" id="ai-type-advanced">
                <summary>通用限制（可选）</summary>
                <div class="form-grid">
                  <label class="field">
                    <span>上下文窗口（tokens）</span>
                    <input id="ai-limit-context-window" inputmode="numeric" autocomplete="off" placeholder="例如：200000">
                  </label>
                  <label class="field">
                    <span>最大输出（tokens）</span>
                    <input id="ai-limit-max-output-tokens" inputmode="numeric" autocomplete="off" placeholder="例如：8192">
                  </label>
                </div>
                <small class="form-note">仅保存、回显与审计展示，不参与路由、限流或请求改写。</small>
              </details>
              <p class="ai-type-warning" id="ai-type-warning" role="alert" hidden></p>
            </div>
            <details class="ai-type-summary-wrap">
              <summary>查看类型说明</summary>
              <aside class="ai-type-summary" id="ai-type-summary"></aside>
            </details>
          </div>
        </div>
      </section>

      <div class="ai-editor-grid">
        <section class="panel">
          <div class="panel-head">
            <span class="panel-icon">${icon('sparkles', 18)}</span>
            <div class="panel-heading">
              <h2>上游连接</h2>
              <p>Sub-Deck 按客户端调用的入站接口选择对应上游端点，并在 Chat Completions 与 Anthropic Messages 之间自动转换。</p>
            </div>
          </div>
          <div class="panel-body">
            <label class="field">
              <span>模型名称</span>
              <input id="ai-model" maxlength="200" value="${escapeHtml(ai.model || '')}" placeholder="例如：claude-sonnet-5" autocomplete="off" spellcheck="false">
              <small id="ai-model-hint">转发给上游时使用的模型 ID。</small>
            </label>
            <div class="field ai-endpoints-field">
              <span>端点类型与配置</span>
              <div class="ai-endpoint-list" id="ai-endpoint-list"></div>
              <datalist id="ai-endpoint-type-list">${aiEndpointTypeListHtml()}</datalist>
              <details class="ai-endpoint-add" id="ai-endpoint-add">
                <summary class="btn ghost" id="ai-endpoint-add-summary">${icon('plus', 14)}添加端点</summary>
                <div class="ai-endpoint-add-menu" id="ai-endpoint-add-menu" role="menu"></div>
              </details>
              <small>添加时可选择四个内置类型，也可随时选择「自定义类型」输入任意名称；自定义类型的协议由 path 判断。每个端点用 JSON 配置 path 与 method，path 可带或不带开头的 /。DeepSeek 的 Anthropic 端点填 {"path":"anthropic/v1/messages","method":"POST"}，接口地址填 https://api.deepseek.com。Chat Completions 与 Anthropic Messages 之间会自动转换；Responses 与 Responses Compact 只直通。</small>
            </div>
            <label class="field">
              <span>接口地址</span>
              <input id="ai-base-url" value="${escapeHtml(ai.baseUrl || '')}" placeholder="https://api.anthropic.com" autocomplete="off" spellcheck="false">
              <small id="ai-base-hint">接口地址填服务根地址即可；完整路径写在端点配置里。</small>
              <small class="tts-warn" id="ai-tts-host-warning" role="status" hidden></small>
            </label>
            <label class="field">
              <span>API Key <span class="mini-badge" id="ai-key-badge" hidden></span></span>
              <div class="token-row ai-key-row">
                <input id="ai-key" type="password" maxlength="4096" value="" placeholder="${ai.hasKey ? '已保存，留空保持不变' : '粘贴 API Key'}" autocomplete="new-password" spellcheck="false">
                <button type="button" class="icon-btn ai-key-toggle" id="ai-key-toggle" title="显示或隐藏密钥" aria-label="显示或隐藏密钥">${icon('eye', 15)}</button>
              </div>
              <small id="ai-key-hint">${ai.hasKey ? '密钥已加密保存；留空保存不会覆盖现有密钥。' : '密钥使用 AES-256-GCM 加密保存，接口不会返回明文。'}</small>
              <small id="ai-key-protocol-hint">统一使用 Authorization: Bearer。</small>
            </label>
            <label class="switch-row">
              <input type="checkbox" id="ai-no-auth" ${ai.auth === 'none' ? 'checked' : ''}>
              <span>上游不需要鉴权（Ollama / LM Studio 等本地模型）</span>
            </label>
            <small class="tts-warn" id="ai-no-auth-hint" role="status" hidden></small>
            <label class="field" id="ai-thinking-field">
              <span>thinking 策略</span>
              <select id="ai-thinking-policy">
                ${[['auto', '跟随全局阈值'], ['always', '总是注入 disabled'], ['never', '从不注入']]
                  .map(
                    ([value, label]) =>
                      `<option value="${value}" ${(ai.thinkingPolicy || 'auto') === value ? 'selected' : ''}>${label}</option>`
                  )
                  .join('')}
              </select>
              <small>Anthropic 上游专用。默认「跟随全局阈值」：只在预算过小或强制工具选择时补 thinking disabled。「从不注入」适合拒绝 disabled 的上游，「总是注入」适合开思考后过慢的模型；设置页的紧急覆盖优先级更高。</small>
            </label>
            <label class="switch-row" id="ai-clear-row" ${ai.hasKey ? '' : 'hidden'}>
              <input type="checkbox" id="ai-clear-key">
              <span>清除已保存的 API Key（仅在勾选「上游不需要鉴权」时可用）</span>
            </label>
            <label class="switch-row">
              <input type="checkbox" id="ai-allow-private" ${ai.allowPrivate ? 'checked' : ''}>
              <span>允许访问本机与局域网地址（Ollama / LM Studio 等）</span>
            </label>
          </div>
        </section>

        <section class="panel">
          <div class="panel-head">
            <span class="panel-icon">${icon('info', 18)}</span>
            <div class="panel-heading">
              <h2>发布与说明</h2>
              <p>资源本身不生成公开文件；停用后不会参与任何 AI 聚合。</p>
            </div>
          </div>
          <div class="panel-body">
            <label class="field">
              <span>名称</span>
              <input id="ai-name" maxlength="80" value="${escapeHtml(resource.name)}" autocomplete="off">
            </label>
            <label class="field">
              <span>描述</span>
              <textarea id="ai-description" rows="3" maxlength="500" placeholder="例如：Claude 官方账号，供日常写代码使用">${escapeHtml(resource.description || '')}</textarea>
            </label>
            <label class="switch-row">
              <input type="checkbox" id="ai-enabled" ${resource.enabled ? 'checked' : ''}>
              <span>启用并允许 AI 聚合使用</span>
            </label>
            <div class="ai-editor-notes">
              <span>${icon('key', 13)}API Key 默认只显示是否已配置；点击眼睛图标可读取已保存的密钥。</span>
              <span>${icon('globe', 13)}默认阻止本机、局域网和解析到私网的地址，避免 SSRF。</span>
              <span>${icon('refresh', 13)}同一聚合内的故障转移会根据 429 / 5xx / 网络错误自动冷却上游。</span>
            </div>
          </div>
        </section>

        <section class="panel ai-pricing-panel" aria-labelledby="ai-pricing-heading">
          <div class="panel-head">
            <span class="panel-icon">${icon('chart', 18)}</span>
            <div class="panel-heading">
              <h2 id="ai-pricing-heading">计费</h2>
              <p>预估费用，按当前配置回算，不代表上游账单。</p>
            </div>
          </div>
          <div class="panel-body">
            <p class="form-error billing-error" id="ai-billing-error" role="alert" hidden></p>
            <label class="switch-row">
              <input type="checkbox" id="ai-billing-enabled" aria-describedby="ai-billing-state ai-billing-hint">
              <span>启用计费估算</span>
            </label>
            <p class="billing-state" id="ai-billing-state" role="status" aria-live="polite" aria-atomic="true">未启用 · AI 消耗显示「未配置」</p>
            <p class="billing-hint" id="ai-billing-hint">关闭时 AI 消耗显示「未配置」；已填价格与表达式会保留。</p>

            <fieldset class="billing-mode" id="ai-billing-mode">
              <legend>计费方式</legend>
              <div class="billing-mode-grid">
                ${perUnitModeOptionHtml}
                <label class="billing-mode-option">
                  <input type="radio" name="ai-billing-mode" value="usage" checked>
                  <span class="billing-mode-body">
                    <strong>按量</strong>
                    <small>按 token 用量 + 可选每次请求附加费，最后乘统一倍率。</small>
                  </span>
                </label>
                <label class="billing-mode-option">
                  <input type="radio" name="ai-billing-mode" value="per_request">
                  <span class="billing-mode-body">
                    <strong>按次</strong>
                    <small>每条成功推理请求收固定价格，不叠加 token 费与倍率。</small>
                  </span>
                </label>
                <label class="billing-mode-option">
                  <input type="radio" name="ai-billing-mode" value="expression">
                  <span class="billing-mode-body">
                    <strong>表达式</strong>
                    <small>按每条请求的用量与北京时间求值，结果单位为元/次。</small>
                  </span>
                </label>
              </div>
            </fieldset>
            <p class="billing-hint billing-mode-note" id="ai-billing-mode-note">切换计费方式只改变参与计算的字段，已填价格与表达式都会保留。</p>

            <div class="billing-fields" id="ai-billing-fields">
              <div class="billing-mode-panel" data-mode-panel="usage">
                <div class="billing-group billing-token-group" role="group" aria-labelledby="ai-billing-token-heading">
                  <div class="billing-price-heading" id="ai-billing-token-heading">按 token 计费（元 / 百万 tokens）</div>
                  <div class="billing-price-grid">
                    <label class="field">
                      <span>输入价格</span>
                      <div class="input-suffix">
                        <input id="ai-price-input" data-billing-field="inputPrice" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" enterkeyhint="next" aria-describedby="ai-price-input-hint ai-price-input-error">
                        <span>元</span>
                      </div>
                      <small id="ai-price-input-hint">按未命中缓存的输入 token 计费；OpenAI / Responses 已扣除缓存命中。</small>
                      <small class="form-error billing-field-error" id="ai-price-input-error" hidden></small>
                    </label>
                    <label class="field">
                      <span>输出价格</span>
                      <div class="input-suffix">
                        <input id="ai-price-output" data-billing-field="outputPrice" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" enterkeyhint="next" aria-describedby="ai-price-output-hint ai-price-output-error">
                        <span>元</span>
                      </div>
                      <small id="ai-price-output-hint">0 表示该项免费，留空按 0。</small>
                      <small class="form-error billing-field-error" id="ai-price-output-error" hidden></small>
                    </label>
                    <label class="field">
                      <span>缓存写入价格</span>
                      <div class="input-suffix">
                        <input id="ai-price-cache-write" data-billing-field="cacheWritePrice" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" enterkeyhint="next" aria-describedby="ai-price-cache-write-hint ai-price-cache-write-error">
                        <span>元</span>
                      </div>
                      <small id="ai-price-cache-write-hint">0 表示该项免费，留空按 0。</small>
                      <small class="form-error billing-field-error" id="ai-price-cache-write-error" hidden></small>
                    </label>
                    <label class="field">
                      <span>缓存读取价格</span>
                      <div class="input-suffix">
                        <input id="ai-price-cache-read" data-billing-field="cacheReadPrice" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" enterkeyhint="next" aria-describedby="ai-price-cache-read-hint ai-price-cache-read-error">
                        <span>元</span>
                      </div>
                      <small id="ai-price-cache-read-hint">0 表示该项免费，留空按 0。</small>
                      <small class="form-error billing-field-error" id="ai-price-cache-read-error" hidden></small>
                    </label>
                  </div>
                </div>
                <div class="billing-group billing-multiplier-group">
                  <label class="field billing-multiplier-field">
                    <span>统一倍率</span>
                    <div class="input-suffix">
                      <input id="ai-multiplier" data-billing-field="multiplier" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" enterkeyhint="done" aria-describedby="ai-multiplier-hint ai-multiplier-error">
                      <span>×</span>
                    </div>
                    <small id="ai-multiplier-hint">留空按 1；0 表示预估费用恒为 0。</small>
                    <small class="form-error billing-field-error" id="ai-multiplier-error" hidden></small>
                  </label>
                </div>
                <p class="billing-hint billing-formula">预估费用 =（未命中输入 × 输入价 + 输出 × 输出价 + 缓存写入 × 缓存写入价 + 缓存读取 × 缓存读取价）÷ 1,000,000 + 每次请求附加费，再 × 统一倍率。</p>
                <p class="billing-hint">OpenAI / Responses 的输入已扣除缓存命中，缓存读取只计一次；Anthropic 按原始 input_tokens 计。旧日志没有缓存明细时按 0。</p>
              </div>

              <div class="billing-mode-panel billing-unit-panel" data-mode-panel="per_unit">
                <div class="billing-unit-grid">
                  <label class="field">
                    <span>计费单位</span>
                    <select id="ai-billing-unit" aria-describedby="ai-billing-unit-hint ai-billing-unit-error">
                      ${aiUnitOptionsHtml(initialModelType, ai.pricing?.unit)}
                    </select>
                    <small id="ai-billing-unit-hint">按模型类型过滤；请求（次）是所有非对话类型的兜底单位。</small>
                    <small class="form-error billing-field-error" id="ai-billing-unit-error" role="alert" hidden></small>
                  </label>
                  <label class="field">
                    <span>单位数量</span>
                    <div class="input-suffix">
                      <input id="ai-billing-unit-size" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" enterkeyhint="next" aria-describedby="ai-billing-unit-size-hint ai-billing-unit-size-error">
                      <span id="ai-billing-unit-size-suffix">${escapeHtml(aiUnitInfo(ai.pricing?.unit)?.short || '字符')}</span>
                    </div>
                    <small id="ai-billing-unit-size-hint">必须是正整数；例如 10000 表示每万字符计价。</small>
                    <small class="form-error billing-field-error" id="ai-billing-unit-size-error" role="alert" hidden></small>
                  </label>
                  <label class="field">
                    <span>单价（元）</span>
                    <div class="input-suffix">
                      <input id="ai-billing-unit-price" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" enterkeyhint="next" aria-describedby="ai-billing-unit-price-hint ai-billing-unit-price-error">
                      <span>元</span>
                    </div>
                    <small id="ai-billing-unit-price-hint">按单位数量计价；0 表示免费。</small>
                    <small class="form-error billing-field-error" id="ai-billing-unit-price-error" role="alert" hidden></small>
                  </label>
                  <label class="field">
                    <span>统一倍率</span>
                    <div class="input-suffix">
                      <input id="ai-billing-unit-multiplier" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" enterkeyhint="done" aria-describedby="ai-billing-unit-multiplier-hint ai-billing-unit-multiplier-error">
                      <span>×</span>
                    </div>
                    <small id="ai-billing-unit-multiplier-hint">留空按 1；0 表示预估费用恒为 0。</small>
                    <small class="form-error billing-field-error" id="ai-billing-unit-multiplier-error" role="alert" hidden></small>
                  </label>
                </div>
                <p class="billing-hint billing-unit-example" id="ai-billing-unit-example" role="status" aria-live="polite" aria-atomic="true">填写单位数量与单价后显示示例</p>
                <p class="billing-hint" id="ai-billing-unit-types"></p>
                <p class="billing-hint">仅对成功响应（2xx）计量；4xx/5xx 不计入用量与费用。上游无精确用量时标「估算」；无法取得时显示「未知」，不计入费用预算。</p>
                <p class="billing-hint" id="ai-billing-unit-video-hint" hidden>视频只在创建任务成功时计费一次；查询与下载不计费，后续失败不退款。</p>
                <p class="billing-hint" id="ai-billing-unit-request-hint" hidden>仅对成功响应（2xx）计 1 次；4xx/5xx 不计入用量与费用。</p>
              </div>

              <div class="billing-group billing-request-group" data-billing-modes="usage per_request">
                <div class="billing-price-heading" id="ai-billing-request-heading">每次请求附加费（元/次）</div>
                <div class="billing-request-row">
                  <label class="field billing-request-field">
                    <span id="ai-price-request-label">每次请求附加费</span>
                    <div class="input-suffix">
                      <input id="ai-price-request" data-billing-field="requestPrice" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" enterkeyhint="next" aria-describedby="ai-price-request-hint ai-price-request-error">
                      <span>元/次</span>
                    </div>
                    <small id="ai-price-request-hint">可选；0 或留空表示不收。与 token 费相加后只乘一次倍率。</small>
                    <small class="form-error billing-field-error" id="ai-price-request-error" hidden></small>
                  </label>
                  <p class="billing-hint billing-request-note" id="ai-billing-request-note">按量模式：请求附加费与 token 费相加后只乘一次倍率。</p>
                </div>
              </div>

              <div class="billing-mode-panel billing-mode-panel-request" data-mode-panel="per_request">
                <p class="billing-hint">按次模式只收取上方每次请求价格；不乘统一倍率，也不叠加 token 费用。0 表示免费，不是未配置。</p>
              </div>

              <div class="billing-mode-panel billing-expression" data-mode-panel="expression">
                <p class="billing-hint billing-expression-off" id="ai-expression-off-hint" hidden>未启用计费估算：表达式可继续编辑和试算，但不会参与统计。</p>
                <p class="billing-hint holiday-expression-hint" id="ai-expression-holiday-hint" data-testid="ai-expression-holiday-hint">节假日：读取中…</p>
                <div class="billing-expression-head">
                  <label for="ai-pricing-expression">表达式（元/次）</label>
                  <span class="billing-expression-counter" id="ai-expression-counter">0 / 2,000</span>
                </div>
                <textarea id="ai-pricing-expression" class="billing-expression-input" rows="8" spellcheck="false" autocomplete="off" autocapitalize="off" aria-describedby="ai-expression-hint ai-expression-counter ai-expression-error"></textarea>
                <p class="billing-hint" id="ai-expression-hint">结果单位：元/次；不再叠加 token 价、请求附加费与倍率。时间按北京时间（Asia/Shanghai），与服务器时区无关。</p>
                <div class="billing-expression-error" id="ai-expression-error" hidden aria-live="off"></div>
                <details class="billing-expression-help" id="ai-expression-help">
                  <summary>变量、函数与示例</summary>
                  <div class="billing-expression-help-body">
                    <p><code>p</code> / <code>c</code> / <code>cr</code> / <code>cc</code> 已除以 1,000,000；<code>len</code> 是原始 token 整数；表达式结果单位是元/次。</p>
                    <table class="billing-variable-table">
                      <thead><tr><th>变量</th><th>单位</th><th>说明</th></tr></thead>
                      <tbody>
                        <tr><td><code>p</code></td><td>百万 token</td><td>未命中输入（Anthropic=input_tokens；OpenAI/Responses 已扣缓存）</td></tr>
                        <tr><td><code>c</code></td><td>百万 token</td><td>输出</td></tr>
                        <tr><td><code>cr</code></td><td>百万 token</td><td>缓存读取</td></tr>
                        <tr><td><code>cc</code></td><td>百万 token</td><td>缓存写入</td></tr>
                        <tr><td><code>len</code></td><td>token</td><td>完整输入（未命中 + 缓存读 + 缓存写），整数</td></tr>
                        <tr><td><code>hour</code></td><td>时</td><td>北京时间 0–23</td></tr>
                        <tr><td><code>minute</code></td><td>分</td><td>0–59</td></tr>
                        <tr><td><code>weekday</code></td><td>星期</td><td>0=周日，1=周一 … 6=周六</td></tr>
                        <tr><td><code>month</code></td><td>月</td><td>1–12</td></tr>
                        <tr><td><code>day</code></td><td>日</td><td>1–31</td></tr>
                        <tr><td><code>date</code></td><td>日期</td><td><code>YYYYMMDD</code></td></tr>
                        <tr><td><code>holiday</code></td><td>布尔</td><td>中国法定节假日（放假日）</td></tr>
                        <tr><td><code>workday</code></td><td>布尔</td><td>法定工作日（含调休补班）</td></tr>
                      </tbody>
                    </table>
                    <div class="billing-unit-vars" data-testid="ai-billing-unit-vars">
                      <p class="billing-unit-vars-title">非对话单位变量（按单位计费的模型）</p>
                      <table class="billing-unit-variable-table">
                        <thead><tr><th>变量</th><th>单位</th><th>说明</th></tr></thead>
                        <tbody>
                          <tr><td><code>chars</code></td><td>字符</td><td>输入文本字符数（语音合成等）</td></tr>
                          <tr><td><code>audioSeconds</code></td><td>秒</td><td>音频时长（语音识别等）</td></tr>
                          <tr><td><code>images</code></td><td>张</td><td>图片张数（图像生成等）</td></tr>
                          <tr><td><code>videoSeconds</code></td><td>秒</td><td>视频时长（视频生成等）</td></tr>
                          <tr><td><code>units</code></td><td>计费单位</td><td>本次计费单位用量（按当前单位换算前）</td></tr>
                          <tr><td><code>requests</code></td><td>次</td><td>成功请求次数，通常为 1</td></tr>
                        </tbody>
                      </table>
                      <p class="billing-hint">对话模型这些变量为 0；未知用量按 0 参与表达式，不虚增费用。</p>
                    </div>
                    <dl class="billing-function-list">
                      <dt><code>tier(label, value)</code></dt><dd>返回 value 并记录档位；label 为 1–32 字符字符串字面量。</dd>
                      <dt><code>fixed(amount)</code></dt><dd>固定元/次；amount 为非负数值字面量。</dd>
                      <dt><code>max(a,b)</code> / <code>min(a,b)</code> / <code>abs(x)</code> / <code>ceil(x)</code> / <code>floor(x)</code></dt><dd>常用数学函数，参数必须是数字。</dd>
                    </dl>
                    <p class="billing-hint">tier 多次调用以最后一次为准；fixed 可与 token 项相加。</p>
                    <div class="billing-examples">
                      <button type="button" class="btn ghost billing-example" data-expression-example="peak">DeepSeek 峰谷</button>
                      <button type="button" class="btn ghost billing-example" data-expression-example="length">长度阶梯</button>
                      <button type="button" class="btn ghost billing-example" data-expression-example="base">基础费 + token</button>
                      <button type="button" class="btn ghost billing-example" data-expression-example="holiday">节假日价</button>
                    </div>
                    <p class="billing-hint">表达式在服务端按白名单解析求值，不会执行任意代码。请不要在表达式中填写密钥、令牌或其他隐私信息。</p>
                    <p class="billing-hint">节假日数据覆盖年份与维护入口见「设置 → AI 计费」。</p>
                  </div>
                </details>

                <section class="billing-trial" id="ai-trial" aria-labelledby="ai-trial-heading">
                  <header class="billing-trial-head">
                    <h3 id="ai-trial-heading">试算</h3>
                    <p>使用与保存、统计相同的解析与求值逻辑；不保存、不影响统计、不写审计。</p>
                  </header>
                  <div class="billing-trial-samples">
                    <label class="field"><span>未命中输入 tokens</span><input id="ai-trial-input" type="text" inputmode="numeric" value="1000" autocomplete="off"></label>
                    <label class="field"><span>输出 tokens</span><input id="ai-trial-output" type="text" inputmode="numeric" value="500" autocomplete="off"></label>
                    <label class="field"><span>缓存读取 tokens</span><input id="ai-trial-cache-read" type="text" inputmode="numeric" value="0" autocomplete="off"></label>
                    <label class="field"><span>缓存写入 tokens</span><input id="ai-trial-cache-write" type="text" inputmode="numeric" value="0" autocomplete="off"></label>
                    <div class="billing-trial-time-row">
                      <label class="field"><span>时间（北京时间）</span><input id="ai-trial-time" type="text" value="" placeholder="2026-01-05 09:00" autocomplete="off"></label>
                      <label class="field"><span>快速样例</span>
                        <select id="ai-trial-time-preset">
                          <option value="">自定义</option>
                          <option value="2026-01-05 09:00">2026-01-05 09:00（周一高峰）</option>
                          <option value="2026-01-05 12:00">2026-01-05 12:00（周一闲时）</option>
                          <option value="2026-01-03 10:00">2026-01-03 10:00（周六）</option>
                          <option value="2026-02-17 10:00">2026-02-17 10:00（春节）</option>
                          <option value="2026-02-14 10:00">2026-02-14 10:00（调休补班）</option>
                          <option value="2028-01-03 10:00">2028-01-03 10:00（未知年份）</option>
                        </select>
                      </label>
                    </div>
                  </div>
                  <p class="billing-hint">样例填原始 token 数；表达式中的 p/c/cr/cc 已除以 1,000,000。</p>
                  <div class="billing-trial-actions">
                    <button type="button" class="btn secondary" id="ai-trial-run">${icon('play', 14)}<span>试算</span></button>
                    <small class="billing-hint">Ctrl/Cmd + Enter 也可试算</small>
                  </div>
                  <div class="billing-trial-result" id="ai-trial-result" role="status" aria-live="polite" aria-atomic="true" hidden></div>
                </section>
              </div>
            </div>
          </div>
        </section>

        ${aiBudgetPanelHtml(ai)}
      </div>

      <div class="ai-test-result" id="ai-test-result" hidden></div>
      <p class="form-error" id="ai-form-error" hidden></p>
      <p class="ai-save-state" id="ai-save-state">已保存</p>
    </div>`;

  const nameInput = page.querySelector('#ai-name');
  const modelInput = page.querySelector('#ai-model');
  const endpointListEl = page.querySelector('#ai-endpoint-list');
  const endpointAddBtn = page.querySelector('#ai-endpoint-add');
  const endpointAddSummary = page.querySelector('#ai-endpoint-add-summary');
  const endpointAddMenuEl = page.querySelector('#ai-endpoint-add-menu');
  const baseUrlInput = page.querySelector('#ai-base-url');
  const baseHint = page.querySelector('#ai-base-hint');
  const noAuthInput = page.querySelector('#ai-no-auth');
  const keyInput = page.querySelector('#ai-key');
  const keyHint = page.querySelector('#ai-key-hint');
  const keyToggle = page.querySelector('#ai-key-toggle');
  const keyProtocolHint = page.querySelector('#ai-key-protocol-hint');
  const keyBadge = page.querySelector('#ai-key-badge');
  const modelHint = page.querySelector('#ai-model-hint');
  const ttsHostWarning = page.querySelector('#ai-tts-host-warning');
  const ttsNoAuthHint = page.querySelector('#ai-no-auth-hint');
  const thinkingPolicySelect = page.querySelector('#ai-thinking-policy');
  const clearRow = page.querySelector('#ai-clear-row');
  const clearKeyInput = page.querySelector('#ai-clear-key');
  const allowPrivateInput = page.querySelector('#ai-allow-private');
  const descriptionInput = page.querySelector('#ai-description');
  const enabledInput = page.querySelector('#ai-enabled');
  const billingEnabledInput = page.querySelector('#ai-billing-enabled');
  const billingFieldsEl = page.querySelector('#ai-billing-fields');
  const billingStateEl = page.querySelector('#ai-billing-state');
  const billingErrorEl = page.querySelector('#ai-billing-error');
  const billingInputs = {
    inputPrice: page.querySelector('#ai-price-input'),
    outputPrice: page.querySelector('#ai-price-output'),
    cacheWritePrice: page.querySelector('#ai-price-cache-write'),
    cacheReadPrice: page.querySelector('#ai-price-cache-read'),
    requestPrice: page.querySelector('#ai-price-request'),
    multiplier: page.querySelector('#ai-multiplier'),
  };
  const billingErrors = {
    inputPrice: page.querySelector('#ai-price-input-error'),
    outputPrice: page.querySelector('#ai-price-output-error'),
    cacheWritePrice: page.querySelector('#ai-price-cache-write-error'),
    cacheReadPrice: page.querySelector('#ai-price-cache-read-error'),
    requestPrice: page.querySelector('#ai-price-request-error'),
    multiplier: page.querySelector('#ai-multiplier-error'),
  };
  const billingSpecs = {
    inputPrice: { label: '输入价格', noun: '价格', max: 1_000_000, decimals: 6, fallback: 0 },
    outputPrice: { label: '输出价格', noun: '价格', max: 1_000_000, decimals: 6, fallback: 0 },
    cacheWritePrice: { label: '缓存写入价格', noun: '价格', max: 1_000_000, decimals: 6, fallback: 0 },
    cacheReadPrice: { label: '缓存读取价格', noun: '价格', max: 1_000_000, decimals: 6, fallback: 0 },
    requestPrice: { label: '每次请求价格', noun: '每次请求价格', max: 1_000_000, decimals: 6, fallback: 0 },
    multiplier: { label: '倍率', noun: '倍率', max: 100, decimals: 4, fallback: 1 },
  };
  const saveBtn = page.querySelector('#ai-save');
  const saveState = page.querySelector('#ai-save-state');
  const errorEl = page.querySelector('#ai-form-error');
  const testResult = page.querySelector('#ai-test-result');
  const testBtn = page.querySelector('#ai-test');

  /*
   * TTS 连接测试试听（02-ui §14）。测试成功只渲染静态骨架；音频 Base64 只保存在
   * 闭包内存，点击「试听」后才解码成 Blob URL，不写 DOM 属性、存储或页面 URL。
   */
  const AI_TTS_AUDITION_MAX_BYTES = 2 * 1024 * 1024;
  const AI_TTS_AUDITION_HINT_IDLE = '仅播放本次测试音频；不重新合成、不计费。';
  const AI_TTS_AUDITION_HINT_ERROR = '无法播放试听音频，请重新测试或检查浏览器音频支持。';
  const AI_TTS_AUDITION_HINT_BLOCKED = '浏览器已阻止自动播放，请点播放器上的播放按钮。';
  const AI_TTS_AUDITION_HINT_UNKNOWN = '试听音频不可用，请重新测试。';
  // 02-ui §14.5：空音频/解码失败只映射固定文案，不拼接上游原文或服务端 message。
  function ttsTestErrorMessage(err) {
    const code = err?.data?.error?.code;
    if (code === 'tts_test_audio_empty') {
      return '连接失败：上游未返回音频（tts_test_audio_empty），请重新测试。';
    }
    if (code === 'tts_test_audio_invalid') {
      return '连接失败：上游音频数据无法解析（tts_test_audio_invalid），请检查格式设置后重试。';
    }
    return err?.message || '连接失败';
  }
  let auditionSource = null;
  let auditionUrl = '';

  function auditionBox() {
    return page.querySelector('#ai-tts-audition');
  }

  function setAuditionUi(state, { hint = '', alert = false, disabled = false, button = '试听' } = {}) {
    const box = auditionBox();
    if (!box) return;
    box.dataset.ttsAuditionState = state;
    const btn = box.querySelector('#ai-tts-audition-btn');
    if (btn) {
      btn.disabled = disabled;
      if (state === 'loading') btn.setAttribute('aria-busy', 'true');
      else btn.removeAttribute('aria-busy');
      const label = btn.querySelector('span');
      if (label) label.textContent = button;
    }
    const hintEl = box.querySelector('#ai-tts-audition-hint');
    if (hintEl) {
      hintEl.textContent = hint;
      hintEl.setAttribute('role', alert ? 'alert' : 'status');
    }
  }

  function releaseAuditionPlayer() {
    const audio = page.querySelector('#ai-tts-audition-audio');
    if (audio) {
      try {
        audio.pause();
      } catch {
        /* 忽略已卸载的播放器 */
      }
      try {
        audio.removeAttribute('src');
      } catch {
        /* 忽略 */
      }
      try {
        audio.load();
      } catch {
        /* 忽略已卸载的播放器 */
      }
      audio.remove();
    }
    if (auditionUrl) {
      try {
        URL.revokeObjectURL(auditionUrl);
      } catch {
        /* 忽略无效 URL */
      }
      auditionUrl = '';
    }
  }

  function releaseTtsAudition({ clearSource = true } = {}) {
    releaseAuditionPlayer();
    if (clearSource) auditionSource = null;
    const box = auditionBox();
    if (box) box.remove();
  }

  function failAudition() {
    const box = auditionBox();
    if (!box) return;
    setAuditionUi('error', { hint: AI_TTS_AUDITION_HINT_ERROR, alert: true, disabled: true });
    releaseAuditionPlayer();
    auditionSource = null;
  }

  function mountTtsAudition(result) {
    if (modelType !== 'tts' || !testResult.isConnected) return;
    releaseTtsAudition();
    const errorCode =
      result?.audioError && typeof result.audioError === 'object'
        ? String(result.audioError.code || '')
        : '';
    const rawBytes = Number(result?.audioBytes);
    const bytes = Number.isFinite(rawBytes) ? rawBytes : 0;
    const base64 = typeof result?.audio === 'string' ? result.audio : '';
    let mode = '';
    if (errorCode === 'tts_test_audio_too_large') mode = 'too-large';
    else if (errorCode) mode = 'unknown';
    else if (bytes > AI_TTS_AUDITION_MAX_BYTES) mode = 'too-large';
    else if (base64) mode = 'idle';
    if (!mode) return;

    const box = document.createElement('div');
    box.className = 'ai-tts-audition';
    box.id = 'ai-tts-audition';
    box.dataset.ttsAuditionState = 'idle';
    box.innerHTML =
      '<div class="ai-tts-audition-row">' +
      '<button type="button" class="btn ghost ai-tts-audition-btn" id="ai-tts-audition-btn"><span>试听</span></button>' +
      '<small class="ai-tts-audition-hint" id="ai-tts-audition-hint" role="status"></small>' +
      '</div>';
    testResult.appendChild(box);

    if (mode === 'too-large') {
      setAuditionUi('too-large', {
        hint: `连接成功，但试听音频 ${formatBytes(bytes)} 超过 2MB 试听上限，已跳过。`,
        disabled: true,
      });
      return;
    }
    if (mode === 'unknown') {
      setAuditionUi('error', { hint: AI_TTS_AUDITION_HINT_UNKNOWN, alert: true, disabled: true });
      return;
    }
    auditionSource = {
      base64,
      contentType: typeof result?.audioContentType === 'string' ? result.audioContentType : '',
      bytes,
    };
    setAuditionUi('idle', { hint: AI_TTS_AUDITION_HINT_IDLE, button: '试听' });
  }

  function handleAuditionPlayFailure(err) {
    const box = auditionBox();
    if (!box || !box.isConnected) return;
    if (err && err.name === 'NotAllowedError') {
      setAuditionUi('paused', { hint: AI_TTS_AUDITION_HINT_BLOCKED, button: '播放' });
      return;
    }
    failAudition();
  }

  function onAuditionPlay() {
    const box = auditionBox();
    if (!box) return;
    const state = box.dataset.ttsAuditionState;
    if (state === 'error' || state === 'too-large' || state === 'loading') return;
    setAuditionUi('playing', { hint: '', button: '暂停' });
  }

  function onAuditionPause() {
    const box = auditionBox();
    if (!box || box.dataset.ttsAuditionState === 'error') return;
    setAuditionUi('paused', { hint: '', button: '播放' });
  }

  function onAuditionEnded() {
    const box = auditionBox();
    if (!box || box.dataset.ttsAuditionState === 'error') return;
    setAuditionUi('paused', { hint: '', button: '播放' });
  }

  async function startTtsAudition() {
    const box = auditionBox();
    if (!box) return;
    const state = box.dataset.ttsAuditionState;
    if (state === 'loading' || state === 'error' || state === 'too-large') return;
    const currentAudio = page.querySelector('#ai-tts-audition-audio');
    if (state === 'playing') {
      try {
        currentAudio?.pause();
      } catch {
        /* 忽略已卸载的播放器 */
      }
      return;
    }
    if (state === 'paused') {
      if (!currentAudio) return;
      if (currentAudio.ended) currentAudio.currentTime = 0;
      setAuditionUi('paused', { hint: '', button: '播放' });
      try {
        await currentAudio.play();
      } catch (err) {
        handleAuditionPlayFailure(err);
      }
      return;
    }
    if (!auditionSource || !auditionSource.base64) {
      failAudition();
      return;
    }

    setAuditionUi('loading', {
      hint: '正在准备试听音频…',
      disabled: true,
      button: '加载中…',
    });
    await new Promise((resolve) => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
      else setTimeout(resolve, 0);
    });
    if (!box.isConnected || !auditionSource) return;
    const source = auditionSource;
    try {
      const binary = atob(source.base64);
      const decoded = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) decoded[i] = binary.charCodeAt(i);
      if (!decoded.byteLength) throw new Error('empty audio');
      if (decoded.byteLength > AI_TTS_AUDITION_MAX_BYTES) {
        auditionSource = null;
        setAuditionUi('too-large', {
          hint: `连接成功，但试听音频 ${formatBytes(decoded.byteLength)} 超过 2MB 试听上限，已跳过。`,
          disabled: true,
        });
        return;
      }
      const blob = new Blob([decoded], {
        type: source.contentType || 'application/octet-stream',
      });
      auditionUrl = URL.createObjectURL(blob);
      const audio = document.createElement('audio');
      audio.id = 'ai-tts-audition-audio';
      audio.controls = true;
      audio.preload = 'metadata';
      audio.setAttribute('aria-label', 'TTS 试听音频');
      audio.src = auditionUrl;
      box.appendChild(audio);
      audio.addEventListener('play', onAuditionPlay);
      audio.addEventListener('pause', onAuditionPause);
      audio.addEventListener('ended', onAuditionEnded);
      audio.addEventListener('error', failAudition);
      setAuditionUi('paused', { hint: '', button: '播放' });
      try {
        await audio.play();
      } catch (err) {
        handleAuditionPlayFailure(err);
      }
    } catch {
      failAudition();
    }
  }

  const onAuditionClick = (event) => {
    const btn = event.target?.closest?.('#ai-tts-audition-btn');
    if (!btn || !page.contains(btn)) return;
    void startTtsAudition();
  };
  page.addEventListener('click', onAuditionClick);
  registerCleanup(() => page.removeEventListener('click', onAuditionClick));

  // 小眼睛读取的是已保存的密钥；把它和用户新输入的密钥区分开，
  // 避免“查看”本身把表单标记为已修改或把旧密钥重新提交。
  let revealedSavedKey = '';
  // 保存成功会改变服务端密钥；之前发出的“查看密钥”响应回来时必须丢弃。
  let keyRevealVersion = 0;
  const resetKeyVisibility = () => {
    revealedSavedKey = '';
    keyInput.type = 'password';
    keyToggle.innerHTML = icon('eye', 15);
  };

  const endpointStateOf = (sourceAi) => {
    if (Array.isArray(sourceAi?.endpoints) && sourceAi.endpoints.length) {
      return sourceAi.endpoints.map((item) => aiEndpointDraft(item));
    }
    const type = sourceAi?.protocol === 'openai' ? 'openai' : 'anthropic';
    const info = aiEndpointUiInfo(type);
    return [aiEndpointDraft({ type, path: info.defaultPath, method: info.defaultMethod })];
  };
  let endpoints = endpointStateOf(ai);

  /* ------------------------- 模型类型与能力 ------------------------- */
  let modelType = normalizeAiModelTypeUi(ai.modelType);
  const initialCapabilities = Array.isArray(ai.capabilities)
    ? ai.capabilities.map((item) => String(item))
    : [];
  let capabilities = [...new Set(initialCapabilities)];
  const typeConfigDrafts = {
    [modelType]:
      ai.typeConfig && typeof ai.typeConfig === 'object' && !Array.isArray(ai.typeConfig)
        ? JSON.parse(JSON.stringify(ai.typeConfig))
        : {},
  };
  const AI_TYPE_CONFIG_FIELDS = {
    embedding: [
      { key: 'dimensions', id: 'ai-type-dimensions', label: '向量维度', kind: 'number', min: 1, max: 65536, placeholder: '1024' },
      { key: 'maxInputTokens', id: 'ai-type-max-input-tokens', label: '最大输入 tokens', kind: 'number', min: 1, max: 1000000, placeholder: '8192' },
    ],
    rerank: [
      { key: 'maxDocuments', id: 'ai-type-max-documents', label: '最大文档数', kind: 'number', min: 1, max: 10000, placeholder: '100' },
    ],
    asr: [
      { key: 'languages', id: 'ai-type-languages', label: '支持语言', kind: 'list', placeholder: 'zh, en' },
      { key: 'formats', id: 'ai-type-formats', label: '支持格式', kind: 'chips', options: ['mp3', 'wav', 'm4a', 'webm', 'ogg', 'flac'] },
      { key: 'diarization', id: 'ai-type-diarization', label: '说话人分离', kind: 'switch', hint: '响应原样透传说话人分离结果，不写入日志、数据库或版本快照。' },
      { key: 'timestamps', id: 'ai-type-timestamps', label: '时间戳', kind: 'switch' },
    ],
    image: [
      { key: 'sizes', id: 'ai-type-sizes', label: '图片尺寸', kind: 'list', placeholder: '1024x1024, 512x512' },
      { key: 'maxImages', id: 'ai-type-max-images', label: '最大图片数', kind: 'number', min: 1, max: 10, placeholder: '1' },
    ],
    video: [
      { key: 'durations', id: 'ai-type-durations', label: '时长（秒）', kind: 'list', placeholder: '5, 10' },
      { key: 'sizes', id: 'ai-type-sizes', label: '视频尺寸', kind: 'list', placeholder: '1280x720, 720x1280' },
    ],
    moderation: [
      { key: 'categories', id: 'ai-type-categories', label: '审核分类', kind: 'list', placeholder: '留空表示上游默认' },
    ],
  };

  /*
   * Q1 / D-01：类型化连接测试在 P1 实现。P0 只有对话类型保持现有 ping，
   * 其余类型点击测试直接提示“暂不支持”，绝不再发对话探测（否则必然误报失败）。
   * P1 按 02-ui §3.7 恢复“短文本向量化 / 1 query + 2 docs / 短文本合成 /
   * 0.5 秒静音 WAV / 最小尺寸 1 张 / 短文本审核”等文案。
   */
  const AI_TYPE_TEST_LABELS = {
    chat: 'Chat Completions · ping',
    embedding: '暂不支持',
    rerank: '暂不支持',
    tts: '短文本合成（你好）',
    asr: '暂不支持',
    image: '暂不支持',
    video: '暂不支持',
    moderation: '暂不支持',
  };
  const AI_TYPE_PRICING_LABELS = {
    chat: '元 / 百万 tokens',
    embedding: '元 / 百万 tokens',
    rerank: '元 / 百万 tokens',
    tts: '元 / 万字符',
    asr: '元 / 分钟',
    image: '元 / 张',
    video: '元 / 秒',
    moderation: '元 / 百万 tokens',
  };

  const splitTypeList = (value) =>
    [...new Set(
      String(value ?? '')
        .split(/[,，\n]/)
        .map((item) => item.trim())
        .filter(Boolean)
    )];

  const typeConfigOf = (type) => {
    if (!typeConfigDrafts[type]) typeConfigDrafts[type] = {};
    return typeConfigDrafts[type];
  };

  const captureTypeConfig = () => {
    const configRoot = page.querySelector('#ai-type-config');
    if (!configRoot) return;
    // 以现有 draft 为基线：当前 provider 未渲染的字段保留在内存，
    // 提交时再由 ttsTypeConfigFromForm 按白名单过滤。
    const draft = { ...(typeConfigOf(modelType) || {}) };
    const chipKeys = new Set();
    configRoot.querySelectorAll('[data-tc-format]').forEach((button) => {
      chipKeys.add(button.dataset.tcKey);
    });
    chipKeys.forEach((key) => {
      draft[key] = [];
    });
    configRoot.querySelectorAll('[data-tc-key]').forEach((input) => {
      const key = input.dataset.tcKey;
      const kind = input.dataset.tcKind;
      if (!kind || input.dataset.tcFormat) return;
      if (kind === 'switch') {
        draft[key] = Boolean(input.checked);
        return;
      }
      const raw = String(input.value ?? '').trim();
      if (!raw) {
        delete draft[key];
        return;
      }
      if (kind === 'list') {
        const list = splitTypeList(raw);
        if (list.length) draft[key] = list;
        else delete draft[key];
      } else if (kind === 'number' || (kind === 'select' && input.dataset.tcValueType === 'number')) {
        draft[key] = Number(raw);
      } else {
        draft[key] = raw;
      }
    });
    configRoot.querySelectorAll('[data-tc-format]').forEach((button) => {
      if (!button.classList.contains('on')) return;
      const key = button.dataset.tcKey;
      if (!draft[key]) draft[key] = [];
      draft[key].push(button.dataset.tcFormat);
    });
    typeConfigDrafts[modelType] = draft;
  };

  const endpointInfoForModelType = (type) => {
    const info = AI_MODEL_TYPE_UI[type];
    const endpointType = type === 'tts' ? 'audio-speech' : info.endpointType;
    return aiEndpointUiInfo(endpointType) || AI_ENDPOINT_UI.anthropic;
  };

  const endpointCompatibleWithType = (type, endpoint) => {
    if (type === 'chat') {
      const semantic = aiEndpointSemantic(endpoint.type, endpoint.path);
      return AI_CHAT_ENDPOINT_TYPES.includes(semantic);
    }
    return aiEndpointTypesForModelType(type).includes(
      canonicalAiEndpointType(endpoint.type)
    );
  };

  const defaultEndpointForType = (type) => {
    const endpointType = type === 'chat' ? 'anthropic' : AI_MODEL_TYPE_UI[type].endpointType;
    const info = aiEndpointUiInfo(endpointType) || AI_ENDPOINT_UI.anthropic;
    const endpoint = { type: endpointType, path: info.defaultPath, method: 'POST' };
    return {
      ...endpoint,
      configText: aiEndpointConfigText(endpoint),
      lastAppliedType: endpointType,
    };
  };

  const renderTypeCards = () => {
    const grid = page.querySelector('#ai-type-grid');
    if (!grid) return;
    grid.innerHTML = AI_MODEL_TYPE_ORDER.map((type) => {
      const info = AI_MODEL_TYPE_UI[type];
      const active = type === modelType;
      return `
        <button type="button" class="ai-type-card ${active ? 'on' : ''}" data-model-type="${type}" role="radio" aria-checked="${active}" tabindex="${active ? '0' : '-1'}">
          <span class="ai-type-card-icon">${icon(info.icon, 18)}</span>
          <span class="ai-type-card-check" aria-hidden="true">${active ? '✓' : ''}</span>
          <strong>${info.label}</strong>
          <small>${info.description}</small>
        </button>`;
    }).join('');
  };

  const renderCapabilities = () => {
    const box = page.querySelector('#ai-type-capabilities');
    if (!box) return;
    const allowed = AI_MODEL_TYPE_UI[modelType].allowedCapabilities;
    const illegal = capabilities.filter((item) => !allowed.includes(item));
    const groups = AI_CAPABILITY_UI.map((group) => {
      const items = group.items.filter(([key]) => allowed.includes(key));
      if (!items.length) return '';
      return `
        <div class="ai-type-capability-group" role="group" aria-label="${group.group}">
          <span class="ai-type-capability-label">${group.group}</span>
          <div class="cap-pill-row">
            ${items
              .map(([key, label]) => {
                const on = capabilities.includes(key);
                return `<button type="button" class="cap-pill ${on ? 'on' : ''}" data-capability="${key}" aria-pressed="${on}">${on ? '✓ ' : ''}${label}</button>`;
              })
              .join('')}
          </div>
        </div>`;
    }).join('');
    const illegalHtml = illegal.length
      ? `
        <div class="ai-type-capability-group" role="group" aria-label="不兼容能力">
          <span class="ai-type-capability-label">不兼容</span>
          <div class="cap-pill-row">
            ${illegal
              .map(
                (key) =>
                  `<button type="button" class="cap-pill incompatible" data-capability="${key}" aria-pressed="true" title="与当前类型不兼容，点击移除">! ${escapeHtml(AI_CAPABILITY_LABELS[key] || key)}</button>`
              )
              .join('')}
          </div>
        </div>`
      : '';
    box.innerHTML = groups + illegalHtml;
    const capError = page.querySelector('#ai-type-cap-error');
    if (capError) {
      capError.hidden = !illegal.length;
      capError.textContent = illegal.length
        ? `以下能力与「${AI_MODEL_TYPE_UI[modelType].label}」不兼容：${illegal
            .map((key) => AI_CAPABILITY_LABELS[key] || key)
            .join('、')}。保存前请取消选择。`
        : '';
    }
    const warning = page.querySelector('#ai-type-warning');
    if (warning) {
      const parts = [];
      const badEndpoints = endpoints.filter((endpoint) => !endpointCompatibleWithType(modelType, endpoint));
      if (badEndpoints.length) {
        parts.push(
          `当前端点与「${AI_MODEL_TYPE_UI[modelType].label}」不兼容：${badEndpoints
            .map((endpoint) => aiEndpointUiInfo(canonicalAiEndpointType(endpoint.type))?.label || endpoint.type)
            .join('、')}。保存前请修正。`
        );
      }
      warning.hidden = !parts.length;
      warning.innerHTML = parts.length
        ? `${escapeHtml(parts.join(' '))}${
            badEndpoints.length
              ? ` <button type="button" class="btn small ghost" data-fix-endpoints>替换为推荐端点</button>`
              : ''
          }`
        : '';
    }
  };

  const currentTtsProvider = () => {
    const selectValue = page.querySelector('#ai-tts-provider')?.value;
    const value = selectValue ?? typeConfigOf('tts')?.provider;
    return normalizeTtsProviderUi(value);
  };

  /** TTS 端点 path 只做展示/保存；provider 无效时保留资源原路径。 */
  const ttsEndpointPath = (provider = currentTtsProvider()) => {
    const info = AI_TTS_PROVIDER_UI[provider];
    return info ? info.path : endpoints[0]?.path || AI_ENDPOINT_UI['audio-speech'].defaultPath;
  };

  const syncTtsHostWarning = () => {
    if (!ttsHostWarning) return;
    if (modelType !== 'tts') {
      ttsHostWarning.hidden = true;
      return;
    }
    const provider = currentTtsProvider();
    const info = AI_TTS_PROVIDER_UI[provider];
    if (!info?.baseUrl) {
      ttsHostWarning.hidden = true;
      return;
    }
    let host = '';
    try {
      host = baseUrlInput.value.trim() ? new URL(baseUrlInput.value.trim()).hostname : '';
    } catch {
      host = '';
    }
    const defaultHost = new URL(info.baseUrl).hostname;
    ttsHostWarning.textContent = `地址与 ${info.short} 默认域名不同，请确认是兼容网关或代理。`;
    ttsHostWarning.hidden = !(host && host !== defaultHost);
  };

  const syncTtsProviderUi = () => {
    if (!keyProtocolHint) return;
    if (modelType !== 'tts') {
      keyToggle.hidden = false;
      if (keyBadge) keyBadge.hidden = true;
      noAuthInput.disabled = false;
      if (ttsNoAuthHint) ttsNoAuthHint.hidden = true;
      if (ttsHostWarning) ttsHostWarning.hidden = true;
      keyProtocolHint.textContent = '统一使用 Authorization: Bearer。';
      if (modelHint) modelHint.textContent = '转发给上游时使用的模型 ID。';
      return;
    }
    const provider = currentTtsProvider();
    const info = AI_TTS_PROVIDER_UI[provider] || null;
    const draft = typeConfigOf('tts');
    // TTS 资源隐藏小眼睛，避免通过“查看”把 Key 回显到页面。
    keyToggle.hidden = true;
    if (keyBadge) {
      keyBadge.hidden = false;
      keyBadge.textContent = ai.hasKey ? '已配置' : '未配置';
    }
    keyProtocolHint.textContent = ttsKeyHintForProvider(provider, draft);
    if (modelHint) {
      modelHint.textContent = info ? info.modelHint : '选择上游供应商后填写对应的模型名称。';
    }
    noAuthInput.disabled = info ? !info.noAuth : true;
    if (ttsNoAuthHint) {
      ttsNoAuthHint.hidden = !info || info.noAuth;
      ttsNoAuthHint.textContent = !info || info.noAuth
        ? ''
        : '火山引擎必须填写 API Key，已关闭「不需要鉴权」';
    }
    if (info && !info.noAuth && noAuthInput.checked) {
      noAuthInput.checked = false;
      syncNoAuthUi();
    }
    syncTtsHostWarning();
  };

  const applyTtsProviderChange = (nextProvider) => {
    const next = normalizeTtsProviderUi(nextProvider);
    // change 事件触发时 select 已是新值，必须和已保存草稿比较，否则永远提前返回。
    const previous = normalizeTtsProviderUi(typeConfigOf('tts')?.provider);
    if (!next || next === previous) return;
    const fieldsRoot = page.querySelector('#ai-tts-provider-fields');
    const current = fieldsRoot
      ? readTtsProviderForm(fieldsRoot, previous)
      : { draft: {}, auto: {} };
    captureTypeConfig();
    typeConfigDrafts.tts = switchTtsProviderDraft(typeConfigOf('tts'), next, current);
    const info = AI_TTS_PROVIDER_UI[next];
    endpoints = [
      {
        type: 'audio-speech',
        path: info.path,
        method: 'POST',
        configText: aiEndpointConfigText({ path: info.path, method: 'POST' }),
        lastAppliedType: 'audio-speech',
      },
    ];
    if (!baseUrlInput.value.trim() || baseUrlInput.dataset.ttsAuto === '1') {
      if (info.baseUrl) {
        baseUrlInput.value = info.baseUrl;
        baseUrlInput.dataset.ttsAuto = '1';
      } else {
        baseUrlInput.value = '';
        delete baseUrlInput.dataset.ttsAuto;
      }
    }
    renderTypeConfig();
    renderEndpoints();
    renderTypeSummary();
    syncTtsProviderUi();
    syncBaseHint();
    page.querySelector('#ai-tts-provider')?.focus();
  };

  page.querySelector('#ai-type-config')?.addEventListener('change', (event) => {
    if (!event.target.matches('#ai-tts-provider')) return;
    applyTtsProviderChange(event.target.value);
  });
  page.querySelector('#ai-type-config')?.addEventListener('click', (event) => {
    const resetVoice = event.target.closest('[data-tts-use-v3-voice]');
    if (!resetVoice || modelType !== 'tts') return;
    const fieldsRoot = page.querySelector('#ai-tts-provider-fields');
    const current = readTtsProviderForm(fieldsRoot, currentTtsProvider());
    typeConfigDrafts.tts = {
      ...typeConfigOf('tts'),
      ...current.draft,
      defaultVoice: AI_TTS_DEFAULTS.v3Voice,
    };
    renderTypeConfig();
    syncTtsProviderUi();
    page.querySelector('#ai-type-tts-default-voice')?.focus();
  });
  page.querySelector('#ai-type-config')?.addEventListener('input', (event) => {
    const field = event.target.closest('[data-tts-field]');
    if (field) delete field.dataset.ttsAuto;
  });

  baseUrlInput.addEventListener('input', () => {
    delete baseUrlInput.dataset.ttsAuto;
    syncTtsHostWarning();
  });

  const renderTypeConfig = () => {
    const root = page.querySelector('#ai-type-config');
    if (!root) return;
    const typeInfo = AI_MODEL_TYPE_UI[modelType];
    if (modelType === 'chat') {
      root.innerHTML = `
        <h3 id="ai-type-config-title">${typeInfo.label} 专属配置</h3>
        <p class="form-note">对话类型没有专属配置；可在预算与计费中设置 token 价格。</p>`;
      return;
    }

    // 1.34.1：chat 以外的类型统一按当前 modelType 声明一次 draft，
    // TTS 与 ASR/embedding/rerank/image/video/moderation 共用，避免非 TTS 分支
    // 在末尾 draft[field.key] 处引用未声明变量（生产 fun-asr 报 draft is not defined）。
    const draft = typeConfigOf(modelType);

    if (modelType === 'tts') {
      const provider = normalizeTtsProviderUi(draft.provider);
      const info = AI_TTS_PROVIDER_UI[provider] || null;
      root.innerHTML = `
        <h3 id="ai-type-config-title">「${typeInfo.label}」专属配置</h3>
        ${renderTtsResaveBanner(ai)}
        <div class="field tts-provider-field">
          <span>上游供应商</span>
          ${ttsProviderSelectHtml('ai-tts-provider', draft.provider, { dataTc: true })}
          <small class="form-error" data-tc-error="provider" role="alert" hidden></small>
          <small class="tts-provider-hint" id="ai-tts-provider-hint">${
            info ? info.hint : '请选择上游供应商后填写默认音色、格式与高级参数。'
          }</small>
        </div>
        ${
          info
            ? `<div class="ai-tts-provider-fields" id="ai-tts-provider-fields" data-tts-provider-fields="${provider}">
                ${ttsProviderFieldsHtml(provider, draft, {
                  prefix: 'ai-type-tts-',
                  advancedId: 'ai-tts-advanced',
                  dataTc: true,
                })}
              </div>`
            : '<p class="form-note">当前供应商缺失或不受支持；补全后保存即可恢复调用，在此之前公开请求返回 502。</p>'
        }`;
      return;
    }

    const fields = AI_TYPE_CONFIG_FIELDS[modelType] || [];
    const fieldHtml = (field) => {
      if (field.kind === 'number') {
        const value = field.value ?? '';
        return `
          <label class="field">
            <span>${field.label}</span>
            <input id="${field.id}" data-tc-key="${field.key}" data-tc-kind="number" inputmode="numeric" autocomplete="off" placeholder="${field.placeholder || ''}" value="${escapeHtml(String(value))}">
            <small class="form-error" data-tc-error="${field.key}" role="alert" hidden></small>
          </label>`;
      }
      if (field.kind === 'list') {
        const list = Array.isArray(field.value) ? field.value : [];
        return `
          <label class="field">
            <span>${field.label}</span>
            <input id="${field.id}" data-tc-key="${field.key}" data-tc-kind="list" autocomplete="off" placeholder="${field.placeholder || ''}" value="${escapeHtml(list.join(', '))}">
            <span class="ai-type-tag-list" data-tc-tags="${field.key}">${list
              .map((item) => `<span class="ai-type-tag">${escapeHtml(item)}</span>`)
              .join('')}</span>
            <small class="form-note">最多 100 项，每项 ≤64 字符。</small>
            <small class="form-error" data-tc-error="${field.key}" role="alert" hidden></small>
          </label>`;
      }
      if (field.kind === 'chips') {
        const list = Array.isArray(field.value) ? field.value : [];
        return `
          <div class="field">
            <span>${field.label}</span>
            <div class="cap-pill-row" data-tc-key="${field.key}">
              ${field.options
                .map(
                  (option) =>
                    `<button type="button" class="cap-pill ${list.includes(option) ? 'on' : ''}" data-tc-format="${option}" data-tc-key="${field.key}" aria-pressed="${list.includes(option)}">${list.includes(option) ? '✓ ' : ''}${option}</button>`
                )
                .join('')}
            </div>
            <small class="form-error" data-tc-error="${field.key}" role="alert" hidden></small>
          </div>`;
      }
      if (field.kind === 'switch') {
        return `
          <label class="switch-row">
            <input type="checkbox" id="${field.id}" data-tc-key="${field.key}" data-tc-kind="switch" ${field.value ? 'checked' : ''}>
            <span>${field.label}</span>
            ${field.hint ? `<small class="form-note">${field.hint}</small>` : ''}
          </label>`;
      }
      return '';
    };
    root.innerHTML = `
      <h3 id="ai-type-config-title">「${typeInfo.label}」专属配置</h3>
      <div class="ai-type-config-grid">${fields
        .map((field) =>
          fieldHtml({
            ...field,
            value: draft[field.key],
          })
        )
        .join('')}</div>`;
  };

  const renderTypeSummary = () => {
    const el = page.querySelector('#ai-type-summary');
    if (!el) return;
    const typeInfo = AI_MODEL_TYPE_UI[modelType];
    const sceneInfo = AI_SCENE_UI[typeInfo.scene];
    const endpointInfo = endpointInfoForModelType(modelType);
    const caps = capabilities.filter((item) => AI_MODEL_TYPE_UI[modelType].allowedCapabilities.includes(item));
    const multimodal = caps.some((item) => AI_MULTIMODAL_CAPABILITIES.includes(item));
    const isTts = modelType === 'tts';
    const ttsProvider = isTts ? currentTtsProvider() : '';
    const ttsInfo = isTts ? AI_TTS_PROVIDER_UI[ttsProvider] || null : null;
    el.innerHTML = `
      <div class="ai-type-summary-row"><span>聚合场景</span><strong>${sceneInfo.label}</strong></div>
      <div class="ai-type-summary-row"><span>${isTts ? '客户端入口' : '入站端点'}</span><code>${isTts ? '/v1/audio/speech' : endpointInfo.defaultPath}</code></div>
      ${
        isTts
          ? `<div class="ai-type-summary-row" aria-live="polite"><span>上游供应商</span><strong>${
              ttsInfo ? ttsInfo.label : '未选择'
            }</strong></div>
             <div class="ai-type-summary-row"><span>上游端点</span><code>${
               ttsInfo
                 ? escapeHtml(`${ttsInfo.short} · ${ttsProviderDisplayPath(ttsProvider)}`)
                 : '选择供应商后确定'
             }</code></div>`
          : ''
      }
      <div class="ai-type-summary-row"><span>计费单位</span><strong>${AI_TYPE_PRICING_LABELS[modelType]}</strong></div>
      <div class="ai-type-summary-row"><span>连接测试</span><strong>${AI_TYPE_TEST_LABELS[modelType]}</strong></div>
      <div class="ai-type-summary-row"><span>当前能力</span><span class="summary-badge ${multimodal ? 'on' : ''}">${multimodal ? '多模态' : '单模态'}</span> <span class="ai-type-summary-caps">${caps.map((key) => AI_CAPABILITY_LABELS[key] || key).join('、') || '未选择'}</span></div>`;
  };

  const renderTypePanel = () => {
    renderTypeCards();
    renderCapabilities();
    renderTypeConfig();
    renderTypeSummary();
    syncTtsProviderUi();
    page.querySelector('#ai-thinking-field')?.toggleAttribute('hidden', modelType !== 'chat');
  };

  const applyTypeStateFromAi = () => {
    modelType = normalizeAiModelTypeUi(ai.modelType);
    capabilities = Array.isArray(ai.capabilities)
      ? [...new Set(ai.capabilities.map((item) => String(item)))]
      : [];
    typeConfigDrafts[modelType] =
      ai.typeConfig && typeof ai.typeConfig === 'object' && !Array.isArray(ai.typeConfig)
        ? JSON.parse(JSON.stringify(ai.typeConfig))
        : {};
    const limits = ai.limits && typeof ai.limits === 'object' ? ai.limits : {};
    const contextInput = page.querySelector('#ai-limit-context-window');
    const outputInput = page.querySelector('#ai-limit-max-output-tokens');
    if (contextInput) {
      contextInput.value = Number.isFinite(Number(limits.contextWindow))
        ? String(limits.contextWindow)
        : '';
    }
    if (outputInput) {
      outputInput.value = Number.isFinite(Number(limits.maxOutputTokens))
        ? String(limits.maxOutputTokens)
        : '';
    }
    if (modelType === 'tts') {
      const provider = normalizeTtsProviderUi(ai.typeConfig?.provider);
      const storedPath = String(ai.endpoints?.[0]?.path || '').trim();
      const path = provider
        ? AI_TTS_PROVIDER_UI[provider].path
        : storedPath || AI_ENDPOINT_UI['audio-speech'].defaultPath;
      endpoints = [
        {
          type: 'audio-speech',
          path,
          method: 'POST',
          configText: aiEndpointConfigText({ path, method: 'POST' }),
          lastAppliedType: 'audio-speech',
        },
      ];
    }
    renderTypePanel();
  };

  const toggleCapability = (key) => {
    if (!AI_CAPABILITY_LABELS[key]) return;
    const allowed = AI_MODEL_TYPE_UI[modelType].allowedCapabilities;
    if (!allowed.includes(key) && capabilities.includes(key)) {
      capabilities = capabilities.filter((item) => item !== key);
    } else if (allowed.includes(key)) {
      capabilities = capabilities.includes(key)
        ? capabilities.filter((item) => item !== key)
        : [...capabilities, key];
    }
    renderCapabilities();
    renderTypeSummary();
  };

  const requestModelTypeChange = async (nextType) => {
    if (nextType === modelType) return;
    const previousType = modelType;
    captureTypeConfig();
    const nextInfo = AI_MODEL_TYPE_UI[nextType];
    const removedCaps = capabilities.filter((item) => !nextInfo.allowedCapabilities.includes(item));
    const badEndpoints = endpoints.filter((endpoint) => !endpointCompatibleWithType(nextType, endpoint));
    if (removedCaps.length || badEndpoints.length) {
      const endpointInfo = endpointInfoForModelType(nextType);
      const parts = [];
      if (badEndpoints.length) parts.push(`移除 ${badEndpoints.length} 个不兼容端点`);
      if (removedCaps.length) parts.push(`移除 ${removedCaps.length} 个不兼容能力`);
      const ok = await confirmDialog({
        title: '切换模型类型',
        message: `切换为「${nextInfo.label}」会${parts.join('和')}，并改用 ${endpointInfo.defaultPath}。已填写的类型配置会暂存，切回时可恢复。继续吗？`,
        confirmText: '切换类型',
      });
      if (!ok) {
        renderTypePanel();
        return;
      }
    }
    modelType = nextType;
    if (previousType === 'tts' && nextType !== 'tts') {
      // 切离 TTS 后旧的试听结果不再适用：隐藏结果区并释放音频。
      releaseTtsAudition({ clearSource: true });
      testResult.hidden = true;
      testResult.innerHTML = '';
    }
    capabilities = capabilities.filter((item) => nextInfo.allowedCapabilities.includes(item));
    endpoints = [defaultEndpointForType(nextType)];
    renderTypePanel();
    renderEndpoints();
    syncBaseHint();
    syncBillingForModelType();
  };

  const replaceEndpointsWithDefault = async () => {
    const endpointInfo = endpointInfoForModelType(modelType);
    const ok = await confirmDialog({
      title: '替换为推荐端点',
      message: `将移除不兼容端点，并改用 ${endpointInfo.defaultPath}（${endpointInfo.label}）。继续吗？`,
      confirmText: '替换端点',
    });
    if (!ok) return;
    endpoints = [defaultEndpointForType(modelType)];
    renderTypePanel();
    renderEndpoints();
    syncBaseHint();
  };

  page.querySelector('#ai-type-panel')?.addEventListener('click', (event) => {
    const typeCard = event.target.closest('[data-model-type]');
    if (typeCard) {
      void requestModelTypeChange(typeCard.dataset.modelType);
      return;
    }
    if (event.target.closest('[data-fix-endpoints]')) {
      void replaceEndpointsWithDefault();
      return;
    }
    const capPill = event.target.closest('[data-capability]');
    if (capPill) {
      toggleCapability(capPill.dataset.capability);
      return;
    }
    const formatChip = event.target.closest('[data-tc-format]');
    if (formatChip) {
      const key = formatChip.dataset.tcKey;
      const value = formatChip.dataset.tcFormat;
      const draft = typeConfigOf(modelType);
      const list = Array.isArray(draft[key]) ? [...draft[key]] : [];
      const index = list.indexOf(value);
      if (index >= 0) list.splice(index, 1);
      else list.push(value);
      draft[key] = list;
      formatChip.classList.toggle('on', index < 0);
      formatChip.setAttribute('aria-pressed', String(index < 0));
      formatChip.textContent = `${index < 0 ? '✓ ' : ''}${value}`;
    }
  });

  page.querySelector('#ai-type-panel')?.addEventListener('keydown', (event) => {
    const grid = page.querySelector('#ai-type-grid');
    if (!grid || !event.target.closest('[data-model-type]')) return;
    if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const index = AI_MODEL_TYPE_ORDER.indexOf(modelType);
    const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
    const next = AI_MODEL_TYPE_ORDER[(index + delta + AI_MODEL_TYPE_ORDER.length) % AI_MODEL_TYPE_ORDER.length];
    void requestModelTypeChange(next);
  });

  page.querySelector('#ai-type-config')?.addEventListener('input', (event) => {
    const input = event.target.closest('[data-tc-key]');
    if (!input || input.dataset.tcKind !== 'list') return;
    const tags = page.querySelector(`[data-tc-tags="${input.dataset.tcKey}"]`);
    if (!tags) return;
    tags.innerHTML = splitTypeList(input.value)
      .map((item) => `<span class="ai-type-tag">${escapeHtml(item)}</span>`)
      .join('');
  });
  page.querySelector('#ai-type-config')?.addEventListener('change', (event) => {
    if (event.target.closest('[data-tc-kind="switch"]')) captureTypeConfig();
  });

  /* 计费字段：模式互斥；切换只改显隐，不删除任何已填值。 */
  const billingModeInputs = [...page.querySelectorAll('input[name="ai-billing-mode"]')];
  const billingModeGrid = page.querySelector('.billing-mode-grid');
  const billingModeNoteEl = page.querySelector('#ai-billing-mode-note');
  const billingRequestGroup = page.querySelector('[data-billing-modes]');
  const billingRequestHeading = page.querySelector('#ai-billing-request-heading');
  const billingRequestLabel = page.querySelector('#ai-price-request-label');
  const billingRequestHint = page.querySelector('#ai-price-request-hint');
  const billingRequestNote = page.querySelector('#ai-billing-request-note');
  const expressionPanel = page.querySelector('[data-mode-panel="expression"]');
  const expressionInput = page.querySelector('#ai-pricing-expression');
  const expressionCounterEl = page.querySelector('#ai-expression-counter');
  const expressionErrorEl = page.querySelector('#ai-expression-error');
  const expressionHelpEl = page.querySelector('#ai-expression-help');
  const expressionOffHint = page.querySelector('#ai-expression-off-hint');
  const holidayExpressionHint = page.querySelector('#ai-expression-holiday-hint');
  const perUnitPanel = page.querySelector('[data-mode-panel="per_unit"]');
  const billingUnitSelect = page.querySelector('#ai-billing-unit');
  const billingUnitSizeSuffix = page.querySelector('#ai-billing-unit-size-suffix');
  const billingUnitExampleEl = page.querySelector('#ai-billing-unit-example');
  const billingUnitTypesEl = page.querySelector('#ai-billing-unit-types');
  const billingUnitVideoHint = page.querySelector('#ai-billing-unit-video-hint');
  const billingUnitRequestHint = page.querySelector('#ai-billing-unit-request-hint');
  const billingUnitInputs = {
    unitSize: page.querySelector('#ai-billing-unit-size'),
    unitPrice: page.querySelector('#ai-billing-unit-price'),
    unitMultiplier: page.querySelector('#ai-billing-unit-multiplier'),
  };
  const billingUnitErrors = {
    unit: page.querySelector('#ai-billing-unit-error'),
    unitSize: page.querySelector('#ai-billing-unit-size-error'),
    unitPrice: page.querySelector('#ai-billing-unit-price-error'),
    unitMultiplier: page.querySelector('#ai-billing-unit-multiplier-error'),
  };
  const billingUnitSpecs = {
    unitSize: { label: '单位数量', noun: '单位数量', max: 1_000_000_000, decimals: 0, fallback: null, integer: true },
    unitPrice: { label: '单价', noun: '单价', max: 1_000_000, decimals: 6, fallback: 0 },
    unitMultiplier: { label: '统一倍率', noun: '倍率', max: 100, decimals: 4, fallback: 1 },
  };
  const unitFieldInput = (key) => (key === 'unit' ? billingUnitSelect : billingUnitInputs[key]);
  const unitFieldError = (key) => billingUnitErrors[key];
  const trialInputs = {
    input: page.querySelector('#ai-trial-input'),
    output: page.querySelector('#ai-trial-output'),
    cacheRead: page.querySelector('#ai-trial-cache-read'),
    cacheWrite: page.querySelector('#ai-trial-cache-write'),
  };
  const trialTimeInput = page.querySelector('#ai-trial-time');
  const trialPresetSelect = page.querySelector('#ai-trial-time-preset');
  const trialRunBtn = page.querySelector('#ai-trial-run');
  const trialResultEl = page.querySelector('#ai-trial-result');
  const BILLING_MODES = new Set(['usage', 'per_request', 'per_unit', 'expression']);
  const BILLING_MODE_LABELS = { usage: '按量', per_request: '按次', per_unit: '按单位', expression: '表达式' };
  const EXPRESSION_MAX_CHARS = 2000;
  let billingUnitSizeTouched = false;

  async function loadHolidayExpressionHint() {
    if (!holidayExpressionHint) return;
    try {
      const data = await api.aiHolidays();
      if (!holidayExpressionHint.isConnected) return;
      const currentYear = new Date(Date.now() + 8 * 3600_000).getUTCFullYear();
      const rows = (data?.remote?.years || [])
        .filter((row) => row.year >= currentYear && row.year <= currentYear + 2)
        .sort((a, b) => a.year - b.year);
      if (!rows.length) {
        holidayExpressionHint.textContent = '节假日：数据读取失败';
        return;
      }
      const parts = rows.map((row) => {
        const label =
          row.source === 'manual'
            ? '手动覆盖'
            : row.source === 'remote'
              ? '远程'
              : row.source === 'builtin'
                ? '内置'
                : '未获取';
        return `${row.year} ${label}`;
      });
      const current = rows.find((row) => row.year === currentYear);
      const missing = current && !['manual', 'remote', 'builtin'].includes(current.source);
      holidayExpressionHint.className = missing
        ? 'form-note holiday-expression-hint'
        : 'billing-hint holiday-expression-hint';
      holidayExpressionHint.innerHTML = `节假日：${escapeHtml(parts.join(' · '))}${
        missing ? '；当前年份节假日数据未获取，将按周一至周五判定。' : ''
      } <button type="button" class="link-btn" id="ai-holiday-settings-link">去设置</button>`;
      holidayExpressionHint
        .querySelector('#ai-holiday-settings-link')
        ?.addEventListener('click', () => {
          state.settingsFocus = 'holiday';
          go('#/settings');
        });
    } catch (err) {
      if (err.status === 401 || !holidayExpressionHint.isConnected) return;
      holidayExpressionHint.textContent = '节假日：数据读取失败';
    }
  }

  void loadHolidayExpressionHint();

  const EXPRESSION_EXAMPLES = {
    peak: 'weekday >= 1 && weekday <= 5 && !holiday && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18)) ? tier("peak", p * 2 + c * 8 + cr * 0.04) : tier("offpeak", p * 1 + c * 4 + cr * 0.02)',
    length: 'len <= 32000 ? tier("short", fixed(0.01)) : tier("long", fixed(0.05))',
    base: 'fixed(0.01) + p * 2 + c * 8 + cr * 0.04 + cc * 2',
    holiday: 'holiday ? tier("holiday", p * 1 + c * 4 + cr * 0.02) : tier("normal", p * 2 + c * 8 + cr * 0.04)',
  };
  let billingMode = 'usage';
  let billingModeUnknown = false;
  let expressionError = null;
  let trialSeq = 0;
  let trialResult = null;
  let trialStale = false;

  const billingDisplayValue = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? String(n) : String(fallback);
  };
  const currentBillingMode = () => {
    const checked = billingModeInputs.find((input) => input.checked);
    return checked ? checked.value : 'usage';
  };
  const billingModeLabel = (mode) => BILLING_MODE_LABELS[mode] || '按量';
  const currentBillingUnit = () =>
    billingUnitSelect?.value || aiDefaultUnitForModelTypeUi(modelType);
  const unitDefaultSize = (unit = currentBillingUnit()) => aiUnitInfo(unit)?.defaultSize || 1;
  const formatUnitPriceText = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return '0.00';
    return n.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  };
  const syncUnitOptions = (type = modelType) => {
    if (!billingUnitSelect) return;
    const units = aiUnitsForModelTypeUi(type);
    if (!units.length) {
      billingUnitSelect.innerHTML = '';
      return;
    }
    const previous = billingUnitSelect.value;
    const next = units.includes(previous) ? previous : units[0];
    billingUnitSelect.innerHTML = aiUnitOptionsHtml(type, next);
    billingUnitSelect.value = next;
    const info = aiUnitInfo(next);
    if (billingUnitSizeSuffix) billingUnitSizeSuffix.textContent = info?.short || '';
    if (billingUnitTypesEl) {
      billingUnitTypesEl.textContent = `该类型可用单位：${units
        .map((unit) => aiUnitInfo(unit).label)
        .join('、')}。`;
    }
    if (billingUnitVideoHint) billingUnitVideoHint.hidden = type !== 'video';
    if (billingUnitRequestHint) billingUnitRequestHint.hidden = next !== 'requests';
  };
  const updateUnitExample = () => {
    if (!billingUnitExampleEl) return;
    const unit = currentBillingUnit();
    const sizeText = billingUnitInputs.unitSize?.value.trim() || '';
    const priceText = billingUnitInputs.unitPrice?.value.trim() || '';
    const size = sizeText ? Number(sizeText) : unitDefaultSize(unit);
    const price = priceText ? Number(priceText) : 0;
    const label = formatBillingUnitLabel(size, unit);
    if (!label) {
      billingUnitExampleEl.textContent = '填写单位数量与单价后显示示例';
      return;
    }
    billingUnitExampleEl.textContent = `¥${formatUnitPriceText(price)} / ${label}${
      Number(price) === 0 ? '（免费）' : ''
    }`;
  };
  const updateBillingUnitPanel = () => {
    syncUnitOptions(modelType);
    updateUnitExample();
  };
  const formatPreviewCost = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    if (n === 0) return '¥0.00';
    if (n > 0 && n < 0.000001) return '<¥0.000001';
    return `¥${n.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
  };
  const beijingTimeValue = () => {
    const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
    const pad = (value) => String(value).padStart(2, '0');
    return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(
      shifted.getUTCDate()
    )} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
  };

  const applyBillingValues = (pricing = {}) => {
    const perUnitAvailable = modelType !== 'chat';
    let validMode = BILLING_MODES.has(pricing.mode) ? pricing.mode : 'usage';
    billingModeUnknown =
      pricing.modeUnknown === true ||
      (pricing.mode !== undefined && pricing.mode !== null && !BILLING_MODES.has(pricing.mode));
    if (!perUnitAvailable && validMode === 'per_unit') validMode = 'usage';
    // 非对话模型新建 / 未启用计费时默认按单位；已配置的其他模式保持原样。
    if (
      perUnitAvailable &&
      pricing.configured !== true &&
      !billingModeUnknown &&
      validMode === 'usage'
    ) {
      validMode = 'per_unit';
    }
    billingMode = validMode;
    for (const input of billingModeInputs) input.checked = input.value === validMode;
    billingEnabledInput.checked = Boolean(pricing.configured);
    billingInputs.inputPrice.value = billingDisplayValue(pricing.input ?? 0, 0);
    billingInputs.outputPrice.value = billingDisplayValue(pricing.output ?? 0, 0);
    billingInputs.cacheWritePrice.value = billingDisplayValue(pricing.cacheWrite ?? 0, 0);
    billingInputs.cacheReadPrice.value = billingDisplayValue(pricing.cacheRead ?? 0, 0);
    billingInputs.requestPrice.value = billingDisplayValue(pricing.request ?? 0, 0);
    billingInputs.multiplier.value = billingDisplayValue(pricing.multiplier ?? 1, 1);
    const units = aiUnitsForModelTypeUi(modelType);
    const unit = units.includes(pricing.unit) ? pricing.unit : units[0] || '';
    if (billingUnitSelect) {
      billingUnitSelect.innerHTML = aiUnitOptionsHtml(modelType, unit);
      billingUnitSelect.value = unit;
    }
    const unitSize = Number(pricing.unitSize);
    billingUnitInputs.unitSize.value =
      Number.isSafeInteger(unitSize) && unitSize > 0 ? String(unitSize) : String(unitDefaultSize(unit));
    billingUnitInputs.unitPrice.value = billingDisplayValue(pricing.unitPrice ?? 0, 0);
    billingUnitInputs.unitMultiplier.value = billingDisplayValue(pricing.multiplier ?? 1, 1);
    billingUnitSizeTouched = false;
    expressionInput.value = typeof pricing.expression === 'string' ? pricing.expression : '';
    expressionError = null;
    trialResult = null;
    trialStale = false;
    if (!trialTimeInput.value.trim()) trialTimeInput.value = beijingTimeValue();
    updateExpressionCounter();
    clearExpressionError();
    updateBillingUnitPanel();
    renderTrialResult();
  };

  const parseBillingValue = (input, spec) => {
    const text = input.value.trim();
    if (!text) return { value: spec.fallback };
    if (/[eE]/.test(text)) return { error: `${spec.noun}不支持科学计数法` };
    const noun = spec.noun;
    if (/^-/.test(text)) return { error: `${noun}不能为负数` };
    if (spec.integer) {
      if (!/^\d+$/.test(text)) return { error: `${noun}请输入非负整数` };
      const value = Number(text);
      if (!Number.isSafeInteger(value) || value < 1) {
        return { error: `${noun}必须是大于 0 的整数` };
      }
      if (value > spec.max) {
        return { error: `${noun}不能超过 ${spec.max.toLocaleString('en-US')}` };
      }
      return { value };
    }
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
      return { error: `${noun}请输入半角数字，例如 2 或 0.5` };
    }
    const value = Number(text);
    if (!Number.isFinite(value)) {
      return { error: `${noun}请输入半角数字，例如 2 或 0.5` };
    }
    if (value > spec.max) {
      return { error: `${noun}不能超过 ${spec.max.toLocaleString('en-US')}` };
    }
    const fraction = text.includes('.') ? text.split('.')[1] : '';
    if (fraction.replace(/0+$/, '').length > spec.decimals) {
      return { error: `${noun}最多 ${spec.decimals} 位小数` };
    }
    return { value };
  };

  const parseBillingField = (key) => parseBillingValue(billingInputs[key], billingSpecs[key]);
  const parseUnitField = (key) => {
    if (key === 'unitSize' && !billingUnitInputs.unitSize.value.trim()) {
      return { value: unitDefaultSize() };
    }
    return parseBillingValue(billingUnitInputs[key], billingUnitSpecs[key]);
  };

  const showFieldError = (key, message) => {
    const input = billingInputs[key] || unitFieldInput(key);
    const errorEl = billingErrors[key] || unitFieldError(key);
    if (!input || !errorEl) return;
    errorEl.hidden = !message;
    errorEl.textContent = message || '';
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
  };
  const showBillingFieldError = (key, message) => showFieldError(key, message);
  const clearBillingTopError = () => {
    billingErrorEl.hidden = true;
    billingErrorEl.textContent = '';
  };
  const clearBillingErrors = () => {
    clearBillingTopError();
    for (const key of Object.keys(billingInputs)) showBillingFieldError(key, '');
    for (const key of Object.keys(billingUnitErrors)) showBillingFieldError(key, '');
    clearExpressionError();
  };
  const validateBillingField = (key) => {
    const result = parseBillingField(key);
    showBillingFieldError(key, result.error || '');
    return result.error || '';
  };
  const validateUnitField = (key) => {
    if (key === 'unit') {
      const message = aiBillingUnitCompatibleUi(modelType, billingUnitSelect?.value)
        ? ''
        : '计费单位与模型类型不兼容';
      showBillingFieldError('unit', message);
      return message;
    }
    const result = parseUnitField(key);
    showBillingFieldError(key, result.error || '');
    return result.error || '';
  };
  const activeBillingKeys = (mode = currentBillingMode()) => {
    if (mode === 'usage') return Object.keys(billingInputs);
    if (mode === 'per_request') return ['requestPrice'];
    return [];
  };

  const updateExpressionCounter = () => {
    const length = Array.from(expressionInput.value).length;
    expressionCounterEl.textContent = `${length.toLocaleString('en-US')} / ${EXPRESSION_MAX_CHARS.toLocaleString('en-US')}`;
    expressionCounterEl.classList.toggle('over', length > EXPRESSION_MAX_CHARS);
  };

  const codePointOffsetToUtf16 = (text, index) =>
    Array.from(text).slice(0, Math.max(0, index)).join('').length;

  const clearExpressionError = () => {
    expressionError = null;
    expressionErrorEl.hidden = true;
    expressionErrorEl.innerHTML = '';
    expressionInput.setAttribute('aria-invalid', 'false');
  };

  const applyExpressionError = (error, { focus = false } = {}) => {
    if (!error || !error.message) return clearExpressionError();
    expressionError = {
      message: String(error.message),
      index: Number(error.index) || 0,
      length: Math.max(1, Number(error.length) || 1),
    };
    const chars = Array.from(expressionInput.value);
    const total = chars.length;
    const index = Math.min(Math.max(0, expressionError.index), Math.max(0, total - 1));
    const length = Math.max(1, Math.min(expressionError.length, Math.max(1, total - index)));
    const beforeText = chars.slice(0, index).join('');
    const line = (beforeText.match(/\n/g) || []).length + 1;
    const lineStart = beforeText.lastIndexOf('\n') + 1;
    const column = Array.from(beforeText.slice(lineStart)).length + 1;
    const before = chars.slice(Math.max(0, index - 30), index).join('');
    const bad = chars.slice(index, index + length).join('');
    const after = chars.slice(index + length, index + length + 30).join('');
    expressionErrorEl.innerHTML = `
      <p class="billing-expression-error-head">
        <span class="billing-expression-error-icon">${icon('alert', 14)}</span>
        <strong>${escapeHtml(expressionError.message)}</strong>
        <span class="billing-expression-error-loc">第 ${line} 行第 ${column} 列</span>
      </p>
      <pre class="billing-expression-snippet">${before ? '…' : ''}${escapeHtml(before)}<mark>${escapeHtml(
        bad || ' '
      )}</mark>${escapeHtml(after)}${after ? '…' : ''}</pre>`;
    expressionErrorEl.hidden = false;
    expressionInput.setAttribute('aria-invalid', 'true');
    billingErrorEl.hidden = false;
    billingErrorEl.textContent = `${expressionError.message}（第 ${line} 行第 ${column} 列）`;
    if (focus) {
      const offset = codePointOffsetToUtf16(expressionInput.value, index);
      const end = codePointOffsetToUtf16(expressionInput.value, index + length);
      expressionInput.scrollIntoView({ block: 'center' });
      expressionInput.focus();
      expressionInput.setSelectionRange(offset, end);
    }
  };

  const syncBillingMode = () => {
    billingMode = currentBillingMode();
    for (const panel of page.querySelectorAll('[data-mode-panel]')) {
      panel.hidden = panel.dataset.modePanel !== billingMode;
    }
    const requestVisible = billingMode === 'usage' || billingMode === 'per_request';
    billingRequestGroup.hidden = !requestVisible;
    const usageMode = billingMode === 'usage';
    billingRequestHeading.textContent = usageMode
      ? '每次请求附加费（元/次）'
      : '每次请求价格（元/次）';
    billingRequestLabel.textContent = usageMode ? '每次请求附加费' : '每次请求价格';
    billingRequestHint.textContent = usageMode
      ? '可选；0 或留空表示不收。与 token 费相加后只乘一次倍率。'
      : '只对成功完成的推理请求收费；不乘统一倍率。0 表示免费，不是未配置。';
    billingRequestNote.textContent = usageMode
      ? '按量模式：请求附加费与 token 费相加后只乘一次倍率。'
      : '按次模式：只收取每次请求价格，不叠加 token 费用与倍率。';
    billingModeNoteEl.textContent = billingModeUnknown
      ? '计费方式未知，已按按量显示；保存后会写入当前选择。'
      : billingMode === 'per_unit'
        ? '按单位只对成功响应（2xx）计量；4xx/5xx 不计入用量与费用。'
        : '切换计费方式只改变参与计算的字段，已填价格与表达式都会保留。';
    expressionOffHint.hidden = billingEnabledInput.checked || billingMode !== 'expression';
    for (const key of Object.keys(billingInputs)) {
      billingInputs[key].disabled = !billingEnabledInput.checked;
      const group = billingInputs[key].closest('.billing-group') || billingInputs[key].closest('.billing-mode-panel');
      if (group) group.classList.toggle('is-off', !billingEnabledInput.checked);
    }
    if (billingUnitSelect) billingUnitSelect.disabled = !billingEnabledInput.checked;
    for (const input of Object.values(billingUnitInputs)) {
      input.disabled = !billingEnabledInput.checked;
    }
    perUnitPanel?.classList.toggle('is-off', !billingEnabledInput.checked);
    updateBillingUnitPanel();
    expressionInput.disabled = false;
    for (const input of Object.values(trialInputs)) input.disabled = false;
    trialTimeInput.disabled = false;
    trialPresetSelect.disabled = false;
    trialRunBtn.disabled = !expressionInput.value.trim();
    trialRunBtn.setAttribute('aria-disabled', expressionInput.value.trim() ? 'false' : 'true');
    trialRunBtn.title = expressionInput.value.trim() ? '' : '请先填写表达式';
    updateBillingState();
  };

  const updateBillingState = () => {
    if (!billingEnabledInput.checked) {
      billingStateEl.className = 'billing-state off';
      billingStateEl.textContent = '未启用 · AI 消耗显示「未配置」';
      return;
    }
    const mode = currentBillingMode();
    if (mode === 'per_unit') {
      const unit = currentBillingUnit();
      const sizeResult = parseUnitField('unitSize');
      const priceResult = parseUnitField('unitPrice');
      const multiplierResult = parseUnitField('unitMultiplier');
      let errorText = '';
      if (!aiBillingUnitCompatibleUi(modelType, unit)) errorText = '请先选择兼容的计费单位';
      else if (sizeResult.error) errorText = '请先修正单位数量';
      else if (priceResult.error) errorText = '请先修正单价';
      else if (multiplierResult.error) errorText = '请先修正统一倍率';
      if (errorText) {
        billingStateEl.className = 'billing-state danger';
        billingStateEl.textContent = `已启用 · 按单位 · ${errorText}`;
        return;
      }
      const label = formatBillingUnitLabel(sizeResult.value, unit);
      if (Number(priceResult.value) === 0) {
        billingStateEl.className = 'billing-state success';
        billingStateEl.textContent = `已启用 · 按单位 · ¥0.00 / ${label}（免费）`;
      } else if (Number(multiplierResult.value) === 0) {
        billingStateEl.className = 'billing-state muted';
        billingStateEl.textContent = '已启用 · 按单位 · 倍率为 0，预估费用恒为 ¥0.00';
      } else {
        billingStateEl.className = 'billing-state success';
        billingStateEl.textContent = `已启用 · 按单位 · ¥${formatUnitPriceText(
          priceResult.value
        )} / ${label}`;
      }
      return;
    }
    if (mode === 'expression') {
      if (!expressionInput.value.trim()) {
        billingStateEl.className = 'billing-state muted';
        billingStateEl.textContent = '已启用 · 表达式 · 请先填写表达式';
        return;
      }
      if (expressionError) {
        billingStateEl.className = 'billing-state danger';
        billingStateEl.textContent = '已启用 · 表达式 · 试算失败，请修正';
        return;
      }
      if (trialResult && !trialStale) {
        billingStateEl.className = 'billing-state success';
        billingStateEl.textContent = `已启用 · 表达式 · 试算 ${formatPreviewCost(trialResult.cost)}/次`;
        return;
      }
      billingStateEl.className = 'billing-state muted';
      billingStateEl.textContent = trialStale
        ? '已启用 · 表达式 · 配置已变更，请重新试算'
        : '已启用 · 表达式 · 请先试算确认';
      return;
    }
    let hasError = false;
    let allZero = true;
    let multiplier = 1;
    if (mode === 'per_request') {
      const result = parseBillingField('requestPrice');
      if (result.error) hasError = true;
      if (result.value !== 0) allZero = false;
    } else {
      for (const key of Object.keys(billingInputs)) {
        const result = parseBillingField(key);
        if (result.error) {
          hasError = true;
          continue;
        }
        if (key === 'multiplier') multiplier = result.value;
        else if (result.value !== 0) allZero = false;
      }
    }
    if (hasError) {
      billingStateEl.className = 'billing-state danger';
      billingStateEl.textContent = '已启用 · 输入有误，保存前请修正';
      return;
    }
    if (mode === 'per_request') {
      if (allZero) {
        billingStateEl.className = 'billing-state success';
        billingStateEl.textContent = '已启用 · 按次 · 免费（¥0.00）';
      } else {
        billingStateEl.className = 'billing-state success';
        billingStateEl.textContent = `已启用 · 按次 · 每次 ${formatPreviewCost(
          parseBillingField('requestPrice').value
        )}`;
      }
      return;
    }
    if (allZero) {
      billingStateEl.className = 'billing-state success';
      billingStateEl.textContent = '已启用 · 按量 · 免费（¥0.00）';
    } else if (multiplier === 0) {
      billingStateEl.className = 'billing-state muted';
      billingStateEl.textContent = '已启用 · 按量 · 倍率为 0，预估费用恒为 ¥0.00';
    } else {
      billingStateEl.className = 'billing-state success';
      billingStateEl.textContent = '已启用 · 按量 · 预估费用按当前价格回算';
    }
  };

  const syncBillingDisabled = () => {
    syncBillingMode();
    updateBillingState();
  };

  const validateBilling = () => {
    for (const key of Object.keys(billingInputs)) showBillingFieldError(key, '');
    for (const key of Object.keys(billingUnitErrors)) showBillingFieldError(key, '');
    clearExpressionError();
    const mode = currentBillingMode();
    if (mode === 'per_unit') {
      let firstError = '';
      let firstKey = '';
      for (const key of ['unit', 'unitSize', 'unitPrice', 'unitMultiplier']) {
        const message = validateUnitField(key);
        if (message && !firstError) {
          firstError = message;
          firstKey = key;
        }
      }
      if (firstError) {
        const input = unitFieldInput(firstKey);
        if (input) {
          input.scrollIntoView({ block: 'center' });
          input.focus();
        }
        billingErrorEl.hidden = false;
        billingErrorEl.textContent = firstError;
        updateBillingState();
      }
      return firstError;
    }
    if (mode === 'expression') {
      const text = expressionInput.value.trim();
      const length = Array.from(text).length;
      if (length > EXPRESSION_MAX_CHARS) {
        applyExpressionError({
          message: '表达式不能超过 2,000 个字符',
          index: EXPRESSION_MAX_CHARS,
          length: 1,
        }, { focus: true });
        updateBillingState();
        return '表达式不能超过 2,000 个字符';
      }
      if (billingEnabledInput.checked && !text) {
        const message = '表达式计费模式启用后必须填写表达式';
        billingErrorEl.hidden = false;
        billingErrorEl.textContent = message;
        expressionInput.scrollIntoView({ block: 'center' });
        expressionInput.focus();
        updateBillingState();
        return message;
      }
      return '';
    }
    let firstError = '';
    let firstKey = '';
    for (const key of activeBillingKeys(mode)) {
      const message = validateBillingField(key);
      if (message && !firstError) {
        firstError = message;
        firstKey = key;
      }
    }
    if (firstError) {
      const input = billingInputs[firstKey];
      if (input) {
        input.scrollIntoView({ block: 'center' });
        input.focus();
      }
    }
    return firstError;
  };

  const formatTrialNumber = (value, digits = 6) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return String(Number(n.toFixed(digits)));
  };

  const renderTrialResult = (data = trialResult) => {
    if (!data) {
      trialResultEl.hidden = true;
      trialResultEl.innerHTML = '';
      return;
    }
    trialResultEl.hidden = false;
    const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const variables = data.variables || {};
    const warnings = Array.isArray(data.warnings) ? data.warnings : [];
    const tierText = data.tier ? `档位 ${escapeHtml(data.tier)}` : '档位 —（表达式未调用 tier）';
    trialResultEl.innerHTML = `
      <div class="billing-trial-cost-row">
        <strong class="billing-trial-cost">${escapeHtml(formatPreviewCost(data.cost))} / 次</strong>
        <span class="billing-trial-tier">${tierText}</span>
      </div>
      <p class="billing-trial-meta">北京时间 ${escapeHtml(data.time || '—')}（${
        weekdayNames[Number(data.weekday)] || '—'
      }）</p>
      <div class="billing-trial-chips">
        <span class="billing-trial-chip ${data.holiday ? 'warn' : ''}">节假日 ${data.holiday ? '是' : '否'}</span>
        <span class="billing-trial-chip">工作日 ${data.workday ? '是' : '否'}</span>
      </div>
      <p class="billing-trial-vars">p=${formatTrialNumber(variables.p)} c=${formatTrialNumber(
        variables.c
      )} cr=${formatTrialNumber(variables.cr)} cc=${formatTrialNumber(variables.cc)} len=${Number(
        variables.len
      ) || 0}</p>
      ${
        warnings.length
          ? `<ul class="billing-trial-warnings">${warnings
              .map((item) => `<li>${icon('alert', 13)}<span>${escapeHtml(item)}</span></li>`)
              .join('')}</ul>`
          : ''
      }`;
  };

  const parseTrialToken = (key) => {
    const text = trialInputs[key].value.trim();
    if (!text) return { value: 0 };
    if (!/^\d+$/.test(text)) return { error: '样例 token 请输入非负整数' };
    const value = Number(text);
    if (!Number.isSafeInteger(value) || value > 1_000_000_000_000) {
      return { error: '样例 token 请输入不超过 1,000,000,000,000 的非负整数' };
    }
    return { value };
  };

  const runPricingPreview = async () => {
    const expression = expressionInput.value.trim();
    if (!expression) {
      trialRunBtn.disabled = true;
      return;
    }
    const usage = {};
    for (const [key, input] of Object.entries(trialInputs)) {
      const result = parseTrialToken(key);
      if (result.error) {
        trialResult = null;
        trialResultEl.hidden = false;
        trialResultEl.innerHTML = `<p class="form-error">${escapeHtml(result.error)}</p>`;
        input.focus();
        return;
      }
      usage[key] = result.value;
    }
    const seq = ++trialSeq;
    trialRunBtn.disabled = true;
    const label = trialRunBtn.querySelector('span');
    if (label) label.textContent = '试算中…';
    trialResultEl.hidden = false;
    trialResultEl.innerHTML = '<p class="billing-trial-loading">正在试算…</p>';
    try {
      const data = await api.previewAiPricing({
        expression,
        usage,
        time: trialTimeInput.value.trim() || undefined,
      });
      if (seq !== trialSeq) return;
      trialResult = data;
      trialStale = false;
      clearBillingTopError();
      clearExpressionError();
      renderTrialResult(data);
      updateBillingState();
    } catch (err) {
      if (seq !== trialSeq) return;
      if (err.status === 401) return handleSessionExpired();
      const payload = err.data && err.data.error ? err.data.error : null;
      if (err.status === 400 && payload && payload.code === 'invalid_expression') {
        applyExpressionError(payload, { focus: true });
        trialResult = null;
        trialResultEl.hidden = false;
        trialResultEl.innerHTML = '<p class="form-error">试算失败，请按上方提示修正表达式。</p>';
      } else if (err.status === 400 && payload) {
        trialResult = null;
        trialResultEl.hidden = false;
        trialResultEl.innerHTML = `<p class="form-error">${escapeHtml(payload.message || '试算失败，请检查输入')}</p>`;
      } else {
        trialResultEl.hidden = false;
        trialResultEl.innerHTML = '<p class="form-error">试算失败，请稍后重试</p>';
      }
      updateBillingState();
    } finally {
      if (label) label.textContent = '试算';
      trialRunBtn.disabled = !expressionInput.value.trim();
    }
  };

  if (expressionHelpEl) {
    expressionHelpEl.open = !window.matchMedia('(max-width: 639px)').matches;
  }
  applyBillingValues(ai.pricing || {});
  syncBillingDisabled();

  const budgetPanel = mountAiBudgetPanel(page.querySelector('#ai-budget-panel'), {
    resource,
    ai,
    onChange: () => updateSaveUi(),
    onSessionExpired: () => handleSessionExpired(),
  });

  /* token 预算只对 token 语义生效；非 token 单位隐藏输入但保留已保存值。 */
  const syncBudgetTokenVisibility = () => {
    const effectiveUnit =
      currentBillingMode() === 'per_unit'
        ? currentBillingUnit()
        : aiDefaultUnitForModelTypeUi(modelType);
    const tokenBudget = tokenBudgetAppliesToModel(modelType, {
      configured: billingEnabledInput.checked,
      mode: currentBillingMode(),
      unit: effectiveUnit,
    });
    budgetPanel.setTokenBudget(tokenBudget, budgetUnitLabel(effectiveUnit));
  };
  syncBudgetTokenVisibility();

  /* 类型切换：按单位模式只对非对话开放；切回 chat 时回退按量并提示。 */
  const syncBillingForModelType = () => {
    if (!billingModeGrid) return;
    let perUnitInput = page.querySelector('input[name="ai-billing-mode"][value="per_unit"]');
    if (modelType === 'chat') {
      if (perUnitInput) {
        perUnitInput.closest('.billing-mode-option')?.remove();
        const index = billingModeInputs.indexOf(perUnitInput);
        if (index >= 0) billingModeInputs.splice(index, 1);
        perUnitInput = null;
      }
      if (currentBillingMode() === 'per_unit') {
        const usage = billingModeInputs.find((input) => input.value === 'usage');
        if (usage) usage.checked = true;
        billingMode = 'usage';
        billingModeNoteEl.textContent =
          '按单位计费与对话类型不兼容，已切回按量；单位价格保留但不生效。';
      }
    } else {
      if (!perUnitInput) {
        billingModeGrid.insertAdjacentHTML('afterbegin', perUnitModeOptionMarkup);
        perUnitInput = page.querySelector('input[name="ai-billing-mode"][value="per_unit"]');
        if (perUnitInput) {
          billingModeInputs.push(perUnitInput);
          perUnitInput.addEventListener('change', handleBillingModeChange);
        }
      }
      if (!billingEnabledInput.checked && !billingModeUnknown && currentBillingMode() === 'usage') {
        if (perUnitInput) perUnitInput.checked = true;
      }
    }
    const priorUnit = billingUnitSelect?.value;
    syncUnitOptions(modelType);
    if (billingUnitSelect?.value !== priorUnit && !billingUnitSizeTouched) {
      billingUnitInputs.unitSize.value = String(unitDefaultSize());
    }
    syncBillingDisabled();
    syncBudgetTokenVisibility();
  };

  const syncBaseHint = () => {
    if (modelType === 'tts') {
      const info = AI_TTS_PROVIDER_UI[currentTtsProvider()] || null;
      // 迁移失败资源可能没有 provider：读取 info 前必须判空，页面不能抛
      // TypeError 导致用户无法补全并保存。
      baseUrlInput.placeholder = info?.baseUrl || 'https://my-resource.openai.azure.com';
      baseHint.textContent = info?.baseHint || '请选择上游供应商后填写接口地址。';
      syncTtsHostWarning();
      return;
    }
    const { placeholder, hint } = aiEndpointBaseHints(endpoints);
    baseUrlInput.placeholder = placeholder;
    baseHint.textContent = hint;
  };

  const refreshEndpointErrors = (row, index) => {
    if (!endpoints[index] || !row) return;
    applyAiEndpointRowErrors(row, aiEndpointRowErrors(endpoints, index, modelType));
  };

  // 内置类型可直接点选，自定义类型始终可选，不必先补齐四个内置类型。
  const renderAddMenu = () => {
    endpointAddMenuEl.innerHTML = aiEndpointAddMenuHtml(endpoints);
  };

  // 重复类型是行与行之间的关系，修改任意一行的类型后要刷新全部行。
  const refreshAllEndpointErrors = () => {
    endpointListEl.querySelectorAll('[data-endpoint-index]').forEach((row) => {
      refreshEndpointErrors(row, Number(row.dataset.endpointIndex));
    });
    renderAddMenu();
  };

  const renderEndpoints = () => {
    const locked = modelType !== 'chat';
    const isTts = modelType === 'tts';
    const ttsPath = isTts ? ttsEndpointPath() : '';
    endpointListEl.innerHTML = endpoints
      .map((endpoint, index) => {
        const viewEndpoint = isTts
          ? { ...endpoint, type: 'audio-speech', path: ttsPath, method: 'POST' }
          : endpoint;
        const lockedInfo = aiEndpointUiInfo(canonicalAiEndpointType(viewEndpoint.type));
        const typeField = locked && index === 0
          ? `<span class="ai-endpoint-locked" data-endpoint-type-locked data-endpoint-type="${escapeHtml(viewEndpoint.type || '')}">${escapeHtml(
              isTts ? '语音合成' : lockedInfo?.label || viewEndpoint.type || ''
            )} · ${escapeHtml(viewEndpoint.path || lockedInfo?.defaultPath || '')}</span>`
          : `<input class="code-input" data-endpoint-type list="ai-endpoint-type-list" value="${escapeHtml(
              viewEndpoint.type || ''
            )}" maxlength="64" placeholder="anthropic" autocomplete="off" spellcheck="false" aria-label="端点类型">`;
        const removeDisabled = locked ? index === 0 : endpoints.length <= 1;
        return `
        <div class="ai-endpoint-row ${locked && index > 0 ? 'invalid' : ''}" data-endpoint-index="${index}">
          ${typeField}
          <input class="code-input" data-endpoint-config value="${escapeHtml(
            viewEndpoint.configText || aiEndpointConfigText(viewEndpoint)
          )}" placeholder='{"path":"/v1/messages","method":"POST"}' autocomplete="off" spellcheck="false" aria-label="端点配置 JSON" ${isTts ? 'readonly' : ''}>
          <button type="button" class="icon-btn ai-endpoint-remove" data-endpoint-remove title="删除端点" aria-label="删除端点" ${
            removeDisabled ? 'disabled' : ''
          }>${icon('trash', 14)}</button>
          <div class="ai-endpoint-errors" data-endpoint-errors hidden>
            <small data-endpoint-type-error hidden></small>
            <small data-endpoint-config-error hidden></small>
          </div>
        </div>`;
      })
      .join('');
    const full = endpoints.length >= AI_ENDPOINT_MAX;
    endpointAddBtn.hidden = locked;
    endpointAddSummary.setAttribute('aria-disabled', full ? 'true' : 'false');
    endpointAddBtn.classList.toggle('is-full', full);
    if (locked) {
      const lockedHint = page.querySelector('#ai-endpoint-locked-hint');
      if (lockedHint) lockedHint.textContent = '该类型只能配置 1 个端点。';
    }
    syncBaseHint();
    refreshAllEndpointErrors();
    renderEndpointsLockNote();
  };

  /** 非对话类型在端点区下方显示锁定提示；对话类型保持原有长说明不变。 */
  const renderEndpointsLockNote = () => {
    let note = page.querySelector('#ai-endpoint-locked-hint');
    const field = page.querySelector('.ai-endpoints-field');
    if (!field) return;
    if (modelType === 'chat') {
      note?.remove();
      return;
    }
    if (!note) {
      note = document.createElement('small');
      note.id = 'ai-endpoint-locked-hint';
      note.className = 'form-note ai-endpoint-locked-hint';
      field.appendChild(note);
    }
    note.textContent = '该类型只能配置 1 个端点。';
  };

  const collectAi = () => {
    const noAuth = noAuthInput.checked;
    const keyValue = noAuth ? '' : keyInput.value.trim();
    const budgetFields = readBudgetFields(page.querySelector('#ai-budget-panel'));
    const keyStrategy =
      page.querySelector('input[name="ai-key-strategy"]:checked')?.value === 'first'
        ? 'first'
        : 'rotate';
    captureTypeConfig();
    /*
     * AC-12/AC-14：TTS 只提交当前 provider 的白名单字段。旧资源草稿里可能残留
     * voices/formats/sampleRates/strictVoices/speaker，直接克隆会让 PUT 400，
     * 用户永远无法通过编辑器修复迁移失败资源。
     */
    const typeConfig =
      modelType === 'tts'
        ? ttsTypeConfigFromForm(
            page.querySelector('#ai-tts-provider')?.value ??
              typeConfigOf('tts')?.provider ??
              '',
            typeConfigOf('tts')
          )
        : JSON.parse(JSON.stringify(typeConfigOf(modelType)));
    const limits = {};
    const contextWindow = page.querySelector('#ai-limit-context-window')?.value.trim();
    const maxOutputTokens = page.querySelector('#ai-limit-max-output-tokens')?.value.trim();
    if (contextWindow) limits.contextWindow = Number(contextWindow);
    if (maxOutputTokens) limits.maxOutputTokens = Number(maxOutputTokens);
    const endpointPayload = endpoints.map((endpoint) => {
      if (modelType === 'tts') {
        return {
          type: 'audio-speech',
          path: ttsEndpointPath(),
          method: 'POST',
        };
      }
      const type = canonicalAiEndpointType(endpoint.type);
      const parsed = parseAiEndpointConfig(endpoint.configText);
      return parsed.value
        ? { type, path: parsed.value.path, method: parsed.value.method }
        : {
            type,
            path: String(endpoint.path || '').trim(),
            method: endpoint.method || 'POST',
          };
    });
    return {
      modelType,
      capabilities: [...capabilities],
      typeConfig,
      limits,
      endpoints: modelType === 'chat' ? endpointPayload : endpointPayload.slice(0, 1),
      baseUrl: baseUrlInput.value.trim(),
      model: modelInput.value.trim(),
      auth: noAuth ? 'none' : 'auto',
      apiKey: keyValue && keyValue !== revealedSavedKey ? keyValue : undefined,
      allowPrivate: allowPrivateInput.checked,
      thinkingPolicy: modelType === 'chat' ? thinkingPolicySelect.value : 'auto',
      clearKey: Boolean(clearKeyInput.checked && !clearKeyInput.disabled && noAuth),
      budget: budgetFields.budget,
      keyStrategy,
    };
  };

  /* 本地快照包含隐藏字段，保证切换模式后仍能判断是否有未保存修改。 */
  const collectPricingLocal = () => ({
    enabled: billingEnabledInput.checked,
    mode: currentBillingMode(),
    expression: expressionInput.value,
    inputPrice: billingInputs.inputPrice.value,
    outputPrice: billingInputs.outputPrice.value,
    cacheWritePrice: billingInputs.cacheWritePrice.value,
    cacheReadPrice: billingInputs.cacheReadPrice.value,
    requestPrice: billingInputs.requestPrice.value,
    multiplier: billingInputs.multiplier.value,
    unit: billingUnitSelect?.value || '',
    unitSize: billingUnitInputs.unitSize.value,
    unitPrice: billingUnitInputs.unitPrice.value,
    unitMultiplier: billingUnitInputs.unitMultiplier.value,
  });

  /* 保存只提交当前模式生效字段；隐藏字段由服务端保留旧值。 */
  const collectPricingPayload = () => {
    const mode = currentBillingMode();
    const payload = {
      enabled: billingEnabledInput.checked,
      mode,
      expression: expressionInput.value,
    };
    if (mode === 'usage') {
      Object.assign(payload, {
        inputPrice: billingInputs.inputPrice.value,
        outputPrice: billingInputs.outputPrice.value,
        cacheWritePrice: billingInputs.cacheWritePrice.value,
        cacheReadPrice: billingInputs.cacheReadPrice.value,
        requestPrice: billingInputs.requestPrice.value,
        multiplier: billingInputs.multiplier.value,
      });
    } else if (mode === 'per_request') {
      payload.requestPrice = billingInputs.requestPrice.value;
    } else if (mode === 'per_unit') {
      Object.assign(payload, {
        unit: billingUnitSelect?.value || '',
        unitSize: billingUnitInputs.unitSize.value,
        unitPrice: billingUnitInputs.unitPrice.value,
        multiplier: billingUnitInputs.unitMultiplier.value,
      });
    }
    return payload;
  };

  const collect = () => ({
    name: nameInput.value.trim(),
    slug: resource.slug,
    kind: 'ai_model',
    description: descriptionInput.value.trim(),
    enabled: enabledInput.checked,
    ai: { ...collectAi(), pricing: collectPricingLocal() },
  });
  const collectSavePayload = () => ({
    ...collect(),
    ai: { ...collectAi(), pricing: collectPricingPayload() },
  });

  let savedSnapshot = JSON.stringify(collect());
  const isDirty = () => {
    if (saving) return false;
    const keyValue = keyInput.value.trim();
    if (keyValue && keyValue !== revealedSavedKey) return true;
    return JSON.stringify(collect()) !== savedSnapshot;
  };

  const updateSaveUi = () => {
    saveState.textContent = isDirty() ? '有未保存的修改' : '已保存';
    saveState.classList.toggle('dirty', isDirty());
  };

  /** 版本恢复后用服务器返回的完整资源回填 AI 编辑器；密钥输入框始终清空。 */
  function applyAiSnapshot(next) {
    resource = next;
    revision = resource.revision;
    ai = resource.ai || {};
    nameInput.value = resource.name || '';
    descriptionInput.value = resource.description || '';
    enabledInput.checked = resource.enabled !== false;
    modelInput.value = ai.model || '';
    baseUrlInput.value = ai.baseUrl || '';
    applyTypeStateFromAi();
    noAuthInput.checked = ai.auth === 'none';
    allowPrivateInput.checked = Boolean(ai.allowPrivate);
    thinkingPolicySelect.value = ['auto', 'always', 'never'].includes(ai.thinkingPolicy)
      ? ai.thinkingPolicy
      : 'auto';
    endpoints = endpointStateOf(ai);
    renderEndpoints();
    applyBillingValues(ai.pricing || {});
    syncBillingDisabled();
    syncBillingForModelType();
    budgetPanel.apply(ai);
    clearBillingErrors();
    keyRevealVersion += 1;
    keyInput.value = '';
    clearKeyInput.checked = false;
    resetKeyVisibility();
    syncNoAuthUi();
    clearError();
    testResult.hidden = true;
    page.querySelector('#ai-title').textContent = resource.name;
    page.querySelector('#ai-status-pill').textContent = resource.enabled ? '已启用' : '已停用';
    page.querySelector('#ai-status-pill').classList.toggle('on', Boolean(resource.enabled));
    document.title = `${resource.name} · Sub-Deck`;
    syncResourceToState(resource);
    savedSnapshot = JSON.stringify(collect());
    updateSaveUi();
  }

  async function reloadAiFromServer() {
    const data = await api.resource(resource.id);
    applyAiSnapshot(data.resource);
    return data.resource;
  }

  function openAiHistory() {
    const panel = openVersionHistory({
      resourceId: resource.id,
      getResource: () => resource,
      getRevision: () => revision,
      isDirty,
      reloadResource: reloadAiFromServer,
      onSessionExpired: handleSessionExpired,
    });
    // 与普通编辑器一致：路由切换时关闭版本历史，避免跨资源叠加。
    if (panel) registerCleanup(() => panel.closeImmediately());
  }

  const syncNoAuthUi = () => {
    const isNone = noAuthInput.checked;
    clearKeyInput.disabled = !isNone;
    if (!isNone) clearKeyInput.checked = false;
    keyInput.disabled = isNone;
    keyToggle.disabled = isNone;
    if (isNone) {
      keyInput.value = '';
      resetKeyVisibility();
    }
    clearRow.hidden = !resource.ai?.hasKey;
    keyHint.textContent = isNone
      ? '当前选择「不需要鉴权」，不会向上游发送密钥。'
      : resource.ai?.hasKey
        ? '密钥已加密保存；点击眼睛可查看；留空保存不会覆盖现有密钥。'
        : '密钥使用 AES-256-GCM 加密保存，接口不会返回明文。';
  };

  const endpointDefaults = (type) => aiEndpointDraft({ type });

  endpointListEl.addEventListener('change', (event) => {
    if (!event.target.matches('[data-endpoint-type]')) return;
    const row = event.target.closest('[data-endpoint-index]');
    const index = Number(row?.dataset.endpointIndex);
    const endpoint = Number.isInteger(index) ? endpoints[index] : null;
    if (!endpoint) return;
    const canonical = canonicalAiEndpointType(event.target.value);
    endpoint.type = canonical;
    if (event.target.value !== canonical) event.target.value = canonical;
    const info = aiEndpointUiInfo(canonical);
    if (info) {
      // 内置类型切换后回到该类型的默认配置；用户随后仍可手填修改。
      if (endpoint.lastAppliedType !== canonical) {
        endpoint.path = info.defaultPath;
        endpoint.method = info.defaultMethod;
        endpoint.configText = aiEndpointConfigText(endpoint);
        const configEl = row.querySelector('[data-endpoint-config]');
        if (configEl) configEl.value = endpoint.configText;
      }
      endpoint.lastAppliedType = canonical;
    } else {
      // 自定义类型保留用户已经填好的 Configuration，便于直接粘贴上游路径。
      endpoint.lastAppliedType = null;
    }
    refreshAllEndpointErrors();
    syncBaseHint();
    updateSaveUi();
  });
  endpointListEl.addEventListener('input', (event) => {
    const row = event.target.closest('[data-endpoint-index]');
    const index = Number(row?.dataset.endpointIndex);
    const endpoint = Number.isInteger(index) ? endpoints[index] : null;
    if (!endpoint) return;
    if (event.target.matches('[data-endpoint-config]')) {
      endpoint.configText = event.target.value;
      const parsed = parseAiEndpointConfig(event.target.value);
      if (parsed.value) {
        endpoint.path = parsed.value.path;
        endpoint.method = parsed.value.method;
      }
      refreshEndpointErrors(row, index);
      updateSaveUi();
      return;
    }
    if (event.target.matches('[data-endpoint-type]')) {
      endpoint.type = event.target.value;
      refreshAllEndpointErrors();
      syncBaseHint();
      updateSaveUi();
    }
  });
  endpointListEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-endpoint-remove]');
    if (!button) return;
    const row = button.closest('[data-endpoint-index]');
    const index = Number(row?.dataset.endpointIndex);
    if (!Number.isInteger(index) || endpoints.length <= 1) return;
    endpoints.splice(index, 1);
    renderEndpoints();
    updateSaveUi();
  });
  const appendEndpoint = (type) => {
    if (endpoints.length >= AI_ENDPOINT_MAX) return;
    endpoints.push(
      type
        ? endpointDefaults(type)
        : aiEndpointBlankDraft()
    );
    endpointAddBtn.open = false;
    renderEndpoints();
    updateSaveUi();
    const rows = endpointListEl.querySelectorAll('[data-endpoint-index]');
    const typeInput = rows[rows.length - 1]?.querySelector('[data-endpoint-type]');
    typeInput?.focus();
    if (!type) typeInput?.select();
  };

  endpointAddBtn.addEventListener('toggle', () => {
    if (endpointAddBtn.open && endpoints.length >= AI_ENDPOINT_MAX) {
      endpointAddBtn.open = false;
    }
  });
  endpointAddMenuEl.addEventListener('click', (event) => {
    const option = event.target.closest(
      '[data-add-endpoint-type], [data-add-endpoint-custom]'
    );
    if (!option || option.disabled) return;
    appendEndpoint(option.dataset.addEndpointType || '');
  });

  noAuthInput.addEventListener('change', () => {
    syncNoAuthUi();
    updateSaveUi();
  });
  keyToggle.addEventListener('click', async () => {
    if (keyInput.type === 'text') {
      keyInput.type = 'password';
      if (revealedSavedKey && keyInput.value === revealedSavedKey) {
        keyInput.value = '';
        revealedSavedKey = '';
      }
      keyToggle.innerHTML = icon('eye', 15);
      updateSaveUi();
      return;
    }

    // 输入框为空但已保存密钥时，小眼睛直接读取并显示已保存的密钥。
    if (!keyInput.value.trim() && !noAuthInput.checked && resource.ai?.hasKey) {
      keyToggle.disabled = true;
      const noAuthAtClick = noAuthInput.checked;
      const clearAtClick = clearKeyInput.checked;
      const versionAtClick = keyRevealVersion;
      const stateChanged = () =>
        !keyInput.isConnected ||
        keyRevealVersion !== versionAtClick ||
        noAuthInput.checked !== noAuthAtClick ||
        noAuthInput.checked ||
        Boolean(keyInput.value.trim()) ||
        clearKeyInput.checked !== clearAtClick;
      try {
        const { apiKey } = await api.resourceAiKey(resource.id);
        // 请求返回前用户可能切换鉴权、输入新密钥或关闭弹窗；状态变了就丢弃这次结果。
        if (stateChanged()) return;
        if (!apiKey) {
          toast('尚未配置 API Key', 'warn');
          return;
        }
        revealedSavedKey = apiKey;
        keyInput.value = apiKey;
      } catch (err) {
        if (err.status === 401) return handleSessionExpired();
        if (stateChanged()) return;
        toast(err.message || '无法读取密钥', 'error');
        return;
      } finally {
        keyToggle.disabled = noAuthInput.checked;
      }
    }

    keyInput.type = 'text';
    keyToggle.innerHTML = icon('eyeOff', 15);
    updateSaveUi();
  });
  [nameInput, modelInput, baseUrlInput, keyInput, descriptionInput, enabledInput, allowPrivateInput, clearKeyInput, thinkingPolicySelect].forEach(
    (input) => {
      input.addEventListener('input', updateSaveUi);
      input.addEventListener('change', updateSaveUi);
    }
  );
  billingEnabledInput.addEventListener('change', () => {
    /* 关闭时禁用字段，避免红字残留在禁用输入下方；已填数值一律保留。 */
    clearBillingErrors();
    syncBillingDisabled();
    syncBudgetTokenVisibility();
    updateSaveUi();
  });
  for (const [key, input] of Object.entries(billingInputs)) {
    input.addEventListener('input', () => {
      clearBillingTopError();
      updateBillingState();
      if (!billingErrors[key].hidden) validateBillingField(key);
      updateSaveUi();
    });
    input.addEventListener('blur', () => {
      if (input.disabled) return;
      validateBillingField(key);
      updateBillingState();
    });
  }

  function handleBillingModeChange() {
    clearBillingTopError();
    for (const key of Object.keys(billingInputs)) showBillingFieldError(key, '');
    for (const key of Object.keys(billingUnitErrors)) showBillingFieldError(key, '');
    billingModeUnknown = false;
    syncBillingMode();
    syncBudgetTokenVisibility();
    updateSaveUi();
  }

  for (const input of billingModeInputs) {
    input.addEventListener('change', handleBillingModeChange);
  }

  billingUnitSelect?.addEventListener('change', () => {
    if (!billingUnitSizeTouched) {
      billingUnitInputs.unitSize.value = String(unitDefaultSize());
    }
    showBillingFieldError('unit', '');
    updateBillingUnitPanel();
    updateBillingState();
    syncBudgetTokenVisibility();
    updateSaveUi();
  });
  billingUnitInputs.unitSize.addEventListener('input', () => {
    billingUnitSizeTouched = true;
    clearBillingTopError();
    updateUnitExample();
    updateBillingState();
    if (!billingUnitErrors.unitSize.hidden) validateUnitField('unitSize');
    updateSaveUi();
  });
  for (const [key, input] of [
    ['unitPrice', billingUnitInputs.unitPrice],
    ['unitMultiplier', billingUnitInputs.unitMultiplier],
  ]) {
    input.addEventListener('input', () => {
      clearBillingTopError();
      updateUnitExample();
      updateBillingState();
      if (!billingUnitErrors[key].hidden) validateUnitField(key);
      updateSaveUi();
    });
    input.addEventListener('blur', () => {
      if (input.disabled) return;
      validateUnitField(key);
      updateBillingState();
    });
  }

  const markTrialStale = () => {
    if (trialResult) trialStale = true;
    updateBillingState();
  };

  expressionInput.addEventListener('input', () => {
    clearExpressionError();
    clearBillingTopError();
    updateExpressionCounter();
    markTrialStale();
    trialRunBtn.disabled = !expressionInput.value.trim();
    trialRunBtn.setAttribute('aria-disabled', expressionInput.value.trim() ? 'false' : 'true');
    trialRunBtn.title = expressionInput.value.trim() ? '' : '请先填写表达式';
    updateSaveUi();
  });
  expressionInput.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      runPricingPreview();
    }
  });
  for (const input of Object.values(trialInputs)) {
    input.addEventListener('input', () => {
      markTrialStale();
      updateSaveUi();
    });
  }
  trialTimeInput.addEventListener('input', () => {
    trialPresetSelect.value = '';
    markTrialStale();
    updateSaveUi();
  });
  trialPresetSelect.addEventListener('change', () => {
    if (trialPresetSelect.value) {
      trialTimeInput.value = trialPresetSelect.value;
      markTrialStale();
      updateSaveUi();
    }
  });
  trialRunBtn.addEventListener('click', () => {
    runPricingPreview();
  });

  const fillExpressionExample = async (id) => {
    const example = EXPRESSION_EXAMPLES[id];
    if (!example) return;
    if (expressionInput.value.trim() && expressionInput.value.trim() !== example) {
      const ok = await confirmDialog({
        title: '替换当前表达式？',
        message: '当前表达式将被示例覆盖，未保存的修改会丢失。',
        confirmText: '替换',
        danger: false,
      });
      if (!ok) return;
    }
    expressionInput.value = example;
    expressionInput.dispatchEvent(new Event('input', { bubbles: true }));
    expressionInput.focus();
  };
  for (const button of page.querySelectorAll('[data-expression-example]')) {
    button.addEventListener('click', () => {
      fillExpressionExample(button.dataset.expressionExample);
    });
  }

  const showError = (message) => {
    errorEl.hidden = false;
    errorEl.textContent = message;
  };
  const clearError = () => {
    errorEl.hidden = true;
    errorEl.textContent = '';
  };
  const billingFieldForMessage = (message, field) => {
    if (field) {
      const byField = {
        'ai.pricing.input': 'inputPrice',
        'ai.pricing.output': 'outputPrice',
        'ai.pricing.cacheWrite': 'cacheWritePrice',
        'ai.pricing.cacheRead': 'cacheReadPrice',
        'ai.pricing.request': 'requestPrice',
        'ai.pricing.multiplier': 'multiplier',
        'ai.pricing.unit': 'unit',
        'ai.pricing.unitSize': 'unitSize',
        'ai.pricing.unitPrice': 'unitPrice',
      };
      if (byField[field]) return byField[field];
    }
    const text = String(message || '');
    if (text.startsWith('输入价格')) return 'inputPrice';
    if (text.startsWith('输出价格')) return 'outputPrice';
    if (text.startsWith('缓存写入价格')) return 'cacheWritePrice';
    if (text.startsWith('缓存读取价格')) return 'cacheReadPrice';
    if (text.startsWith('每次请求价格')) return 'requestPrice';
    if (text.startsWith('计费单位')) return 'unit';
    if (text.startsWith('单位数量')) return 'unitSize';
    if (text.startsWith('单位价格') || text.startsWith('单价')) return 'unitPrice';
    if (text.startsWith('倍率')) {
      return currentBillingMode() === 'per_unit' ? 'unitMultiplier' : 'multiplier';
    }
    return '';
  };
  const expressionErrorFromSave = (payload) => {
    if (!payload) return null;
    const details = Array.isArray(payload.errorDetails) ? payload.errorDetails : [];
    const detail = details.find((item) => item && item.field === 'ai.pricing.expression');
    if (detail) {
      return {
        message: detail.message || payload.message || '表达式有误',
        index: Number(detail.index) || 0,
        length: Math.max(1, Number(detail.length) || 1),
      };
    }
    if (payload.field === 'ai.pricing.expression') {
      return {
        message: payload.message || '表达式有误',
        index: Number(payload.index) || 0,
        length: Math.max(1, Number(payload.length) || 1),
      };
    }
    if (payload.code === 'invalid_expression') {
      return {
        message: payload.message || '表达式有误',
        index: Number(payload.index) || 0,
        length: Math.max(1, Number(payload.length) || 1),
      };
    }
    return null;
  };
  const showHiddenExpressionError = (error) => {
    if (!error) return;
    billingErrorEl.hidden = false;
    billingErrorEl.innerHTML = `${icon('alert', 14)}<span>已保存的表达式草稿有误：${escapeHtml(
      error.message
    )}</span><button type="button" class="btn ghost billing-error-fix" id="ai-expression-fix">去修正</button>`;
    const fixBtn = billingErrorEl.querySelector('#ai-expression-fix');
    fixBtn?.addEventListener('click', () => {
      const radio = billingModeInputs.find((input) => input.value === 'expression');
      if (radio) radio.checked = true;
      syncBillingMode();
      if (expressionHelpEl) expressionHelpEl.open = true;
      applyExpressionError(error, { focus: true });
    });
  };
  /* 计费服务端错误留在计费区块并尽量定位到字段；其他错误仍走页面底部。 */
  const showSaveError = (err) => {
    const payload = err?.data?.error || null;
    const errors = payload?.errors;
    const messages = Array.isArray(errors) && errors.length ? errors : [err.message || '保存失败'];
    const details = Array.isArray(payload?.errorDetails) ? payload.errorDetails : [];
    const expressionErrorFromServer = expressionErrorFromSave(payload);
    if (expressionErrorFromServer) {
      if (currentBillingMode() === 'expression') {
        applyExpressionError(expressionErrorFromServer);
      } else {
        showHiddenExpressionError(expressionErrorFromServer);
      }
      updateBillingState();
      return;
    }
    const billingMessages = messages.filter((message, index) =>
      billingFieldForMessage(message, details[index]?.field)
    );
    if (billingMessages.length) {
      billingErrorEl.hidden = false;
      billingErrorEl.textContent = billingMessages[0];
      for (const message of billingMessages) {
        const detail = details.find((item) => item && item.message === message);
        const key = billingFieldForMessage(message, detail?.field);
        if (key) showBillingFieldError(key, message);
      }
      const firstDetail = details.find((item) => item && item.message === billingMessages[0]);
      const firstKey = billingFieldForMessage(billingMessages[0], firstDetail?.field);
      const firstInput = firstKey ? billingInputs[firstKey] || unitFieldInput(firstKey) : null;
      if (firstInput) {
        firstInput.scrollIntoView({ block: 'center' });
        firstInput.focus();
      }
      updateBillingState();
      return;
    }
    const typeConfigDetails = details.filter((detail) =>
      String(detail?.field || '').startsWith('ai.typeConfig.')
    );
    if (typeConfigDetails.length) {
      const advancedKeys = new Set(['apiVersion', 'cluster', 'authMode', 'resourceId', 'protocol']);
      for (const detail of typeConfigDetails) {
        const key = String(detail.field).slice('ai.typeConfig.'.length);
        const node = page.querySelector(`[data-tc-error="${key}"]`);
        if (!node) continue;
        node.hidden = false;
        node.textContent = detail.message || '';
        if (advancedKeys.has(key)) {
          page.querySelector('#ai-tts-advanced')?.setAttribute('open', '');
        }
      }
      const firstKey = String(typeConfigDetails[0].field).slice('ai.typeConfig.'.length);
      if (advancedKeys.has(firstKey)) {
        page.querySelector('#ai-tts-advanced')?.setAttribute('open', '');
      }
      const firstInput = page.querySelector(`[data-tc-key="${firstKey}"]`);
      firstInput?.scrollIntoView({ block: 'center' });
      firstInput?.focus();
    }
    showError(err.message || '保存失败');
  };

  const setSaving = (value) => {
    saving = value;
    saveBtn.disabled = value;
    testBtn.disabled = value;
    saveBtn.querySelector('span').textContent = value ? '保存中…' : '保存';
    updateSaveUi();
  };

  const validateTypePanel = () => {
    const typeInfo = AI_MODEL_TYPE_UI[modelType];
    const illegal = capabilities.filter((item) => !typeInfo.allowedCapabilities.includes(item));
    if (illegal.length) {
      return `以下能力与「${typeInfo.label}」不兼容：${illegal
        .map((key) => AI_CAPABILITY_LABELS[key] || key)
        .join('、')}。保存前请取消选择`;
    }
    if (modelType !== 'chat') {
      if (endpoints.length > 1) return `模型类型「${typeInfo.label}」只允许 1 个端点，请删除多余端点`;
      const allowed = aiEndpointTypesForModelType(modelType);
      const actual = canonicalAiEndpointType(endpoints[0]?.type);
      if (!allowed.includes(actual)) {
        const expected = allowed[0];
        const info = aiEndpointUiInfo(expected);
        return `当前端点与「${typeInfo.label}」不兼容：请使用 ${info ? info.label : expected} 端点`;
      }
    }
    captureTypeConfig();
    const draft = typeConfigOf(modelType);
    const setTcError = (key, message) => {
      const node = page.querySelector(`[data-tc-error="${key}"]`);
      if (!node) return;
      node.hidden = !message;
      node.textContent = message || '';
      const input = page.querySelector(`[data-tc-key="${key}"]`);
      if (input && 'ariaInvalid' in input) {
        input.setAttribute('aria-invalid', message ? 'true' : 'false');
      }
    };
    if (page.querySelector('#ai-type-config')) {
      page.querySelectorAll('[data-tc-error]').forEach((node) => {
        node.hidden = true;
        node.textContent = '';
      });
    }
    if (modelType === 'tts') {
      const provider = currentTtsProvider();
      const errors = validateTtsProviderFields({
        provider,
        rawProvider:
          page.querySelector('#ai-tts-provider')?.value ?? draft.provider ?? '',
        draft,
        baseUrl: baseUrlInput.value,
        apiKey: keyInput.value,
        hasKey: Boolean(resource.ai?.hasKey),
        noAuth: noAuthInput.checked,
      });
      const advancedFields = new Set([
        'apiVersion',
        'cluster',
        'authMode',
        'resourceId',
        'protocol',
      ]);
      for (const error of errors) {
        if (error.field === 'provider') {
          setTcError('provider', error.message);
        } else if (error.field !== 'baseUrl' && error.field !== 'apiKey' && error.field !== 'noAuth') {
          setTcError(error.field, error.message);
        }
      }
      if (errors.length) {
        if (advancedFields.has(errors[0].field)) {
          page.querySelector('#ai-tts-advanced')?.setAttribute('open', '');
        }
        return errors[0].message;
      }
    }
    for (const field of AI_TYPE_CONFIG_FIELDS[modelType] || []) {
      const value = draft[field.key];
      if (field.kind === 'number' && value !== undefined) {
        if (!Number.isInteger(value) || value < field.min || value > field.max) {
          return `${field.label}必须是 ${field.min}–${field.max} 的整数`;
        }
      }
      if (field.kind === 'list' && Array.isArray(value)) {
        const maxItems = field.key === 'voices' ? 100 : field.key === 'languages' ? 50 : 20;
        if (value.length > maxItems) return `${field.label}最多 ${maxItems} 项`;
        if (value.some((item) => String(item).length > 64)) {
          return `${field.label}每一项不能超过 64 个字符`;
        }
        if (field.key === 'durations') {
          const bad = value.find((item) => {
            const seconds = Number(item);
            return !Number.isInteger(seconds) || seconds < 1 || seconds > 60;
          });
          if (bad !== undefined) return '时长必须是 1–60 秒的整数';
        }
        if (field.key === 'sampleRates') {
          const bad = value.find((item) => {
            const rate = Number(item);
            return !Number.isInteger(rate) || rate < 8000 || rate > 48000;
          });
          if (bad !== undefined) return '采样率必须是 8000–48000 的整数';
        }
      }
    }
    const contextWindow = page.querySelector('#ai-limit-context-window')?.value.trim();
    const maxOutputTokens = page.querySelector('#ai-limit-max-output-tokens')?.value.trim();
    for (const [label, raw] of [
      ['上下文窗口', contextWindow],
      ['最大输出', maxOutputTokens],
    ]) {
      if (raw === undefined || raw === '') continue;
      if (!/^\d+$/.test(raw)) return `${label}必须是非负整数`;
    }
    return '';
  };

  const validate = () => {
    const typeMessage = validateTypePanel();
    if (typeMessage) return typeMessage;
    if (!nameInput.value.trim()) return '名称不能为空';
    if (!modelInput.value.trim()) return '模型名称不能为空';
    if (!endpoints.length) return '请至少添加一个端点';
    if (endpoints.length > AI_ENDPOINT_MAX) {
      return `最多只能配置 ${AI_ENDPOINT_MAX} 个端点`;
    }
    const seenTypes = new Set();
    for (const [index, endpoint] of endpoints.entries()) {
      const type = canonicalAiEndpointType(endpoint.type);
      const typeError = aiEndpointTypeError(type);
      if (typeError) return `端点 ${index + 1}：${typeError}`;
      const key = type.toLowerCase();
      if (seenTypes.has(key)) return `端点类型「${type}」重复`;
      seenTypes.add(key);
      const parsed = parseAiEndpointConfig(endpoint.configText);
      if (!parsed.value) return `端点配置（${type}）：${parsed.error}`;
      const semanticError = aiEndpointSemanticError(type, parsed.value.path);
      if (semanticError) return `端点 ${index + 1}：${semanticError}`;
    }
    if (!baseUrlInput.value.trim()) return '接口地址不能为空';
    const noAuth = noAuthInput.checked;
    if (!noAuth && !keyInput.value.trim() && !resource.ai?.hasKey) {
      return '请填写 API Key，或勾选「上游不需要鉴权」';
    }
    if (clearKeyInput.checked && !noAuth) {
      return '清除 API Key 前请先勾选「上游不需要鉴权」';
    }
    return '';
  };

  const save = async () => {
    if (saving) return;
    clearError();
    clearBillingErrors();
    const message = validate();
    if (message) {
      showError(message);
      return;
    }
    if (validateBilling()) return;
    const budgetError = await budgetPanel.validate();
    if (budgetError) {
      showError(budgetError);
      return;
    }
    const nextBudget = readBudgetFields(page.querySelector('#ai-budget-panel')).budget;
    const zeroChanges = zeroQuotaChanges(budgetPanel.appliedBudget(), nextBudget);
    if (!(await confirmZeroQuota(zeroChanges))) return;
    setSaving(true);
    let force = false;
    try {
      while (true) {
        try {
          const result = await api.updateResource(resource.id, {
            ...collectSavePayload(),
            revision,
            force,
          });
          resource = result.resource;
          revision = resource.revision;
          ai = resource.ai || {};
          applyTypeStateFromAi();
          applyBillingValues(ai.pricing || {});
          syncBillingDisabled();
          syncBillingForModelType();
          budgetPanel.apply(ai);
          clearBillingErrors();
          endpoints = endpointStateOf(ai);
          noAuthInput.checked = ai.auth === 'none';
          renderEndpoints();
          keyRevealVersion += 1;
          keyInput.value = '';
          clearKeyInput.checked = false;
          resetKeyVisibility();
          syncNoAuthUi();
          savedSnapshot = JSON.stringify(collect());
          page.querySelector('#ai-title').textContent = resource.name;
          page.querySelector('#ai-status-pill').textContent = resource.enabled ? '已启用' : '已停用';
          page.querySelector('#ai-status-pill').classList.toggle('on', resource.enabled);
          document.title = `${resource.name} · Sub-Deck`;
          syncResourceToState(resource);
          updateSaveUi();
          notifyResourceSaved(resource.id);
          toast('AI 模型已保存', 'success');
          if (result.warnings && result.warnings.length) toast(result.warnings[0], 'warn', 5200);
          return;
        } catch (err) {
          if (err.status === 401) return handleSessionExpired();
          if (err.status === 409 && !force) {
            const serverResource =
              (err.data && (err.data.resource || (err.data.error && err.data.error.resource))) || null;
            const ok = await confirmDialog({
              title: '保存冲突',
              message: '该 AI 模型已在其他地方被修改，要用当前内容覆盖服务器版本吗？',
              confirmText: '覆盖保存',
              danger: true,
            });
            if (!ok) return;
            force = true;
            if (serverResource) revision = serverResource.revision;
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      showSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  testBtn.addEventListener('click', async () => {
    releaseTtsAudition({ clearSource: true });
    clearError();
    testResult.hidden = true;
    /*
     * 视频类型没有稳定的同步探测接口：直接给出可读提示，不发请求。
     * 其他非对话类型由 P1 类型化连接测试处理（embedding/rerank/tts/asr/image/moderation）。
     */
    if (modelType === 'video') {
      testResult.className = 'ai-test-result';
      testResult.hidden = false;
      testResult.innerHTML = `<span>视频类型暂不支持连接测试；请用 /v1/videos 创建任务验证。</span>`;
      return;
    }
    const message = validate();
    if (message) {
      showError(message);
      return;
    }
    testBtn.disabled = true;
    const label = testBtn.querySelector('span');
    const originalLabel = label.textContent;
    label.textContent = '测试中…';
    try {
      const data = await api.testAiModel({ resourceId: resource.id, ai: collectAi() });
      if (!testResult.isConnected) return;
      const result = data.result || {};
      const detail = (Array.isArray(result.results) ? result.results : [])
        .map(
          (item) =>
            `${aiEndpointUiInfo(item.type)?.short || item.type} ${item.status || 200} · ${
              Number(item.latencyMs) || 0
            } ms${Number(item.audioBytes) > 0 ? ` · 音频 ${formatBytes(Number(item.audioBytes))}` : ''}`
        )
        .join(' · ');
      testResult.className = 'ai-test-result ok';
      testResult.hidden = false;
      testResult.innerHTML = `${icon('check', 15)}<span>连接成功 · ${escapeHtml(
        result.model || ''
      )} · ${Number(result.latencyMs) || 0} ms · HTTP ${result.status || 200}</span>${
        detail ? `<small>${escapeHtml(detail)}</small>` : ''
      }`;
      if (data.warnings && data.warnings.length) {
        testResult.innerHTML += `<small>${escapeHtml(data.warnings.join(' · '))}</small>`;
      }
      mountTtsAudition(result);
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      if (!testResult.isConnected) return;
      testResult.className = 'ai-test-result error';
      testResult.hidden = false;
      testResult.innerHTML = `${icon('alert', 15)}<span>${escapeHtml(
        ttsTestErrorMessage(err)
      )}</span>`;
    } finally {
      if (label.isConnected) {
        label.textContent = originalLabel;
        testBtn.disabled = false;
      }
    }
  });

  page.querySelector('#ai-back').addEventListener('click', () => backToResourceList(resource));
  page.querySelector('#ai-version-history').addEventListener('click', openAiHistory);
  saveBtn.addEventListener('click', save);
  page.querySelector('#ai-duplicate').addEventListener('click', async () => {
    if (isDirty()) {
      const ok = await confirmDialog({
        title: '存在未保存的修改',
        message: '副本将基于已保存的版本创建，当前修改（含计费）不会包含在内；已保存的计费配置会一并复制。继续吗？',
        confirmText: '继续创建',
      });
      if (!ok) return;
    }
    try {
      const result = await api.duplicateResource(resource.id);
      syncResourceToState(result.resource);
      state.leaveGuard = null;
      toast('副本已创建', 'success');
      const originFilter =
        editorOrigin && Number(editorOrigin.editorId) === Number(resource.id)
          ? editorOrigin.filter
          : null;
      if (originFilter) {
        editorOrigin = { editorId: result.resource.id, filter: originFilter };
        history.replaceState(null, '', `#/r/${result.resource.id}`);
        lastHash = location.hash;
        render();
      } else {
        go(`#/r/${result.resource.id}`);
      }
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      toast(err.message || '创建副本失败', 'error');
    }
  });
  page.querySelector('#ai-delete').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '删除 AI 模型',
      message: `确定删除「${resource.name}」吗？引用它的 AI 聚合会自动跳过该模型，此操作不可恢复。同时删除版本历史，无法恢复。历史访问日志会保留，但预估费用将显示「未配置」。`,
      confirmText: '删除资源',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteResource(resource.id);
      state.resources = state.resources.filter((item) => item.id !== resource.id);
      state.leaveGuard = null;
      toast('AI 模型已删除', 'success');
      go('#/');
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      toast(err.message || '删除失败', 'error');
    }
  });

  const onGlobalKeydown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      save();
    }
  };
  document.addEventListener('keydown', onGlobalKeydown);
  registerCleanup(() => document.removeEventListener('keydown', onGlobalKeydown));

  const onBeforeUnload = (event) => {
    // 卸载前尽力释放试听音频；不阻塞未保存确认。
    releaseTtsAudition({ clearSource: true });
    if (isDirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  registerCleanup(() => window.removeEventListener('beforeunload', onBeforeUnload));

  const onPageHide = () => releaseTtsAudition({ clearSource: true });
  window.addEventListener('pagehide', onPageHide);
  registerCleanup(() => window.removeEventListener('pagehide', onPageHide));
  registerCleanup(releaseTtsAudition);

  state.leaveGuard = () => !isDirty() || window.confirm('AI 模型还有未保存的修改，确定离开吗？');
  registerCleanup(() => {
    state.leaveGuard = null;
  });

  applyTypeStateFromAi();
  renderEndpoints();
  syncNoAuthUi();
  updateSaveUi();
}

function generateToken() {
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    let binary = '';
    bytes.forEach((byte) => {
      binary += String.fromCharCode(byte);
    });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  } catch {
    return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }
}

/* ------------------------------------------------------------------ */
/* 订阅聚合                                                             */
/* ------------------------------------------------------------------ */

function aggregatePath(aggregate) {
  if (aggregate && aggregate.publicPath) return aggregate.publicPath;
  const ui = AGGREGATE_KIND_UI[aggregate?.kind] || AGGREGATE_KIND_UI.substore;
  return ui.path(aggregate?.slug || '', aggregate?.config?.ruleType || 'proxy');
}

function aggregateKindUi(aggregate) {
  if (aggregate?.kind === 'book_source' && aggregate?.config?.healthFilter === 'reachable') {
    return AGGREGATE_KIND_UI.book_source_reachable;
  }
  const base = AGGREGATE_KIND_UI[aggregate?.kind] || AGGREGATE_KIND_UI.substore;
  if (aggregate?.kind === 'rules') {
    const ruleType = aggregate.config?.ruleType || 'proxy';
    if (ruleType !== 'proxy') {
      const info = RULE_TYPE_UI[ruleType] || RULE_TYPE_UI.proxy;
      return {
        ...base,
        label: `${info.short}聚合`,
        short: info.short,
        theme: info.theme,
        icon: info.icon,
      };
    }
  }
  return base;
}

function aggregateUrl(aggregate) {
  const base = ((state.settings && state.settings.publicBaseUrl) || location.origin).replace(
    /\/+$/,
    ''
  );
  const path = aggregatePath(aggregate);
  const separator = path.includes('?') ? '&' : '?';
  const token = aggregate.accessToken
    ? `${separator}token=${encodeURIComponent(aggregate.accessToken)}`
    : '';
  return `${base}${path}${token}`;
}

function aggregateUrlWithParams(aggregate, params) {
  const url = aggregateUrl(aggregate);
  const query = new URLSearchParams(params).toString();
  if (!query) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${query}`;
}

function syncAggregateToState(aggregate) {
  const index = state.aggregates.findIndex((item) => item.id === aggregate.id);
  if (index >= 0) state.aggregates[index] = aggregate;
  else state.aggregates.unshift(aggregate);
}

function aggregateFormats() {
  const formats = Array.isArray(state.aggregateFormats) ? state.aggregateFormats : [];
  if (formats.length) return formats;
  return [
    {
      id: 'mihomo',
      label: 'mihomo',
      ext: 'yaml',
      aggregate: false,
      description: '订阅引擎原样输出',
    },
  ];
}

function aggregateFormatPath(aggregate, format, options = {}) {
  if (format.id === 'mihomo') return `/sub/${aggregate.slug}.yaml`;
  const params = new URLSearchParams();
  params.set('target', format.id);
  if (options.includeUnsupportedProxy) params.set('includeUnsupportedProxy', 'true');
  if (options.prettyYaml) params.set('prettyYaml', 'true');
  if (options.noFlow) params.set('noFlow', 'true');
  return `/sub/${aggregate.slug}?${params.toString()}`;
}

function aggregateFormatUrl(aggregate, format, options = {}) {
  const base = ((state.settings && state.settings.publicBaseUrl) || location.origin).replace(
    /\/+$/,
    ''
  );
  const path = aggregateFormatPath(aggregate, format, options);
  const separator = path.includes('?') ? '&' : '?';
  const token = aggregate.accessToken
    ? `${separator}token=${encodeURIComponent(aggregate.accessToken)}`
    : '';
  return `${base}${path}${token}`;
}

async function previewAggregateFormat(format, url) {
  let text = '';
  try {
    const res = await fetch(url, { cache: 'no-store', headers: { Accept: '*/*' } });
    text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    toast(`预览失败：${err.message || '无法获取订阅内容'}`, 'error', 5200);
    return;
  }

  const modal = mountModal({
    title: `${format.label} 预览`,
    subtitle: '内容来自当前聚合链接，与订阅引擎输出一致。',
    width: 880,
    bodyHtml: `
      <div class="preview-stats">
        <span class="mini-badge">${icon('globe', 12)}${escapeHtml(format.label)}</span>
        <span class="mini-badge">订阅引擎原样输出</span>
      </div>
      <pre class="code-block agg-preview-code">${escapeHtml(text || '(空)')}</pre>`,
    footerHtml: `<button type="button" class="btn ghost" data-close>关闭</button><button type="button" class="btn primary" data-copy>${icon('copy', 15)}复制内容</button>`,
  });

  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
  modal.footerEl.querySelector('[data-copy]').addEventListener('click', async () => {
    const ok = await copyText(text);
    toast(ok ? '内容已复制' : '复制失败，请手动选择', ok ? 'success' : 'error');
  });
  registerCleanup(() => modal.close());
}

/* 订阅聚合支持多客户端格式；规则与 TVBox 聚合只有固定的一种输出。 */
function openAggregateFormats(aggregate) {
  if (!aggregate || aggregate.kind !== 'substore') return;
  const formats = aggregateFormats();
  const options = {
    includeUnsupportedProxy: false,
    prettyYaml: false,
    noFlow: false,
  };

  const rows = formats
    .map(
      (format) => `
      <div class="format-row">
        <div class="format-main">
          <strong>${escapeHtml(format.label)}</strong>
          <small>${escapeHtml(format.description || '订阅引擎原样输出')}</small>
        </div>
        <div class="format-actions">
          <button type="button" class="icon-btn" data-format-preview="${escapeHtml(format.id)}" title="预览 ${escapeHtml(format.label)}" aria-label="预览 ${escapeHtml(format.label)}">${icon('eye', 15)}</button>
          <button type="button" class="icon-btn" data-format-copy="${escapeHtml(format.id)}" title="复制 ${escapeHtml(format.label)} 链接" aria-label="复制 ${escapeHtml(format.label)} 链接">${icon('copy', 15)}</button>
        </div>
      </div>`
    )
    .join('');

  const modal = mountModal({
    title: '预览/复制订阅',
    subtitle: `Sub-Store 全部 ${formats.length} 种输出格式，选择客户端后复制对应链接。`,
    width: 620,
    bodyHtml: `
      <p class="modal-text">所有格式均由订阅引擎原样输出，Sub-Deck 不额外添加规则或代理组。${
        aggregate.enabled ? '' : ' 当前聚合已停用，链接暂时不可用。'
      }</p>
      <div class="format-options">
        <label><input type="checkbox" data-format-option="includeUnsupportedProxy"> 含不支持的协议</label>
        <label><input type="checkbox" data-format-option="prettyYaml"> 更易读的 YAML</label>
        <label><input type="checkbox" data-format-option="noFlow"> 不查询订阅流量信息</label>
      </div>
      <div class="format-list">${rows}</div>
      <p class="modal-note">提示：以上 3 个选项会原样传给订阅引擎；订阅内容保持引擎输出不变。</p>`,
    footerHtml: `<button type="button" class="btn ghost" data-close>关闭</button>`,
  });

  modal.bodyEl.querySelectorAll('[data-format-option]').forEach((input) => {
    input.addEventListener('change', () => {
      options[input.dataset.formatOption] = input.checked;
    });
  });

  modal.bodyEl.addEventListener('click', async (event) => {
    const copyBtn = event.target.closest('[data-format-copy]');
    if (copyBtn) {
      const format = formats.find((item) => item.id === copyBtn.dataset.formatCopy);
      if (!format) return;
      const url = aggregateFormatUrl(aggregate, format, options);
      const ok = await copyText(url);
      toast(
        ok ? `已复制 ${format.label} 链接` : `复制失败，请手动复制：${url}`,
        ok ? 'success' : 'error',
        ok ? 3200 : 8000
      );
      return;
    }

    const previewBtn = event.target.closest('[data-format-preview]');
    if (!previewBtn) return;
    const format = formats.find((item) => item.id === previewBtn.dataset.formatPreview);
    if (!format) return;
    const url = aggregateFormatUrl(aggregate, format, options);
    await previewAggregateFormat(format, url);
  });

  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
  registerCleanup(() => modal.close());
}

async function copyAggregateLink(aggregate) {
  if (aggregate.kind === 'substore') {
    openAggregateFormats(aggregate);
    return;
  }
  if (aggregate.kind === 'ai') {
    openAiGatewayInfo(aggregate);
    return;
  }
  if (aggregate.kind === 'profile') {
    if (!aggregate.accessToken) {
      toast('整包配置缺少访问密钥，请进入编辑器生成', 'error', 5200);
      return;
    }
    const ok = await copyText(aggregateUrl(aggregate), { fallback: false });
    toast(
      ok ? '整包访问链接已复制（含访问密钥）' : '浏览器未允许剪贴板，请进入整包编辑器下载或手动复制',
      ok ? 'success' : 'error',
      ok ? 3200 : 5200
    );
    return;
  }
  if (aggregate.kind === 'tvbox') {
    openTvboxLinks(aggregate);
    return;
  }
  if (aggregate.kind === 'book_source') {
    openBookSourceLinks(aggregate.name, aggregateUrl(aggregate), {
      healthFilter: aggregate.config?.healthFilter,
    });
    return;
  }
  if (aggregate.kind === 'rules' && (aggregate.config?.ruleType || 'proxy') !== 'proxy') {
    openLegadoRuleLinks(
      aggregate.name,
      aggregateUrl(aggregate),
      aggregate.config?.ruleType
    );
    return;
  }
  const url = aggregateUrl(aggregate);
  const ok = await copyText(url);
  toast(
    ok ? '公开链接已复制' : `复制失败，请手动复制：${url}`,
    ok ? 'success' : 'error',
    ok ? 3200 : 8000
  );
}

function openTvboxLinks(aggregate) {
  const indexUrl = aggregateUrl(aggregate);
  const singleUrl = aggregateUrlWithParams(aggregate, { format: 'single' });
  const rows = [
    {
      id: 'index',
      title: '多仓索引（默认）',
      desc: '输出 {"urls":[...]}，适用于影视仓、FongMi 等支持多仓索引的客户端。',
      url: indexUrl,
    },
    {
      id: 'single',
      title: '兼容单仓',
      desc: '仅用于只识别 sites / lives 的旧客户端；影视仓通常不需要。',
      url: singleUrl,
    },
  ];

  const modal = mountModal({
    title: '复制 TVBox 链接',
    subtitle: '影视仓请直接使用多仓索引；若之前导入过旧单仓配置，请先删除旧线路再重新导入。',
    width: 720,
    bodyHtml: `
      <p class="modal-text">${
        aggregate.enabled ? '' : '当前聚合已停用，以下链接会返回 404。'
      }</p>
      <div class="format-list">
        ${rows
          .map(
            (row) => `
          <div class="format-row">
            <div class="format-main">
              <strong>${escapeHtml(row.title)}</strong>
              <small>${escapeHtml(row.desc)}</small>
              <small class="agg-preview-url">${escapeHtml(row.url)}</small>
            </div>
            <div class="format-actions">
              <button type="button" class="icon-btn" data-copy-tvbox="${row.id}" title="复制${escapeHtml(row.title)}链接" aria-label="复制${escapeHtml(row.title)}链接">${icon('copy', 15)}</button>
            </div>
          </div>`
          )
          .join('')}
      </div>
      <p class="modal-note">如果影视仓仍提示解析失败，请先在客户端删除同一地址的旧线路或旧配置，再重新添加多仓索引。兼容单仓会由 Sub-Deck 合并所选 TVBox 源，多仓资源中的子配置会临时拉取；上游不可用时可能生成失败。</p>`,
    footerHtml: `<button type="button" class="btn ghost" data-close>关闭</button><button type="button" class="btn" data-tvbox-check>${icon('shield', 15)}体检</button>`,
  });

  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
  modal.footerEl.querySelector('[data-tvbox-check]').addEventListener('click', () => {
    modal.close();
    void openTvboxCheckOverview({ onSessionExpired: handleSessionExpired });
  });

  modal.bodyEl.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-copy-tvbox]');
    if (!btn) return;
    const row = rows.find((item) => item.id === btn.dataset.copyTvbox);
    if (!row) return;
    const ok = await copyText(row.url);
    toast(
      ok ? `已复制${row.title}链接` : `复制失败，请手动复制：${row.url}`,
      ok ? 'success' : 'error',
      ok ? 3200 : 8000
    );
  });
}

function openAiGatewayInfo(aggregate) {
  const base = ((state.settings && state.settings.publicBaseUrl) || location.origin).replace(
    /\/+$/,
    ''
  );
  const gatewayUrl = `${base}${aggregatePath(aggregate)}`;
  const token = aggregate.accessToken || '';
  const ids = Array.isArray(aggregate.config?.modelIds) ? aggregate.config.modelIds : [];
  const models = ids
    .map((id) => state.resources.find((item) => item.id === Number(id)))
    .filter((item) => item && item.kind === 'ai_model');
  const firstEnabled = models.find((item) => item.enabled);
  const defaultModel = firstEnabled?.ai?.model || models[0]?.ai?.model || 'claude-sonnet-5';
  const strategy =
    aggregate.config?.strategy === 'first'
      ? 'first'
      : aggregate.config?.strategy === 'normal'
        ? 'normal'
        : 'weighted';
  const failover = aggregate.config?.failover !== false;
  const firstMode = failover ? '首个生效 + 故障转移' : '首个生效';
  const scene = normalizeAiSceneUi(aggregate.config?.scene);
  const sceneInfo = AI_SCENE_UI[scene];
  const isChatScene = scene === 'chat';
  const sceneTypeLabels = sceneInfo.modelTypes
    .map((type) => aiModelTypeInfoUi(type).label)
    .join(' / ');
  const subtitle = !isChatScene
    ? `当前是${sceneInfo.label}，只接受「${sceneTypeLabels}」模型；客户端使用 OpenAI 兼容请求，由 Sub-Deck 转发到参与切换的上游。`
    : strategy === 'first'
      ? `Claude Code、CC Switch、OpenAI SDK 或其他兼容客户端都可以接入；当前「${firstMode}」，${
          failover
            ? '请求从顺序中的第 1 个可用模型开始，失败时按顺序切换到下一个。'
            : '请求只发送给顺序中的第 1 个可用模型。'
        }`
      : strategy === 'normal'
        ? '客户端请求的 model 决定使用哪个模型；失败时只在同名模型资源之间切换。'
        : 'Claude Code、CC Switch、OpenAI SDK 或其他兼容客户端都可以接入，由 Sub-Deck 负责切换上游。';
  const modelTitle =
    strategy === 'first'
      ? failover
        ? '模型顺序（第 1 个优先）'
        : '模型顺序（只使用第 1 个）'
      : strategy === 'normal'
        ? '可路由的模型'
        : '参与切换的模型';
  const envJson = JSON.stringify(
    {
      env: {
        ANTHROPIC_BASE_URL: gatewayUrl,
        ANTHROPIC_AUTH_TOKEN: token,
        ANTHROPIC_MODEL: defaultModel,
      },
    },
    null,
    2
  );
  const envShell = [
    `export ANTHROPIC_BASE_URL="${gatewayUrl}"`,
    `export ANTHROPIC_AUTH_TOKEN="${token}"`,
    `export ANTHROPIC_MODEL="${defaultModel}"`,
  ].join('\n');
  const curlExample = [
    `curl ${gatewayUrl}/v1/messages \\`,
    '  -H "content-type: application/json" \\',
    `  -H "x-api-key: ${token}" \\`,
    '  -H "anthropic-version: 2023-06-01" \\',
    `  -d '{"model":"${defaultModel}","max_tokens":64,"messages":[{"role":"user","content":"ping"}]}'`,
  ].join('\n');
  const openaiBase = `${gatewayUrl}/v1`;
  const openaiEnvJson = JSON.stringify(
    {
      env: {
        OPENAI_BASE_URL: openaiBase,
        OPENAI_API_KEY: token,
        OPENAI_MODEL: defaultModel,
      },
    },
    null,
    2
  );
  const openaiCurl = [
    `curl ${openaiBase}/chat/completions \\`,
    '  -H "content-type: application/json" \\',
    `  -H "authorization: Bearer ${token}" \\`,
    `  -d '{"model":"${defaultModel}","max_tokens":64,"messages":[{"role":"user","content":"ping"}]}'`,
  ].join('\n');
  const modelRows = models.length
    ? models
        .map((item) => {
          const capLabels = (Array.isArray(item.ai?.capabilities) ? item.ai.capabilities : [])
            .map((key) => AI_CAPABILITY_LABELS[key] || key)
            .slice(0, 4);
          const ttsProvider = aiTtsProviderOf(item.ai);
          const ttsResave = aiTtsResaveInfo(item.ai).needed;
          const ttsVoice = String(item.ai?.typeConfig?.defaultVoice || '');
          const modelMeta = ttsResave
            ? '配置需重新保存 · 调用返回 502'
            : ttsProvider
              ? `${AI_TTS_PROVIDER_UI[ttsProvider].short} · ${item.ai?.model || ''} · 音色 ${
                  ttsVoice ? ttsVoiceLabel(ttsVoice) : '按请求'
                }`
              : `${aiEndpointShortList(item.ai)} · ${item.ai?.model || ''}`;
          return `
        <div class="ai-gateway-model">
          <span class="ai-gateway-model-main"><strong>${escapeHtml(item.name)}</strong><small title="${escapeHtml(modelMeta)}">${escapeHtml(modelMeta)}</small></span>
          ${aiModelTypeBadgeHtml(item.ai?.modelType)}
          ${ttsResave ? '<span class="mini-badge tts-resave-badge" data-tts-resave-badge>需重新保存</span>' : ''}
          ${capLabels.length ? `<span class="mini-badge">${escapeHtml(capLabels.join(' / '))}</span>` : ''}
          <span class="mini-badge ${item.enabled ? '' : 'warn-badge'}">${item.enabled ? '已启用' : '已停用'}</span>
          <span class="mini-badge ${item.ai?.hasKey || item.ai?.auth === 'none' ? '' : 'warn-badge'}">${
            item.ai?.hasKey || item.ai?.auth === 'none' ? '可用' : '缺少密钥'
          }</span>
        </div>`;
        })
        .join('')
    : '<p class="pick-empty">聚合还没有可用的 AI 模型。</p>';

  const gatewayCurl = (method, path, body) => {
    if (!body) {
      return [
        `curl -X ${method} ${gatewayUrl}${path} \\`,
        '  -H "authorization: Bearer $SUBDECK_KEY"',
      ].join('\n');
    }
    if (body.__form) {
      return [
        `curl -X ${method} ${gatewayUrl}${path} \\`,
        '  -H "authorization: Bearer $SUBDECK_KEY" \\',
        '  -F "file=@/path/to/audio.mp3" \\',
        `  -F "model=${defaultModel}"`,
      ].join('\n');
    }
    return [
      `curl -X ${method} ${gatewayUrl}${path} \\`,
      '  -H "authorization: Bearer $SUBDECK_KEY" \\',
      '  -H "content-type: application/json" \\',
      `  -d '${JSON.stringify(body)}'`,
    ].join('\n');
  };
  const ttsModel = models.find(
    (item) => normalizeAiModelTypeUi(item.ai?.modelType) === 'tts'
  );
  const sceneEntries =
    scene === 'embedding'
      ? [
          { method: 'POST', path: '/v1/embeddings', desc: '创建向量', body: { model: defaultModel, input: 'hello' } },
        ]
      : scene === 'rerank'
        ? [
            {
              method: 'POST',
              path: '/v1/rerank',
              desc: '重排文档',
              body: { model: defaultModel, query: 'hello', documents: ['第一段', '第二段'] },
            },
          ]
        : scene === 'speech'
          ? [
              {
                method: 'POST',
                path: '/v1/audio/speech',
                desc: '语音合成（TTS）',
                body: {
                  model: defaultModel,
                  input: '你好',
                  ...(ttsModel
                    ? {
                        ...(String(ttsModel.ai?.typeConfig?.defaultVoice || '')
                          ? { voice: String(ttsModel.ai.typeConfig.defaultVoice) }
                          : {}),
                        response_format:
                          String(ttsModel.ai?.typeConfig?.format || '') || 'mp3',
                      }
                    : {}),
                },
              },
              {
                method: 'POST',
                path: '/v1/audio/transcriptions',
                desc: '语音识别（ASR）',
                body: { __form: true },
              },
            ]
          : scene === 'image'
            ? [
                {
                  method: 'POST',
                  path: '/v1/images/generations',
                  desc: '生成图片',
                  body: { model: defaultModel, prompt: '一只橘猫' },
                },
              ]
            : scene === 'video'
              ? [
                  {
                    method: 'POST',
                    path: '/v1/videos',
                    desc: '创建任务',
                    body: { model: defaultModel, prompt: '海边日落' },
                  },
                  { method: 'GET', path: '/v1/videos/{id}', desc: '查询任务' },
                  { method: 'GET', path: '/v1/videos/{id}/content', desc: '下载视频' },
                ]
              : scene === 'moderation'
                ? [
                    {
                      method: 'POST',
                      path: '/v1/moderations',
                      desc: '审核文本',
                      body: { model: defaultModel, input: '要审核的文本' },
                    },
                  ]
                : [];
  const sceneEndpointsHtml = isChatScene
    ? ''
    : `<div class="ai-gateway-config ai-gateway-endpoints">
        <div class="ai-gateway-config-head"><strong>网关入口</strong><span class="mini-badge">${escapeHtml(
          sceneInfo.label
        )}</span></div>
        ${sceneEntries
          .map(
            (entry) => `<div class="ai-gateway-endpoint-row">
              <span class="method-badge">${entry.method}</span>
              <code>${escapeHtml(gatewayUrl + entry.path)}</code>
              <small>${escapeHtml(entry.desc)}</small>
            </div>`
          )
          .join('')}
        <div class="ai-gateway-endpoint-row">
          <span class="method-badge">GET</span>
          <code>${escapeHtml(gatewayUrl)}/v1/models</code>
          <small>模型列表</small>
        </div>
        ${sceneEntries
          .filter((entry) => entry.body)
          .map(
            (entry) =>
              `<pre class="code-block">${escapeHtml(
                gatewayCurl(entry.method, entry.path, entry.body)
              )}</pre>`
          )
          .join('')}
      </div>`;

  const videoNote =
    scene === 'video'
      ? `<div class="ai-gateway-config ai-gateway-video-note">
          <div class="ai-gateway-config-head"><strong>视频任务说明</strong></div>
          <ul class="ai-gateway-video-list">
            <li><code>{id}</code> 由 Subdeck 返回，客户端原样保存并回传，不要解析或拼接。</li>
            <li>跨聚合、被篡改、格式错误、资源已移除或上游过期一律返回 404。</li>
            <li>Subdeck 会把创建/查询响应中的 <code>id</code> 和 <code>url</code> 改写为 Subdeck 地址，客户端不需要直连上游。</li>
            <li>内容下载仅支持 <code>GET</code>，单次上限 512MB；不支持 <code>HEAD</code>/<code>Range</code>。</li>
            <li>创建成功时计费一次；查询与下载不计费；后续失败不退款。</li>
            <li>查询与下载示例中的 <code>$VIDEO_ID</code> 请原样使用 Subdeck 返回值，不要拼接。</li>
          </ul>
        </div>`
      : '';
  const ttsNote =
    scene === 'speech'
      ? `<div class="ai-gateway-config ai-gateway-tts-note">
          <div class="ai-gateway-config-head"><strong>TTS 说明</strong></div>
          <ul class="ai-gateway-video-list">
            ${
              ttsModel
                ? (() => {
                    const provider = aiTtsProviderOf(ttsModel.ai);
                    const resave = aiTtsResaveInfo(ttsModel.ai).needed;
                    return `<li>当前 TTS：${escapeHtml(ttsModel.name)} · ${
                      resave
                        ? '需重新保存'
                        : escapeHtml(
                            (provider && AI_TTS_PROVIDER_UI[provider].short) || '未配置供应商'
                          )
                    } · ${escapeHtml(ttsModel.ai?.model || '')}</li>`;
                  })()
                : ''
            }
            ${(() => {
              const resaveModels = models.filter(
                (item) =>
                  normalizeAiModelTypeUi(item.ai?.modelType) === 'tts' &&
                  aiTtsResaveInfo(item.ai).needed
              );
              return resaveModels.length
                ? '<li class="tts-resave-note">包含需重新保存的 TTS 模型，调用会返回 502；请先在资源编辑器中补全并保存。</li>'
                : '';
            })()}
            <li><code>voice</code> 优先；缺失时用资源默认音色；v3 两者都没有时用小何 2.0，其他 provider 都没有则 400。资源不保存音色列表，不会自动拉取。</li>
            <li>火山 v1 / v3(1.0) 支持 alloy/echo/fable/onyx/nova/shimmer 六个别名；v3(2.0) 的别名回落到默认音色（小何 2.0）。</li>
            <li>单次 <code>input</code> 最多 300 个 Unicode 码点（所有 provider）；空/纯空白或超出返回 400，请分段合成。</li>
            <li>支持格式随 provider 不同；请求 <code>response_format</code> 优先。成功只返回二进制音频，没有 JSON 包装或 base64 文本。</li>
            <li>超时 120s；音频 32MB / 原始响应 48MB / 单行 8MB。MiniMax 返回音频 URL 时返回 502，不返回 302。</li>
            <li>计费按 <code>characters</code>；完整音频成功产出后计费一次；失败、空音频、超时、断开、迁移未完成不计费。</li>
          </ul>
        </div>`
      : '';
  const nonChatNote =
    scene === 'speech'
      ? '<p class="modal-note">语音场景同时接受语音合成与语音识别模型：<code>/v1/audio/speech</code> 只命中 TTS 模型，<code>/v1/audio/transcriptions</code> 只命中 ASR 模型。示例用 <code>$SUBDECK_KEY</code> 占位，请替换为聚合访问密钥。</p>'
      : scene === 'video'
        ? '<p class="modal-note">视频 ID 由 Subdeck 返回，客户端原样回传；跨聚合一律 404。示例用 <code>$SUBDECK_KEY</code> 占位，请替换为聚合访问密钥。</p>'
        : '<p class="modal-note">示例中的 <code>$SUBDECK_KEY</code> 请替换为聚合访问密钥，页面不会回显真实密钥。</p>';

  const modal = mountModal({
    title: 'AI 网关接入信息',
    subtitle,
    width: 820,
    bodyHtml: `
      <div class="ai-gateway-state">
        <span class="status-pill ${aggregate.enabled ? 'on' : 'warn'}">${aggregate.enabled ? '网关已发布' : '网关已停用'}</span>
        <span class="mini-badge">${icon('refresh', 12)}${AI_STRATEGY_UI[strategy]}</span>
        <span class="mini-badge">${icon('shield', 12)}${
          failover
            ? strategy === 'normal'
              ? '同名模型间切换'
              : '故障转移已开启'
            : strategy === 'normal'
              ? '不会跨模型切换'
              : strategy === 'first'
                ? '不会切换'
                : '故障转移已关闭'
        }</span>
        <span class="mini-badge" data-gateway-scene>场景：${escapeHtml(sceneInfo.label)}</span>
        <span class="mini-badge">${models.length} 个模型</span>
      </div>
      ${
        aggregate.enabled
          ? ''
          : '<p class="modal-note warn-note">聚合当前已停用，网关地址会返回 404。启用后才能接入。</p>'
      }
      ${
        isChatScene
          ? `<p class="modal-note">网关同时兼容多种入站协议：Anthropic Messages（<code>/v1/messages</code>）、OpenAI Chat Completions（<code>/v1/chat/completions</code>）、OpenAI Responses（<code>/v1/responses</code>）与 Responses Compact（<code>/v1/responses/compact</code>）。Chat Completions 与 Anthropic Messages 互为上游时由服务端自动转换；Responses 只直通同类型端点。</p>
      ${
        strategy === 'normal'
          ? '<p class="modal-note">请求聚合外的 model 会按协议返回 404（OpenAI 客户端 code=model_not_found）；同名模型存在但当前不可用返回 503。网关不会改用其他模型。</p>'
          : ''
      }
      <div class="ai-gateway-config">
        <div class="ai-gateway-config-head">
          <strong>Claude Code 环境变量</strong>
          <button type="button" class="btn small ghost" data-copy-env>${icon('copy', 14)}复制 JSON</button>
        </div>
        <pre class="code-block">${escapeHtml(envJson)}</pre>
      </div>
      <div class="ai-gateway-config">
        <div class="ai-gateway-config-head">
          <strong>Shell 中直接启用</strong>
          <button type="button" class="btn small ghost" data-copy-shell>${icon('copy', 14)}复制命令</button>
        </div>
        <pre class="code-block">${escapeHtml(envShell)}</pre>
      </div>
      <div class="ai-gateway-config">
        <div class="ai-gateway-config-head">
          <strong>Anthropic curl 测试</strong>
          <button type="button" class="btn small ghost" data-copy-curl>${icon('copy', 14)}复制命令</button>
        </div>
        <pre class="code-block">${escapeHtml(curlExample)}</pre>
      </div>
      <div class="ai-gateway-config">
        <div class="ai-gateway-config-head">
          <strong>OpenAI 兼容客户端环境变量</strong>
          <button type="button" class="btn small ghost" data-copy-openai-env>${icon('copy', 14)}复制 JSON</button>
        </div>
        <pre class="code-block">${escapeHtml(openaiEnvJson)}</pre>
      </div>
      <div class="ai-gateway-config">
        <div class="ai-gateway-config-head">
          <strong>OpenAI curl 测试</strong>
          <button type="button" class="btn small ghost" data-copy-openai-curl>${icon('copy', 14)}复制命令</button>
        </div>
        <pre class="code-block">${escapeHtml(openaiCurl)}</pre>
      </div>`
          : `${nonChatNote}${sceneEndpointsHtml}${ttsNote}${videoNote}`
      }
      <div class="ai-gateway-models">
        <div class="ai-gateway-config-head"><strong>${modelTitle}</strong></div>
        ${modelRows}
      </div>
      ${
        isChatScene
          ? `<p class="modal-note">Anthropic 客户端（Claude Code / CC Switch）：Base URL 填 <code>${escapeHtml(
              gatewayUrl
            )}</code>，API Key 填聚合访问密钥，模型填 <code>${escapeHtml(defaultModel)}</code>。</p>
      <p class="modal-note">OpenAI 客户端（OpenAI SDK、Cherry Studio、LobeChat 等）：Base URL 填 <code>${escapeHtml(
        openaiBase
      )}</code>，API Key 填聚合访问密钥，模型填 <code>${escapeHtml(defaultModel)}</code>。</p>`
          : `<p class="modal-note">OpenAI 客户端（OpenAI SDK、Cherry Studio 等）：Base URL 填 <code>${escapeHtml(
              openaiBase
            )}</code>，API Key 填聚合访问密钥，模型填 <code>${escapeHtml(defaultModel)}</code>。</p>`
      }
      <p class="modal-note">访问密钥等同于调用额度，请当作密码保管。公开链接不要带 <code>?token=</code> 直接分享。</p>`,
    footerHtml: isChatScene
      ? `<span class="modal-foot-actions"><button type="button" class="btn ghost" data-copy-anthropic-url>${icon('copy', 15)}复制 Anthropic 地址</button><button type="button" class="btn ghost" data-copy-openai-url>${icon('copy', 15)}复制 OpenAI 地址</button></span><span class="foot-spacer"></span><button type="button" class="btn primary" data-close>关闭</button>`
      : `<span class="modal-foot-actions"><button type="button" class="btn ghost" data-copy-gateway-url>${icon('copy', 15)}复制网关地址</button></span><span class="foot-spacer"></span><button type="button" class="btn primary" data-close>关闭</button>`,
  });

  const copy = async (text, label) => {
    const ok = await copyText(text);
    toast(ok ? `${label}已复制` : '复制失败，请手动选择', ok ? 'success' : 'error');
  };
  if (isChatScene) {
    modal.bodyEl.querySelector('[data-copy-env]').addEventListener('click', () => copy(envJson, '环境变量'));
    modal.bodyEl.querySelector('[data-copy-shell]').addEventListener('click', () => copy(envShell, 'Shell 命令'));
    modal.bodyEl.querySelector('[data-copy-curl]').addEventListener('click', () => copy(curlExample, 'curl 命令'));
    modal.bodyEl
      .querySelector('[data-copy-openai-env]')
      .addEventListener('click', () => copy(openaiEnvJson, 'OpenAI 环境变量'));
    modal.bodyEl
      .querySelector('[data-copy-openai-curl]')
      .addEventListener('click', () => copy(openaiCurl, 'OpenAI curl 命令'));
  } else {
    modal.footerEl
      .querySelector('[data-copy-gateway-url]')
      .addEventListener('click', () => copy(gatewayUrl, '网关地址'));
  }
  if (isChatScene) {
    modal.footerEl
      .querySelector('[data-copy-anthropic-url]')
      .addEventListener('click', () => copy(gatewayUrl, 'Anthropic Base URL'));
    modal.footerEl
      .querySelector('[data-copy-openai-url]')
      .addEventListener('click', () => copy(openaiBase, 'OpenAI Base URL'));
  }
  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
  registerCleanup(() => modal.close());
}

function getSubstoreAvailability(overview) {
  if (!overview) {
    return { ready: false, reason: '暂时无法读取代理订阅列表，请稍后重试' };
  }
  if (!overview.configured) {
    return { ready: false, reason: '订阅引擎未配置，请先在设置中检查' };
  }
  if (!overview.reachable) {
    return { ready: false, reason: '订阅引擎暂时不可用，请稍后重试' };
  }
  if (!Array.isArray(overview.subscriptions) || !overview.subscriptions.length) {
    return { ready: false, reason: '还没有代理订阅，请先在资源配置 → 代理订阅中创建' };
  }
  return { ready: true, reason: '' };
}

function aggregateMetaHtml(aggregate) {
  const stats = aggregate.stats || {};
  const items = [];
  if (aggregate.kind === 'rules') {
    const ruleType = stats.ruleType || aggregate.config?.ruleType || 'proxy';
    const info = RULE_TYPE_UI[ruleType] || RULE_TYPE_UI.proxy;
    items.push([
      icon(info.icon, 13),
      `${stats.enabledRules || 0}/${stats.rules || 0} 个${info.short}资源`,
    ]);
    if (ruleType === 'proxy') {
      items.push([icon('code', 13), `${stats.behavior || 'classical'} · ${stats.format || 'text'}`]);
    } else {
      items.push([icon('code', 13), '按规则内容去重']);
    }
  } else if (aggregate.kind === 'ai') {
    items.push([icon('sparkles', 13), `${stats.readyModels || 0}/${stats.models || 0} 个模型可用`]);
    items.push([icon('code', 13), AI_SCENE_UI[normalizeAiSceneUi(aggregate.config?.scene)].label]);
    items.push([icon('refresh', 13), aiStrategyLabel(stats.strategy)]);
    if (stats.failover) {
      items.push([icon('shield', 13), '故障转移']);
    } else if (stats.strategy === 'first') {
      items.push([icon('shield', 13), '不会切换']);
    } else if (stats.strategy === 'normal') {
      items.push([icon('shield', 13), '不会跨模型切换']);
    }
  } else if (aggregate.kind === 'tvbox') {
    items.push([
      icon('database', 13),
      `${stats.enabledCustomResources || 0}/${stats.customResources || 0} 个 TVBox 源`,
    ]);
    if (stats.sources) {
      items.push([icon('globe', 13), `${stats.sources} 个旧版远程地址`]);
    }
    if (aggregate.cache && aggregate.cache.bytes) {
      items.push([icon('save', 13), formatBytes(aggregate.cache.bytes)]);
    }
  } else if (aggregate.kind === 'book_source') {
    items.push([
      icon('book', 13),
      aggregate.config?.mode === 'all'
        ? `${stats.enabledResources || 0} 个启用合集 · 自动合并`
        : `${stats.enabledResources || 0}/${stats.resources || 0} 个书源合集`,
    ]);
    items.push([icon('code', 13), '按 bookSourceUrl 去重']);
    if (aggregate.config?.healthFilter === 'reachable') {
      items.push([icon('shield', 13), '排除疑似失效']);
    }
  } else if (aggregate.kind === 'profile') {
    items.push([
      icon('globe', 13),
      `${stats.enabledSubscriptions ?? stats.subscriptions ?? 0}/${stats.subscriptions || 0} 个订阅`,
    ]);
    items.push([
      icon('code', 13),
      `${stats.enabledRules ?? stats.rules ?? 0}/${stats.rules || 0} 个规则集`,
    ]);
    items.push([icon('shield', 13), `${stats.groups || 0} 个策略组`]);
    if (stats.final) items.push([icon('lock', 13), `最终 ${stats.final}`]);
  } else {
    const subscriptions = Array.isArray(aggregate.subscriptions)
      ? aggregate.subscriptions
      : Array.isArray(aggregate.config?.subscriptions)
        ? aggregate.config.subscriptions
        : [];
    items.push([icon('globe', 13), `${subscriptions.length} 个代理订阅`]);
    items.push([icon('code', 13), `${aggregateFormats().length} 种格式`]);
  }
  return items
    .map(
      ([iconHtml, label]) => `<span class="agg-meta-item">${iconHtml}${escapeHtml(label)}</span>`
    )
    .join('');
}

function aggregateCardHtml(aggregate) {
  const ui = aggregateKindUi(aggregate);
  const copyTitle =
    aggregate.kind === 'substore'
      ? '选择格式并复制订阅链接'
      : aggregate.kind === 'ai'
        ? '查看 AI 网关接入信息'
        : aggregate.kind === 'tvbox'
          ? '选择多仓或兼容单仓链接'
          : aggregate.kind === 'book_source'
            ? '复制书源订阅与 Legado 导入链接'
            : aggregate.kind === 'profile'
              ? '复制整包访问链接（含访问密钥）'
              : aggregate.kind === 'rules' && (aggregate.config?.ruleType || 'proxy') !== 'proxy'
                ? '复制规则地址与 Legado 导入链接'
                : '复制公开链接';
  const cacheError = aggregate.kind === 'tvbox' && aggregate.cache?.lastError;
  return `
    <article class="aggregate-card" data-agg-id="${aggregate.id}" tabindex="0" role="link" aria-label="${escapeHtml(aggregate.name)}">
      <div class="card-top">
        <span class="kind-chip kind-${ui.theme}">${icon(ui.icon, 14)}${ui.label}</span>
        <div class="card-actions">
          <button type="button" class="icon-btn card-copy" data-guide-aggregate="${aggregate.id}" title="打开客户端接入向导" aria-label="打开接入向导">${icon('link', 15)}</button>
          <button type="button" class="icon-btn card-copy" data-agg-copy="${aggregate.id}" title="${copyTitle}" aria-label="${copyTitle}">${icon('link', 15)}</button>
          ${aggregate.kind === 'rules' && (aggregate.config?.ruleType || 'proxy') === 'proxy' ? `<button type="button" class="icon-btn card-copy" data-agg-formats="${aggregate.id}" title="更多规则格式（sing-box / AdGuard）" aria-label="打开规则格式预览">${icon('layers', 15)}</button>` : ''}
          ${aggregate.kind === 'tvbox' ? `<button type="button" class="icon-btn card-copy" data-agg-check="${aggregate.id}" title="TVBox 体检（全部启用资源）" aria-label="打开 TVBox 体检">${icon('shield', 15)}</button>` : ''}
        </div>
      </div>
      <h3 class="card-title">${escapeHtml(aggregate.name)}</h3>
      <div class="card-path">${escapeHtml(aggregatePath(aggregate))}</div>
      <div class="agg-card-meta">${aggregateMetaHtml(aggregate)}</div>
      <div class="card-foot">
        <div class="card-foot-row">
          <button type="button" class="status-btn ${aggregate.enabled ? '' : 'off'}" data-toggle-aggregate="${aggregate.id}" title="${aggregate.enabled ? '点击停用，停用后公开链接返回 404' : '点击启用'}">
            <i></i>${aggregate.enabled ? '已发布' : '已停用'}
          </button>
          <span class="card-badges">
            ${cacheError ? `<span class="mini-badge warn-badge">缓存异常</span>` : ''}
            ${aggregate.kind === 'book_source' && aggregate.config?.healthFilter === 'reachable' ? `<span class="mini-badge">${icon('shield', 11)}排除疑似失效</span>` : ''}
            ${aggregate.kind === 'profile' ? `<span class="mini-badge">${icon('key', 11)}需要访问密钥</span>` : ''}
            ${aggregate.accessToken ? `<span class="mini-badge">${icon('lock', 11)}受保护</span>` : ''}
          </span>
          <span class="card-edit">配置 ${icon('arrowRight', 13)}</span>
        </div>
        <span class="card-meta" title="${escapeHtml(timeAgo(aggregate.updatedAt))}更新">${formatDateTime(aggregate.updatedAt)} 更新</span>
      </div>
    </article>`;
}

/* ------------------------------------------------------------------ */
/* AI 助手页面                                                          */
/* ------------------------------------------------------------------ */

/**
 * 「AI 设置」弹窗（1.26.0）：入口从设置页迁到 AI 助手页。
 * 复用原设置的字段、校验与接口，关闭时做未保存确认。
 */
async function openAiSettings({ onSaved, onSessionExpired = handleSessionExpired } = {}) {
  let settings;
  try {
    settings = (await api.settings()).settings || {};
    state.settings = settings;
  } catch (err) {
    if (err.status === 401) return onSessionExpired();
    toast(err.message || '无法读取 AI 设置', 'error');
    return;
  }

  let dirty = false;
  let saving = false;
  let revealedSavedKey = '';
  let keyRevealVersion = 0;

  const initialKeyPlaceholder = settings.aiApiKeySet
    ? `已保存 ${settings.aiApiKeyMask || '****'}，留空保持不变`
    : 'sk-...';

  const modal = mountModal({
    title: 'AI 设置',
    subtitle: '兼容 OpenAI Chat Completions 协议：DeepSeek、OpenAI、Moonshot、各类中转站均可。',
    width: 720,
    trapFocus: true,
    beforeClose: async () => {
      if (!dirty) return true;
      return confirmDialog({
        title: '放弃未保存的修改？',
        message: '关闭后本次修改不会保存。',
        confirmText: '放弃',
        cancelText: '继续编辑',
        danger: true,
      });
    },
    bodyHtml: `
      <div class="form-grid">
        <label class="field">
          <span>接口地址 baseURL</span>
          <input id="ai-base" value="${escapeHtml(settings.aiBaseUrl)}" placeholder="https://api.deepseek.com/v1" spellcheck="false" data-autofocus>
          <small>一般以 <code>/v1</code> 结尾，系统会请求 <code>{baseURL}/chat/completions</code></small>
        </label>
        <label class="field">
          <span>模型</span>
          <input id="ai-model" value="${escapeHtml(settings.aiModel)}" placeholder="deepseek-chat" spellcheck="false">
        </label>
      </div>
      <label class="field">
        <span>API Key</span>
        <div class="input-with-btn">
          <input id="ai-key" type="password" autocomplete="off" spellcheck="false" placeholder="${escapeHtml(initialKeyPlaceholder)}">
          <button type="button" class="icon-btn" id="toggle-key" aria-label="显示或隐藏密钥">${icon('eye', 16)}</button>
        </div>
        <small>
          密钥使用 AES-256-GCM 加密保存在数据目录。
          ${
            settings.aiApiKeySet
              ? '<button type="button" class="link-btn" id="view-key">查看已保存密钥</button> · <button type="button" class="link-btn danger-text" id="clear-key">清除密钥</button>'
              : ''
          }
        </small>
      </label>
      <label class="field">
        <span>AI 网关 thinking 紧急覆盖</span>
        <select id="ai-thinking-override">
          ${[['none', '不覆盖（按各模型策略）'], ['always', '总是注入 disabled'], ['never', '从不注入']]
            .map(
              ([value, label]) =>
                `<option value="${value}" ${(settings.aiThinkingOverride || 'none') === value ? 'selected' : ''}>${label}</option>`
            )
            .join('')}
        </select>
        <small>保底开关：优先级高于单个模型的 thinking 策略与下面的模式/阈值，保存在数据库中，保存后立即生效，无需重启容器。</small>
      </label>
      <div class="form-grid">
        <label class="field">
          <span>AI 网关 thinking 模式</span>
          <select id="ai-thinking-mode">
            ${[['', '默认（跟随容器 env）'], ['off', '按阈值自动禁用'], ['passthrough', '永不注入（原样透传）']]
              .map(
                ([value, label]) =>
                  `<option value="${value}" ${(settings.aiThinkingMode || '') === value ? 'selected' : ''}>${label}</option>`
              )
              .join('')}
          </select>
          <small>「按阈值自动禁用」在预算过小或强制工具选择时补 thinking disabled；「永不注入」完全保留上游默认行为。</small>
        </label>
        <label class="field">
          <span>AI 网关 thinking 预算阈值</span>
          <input id="ai-thinking-threshold" type="number" min="0" step="1" value="${escapeHtml(settings.aiThinkingMinMaxTokens || '')}" placeholder="留空=跟随 env（默认 1024）；0=从不注入" autocomplete="off" spellcheck="false">
          <small>max_tokens 低于该值时补 thinking disabled；0 表示消息与 count_tokens 都从不注入。</small>
        </label>
      </div>
      <small class="field-hint">优先级：紧急覆盖 &gt; 每个模型的 thinking 策略 &gt; 此处的模式/阈值 &gt; 容器 env（AI_THINKING_MODE / AI_THINKING_MIN_MAX_TOKENS）&gt; 代码默认（off / 1024）。保存后立即生效，无需重启容器。</small>
      <p class="form-note" id="ai-settings-note" aria-live="polite"></p>
    `,
    footerHtml: `
      <button type="button" class="btn ghost" id="ai-settings-test">保存并测试</button>
      <span class="foot-spacer"></span>
      <button type="button" class="btn ghost" data-cancel>取消</button>
      <button type="button" class="btn primary" id="ai-settings-save">${icon('save', 15)}<span>保存</span></button>
    `,
  });

  const body = modal.bodyEl;
  const note = body.querySelector('#ai-settings-note');
  const keyInput = body.querySelector('#ai-key');
  const keyToggle = body.querySelector('#toggle-key');
  const saveBtn = modal.footerEl.querySelector('#ai-settings-save');
  const testBtn = modal.footerEl.querySelector('#ai-settings-test');
  const clearKeyBtn = body.querySelector('#clear-key');
  const viewKeyBtn = body.querySelector('#view-key');

  const setNote = (text, kind = '') => {
    note.className = `form-note ${kind}`.trim();
    note.textContent = text;
  };
  const setBusy = (busy) => {
    saving = busy;
    saveBtn.disabled = busy;
    testBtn.disabled = busy;
    saveBtn.querySelector('span').textContent = busy ? '保存中…' : '保存';
  };

  body.addEventListener('input', () => {
    dirty = true;
  });
  body.addEventListener('change', () => {
    dirty = true;
  });
  modal.footerEl.querySelector('[data-cancel]').addEventListener('click', () => modal.close());

  const collect = () => {
    const thresholdRaw = String(body.querySelector('#ai-thinking-threshold').value || '').trim();
    if (
      thresholdRaw !== '' &&
      (!/^\d+$/.test(thresholdRaw) || Number(thresholdRaw) > Number.MAX_SAFE_INTEGER)
    ) {
      throw new Error('思考阈值必须是非负整数，或留空跟随 env');
    }
    const payload = {
      aiBaseUrl: body.querySelector('#ai-base').value.trim(),
      aiModel: body.querySelector('#ai-model').value.trim(),
      aiThinkingOverride: body.querySelector('#ai-thinking-override').value || 'none',
      aiThinkingMode: body.querySelector('#ai-thinking-mode').value || '',
      aiThinkingMinMaxTokens: thresholdRaw,
    };
    const key = keyInput.value.trim();
    if (key && key !== revealedSavedKey) payload.aiApiKey = key;
    return payload;
  };

  async function persist(test = false) {
    if (saving) return;
    let payload;
    try {
      payload = collect();
    } catch (err) {
      setNote(err.message, 'error-text');
      return;
    }
    setBusy(true);
    setNote(test ? '正在保存并测试连接…' : '正在保存…');
    try {
      const saved = await api.saveSettings(payload);
      state.settings = saved.settings;
      dirty = false;
      keyRevealVersion += 1;
      keyInput.value = '';
      keyInput.type = 'password';
      keyToggle.innerHTML = icon('eye', 16);
      revealedSavedKey = '';
      keyInput.placeholder = saved.settings.aiApiKeySet
        ? `已保存 ${saved.settings.aiApiKeyMask || '****'}，留空保持不变`
        : 'sk-...';
      body.querySelector('#ai-thinking-threshold').value =
        saved.settings.aiThinkingMinMaxTokens || '';
      toast('AI 设置已保存', 'success');
      if (!test) {
        modal.close();
        onSaved?.(saved.settings);
        return;
      }
      onSaved?.(saved.settings);
      setNote('正在测试 AI 接口连接…');
      try {
        const result = await api.testAi();
        setNote(`连接成功 · ${result.model} · ${result.latencyMs} ms`, 'success-text');
        toast('AI 接口连接正常', 'success');
      } catch (err) {
        if (err.status === 401) return onSessionExpired();
        setNote(`连接失败：${err.message}`, 'error-text');
        toast('AI 接口连接失败', 'error');
      }
    } catch (err) {
      if (err.status === 401) return onSessionExpired();
      setNote(err.message || '保存失败', 'error-text');
    } finally {
      setBusy(false);
    }
  }

  saveBtn.addEventListener('click', () => void persist(false));
  testBtn.addEventListener('click', () => void persist(true));

  keyToggle.addEventListener('click', async () => {
    if (keyInput.type === 'text') {
      keyInput.type = 'password';
      if (revealedSavedKey && keyInput.value === revealedSavedKey) {
        keyInput.value = '';
        revealedSavedKey = '';
      }
      keyToggle.innerHTML = icon('eye', 16);
      return;
    }
    if (!keyInput.value.trim() && state.settings?.aiApiKeySet) {
      keyToggle.disabled = true;
      const versionAtClick = keyRevealVersion;
      try {
        const { apiKey } = await api.revealAiKey();
        if (keyRevealVersion !== versionAtClick || !modal.bodyEl.isConnected) return;
        if (!apiKey) {
          toast('尚未配置 API Key', 'warn');
          return;
        }
        revealedSavedKey = apiKey;
        keyInput.value = apiKey;
      } catch (err) {
        if (err.status === 401) return onSessionExpired();
        toast(err.message || '无法读取密钥', 'error');
        return;
      } finally {
        if (keyToggle.isConnected) keyToggle.disabled = false;
      }
    }
    keyInput.type = 'text';
    keyToggle.innerHTML = icon('eyeOff', 16);
  });

  viewKeyBtn?.addEventListener('click', async () => {
    viewKeyBtn.disabled = true;
    try {
      const { apiKey } = await api.revealAiKey();
      if (!apiKey) {
        toast('尚未配置 API Key', 'warn');
        return;
      }
      const view = mountModal({
        title: '已保存的 API Key',
        subtitle: '仅当前登录会话可见，请勿分享或截图。',
        width: 620,
        bodyHtml: `<pre class="code-block agg-preview-code">${escapeHtml(apiKey)}</pre>`,
        footerHtml: `<button type="button" class="btn ghost" data-close>关闭</button><button type="button" class="btn primary" data-copy>${icon('copy', 15)}复制密钥</button>`,
      });
      view.footerEl.querySelector('[data-close]').addEventListener('click', () => view.close());
      view.footerEl.querySelector('[data-copy]').addEventListener('click', async () => {
        const ok = await copyText(apiKey);
        toast(ok ? '密钥已复制' : '复制失败，请手动选择', ok ? 'success' : 'error');
      });
    } catch (err) {
      if (err.status === 401) return onSessionExpired();
      toast(err.message || '无法读取密钥', 'error');
    } finally {
      if (viewKeyBtn.isConnected) viewKeyBtn.disabled = false;
    }
  });

  clearKeyBtn?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '清除 API Key',
      message: '清除后 AI 助手将无法使用，直到重新填写密钥。',
      confirmText: '清除密钥',
      danger: true,
    });
    if (!ok) return;
    try {
      const saved = await api.saveSettings({ aiApiKey: '' });
      state.settings = saved.settings;
      dirty = false;
      keyRevealVersion += 1;
      keyInput.value = '';
      keyInput.placeholder = 'sk-...';
      clearKeyBtn.remove();
      viewKeyBtn?.remove();
      setNote('密钥已清除', 'success-text');
      toast('密钥已清除', 'success');
      onSaved?.(saved.settings);
    } catch (err) {
      if (err.status === 401) return onSessionExpired();
      setNote(err.message || '清除密钥失败', 'error-text');
    }
  });
}

async function renderAiPage(page) {
  document.title = 'AI 助手 · Sub-Deck';
  page.classList.add('ai-page-mode');
  const configured = aiIsConfigured();

  page.innerHTML = `
    <div class="page-inner ai-page">
      <header class="page-head ai-page-head">
        <div class="page-title">
          <h1>AI 助手</h1>
          <p>描述你需要的配置，AI 会给出完整内容，确认后创建资源。对话会自动保存在当前浏览器中。</p>
        </div>
        <div class="page-actions ai-page-actions">
          <span class="status-pill ${configured ? 'on' : ''}">${configured ? '已配置' : '未配置'}</span>
          <button type="button" class="btn ghost" id="ai-page-clear" disabled>${icon('trash', 16)}<span>清空对话</span></button>
          <button type="button" class="btn ${configured ? 'ghost' : 'primary'}" id="ai-page-settings">${icon('settings', 16)}<span>AI 设置</span></button>
        </div>
      </header>
      <section class="ai-page-mount" aria-label="AI 对话"></section>
    </div>`;

  const clearBtn = page.querySelector('#ai-page-clear');
  const controller = mountAiAssistant(page.querySelector('.ai-page-mount'), {
    mode: 'create',
    aiConfigured: configured,
    showTaskPicker: true,
    onHistoryChange: (count) => {
      clearBtn.disabled = count === 0;
    },
    onCreated: (resource) => {
      syncResourceToState(resource);
      go(`#/r/${resource.id}`);
    },
    onUpdated: (updated) => {
      syncResourceToState(updated);
      toast(`资源「${updated.name}」已更新`, 'success');
    },
  });

  registerCleanup(() => controller.close());
  clearBtn.addEventListener('click', () => controller.clear());
  page.querySelector('#ai-page-settings').addEventListener('click', () => {
    void openAiSettings({
      onSessionExpired: handleSessionExpired,
      onSaved: () => {
        void renderAiPage(page);
      },
    });
  });
}

const AGGREGATE_FILTERS = [
  ['all', '全部'],
  ['substore', '订阅'],
  ['rules', '规则'],
  ['tvbox', 'TVBox'],
  ['book_source', '书源'],
  ['ai', 'AI'],
  ['profile', '整包'],
  ['mcp', 'MCP 聚合'],
];

function aggregateMatchesKind(aggregate, kind) {
  if (!kind || kind === 'all') return true;
  if (kind === 'book_source') return aggregate.kind === 'book_source';
  return aggregate.kind === kind;
}

async function renderAggregates(page, route = {}) {
  let activeKind = AGGREGATE_KIND_KEYS.has(route.kind) ? route.kind : '';
  document.title = activeKind === 'mcp' ? 'MCP 聚合 · Sub-Deck' : '聚合配置 · Sub-Deck';
  let overview = null;
  let mcpLoaded = false;
  let mcpTotal = 0;
  let mcpError = '';
  let mcpController = null;

  page.innerHTML = `
    <div class="page-inner aggregates-page">
      <header class="page-head">
        <div class="page-title">
          <h1>聚合配置</h1>
          <p>用固定链接发布订阅聚合、规则、TVBox 配置、书源、AI 网关、整包配置和 MCP 聚合。资源列表里停用的资源、聚合里停用的源都不会参与生成；MCP 聚合的工具名始终带成员前缀。</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn ghost" id="agg-refresh">${icon('refresh', 16)}<span>刷新</span></button>
          <button type="button" class="btn primary" id="agg-create">${icon('plus', 16)}<span>新建聚合</span></button>
        </div>
      </header>
      <div class="agg-kind-filter" id="agg-kind-filter" role="group" aria-label="聚合类型">
        ${AGGREGATE_FILTERS.map(([key, label]) => {
          const value = key === 'all' ? '' : key;
          const selected = activeKind === value;
          return `<button type="button" class="agg-filter-chip${
            selected ? ' active' : ''
          }" data-agg-filter="${key}" aria-pressed="${selected}">${label}</button>`;
        }).join('')}
      </div>
      <div id="aggregates-notice" class="list-error-stack" role="status" aria-live="polite"></div>
      <div id="aggregates-load-errors" class="list-error-stack"></div>
      <div class="grid aggregates-grid" id="aggregate-grid">
        <div class="agg-generic-host" data-agg-generic-host></div>
        <div class="agg-mcp-host" data-agg-mcp-host></div>
      </div>
    </div>`;

  const grid = page.querySelector('#aggregate-grid');
  const genericHost = page.querySelector('[data-agg-generic-host]');
  const mcpHost = page.querySelector('[data-agg-mcp-host]');
  const kindFilterEl = page.querySelector('#agg-kind-filter');
  const errorsEl = page.querySelector('#aggregates-load-errors');
  const noticeEl = page.querySelector('#aggregates-notice');
  const createBtn = page.querySelector('#agg-create');
  const refreshBtn = page.querySelector('#agg-refresh');

  const paintChips = () => {
    kindFilterEl?.querySelectorAll('[data-agg-filter]').forEach((el) => {
      const value = el.dataset.aggFilter === 'all' ? '' : el.dataset.aggFilter;
      const selected = activeKind === value;
      el.classList.toggle('active', selected);
      el.setAttribute('aria-pressed', String(selected));
    });
  };

  const paintGeneric = () => {
    if (!genericHost) return;
    genericHost.hidden = activeKind === 'mcp';
    if (activeKind === 'mcp') return;
    if (!state.loaded.aggregates) {
      genericHost.innerHTML = '';
      return;
    }
    const items = state.aggregates.filter((aggregate) =>
      aggregateMatchesKind(aggregate, activeKind)
    );
    if (items.length) {
      genericHost.innerHTML = items.map(aggregateCardHtml).join('');
      return;
    }
    if (activeKind) {
      genericHost.innerHTML = `
        <div class="empty">
          <div class="empty-icon">${icon('search', 26)}</div>
          <h2>没有匹配的聚合</h2>
          <p>换个类型筛选试试。</p>
        </div>`;
      return;
    }
    // 全部视图：MCP 尚未加载或已有 MCP 聚合时，不显示“还没有聚合配置”，
    // 避免否定下方仍在加载/已经展示的 MCP 卡片。
    if (!mcpLoaded || mcpTotal > 0) {
      genericHost.innerHTML = '';
      return;
    }
    genericHost.innerHTML = `
      <div class="empty">
        <div class="empty-icon">${icon('layers', 26)}</div>
        <h2>还没有聚合配置</h2>
        <p>聚合配置有七种类型：订阅聚合、规则、TVBox、书源、AI 模型、整包配置和 MCP 聚合，其中规则聚合按代理规则、书源净化规则、书源目录规则分别合并。保存后获得固定公开链接，之后可以随时更换来源。</p>
        <div class="empty-actions"><button type="button" class="btn primary" data-agg-empty-create>${icon('plus', 16)}新建聚合</button></div>
      </div>`;
  };

  const paintMcpVisibility = () => {
    if (mcpHost) {
      mcpHost.hidden = Boolean(activeKind && activeKind !== 'mcp');
    }
    mcpController?.setMode(activeKind === 'mcp' ? 'mcp' : 'all');
  };

  const renderErrors = () => {
    if (!errorsEl) return;
    if (activeKind === 'mcp' || state.loaded.aggregates || !state.loadErrors.aggregates) {
      errorsEl.hidden = true;
      errorsEl.innerHTML = '';
      return;
    }
    errorsEl.hidden = false;
    errorsEl.innerHTML = errorBannerHtml({
      part: 'aggregates',
      title: '聚合数据加载失败',
      message: state.loadErrors.aggregates || '加载失败，请稍后重试',
      detail: '通用聚合列表暂不可用；MCP 聚合可独立加载。',
      testId: 'aggregates-load-error',
    });
  };

  const renderNotice = () => {
    if (!noticeEl) return;
    const message = pendingAggregatesNotice;
    pendingAggregatesNotice = '';
    if (!message) {
      noticeEl.hidden = true;
      noticeEl.innerHTML = '';
      return;
    }
    noticeEl.hidden = false;
    noticeEl.innerHTML = errorBannerHtml({
      part: 'mcpAggNotice',
      title: message,
      message: '已返回 MCP 聚合列表。',
      detail: '刷新列表可确认该聚合是否仍然存在。',
      testId: 'mcp-agg-notice',
    });
  };

  const openMcpCreate = () => {
    openMcpAggregationEditor({
      aggregation: null,
      onSessionExpired: handleSessionExpired,
      onSaved: (saved) => {
        if (saved && saved.id) go(`#/aggregates/mcp/${saved.id}`);
      },
    });
  };

  mcpController = mountMcpAggregationGrid(mcpHost, {
    onSessionExpired: handleSessionExpired,
    onCreate: openMcpCreate,
    onOpen: (id) => go(`#/aggregates/mcp/${id}`),
    onCountChange: ({ total = 0, loaded = false, error = '' } = {}) => {
      mcpTotal = Number(total) || 0;
      mcpLoaded = Boolean(loaded);
      mcpError = error || '';
      if (page.isConnected) paintGeneric();
    },
  });

  const setKind = (nextKind) => {
    const normalized =
      nextKind && nextKind !== 'all' && AGGREGATE_KIND_KEYS.has(nextKind) ? nextKind : '';
    if (activeKind === normalized) return;
    activeKind = normalized;
    const hash = normalized ? `#/aggregates?kind=${normalized}` : '#/aggregates';
    if (location.hash !== hash) {
      history.replaceState(null, '', hash);
      lastHash = hash;
    }
    state.route = { ...(state.route || {}), name: 'aggregates', kind: normalized, mcpId: 0 };
    document.title = normalized === 'mcp' ? 'MCP 聚合 · Sub-Deck' : '聚合配置 · Sub-Deck';
    paintChips();
    renderErrors();
    paintGeneric();
    paintMcpVisibility();
  };

  kindFilterEl?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-agg-filter]');
    if (!chip) return;
    setKind(chip.dataset.aggFilter);
  });

  errorsEl?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-retry-part="aggregates"]');
    if (!button || button.disabled) return;
    button.disabled = true;
    button.textContent = '重试中…';
    button.setAttribute('aria-busy', 'true');
    try {
      await loadGlobalPart('aggregates');
    } catch (err) {
      if (err.status === 401) {
        handleSessionExpired();
        return;
      }
      state.loadErrors.aggregates = errorMessageFor(err);
    }
    if (!page.isConnected) return;
    renderErrors();
    paintGeneric();
  });

  noticeEl?.addEventListener('click', (event) => {
    if (!event.target.closest('[data-retry-part="mcpAggNotice"]')) return;
    pendingAggregatesNotice = '';
    noticeEl.hidden = true;
    noticeEl.innerHTML = '';
    void mcpController?.refresh();
  });

  let overviewPromise = null;
  let openingModal = false;

  const loadOverview = async () => {
    try {
      overview = await api.substoreOverview();
    } catch (err) {
      overview = null;
      if (err.status === 401) handleSessionExpired();
    }
    return overview;
  };

  const ensureOverview = async () => {
    if (overview) return overview;
    if (!overviewPromise) {
      overviewPromise = loadOverview().finally(() => {
        overviewPromise = null;
      });
    }
    return overviewPromise;
  };

  const openAggregate = async (existing = null) => {
    if (openingModal) return;
    openingModal = true;
    try {
      const loaded = await ensureOverview();
      if (!page.isConnected) return;
      openAggregateModal(existing, loaded);
    } finally {
      openingModal = false;
    }
  };

  const openCreate = () => {
    void openAggregate();
  };

  const refreshAll = async () => {
    if (refreshBtn.disabled) return;
    refreshBtn.disabled = true;
    const label = refreshBtn.querySelector('span');
    const originalLabel = label.textContent;
    label.textContent = '刷新中…';
    try {
      await loadOverview();
      if (!page.isConnected) return;
      try {
        const list = await api.aggregates();
        state.aggregates = list.items || [];
        state.aggregateFormats = Array.isArray(list.formats) ? list.formats : [];
      } catch {
        /* 保留当前列表 */
      }
      await mcpController?.refresh();
      if (!page.isConnected) return;
      renderErrors();
      paintGeneric();
      toast('已刷新', 'success');
    } finally {
      refreshBtn.disabled = false;
      label.textContent = originalLabel;
    }
  };

  paintChips();
  renderNotice();
  renderErrors();
  paintGeneric();
  paintMcpVisibility();

  refreshBtn.addEventListener('click', refreshAll);
  createBtn.addEventListener('click', openCreate);

  grid.addEventListener('click', (event) => {
    const toggleBtn = event.target.closest('[data-toggle-aggregate]');
    if (toggleBtn) {
      event.stopPropagation();
      const aggregate = state.aggregates.find(
        (item) => item.id === Number(toggleBtn.dataset.toggleAggregate)
      );
      if (aggregate) toggleAggregateEnabled(aggregate, toggleBtn);
      return;
    }
    const copyBtn = event.target.closest('[data-agg-copy]');
    if (copyBtn) {
      event.stopPropagation();
      const aggregate = state.aggregates.find(
        (item) => item.id === Number(copyBtn.dataset.aggCopy)
      );
      if (aggregate) copyAggregateLink(aggregate);
      return;
    }
    const guideBtn = event.target.closest('[data-guide-aggregate]');
    if (guideBtn) {
      event.stopPropagation();
      openClientGuide({
        type: 'aggregate',
        id: Number(guideBtn.dataset.guideAggregate),
        onSessionExpired: handleSessionExpired,
      });
      return;
    }
    const formatsBtn = event.target.closest('[data-agg-formats]');
    if (formatsBtn) {
      event.stopPropagation();
      const aggregate = state.aggregates.find(
        (item) => item.id === Number(formatsBtn.dataset.aggFormats)
      );
      if (aggregate) {
        openRuleFormats({
          source: { type: 'aggregate', aggregate },
          publicBaseUrl: ((state.settings && state.settings.publicBaseUrl) || location.origin).replace(
            /\/+$/,
            ''
          ),
          onSessionExpired: handleSessionExpired,
        });
      }
      return;
    }
    const checkBtn = event.target.closest('[data-agg-check]');
    if (checkBtn) {
      event.stopPropagation();
      void openTvboxCheckOverview({ onSessionExpired: handleSessionExpired });
      return;
    }
    if (event.target.closest('[data-agg-empty-create]')) {
      openCreate();
      return;
    }
    const card = event.target.closest('[data-agg-id]');
    if (card) {
      const aggregate = state.aggregates.find((item) => item.id === Number(card.dataset.aggId));
      if (aggregate) {
        if (aggregate.kind === 'profile') {
          go(`#/profile/${aggregate.id}`);
        } else {
          void openAggregate(aggregate);
        }
      }
    }
  });

  grid.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.target.closest('button')) return;
    const card = event.target.closest('[data-agg-id]');
    if (!card) return;
    event.preventDefault();
    const aggregate = state.aggregates.find((item) => item.id === Number(card.dataset.aggId));
    if (aggregate) {
      if (aggregate.kind === 'profile') {
        go(`#/profile/${aggregate.id}`);
      } else {
        void openAggregate(aggregate);
      }
    }
  });

  void ensureOverview();
}

async function renderMcpAggregationDetail(page, route) {
  document.title = 'MCP 聚合 · Sub-Deck';
  page.innerHTML = `<div class="page-inner mcp-agg-page"><div class="mcp-agg-detail-host" data-mcp-agg-detail-host></div></div>`;
  const host = page.querySelector('[data-mcp-agg-detail-host]');
  if (!host) return;
  let redirected = false;
  const instance = mountMcpAggregationDetailSection(host, {
    id: route.mcpId,
    onSessionExpired: handleSessionExpired,
    onNotFound: () => {
      if (redirected) return;
      redirected = true;
      pendingAggregatesNotice = 'MCP 聚合不存在或已删除';
      const hash = MCP_AGGREGATES_HASH;
      history.replaceState(null, '', hash);
      lastHash = hash;
      state.route = { name: 'aggregates', kind: 'mcp' };
      void render();
    },
  });
  registerCleanup(() => instance.destroy());
}

function readTvboxSpecConfig(aggregate) {
  const config =
    aggregate && aggregate.kind === 'tvbox' && aggregate.config && typeof aggregate.config === 'object'
      ? aggregate.config
      : {};
  return {
    sources: Array.isArray(config.sources)
      ? config.sources
          .filter((source) => source && typeof source === 'object')
          .map((source) => ({
            name: String(source.name || ''),
            url: String(source.url || ''),
            enabled: source.enabled !== false,
            headers:
              source.headers && typeof source.headers === 'object' && !Array.isArray(source.headers)
                ? source.headers
                : {},
          }))
          .filter((source) => source.url)
      : [],
    customResourceIds: Array.isArray(config.customResourceIds)
      ? config.customResourceIds
          .map((id) => Number(id))
          .filter((id) => Number.isInteger(id) && id > 0)
      : [],
    options: {
      cacheTtl: Number(config.options?.cacheTtl) || 300,
      dedupe: config.options?.dedupe === 'keep' ? 'keep' : 'smart',
      tagNames: Boolean(config.options?.tagNames),
    },
  };
}

function openAggregateModal(existing, overview, options = {}) {
  const isEdit = Boolean(existing);
  const preset = options.preset || options || {};
  const substoreAvailability = getSubstoreAvailability(overview);
  const initialKind =
    existing?.kind || preset.kind || (substoreAvailability.ready ? 'substore' : 'rules');
  let kind = initialKind;

  const selectedSubscriptionNames = new Set(
    aggregateSubscriptionSelection(existing)
  );
  let rulesConfig = {
    ruleType:
      existing?.kind === 'rules' && RULE_TYPE_UI[existing.config?.ruleType]
        ? existing.config.ruleType
        : 'proxy',
    behavior: existing?.kind === 'rules' ? existing.config?.behavior || 'classical' : 'classical',
    format: existing?.kind === 'rules' ? existing.config?.format || 'text' : 'text',
  };
  let selectedRuleIds = new Set(
    existing?.kind === 'rules' && Array.isArray(existing.ruleIds) ? existing.ruleIds : []
  );
  let bookSourceIds = new Set(
    existing?.kind === 'book_source' && Array.isArray(existing.config?.resourceIds)
      ? existing.config.resourceIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
      : Array.isArray(preset.resourceIds)
        ? preset.resourceIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
        : []
  );
  let bookSourceMode =
    existing?.kind === 'book_source'
      ? existing.config?.mode === 'all'
        ? 'all'
        : 'selected'
      : preset.mode === 'selected'
        ? 'selected'
        : 'all';
  let bookSourceHealthFilter =
    existing?.kind === 'book_source'
      ? existing.config?.healthFilter === 'reachable'
        ? 'reachable'
        : 'all'
      : preset.healthFilter === 'reachable'
        ? 'reachable'
        : 'all';
  let tvboxSpec = readTvboxSpecConfig(existing);
  const initialAiIds =
    existing?.kind === 'ai' && Array.isArray(existing.config?.modelIds)
      ? existing.config.modelIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
      : [];
  const initialAiWeights =
    existing?.kind === 'ai' &&
    existing.config?.modelWeights &&
    typeof existing.config.modelWeights === 'object' &&
    !Array.isArray(existing.config.modelWeights)
      ? existing.config.modelWeights
      : {};
  let aiConfig = {
    // 旧聚合没有 config.scene：按对话网关处理，不弹提示。
    scene: existing?.kind === 'ai' ? normalizeAiSceneUi(existing.config?.scene) : 'chat',
    modelIds: new Set(initialAiIds),
    // 编辑器识别 first / weighted / normal；旧 random / round_robin / 未知值 / 缺失按权重展示。
    strategy:
      existing?.kind === 'ai' && existing.config?.strategy === 'first'
        ? 'first'
        : existing?.kind === 'ai' && existing.config?.strategy === 'normal'
          ? 'normal'
          : 'weighted',
    failover: existing?.kind === 'ai' ? existing.config?.failover !== false : true,
    // 编辑态保留输入原文（字符串），提交时才转成 1–100 整数。
    weights: new Map(),
    // D8：聚合级预算随 config.budget 保存；未配置时为 null。
    budget: existing?.kind === 'ai' ? existing.config?.budget || null : null,
  };
  for (const id of initialAiIds) {
    const raw = initialAiWeights[id] ?? initialAiWeights[String(id)];
    const text = raw === undefined || raw === null ? '' : String(raw).trim();
    const value = /^[0-9]+$/.test(text) ? Number(text) : NaN;
    aiConfig.weights.set(id, Number.isInteger(value) && value >= 1 && value <= 100 ? String(value) : '10');
  }
  const aiWeightErrors = new Map();

  const tokenEnabled = hasStoredAccessToken(existing);
  const initialName = existing?.name || preset.name || '';

  const reachableKindActive = () =>
    kind === 'book_source' && bookSourceHealthFilter === 'reachable';

  const pickerActive = (key) => {
    if (key === 'book_source_reachable') return reachableKindActive();
    if (key === 'book_source') return kind === 'book_source' && !reachableKindActive();
    return key === kind;
  };

  const kindPickerHtml = () =>
    Object.entries(AGGREGATE_KIND_UI)
      .map(([key, info]) => {
        const active = pickerActive(key);
        const ready = key !== 'substore' || substoreAvailability.ready;
        const optionKind = key === 'book_source_reachable' ? 'book_source' : key;
        const health = key === 'book_source_reachable' ? 'reachable' : key === 'book_source' ? 'all' : '';
        const label = key === 'book_source_reachable' ? '书源订阅（网络可达）' : info.label;
        return `<button type="button" class="kind-option ${active ? 'active' : ''}" data-agg-kind="${optionKind}" data-agg-health="${health}" role="radio" aria-checked="${active}" ${ready ? '' : 'disabled'}>
          <span class="kind-option-icon kind-${info.theme}">${icon(info.icon, 19)}</span>
          <span class="kind-option-text"><strong>${label}</strong><small>${ready ? info.desc : substoreAvailability.reason}</small></span>
          <span class="kind-check">${icon('check', 15)}</span>
        </button>`;
      })
      .join('') +
    `<button type="button" class="kind-option" data-agg-kind="mcp" data-agg-health="" role="radio" aria-checked="false">
      <span class="kind-option-icon kind-mcp">${icon('link', 19)}</span>
      <span class="kind-option-text"><strong>MCP 聚合</strong><small>聚合多个 MCP；工具名带成员前缀，可先建 0 个成员。</small></span>
      <span class="kind-check">${icon('check', 15)}</span>
    </button>`;

  const fixedKindHtml = () => {
    const info = reachableKindActive() ? AGGREGATE_KIND_UI.book_source_reachable : AGGREGATE_KIND_UI[kind];
    return `<div class="agg-kind-fixed">
      <span class="kind-chip kind-${info.theme}">${icon(info.icon, 14)}${info.label}</span>
      <span>聚合类型创建后不可变更，保证公开链接始终指向同一类内容。</span>
    </div>`;
  };

  const bodyHtml = `
    <div id="agg-kind-picker">${
      isEdit
        ? fixedKindHtml()
        : `<div class="kind-picker" role="radiogroup" aria-label="聚合类型">${kindPickerHtml()}</div>`
    }</div>
    <label class="field">
      <span>名称</span>
      <input id="agg-name" maxlength="80" value="${escapeHtml(initialName)}" placeholder="例如：家庭聚合" autocomplete="off" data-autofocus>
      ${isEdit ? '' : '<small>公开链接会在创建后自动生成并保持固定。</small>'}
    </label>

    <div id="agg-kind-body"></div>

    <div class="secure-box">
      <label class="switch-row">
        <input type="checkbox" id="agg-token-enabled" ${tokenEnabled ? 'checked' : ''}>
        <span>启用访问密钥</span>
      </label>
      <div class="token-row">
        <input id="agg-token" value="${escapeHtml(existing?.accessToken || '')}" placeholder="至少 6 个字符" spellcheck="false" autocomplete="off" ${tokenEnabled ? '' : 'disabled'}>
        <button type="button" class="btn small" id="agg-gen-token">随机生成</button>
      </div>
      <small id="agg-token-hint">启用后，公开链接需追加 <code>?token=密钥</code>。复制链接时会自动带上。</small>
    </div>

    <label class="switch-row">
      <input type="checkbox" id="agg-enabled" ${existing ? (existing.enabled ? 'checked' : '') : 'checked'}>
      <span>发布到公开链接</span>
    </label>

    <p class="form-error" id="agg-error" role="alert" hidden></p>`;

  const modal = mountModal({
    title: isEdit ? '编辑聚合配置' : '新建聚合配置',
    subtitle: isEdit
      ? '保存后立即生效；公开链接与客户端无需修改。'
      : '选择聚合类型并配置来源，保存后立即发布固定链接。',
    width: 820,
    trapFocus: true,
    bodyHtml,
    footerHtml: `
      ${isEdit ? `<button type="button" class="btn ghost danger-text" data-delete>${icon('trash', 15)}删除</button><span class="foot-spacer"></span>` : ''}
      ${isEdit && existing?.kind === 'tvbox' ? `<button type="button" class="btn ghost" data-tvbox-aggregate-check>${icon('shield', 15)}体检</button>` : ''}
      <button type="button" class="btn ghost" data-cancel>取消</button>
      <button type="button" class="btn primary" data-save>${isEdit ? '保存并发布' : '创建聚合'}</button>`,
  });

  const kindBody = modal.bodyEl.querySelector('#agg-kind-body');
  const nameInput = modal.bodyEl.querySelector('#agg-name');
  const tokenCheckbox = modal.bodyEl.querySelector('#agg-token-enabled');
  const tokenInput = modal.bodyEl.querySelector('#agg-token');
  const tokenHint = modal.bodyEl.querySelector('#agg-token-hint');
  const genTokenBtn = modal.bodyEl.querySelector('#agg-gen-token');
  const errorEl = modal.bodyEl.querySelector('#agg-error');
  const saveBtn = modal.footerEl.querySelector('[data-save]');
  const deleteBtn = modal.footerEl.querySelector('[data-delete]');
  modal.footerEl.querySelector('[data-tvbox-aggregate-check]')?.addEventListener('click', () => {
    void openTvboxCheckOverview({ onSessionExpired: handleSessionExpired });
  });

  let busy = false;
  // 整包配置的真实访问密钥只保存在内存中；DOM 只显示 ****，避免密钥进入页面。
  let profileToken =
    existing?.kind === 'profile' && existing.accessToken ? existing.accessToken : '';

  const showError = (message) => {
    errorEl.hidden = false;
    errorEl.textContent = message;
  };
  const clearError = () => {
    errorEl.hidden = true;
    errorEl.textContent = '';
  };

  const validateTvboxInput = () => {
    if (!tvboxSpec.customResourceIds.length && !tvboxSpec.sources.some((source) => source.enabled)) {
      return '请至少勾选一个 TVBox 源';
    }
    return '';
  };

  const renderTvboxPreview = (container, preview) => {
    const stats = preview.stats || {};
    const statItems = [
      ['urls 条目', stats.urls || 0],
      ['所选资源', stats.resources || 0],
      ['多仓资源', stats.multiRepoResources || 0],
      ['单配置', stats.singleResources || 0],
      ['输出大小', formatBytes(preview.bytes || stats.bytes || 0)],
    ];
    const details = [];
    if (stats.multiRepoChildren) {
      details.push(['多仓展开', `${stats.multiRepoChildren} 个单资源`]);
    }
    if (stats.sourceErrors) {
      details.push(['加载失败', `${stats.sourceErrors} 个源`]);
    }
    const warnings = preview.warnings || [];
    const errors = preview.sourceErrors || [];
    const urls = preview.urls || [];
    container.innerHTML = `
      <div class="agg-preview-stats">
        ${statItems
          .map(
            ([label, value]) =>
              `<div class="agg-preview-stat"><strong>${value}</strong><span>${label}</span></div>`
          )
          .join('')}
      </div>
      ${
        details.length
          ? `<div class="agg-preview-details">${details
              .map(([label, value]) => `<span><em>${label}</em>${escapeHtml(value)}</span>`)
              .join('')}</div>`
          : ''
      }
      ${
        errors.length
          ? `<div class="agg-error-box"><strong>源加载失败</strong>${errors
              .map((item) => `<span>${escapeHtml(item.name)}：${escapeHtml(item.message)}</span>`)
              .join('')}</div>`
          : ''
      }
      ${
        warnings.length
          ? `<div class="agg-warning-box"><strong>生成提示</strong>${warnings
              .slice(0, 12)
              .map((item) => `<span>${escapeHtml(item)}</span>`)
              .join('')}${warnings.length > 12 ? `<span>还有 ${warnings.length - 12} 条提示…</span>` : ''}</div>`
          : ''
      }
      <div class="agg-preview-sources">
        <strong>多仓索引 urls</strong>
        ${urls
          .map(
            (item) => `
          <div class="agg-preview-source">
            <span>${escapeHtml(item.name)}</span>
            <em>${item.multiRepo ? '多仓单资源' : item.resourceName ? 'TVBox 源' : '远程地址'}</em>
            <small class="agg-preview-url">${escapeHtml(item.url)}</small>
          </div>`
          )
          .join('')}
      </div>
      <p class="modal-note">预览结果不会写入缓存，也不会影响公开链接。聚合输出只有 <code>{"urls":[...]}</code>，不合并线路。</p>`;
  };

  const renderSubstoreFields = () => {
    const availability = getSubstoreAvailability(overview);
    const subscriptions = Array.isArray(overview?.subscriptions) ? overview.subscriptions : [];
    const items = subscriptions.map((item) => ({
      name: item.name,
      label: item.displayName || item.name,
      detail: [
        item.enabled === false ? '已停用' : '',
        item.name,
        item.host,
        ...(Array.isArray(item.tag) ? item.tag : []),
      ]
        .filter(Boolean)
        .join(' · '),
      missing: false,
    }));
    const known = new Set(items.map((item) => item.name));
    for (const name of selectedSubscriptionNames) {
      if (known.has(name)) continue;
      items.push({
        name,
        label: `${name}（当前列表未找到）`,
        detail: name,
        missing: true,
      });
      known.add(name);
    }

    const rows = items.length
      ? items
          .map(
            (item) => `
          <label class="pick-row ${item.missing ? 'missing' : ''}">
            <input type="checkbox" value="${escapeHtml(item.name)}" ${selectedSubscriptionNames.has(item.name) ? 'checked' : ''}>
            <span>${escapeHtml(item.label)}</span>
            <small>${escapeHtml(item.detail)}</small>
          </label>`
          )
          .join('')
      : '<p class="pick-empty">还没有代理订阅，请先在「资源配置 → 代理订阅」中创建。</p>';

    kindBody.innerHTML = `
      <div class="agg-rules-box">
        <div class="agg-rules-head">
          <div>
            <strong>代理订阅来源</strong>
            <p>直接勾选资源配置里的代理订阅；保存后更换成员，公开链接保持不变。</p>
          </div>
          <button type="button" class="btn small ghost" id="agg-subscriptions-all" ${
            items.length ? '' : 'disabled'
          }>全选</button>
        </div>
        <div class="pick-list" id="agg-subscriptions">${rows}</div>
      </div>
      <p class="modal-note">已选 <strong id="agg-subscriptions-count">${selectedSubscriptionNames.size}</strong> 个代理订阅。节点内容由内置转换核心原样输出。</p>
      ${
        availability.ready
          ? ''
          : `<p class="modal-note warn-note">${escapeHtml(availability.reason)}</p>`
      }`;

    const list = kindBody.querySelector('#agg-subscriptions');
    const countEl = kindBody.querySelector('#agg-subscriptions-count');
    list?.addEventListener('change', (event) => {
      const checkbox = event.target.closest('input[type="checkbox"]');
      if (!checkbox) return;
      if (checkbox.checked) selectedSubscriptionNames.add(checkbox.value);
      else selectedSubscriptionNames.delete(checkbox.value);
      if (countEl) countEl.textContent = String(selectedSubscriptionNames.size);
    });

    kindBody.querySelector('#agg-subscriptions-all')?.addEventListener('click', () => {
      for (const item of items) {
        if (item.missing) continue;
        selectedSubscriptionNames.add(item.name);
      }
      list?.querySelectorAll('input[type="checkbox"]').forEach((input) => {
        if (!input.closest('.missing')) input.checked = true;
      });
      if (countEl) countEl.textContent = String(selectedSubscriptionNames.size);
    });
  };

  const renderRulesFields = () => {
    const ruleType = RULE_TYPE_UI[rulesConfig.ruleType] ? rulesConfig.ruleType : 'proxy';
    rulesConfig.ruleType = ruleType;
    const info = RULE_TYPE_UI[ruleType];
    const isProxy = ruleType === 'proxy';
    const resources = state.resources.filter(
      (item) => item.kind === 'rules' && resourceRuleType(item) === ruleType
    );
    const validIds = new Set(resources.map((item) => item.id));
    for (const id of [...selectedRuleIds]) {
      if (!validIds.has(id)) selectedRuleIds.delete(id);
    }
    const rows = resources.length
      ? resources
          .map((item) => {
            const checked = selectedRuleIds.has(item.id);
            const stats = item.stats || {};
            const meta = isProxy
              ? `${item.behavior} · ${stats.entries || 0} 条规则`
              : [
                  `${stats.rules || 0} 条${info.short}`,
                  stats.duplicates ? `${stats.duplicates} 个重复` : '',
                  stats.missingName ? `${stats.missingName} 个缺名称` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
            return `<label class="agg-rule ${checked ? 'selected' : ''} ${item.enabled ? '' : 'is-off'}" data-rule-row="${item.id}" data-rule-enabled="${item.enabled ? '1' : '0'}" data-rule-behavior="${escapeHtml(item.behavior)}">
              <input type="checkbox" data-rule-id="${item.id}" ${checked ? 'checked' : ''}>
              <span class="agg-rule-main">
                <span class="agg-rule-name">${escapeHtml(item.name)}</span>
                <span class="agg-rule-meta">${escapeHtml(meta)}</span>
              </span>
              <span class="agg-rule-state" data-rule-state></span>
            </label>`;
          })
          .join('')
      : `<p class="agg-empty-note">还没有${info.label}资源。请先在「资源配置」中新建${info.label}。</p>`;

    const typePicker = isEdit
      ? `<div class="agg-kind-fixed">
          <span class="kind-chip kind-${info.theme}">${icon(info.icon, 14)}${info.label}</span>
          <span>规则子类型创建后不可变更，保证公开链接始终输出同一类规则。</span>
        </div>`
      : `<div class="kind-picker rule-type-kinds agg-rule-type-picker" role="radiogroup" aria-label="规则子类型">
          ${RULE_TYPE_ORDER.map((key) => {
            const option = RULE_TYPE_UI[key];
            const active = key === ruleType;
            return `<button type="button" class="kind-option ${active ? 'active' : ''}" data-agg-rule-type="${key}" role="radio" aria-checked="${active}">
              <span class="kind-option-icon kind-${option.theme}">${icon(option.icon, 19)}</span>
              <span class="kind-option-text"><strong>${option.label}</strong><small>${option.desc}</small></span>
              <span class="kind-check">${icon('check', 15)}</span>
            </button>`;
          }).join('')}
        </div>`;

    kindBody.innerHTML = `
      ${typePicker}
      ${
        isProxy
          ? `<div class="form-grid">
              <label class="field">
                <span>规则 behavior</span>
                <select id="agg-rules-behavior">
                  ${['classical', 'domain', 'ipcidr']
                    .map(
                      (value) =>
                        `<option value="${value}" ${rulesConfig.behavior === value ? 'selected' : ''}>${value}</option>`
                    )
                    .join('')}
                </select>
                <small>只会合并 behavior 一致的资源，其余资源生成时跳过。</small>
              </label>
              <label class="field">
                <span>输出格式</span>
                <select id="agg-rules-format">
                  <option value="text" ${rulesConfig.format === 'text' ? 'selected' : ''}>text（逐行规则）</option>
                  <option value="yaml" ${rulesConfig.format === 'yaml' ? 'selected' : ''}>yaml（payload）</option>
                </select>
                <small>mihomo / Nikki rule-provider 均可直接使用。</small>
              </label>
            </div>`
          : `<p class="modal-note">${info.label}输出为带唯一 ID 的 JSON 数组，可直接通过 Legado 的网络导入或一键链接导入。</p>`
      }
      <div class="agg-rules-box">
        <div class="agg-rules-head">
          <div><strong>${info.label}资源</strong><p>勾选要合并的资源；资源列表里停用的资源会保留勾选，但暂时不参与输出。</p></div>
          <button type="button" class="btn small ghost" id="agg-rules-select-enabled">全选已启用</button>
        </div>
        <div class="agg-rules-list" id="agg-rules-list">${rows}</div>
      </div>
      <p class="modal-note">已选 <strong id="agg-rules-count">${selectedRuleIds.size}</strong> 个资源。${
        isProxy
          ? '生成时会精确去重规则行，并跳过停用或 behavior 不一致的资源。'
          : '生成时会按规则内容去重并重新分配唯一 ID，停用的资源会跳过。'
      }</p>`;

    const behaviorSelect = kindBody.querySelector('#agg-rules-behavior');
    const formatSelect = kindBody.querySelector('#agg-rules-format');
    const listEl = kindBody.querySelector('#agg-rules-list');
    const countEl = kindBody.querySelector('#agg-rules-count');

    const refreshRuleStates = () => {
      const behavior = behaviorSelect?.value || '';
      kindBody.querySelectorAll('[data-rule-row]').forEach((row) => {
        const enabled = row.dataset.ruleEnabled === '1';
        const rowBehavior = row.dataset.ruleBehavior;
        const selected = Boolean(row.querySelector('input')?.checked);
        const stateEl = row.querySelector('[data-rule-state]');
        let text = '参与合并';
        let stateClass = 'ok';
        if (!enabled) {
          text = '已停用';
          stateClass = 'off';
        } else if (isProxy && rowBehavior !== behavior) {
          text = 'behavior 不一致';
          stateClass = 'warn';
        }
        if (stateEl) {
          stateEl.textContent = text;
          stateEl.className = `agg-rule-state ${stateClass}`;
        }
        row.classList.toggle('selected', selected);
      });
      countEl.textContent = String(selectedRuleIds.size);
    };

    behaviorSelect?.addEventListener('change', () => {
      rulesConfig.behavior = behaviorSelect.value;
      refreshRuleStates();
    });
    formatSelect?.addEventListener('change', () => {
      rulesConfig.format = formatSelect.value;
    });
    listEl.addEventListener('change', (event) => {
      const checkbox = event.target.closest('[data-rule-id]');
      if (!checkbox) return;
      const id = Number(checkbox.dataset.ruleId);
      if (checkbox.checked) selectedRuleIds.add(id);
      else selectedRuleIds.delete(id);
      refreshRuleStates();
    });
    kindBody.querySelector('#agg-rules-select-enabled')?.addEventListener('click', () => {
      kindBody.querySelectorAll('[data-rule-row]').forEach((row) => {
        if (row.dataset.ruleEnabled !== '1') return;
        const checkbox = row.querySelector('input');
        if (!checkbox) return;
        checkbox.checked = true;
        selectedRuleIds.add(Number(row.dataset.ruleRow));
      });
      refreshRuleStates();
    });

    kindBody.querySelectorAll('[data-agg-rule-type]').forEach((button) => {
      button.addEventListener('click', () => {
        const nextType = button.dataset.aggRuleType;
        if (!RULE_TYPE_UI[nextType] || nextType === rulesConfig.ruleType) return;
        rulesConfig.ruleType = nextType;
        // 不同子类型的资源不能混用，切换后清空已选成员。
        selectedRuleIds.clear();
        clearError();
        renderRulesFields();
      });
    });

    refreshRuleStates();
  };

  let healthPreviewTimer = null;
  let healthPreviewSeq = 0;

  const healthPreviewHtml = (preview) => {
    const stats = preview.stats || {};
    const stat = (label, value) =>
      `<div class="agg-preview-stat"><strong>${Number(value) || 0}</strong><span>${label}</span></div>`;
    return `
      <div class="agg-preview-stats bs-health-stats">
        ${stat('合并', stats.merged)}
        ${stat('排除', stats.excluded)}
        ${stat('保留', stats.retained)}
        ${stat('未知', stats.unknown)}
        ${stat('未体检', stats.unchecked)}
        ${stat('过期', stats.expired)}
      </div>
      <p class="modal-note">其中：未知/未体检/过期保留；过期按未知处理，不会排除。</p>
      ${(preview.warnings || [])
        .map((warning) => `<div class="agg-warning-box">${icon('info', 14)}<span>${escapeHtml(warning)}</span></div>`)
        .join('')}`;
  };

  const requestHealthPreview = async () => {
    clearTimeout(healthPreviewTimer);
    if (kind !== 'book_source') return;
    const box = kindBody.querySelector('#agg-book-health-preview');
    if (!box) return;
    const seq = ++healthPreviewSeq;
    box.innerHTML = '<span class="check-muted">正在统计…</span>';
    try {
      const preview = await api.previewBookSourceHealthAggregate({
        mode: bookSourceMode,
        resourceIds: bookSourceMode === 'selected' ? [...bookSourceIds].join(',') : '',
        healthFilter: bookSourceHealthFilter,
      });
      if (seq !== healthPreviewSeq || !box.isConnected || kind !== 'book_source') return;
      box.innerHTML = healthPreviewHtml(preview);
    } catch (err) {
      if (seq !== healthPreviewSeq || !box.isConnected) return;
      box.innerHTML = `<div class="agg-error-box">${icon('alert', 14)}<span>${escapeHtml(err.message || '无法预估书源健康状态')}</span><button type="button" class="link-btn" data-agg-health-retry>重试</button></div>`;
      box.querySelector('[data-agg-health-retry]')?.addEventListener('click', requestHealthPreview);
    }
  };

  const scheduleHealthPreview = () => {
    clearTimeout(healthPreviewTimer);
    healthPreviewTimer = setTimeout(requestHealthPreview, 300);
  };

  const renderBookSourceFields = () => {
    const resources = state.resources.filter((item) => item.kind === 'legado_book_source');
    const validIds = new Set(resources.map((item) => item.id));
    for (const id of [...bookSourceIds]) {
      if (!validIds.has(id)) bookSourceIds.delete(id);
    }
    const enabledCount = resources.filter((item) => item.enabled).length;
    const rows = resources.length
      ? resources
          .map((item) => {
            const checked = bookSourceIds.has(item.id);
            const stats = item.stats || {};
            const details = [
              `${stats.bookSources || 0} 个书源`,
              stats.duplicates ? `${stats.duplicates} 个重复` : '',
              stats.missingName ? `${stats.missingName} 个缺名称` : '',
              item.sourceUrl ? '有第三方来源' : '',
            ].filter(Boolean);
            if (bookSourceMode === 'all') {
              return `<div class="agg-rule ${item.enabled ? 'selected' : 'is-off'}" data-book-row="${item.id}">
                <span class="agg-rule-main">
                  <span class="agg-rule-name">${escapeHtml(item.name)}</span>
                  <span class="agg-rule-meta">${escapeHtml(details.join(' · '))}</span>
                </span>
                <span class="agg-rule-state ${item.enabled ? 'ok' : 'off'}">${item.enabled ? '自动参与' : '已停用，不参与'}</span>
              </div>`;
            }
            return `<label class="agg-rule ${checked ? 'selected' : ''} ${item.enabled ? '' : 'is-off'}" data-book-row="${item.id}" data-book-enabled="${item.enabled ? '1' : '0'}">
              <input type="checkbox" data-book-id="${item.id}" ${checked ? 'checked' : ''}>
              <span class="agg-rule-main">
                <span class="agg-rule-name">${escapeHtml(item.name)}</span>
                <span class="agg-rule-meta">${escapeHtml(details.join(' · '))}</span>
              </span>
              <span class="agg-rule-state ${item.enabled ? 'ok' : 'off'}">${item.enabled ? '参与合并' : '已停用'}</span>
            </label>`;
          })
          .join('')
      : '<p class="agg-empty-note">还没有书源合集。请先在「资源配置 → 书源合集」中新建，创建时可直接填写第三方链接导入。</p>';

    const modePicker = `<div class="kind-picker rule-type-kinds agg-rule-type-picker" id="agg-book-mode-picker" role="radiogroup" aria-label="书源订阅成员模式">
      <button type="button" class="kind-option ${bookSourceMode === 'all' ? 'active' : ''}" data-agg-book-mode="all" role="radio" aria-checked="${bookSourceMode === 'all'}">
        <span class="kind-option-icon kind-book">${icon('layers', 19)}</span>
        <span class="kind-option-text"><strong>自动包含全部合集</strong><small>所有启用中的书源合集自动合并；新增合集无需修改订阅。</small></span>
        <span class="kind-check">${icon('check', 15)}</span>
      </button>
      <button type="button" class="kind-option ${bookSourceMode === 'selected' ? 'active' : ''}" data-agg-book-mode="selected" role="radio" aria-checked="${bookSourceMode === 'selected'}">
        <span class="kind-option-icon kind-book">${icon('list', 19)}</span>
        <span class="kind-option-text"><strong>手动选择合集</strong><small>只合并勾选的书源合集，适合拆分多个订阅。</small></span>
        <span class="kind-check">${icon('check', 15)}</span>
      </button>
    </div>`;

    kindBody.innerHTML = `
      ${modePicker}
      <div class="agg-rules-box">
        <div class="agg-rules-head">
          <div><strong>书源合集</strong><p>${
            bookSourceMode === 'all'
              ? '按创建顺序自动合并全部启用中的合集，停用的合集不参与。'
              : '勾选要合并的书源合集；停用的资源会保留勾选，但暂时不参与输出。'
          }</p></div>
          ${
            bookSourceMode === 'selected'
              ? `<button type="button" class="btn small ghost" id="agg-book-select-enabled" ${resources.length ? '' : 'disabled'}>全选已启用</button>`
              : ''
          }
        </div>
        <div class="agg-rules-list" id="agg-book-list">${rows}</div>
      </div>
      <div class="agg-health-box" id="agg-book-health">
        <div class="agg-rules-head">
          <div><strong>网络可达过滤</strong><p>可选。只排除最近 30 天内明确疑似失效的书源，不改动书源内容。</p></div>
        </div>
        <div class="kind-picker rule-type-kinds bs-health-modes" role="radiogroup" aria-label="书源健康过滤">
          <button type="button" class="kind-option ${bookSourceHealthFilter === 'all' ? 'active' : ''}" data-agg-health-filter="all" role="radio" aria-checked="${bookSourceHealthFilter === 'all'}">
            <span class="kind-option-icon kind-book">${icon('book', 19)}</span>
            <span class="kind-option-text"><strong>全部书源</strong><small>不过滤（默认）</small></span>
            <span class="kind-check">${icon('check', 15)}</span>
          </button>
          <button type="button" class="kind-option ${bookSourceHealthFilter === 'reachable' ? 'active' : ''}" data-agg-health-filter="reachable" role="radio" aria-checked="${bookSourceHealthFilter === 'reachable'}">
            <span class="kind-option-icon kind-book">${icon('shield', 19)}</span>
            <span class="kind-option-text"><strong>排除疑似失效</strong><small>仅排除 30 天内明确疑似失效</small></span>
            <span class="kind-check">${icon('check', 15)}</span>
          </button>
        </div>
        <div id="agg-book-health-preview" class="agg-health-preview"><span class="check-muted">正在统计…</span></div>
      </div>
      <p class="modal-note">${
        bookSourceMode === 'all'
          ? `当前 <strong>${enabledCount}</strong> 个启用中的书源合集会自动加入，新增合集立即生效。生成时按 <code>bookSourceUrl</code> 去重，先创建的合集优先。`
          : `已选 <strong id="agg-book-count">${bookSourceIds.size}</strong> 个书源合集。生成时按 <code>bookSourceUrl</code> 去重，保留最先出现的书源。`
      } 输出为 Legado 可直接导入的 JSON 数组。</p>`;

    kindBody.querySelectorAll('[data-agg-book-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        const next = button.dataset.aggBookMode;
        if (next === bookSourceMode) return;
        bookSourceMode = next;
        clearError();
        renderBookSourceFields();
      });
    });

    kindBody.querySelectorAll('[data-agg-health-filter]').forEach((button) => {
      button.addEventListener('click', async () => {
        const next = button.dataset.aggHealthFilter;
        if (next === bookSourceHealthFilter) return;
        if (
          isEdit &&
          existing?.kind === 'book_source' &&
          (existing.config?.healthFilter === 'reachable' ? 'reachable' : 'all') !== next
        ) {
          const ok = await confirmDialog({
            title: '切换健康过滤？',
            message: `保存后公开链接 ${aggregatePath(existing)} 的内容会变化；已连接的客户端下次刷新时生效。书源本身不会被修改。`,
            confirmText: '切换并保存',
          });
          if (!ok) return;
        }
        bookSourceHealthFilter = next;
        clearError();
        paintKindPicker();
        const fixedChip = modal.bodyEl.querySelector('.agg-kind-fixed .kind-chip');
        if (fixedChip) {
          const info = next === 'reachable' ? AGGREGATE_KIND_UI.book_source_reachable : AGGREGATE_KIND_UI.book_source;
          fixedChip.innerHTML = `${icon(info.icon, 14)}${info.label}`;
        }
        renderBookSourceFields();
      });
    });

    if (bookSourceMode !== 'selected') {
      scheduleHealthPreview();
      return;
    }

    const listEl = kindBody.querySelector('#agg-book-list');
    const countEl = kindBody.querySelector('#agg-book-count');
    const refreshState = () => {
      kindBody.querySelectorAll('[data-book-row]').forEach((row) => {
        const checked = Boolean(row.querySelector('input')?.checked);
        row.classList.toggle('selected', checked);
      });
      countEl.textContent = String(bookSourceIds.size);
    };

    listEl.addEventListener('change', (event) => {
      const checkbox = event.target.closest('[data-book-id]');
      if (!checkbox) return;
      const id = Number(checkbox.dataset.bookId);
      if (checkbox.checked) bookSourceIds.add(id);
      else bookSourceIds.delete(id);
      refreshState();
      scheduleHealthPreview();
    });
    kindBody.querySelector('#agg-book-select-enabled')?.addEventListener('click', () => {
      kindBody.querySelectorAll('[data-book-row]').forEach((row) => {
        if (row.dataset.bookEnabled !== '1') return;
        const checkbox = row.querySelector('input');
        if (!checkbox) return;
        checkbox.checked = true;
        bookSourceIds.add(Number(row.dataset.bookRow));
      });
      refreshState();
      scheduleHealthPreview();
    });

    refreshState();
    scheduleHealthPreview();
  };

  let prepareAiForSave = () => true;

  const renderAiFields = () => {
    const resources = state.resources.filter((item) => item.kind === 'ai_model');
    const resourceById = new Map(resources.map((item) => [item.id, item]));
    for (const id of [...aiConfig.modelIds]) {
      if (!resourceById.has(id)) {
        aiConfig.modelIds.delete(id);
        aiConfig.weights.delete(id);
        aiWeightErrors.delete(id);
      }
    }
    for (const id of [...aiWeightErrors.keys()]) {
      if (!aiConfig.modelIds.has(id)) aiWeightErrors.delete(id);
    }

    const selectedIds = () => [...aiConfig.modelIds].filter((id) => resourceById.has(id));
    const sceneAccepts = (item) =>
      Boolean(item) && aiSceneAcceptsModelTypeUi(aiConfig.scene, item.ai?.modelType);
    const isIncompatible = (id) => {
      const item = resourceById.get(id);
      return Boolean(item) && !sceneAccepts(item);
    };
    const incompatibleSelected = () => selectedIds().filter(isIncompatible);
    const compatibleUnselected = () => unselected().filter(sceneAccepts);
    const sceneInfo = AI_SCENE_UI[normalizeAiSceneUi(aiConfig.scene)];
    const isReady = (item) => Boolean(item.ai?.hasKey || item.ai?.auth === 'none');
    const statusOf = (item) => {
      if (!item.enabled) return { text: '已停用', className: 'off' };
      if (isReady(item)) return { text: '可用', className: 'ok' };
      return { text: '缺少密钥', className: 'warn' };
    };
    const unselected = () => resources.filter((item) => !aiConfig.modelIds.has(item.id));
    const enabledUnselected = () =>
      resources.filter((item) => item.enabled && !aiConfig.modelIds.has(item.id));
    const weightRaw = (id) => aiConfig.weights.get(id) ?? '10';
    const announce = (message) => {
      const live = kindBody.querySelector('#agg-ai-live');
      if (live) live.textContent = message;
    };
    const scrollToElement = (el) => {
      if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
    };

    const rowHtml = (id, index, ids) => {
      const item = resourceById.get(id);
      const status = statusOf(item);
      const incompatible = !sceneAccepts(item);
      const protocol = aiEndpointShortList(item.ai) || '未配置端点';
      const model = item.ai?.model || '未填写模型';
      const meta = `${protocol} · ${model}`;
      const error = aiWeightErrors.get(id) || '';
      const inputId = `agg-ai-weight-${id}`;
      const errorId = `agg-ai-weight-error-${id}`;
      const describedBy = error ? `agg-ai-weight-help ${errorId}` : 'agg-ai-weight-help';
      const typeBadge = aiModelTypeBadgeHtml(item.ai?.modelType);
      return `<li class="agg-ai-model-row ${item.enabled ? '' : 'is-off'} ${incompatible ? 'is-incompat' : ''}" data-ai-model-id="${id}">
        <span class="agg-ai-index" aria-hidden="true">${index + 1}</span>
        <span class="agg-ai-main">
          <span class="agg-ai-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
          <span class="agg-ai-meta" title="${escapeHtml(meta)}">${typeBadge} ${escapeHtml(meta)}</span>
          ${incompatible ? `<span class="agg-ai-incompat-reason">该模型是「${escapeHtml(AI_MODEL_TYPE_UI[normalizeAiModelTypeUi(item.ai?.modelType)].label)}」，不能加入${escapeHtml(sceneInfo.label)}。</span>` : ''}
        </span>
        <span class="agg-ai-status agg-rule-state ${incompatible ? 'warn' : status.className}">${incompatible ? '不兼容' : status.text}</span>
        <span class="agg-ai-weight">
          <label class="agg-ai-weight-label" for="${inputId}">权重</label>
          <input type="number" class="agg-ai-weight-input" id="${inputId}" data-ai-weight="${id}" min="1" max="100" step="1" inputmode="numeric" autocomplete="off" value="${escapeHtml(weightRaw(id))}" aria-label="${escapeHtml(`「${item.name}」的权重`)}" aria-describedby="${describedBy}" ${error ? 'aria-invalid="true"' : ''}>
        </span>
        <span class="agg-ai-actions">
          <button type="button" class="icon-btn agg-ai-action-btn" data-ai-action="up" title="上移" aria-label="${escapeHtml(`上移「${item.name}」`)}" ${index === 0 ? 'disabled' : ''}>${icon('arrowUp', 14)}</button>
          <button type="button" class="icon-btn agg-ai-action-btn" data-ai-action="down" title="下移" aria-label="${escapeHtml(`下移「${item.name}」`)}" ${index === ids.length - 1 ? 'disabled' : ''}>${icon('arrowDown', 14)}</button>
          <button type="button" class="icon-btn agg-ai-action-btn" data-ai-action="remove" title="移除" aria-label="${escapeHtml(`从聚合中移除「${item.name}」`)}">${icon('x', 14)}</button>
        </span>
        <p class="agg-ai-weight-error" id="${errorId}" role="alert" ${error ? '' : 'hidden'}>${escapeHtml(error)}</p>
      </li>`;
    };

    const listHtml = () => {
      const ids = selectedIds();
      if (!ids.length) {
        const message = enabledUnselected().length
          ? '还没有选择模型。从上方下拉框添加模型，或点击「添加全部已启用」。至少添加 1 个模型后才能保存。'
          : '还没有选择模型。从上方下拉框添加模型；当前没有可一键添加的已启用模型。至少添加 1 个模型后才能保存。';
        return `<li class="agg-ai-empty"><p class="agg-empty-note">${escapeHtml(message)}</p></li>`;
      }
      return ids.map((id, index) => rowHtml(id, index, ids)).join('');
    };

    const addRowHtml = () => {
      const options = unselected();
      const compatible = compatibleUnselected();
      const allSelected = options.length === 0;
      const noCompatible = !allSelected && compatible.length === 0;
      const canAddAll = enabledUnselected().some(sceneAccepts);
      const incompatibleOptions = options.filter((item) => !sceneAccepts(item));
      if (!aiConfig.modelIds.size && compatible.length === 0) {
        const typeShort = sceneInfo.modelTypes
          .map((type) => AI_MODEL_TYPE_UI[type].short)
          .join(' / ');
        return `<div class="agg-ai-add-row agg-ai-add-empty">
          <p class="agg-empty-note">该聚合还没有${escapeHtml(typeShort)}模型。请先在「资源配置 → AI 模型」创建，或把已有模型改为「${escapeHtml(typeShort)}」类型。</p>
          <button type="button" class="btn small" data-ai-action="create-model">${icon('plus', 14)}新建 AI 模型</button>
        </div>`;
      }
      let optionHtml;
      if (allSelected) {
        optionHtml = '<option value="" selected disabled>已添加全部模型</option>';
      } else if (noCompatible) {
        optionHtml = '<option value="" selected disabled>没有兼容的可添加模型</option>';
      } else {
        optionHtml = `<option value="" selected disabled>选择要添加的模型…</option>${compatible
          .map((item) => {
            const suffix = !item.enabled ? '（已停用）' : isReady(item) ? '' : '（缺少密钥）';
            return `<option value="${item.id}">${escapeHtml(`${item.name}${suffix}`)}</option>`;
          })
          .join('')}${incompatibleOptions
          .map((item) => {
            const short = AI_MODEL_TYPE_UI[normalizeAiModelTypeUi(item.ai?.modelType)].short;
            return `<option value="" disabled>${escapeHtml(`${item.name}（不兼容：${short}）`)}</option>`;
          })
          .join('')}`;
      }
      return `<select class="agg-ai-add-select" id="agg-ai-add-select" aria-label="选择要添加的模型" ${allSelected || noCompatible ? 'disabled' : ''}>${optionHtml}</select>
        <button type="button" class="btn small agg-ai-add-btn" id="agg-ai-add-btn" data-ai-action="add" disabled>${icon('plus', 14)}添加</button>
        <button type="button" class="btn small ghost agg-ai-add-all" id="agg-ai-add-all" data-ai-action="add-all" ${canAddAll ? '' : 'disabled'}${canAddAll ? '' : ' title="没有未添加的已启用模型"'}>添加全部已启用</button>`;
    };

    const updateDerived = () => {
      const summaryEl = kindBody.querySelector('#agg-ai-summary');
      if (!summaryEl) return;
      const ids = selectedIds();
      const available = ids.filter((id) => {
        const item = resourceById.get(id);
        return item.enabled && isReady(item);
      }).length;
      if (!ids.length) {
        summaryEl.hidden = true;
        summaryEl.innerHTML = '';
        summaryEl.classList.remove('is-error');
      } else {
        summaryEl.hidden = false;
        if (aiConfig.strategy === 'first') {
          summaryEl.classList.remove('is-error');
          summaryEl.innerHTML = `已选 <strong>${ids.length}</strong> 个 · 可用 <strong>${available}</strong> 个 · 当前策略不使用权重（设置已保留）。`;
        } else if (aiConfig.strategy === 'normal') {
          summaryEl.classList.remove('is-error');
          summaryEl.innerHTML = `已选 <strong>${ids.length}</strong> 个 · 可用 <strong>${available}</strong> 个 · 常规策略按客户端 model 匹配同名模型；权重设置已保留。`;
        } else if (aiWeightErrors.size) {
          summaryEl.classList.add('is-error');
          summaryEl.innerHTML = `已选 <strong>${ids.length}</strong> 个 · 可用 <strong>${available}</strong> 个 · 权重合计 —；有 <strong>${aiWeightErrors.size}</strong> 个权重待修正。`;
        } else {
          const total = ids.reduce((sum, id) => {
            const value = Number(weightRaw(id));
            return sum + (Number.isInteger(value) && value >= 1 && value <= 100 ? value : 10);
          }, 0);
          summaryEl.classList.remove('is-error');
          summaryEl.innerHTML = `已选 <strong>${ids.length}</strong> 个 · 可用 <strong>${available}</strong> 个 · 权重合计 <strong>${total}</strong>；权重 1–100，默认 10，按相对比例分配，不必合计 100。`;
        }
      }
      const warningEl = kindBody.querySelector('#agg-ai-warning');
      if (warningEl) {
        warningEl.hidden = !ids.length || available > 0;
        const warningText = warningEl.querySelector('span');
        if (warningText) {
          warningText.textContent =
            aiConfig.strategy === 'normal'
              ? '，网关会拒绝请求；请启用模型或补充 API Key。常规策略下请求会返回 503。'
              : '，网关会拒绝请求；请启用模型或补充 API Key。';
        }
      }
      // 场景不兼容使用独立警告条，不改写 #agg-ai-warning 的锁定文案。
      const sceneWarningEl = kindBody.querySelector('#agg-ai-scene-warning');
      if (sceneWarningEl) {
        const incompatIds = incompatibleSelected();
        sceneWarningEl.hidden = !incompatIds.length;
        sceneWarningEl.textContent = incompatIds.length
          ? `有 ${incompatIds.length} 个模型与当前场景不兼容，请移除后再保存。`
          : '';
      }
      const sceneHint = kindBody.querySelector('#agg-ai-scene-hint');
      if (sceneHint) {
        const typeLabels = sceneInfo.modelTypes
          .map((type) => AI_MODEL_TYPE_UI[type].label)
          .join(' / ');
        sceneHint.textContent = `当前场景：${sceneInfo.label} · 接受「${typeLabels}」模型 · 入站 ${sceneInfo.endpoints.join('、')}${
          aiConfig.scene === 'speech'
            ? '；/v1/audio/speech 只命中语音合成，/v1/audio/transcriptions 只命中语音识别。'
            : ''
        }`;
        sceneHint.className = 'agg-ai-scene-hint';
      }
      // 常规策略只在“故障转移开启但没有同名组”时提示，不阻塞保存。
      const failoverNote = kindBody.querySelector('#agg-ai-failover-note');
      if (failoverNote) {
        const modelCounts = new Map();
        for (const id of ids) {
          const model = String(resourceById.get(id)?.ai?.model || '').trim();
          if (!model) continue;
          modelCounts.set(model, (modelCounts.get(model) || 0) + 1);
        }
        const hasSameName = [...modelCounts.values()].some((count) => count > 1);
        failoverNote.hidden = !(
          aiConfig.strategy === 'normal' &&
          aiConfig.failover &&
          ids.length > 0 &&
          !hasSameName
        );
      }
      const overflowEl = kindBody.querySelector('#agg-ai-overflow');
      if (overflowEl) {
        overflowEl.hidden = ids.length <= 20;
        overflowEl.textContent = ids.length > 20 ? `已选 ${ids.length} 个模型，建议精简以方便排障。` : '';
      }
      const listEl = kindBody.querySelector('#agg-ai-list');
      if (listEl) listEl.classList.toggle('is-empty', ids.length === 0);
    };

    const paintAddRow = () => {
      const addRow = kindBody.querySelector('#agg-ai-add-row');
      if (addRow) addRow.innerHTML = addRowHtml();
    };

    const paintList = () => {
      const listEl = kindBody.querySelector('#agg-ai-list');
      if (listEl) listEl.innerHTML = listHtml();
      updateDerived();
    };

    const refreshStructure = () => {
      paintList();
      paintAddRow();
      updateDerived();
    };

    const paintWeightError = (id, message) => {
      const row = kindBody.querySelector(`[data-ai-model-id="${id}"]`);
      if (!row) return;
      const input = row.querySelector('[data-ai-weight]');
      const errorEl = row.querySelector('.agg-ai-weight-error');
      if (!input || !errorEl) return;
      if (message) {
        errorEl.hidden = false;
        errorEl.textContent = message;
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', `agg-ai-weight-help agg-ai-weight-error-${id}`);
      } else {
        errorEl.hidden = true;
        errorEl.textContent = '';
        input.removeAttribute('aria-invalid');
        input.setAttribute('aria-describedby', 'agg-ai-weight-help');
      }
    };

    const commitWeight = (id, input) => {
      const raw = input ? input.value : weightRaw(id);
      const text = String(raw ?? '').trim();
      if (!text) {
        aiConfig.weights.set(id, '10');
        if (input) input.value = '10';
        aiWeightErrors.delete(id);
        paintWeightError(id, '');
        updateDerived();
        return true;
      }
      if (/^[0-9]+$/.test(text)) {
        const value = Number(text);
        if (Number.isInteger(value) && value >= 1 && value <= 100) {
          aiConfig.weights.set(id, String(value));
          if (input) input.value = String(value);
          aiWeightErrors.delete(id);
          paintWeightError(id, '');
          updateDerived();
          return true;
        }
      }
      aiConfig.weights.set(id, String(raw ?? ''));
      aiWeightErrors.set(id, '权重需为 1–100 的整数。');
      paintWeightError(id, '权重需为 1–100 的整数。');
      updateDerived();
      return false;
    };

    const applyStrategyView = () => {
      const strategy = aiConfig.strategy;
      const weighted = strategy === 'weighted';
      const first = strategy === 'first';
      const normal = strategy === 'normal';
      const listEl = kindBody.querySelector('#agg-ai-list');
      if (listEl) {
        listEl.classList.toggle('is-first', first);
        listEl.classList.toggle('is-normal', normal);
      }
      const strategyHint = kindBody.querySelector('#agg-ai-strategy-hint');
      if (strategyHint) {
        strategyHint.textContent = first
          ? '按已选顺序从第 1 个可用模型开始。'
          : normal
            ? '按客户端请求的 model 精确匹配聚合内的同名模型资源；不会改用其他模型。'
            : '按权重随机选择首个模型。';
      }
      const strategyNote = kindBody.querySelector('#agg-ai-strategy-note');
      if (strategyNote) {
        strategyNote.hidden = !normal;
        strategyNote.textContent = normal
          ? '匹配区分大小写；聚合内没有该模型时按协议返回 404，同名模型存在但当前不可用会返回 503。'
          : '';
      }
      const failoverHint = kindBody.querySelector('#agg-ai-failover-hint');
      if (failoverHint) {
        failoverHint.textContent = first
          ? aiConfig.failover
            ? '失败时按顺序尝试下一个模型。'
            : '关闭后只使用第 1 个模型，失败直接返回。'
          : normal
            ? aiConfig.failover
              ? '失败时按顺序切换到下一个同名模型资源。'
              : '只使用第一个可用的同名模型资源，失败直接返回。'
            : aiConfig.failover
              ? '失败时在未尝试的模型中按剩余权重继续。'
              : '关闭后只尝试抽中的 1 个模型，失败直接返回。';
      }
      const orderHint = kindBody.querySelector('#agg-ai-order-hint');
      if (orderHint) {
        orderHint.textContent = first
          ? '按此顺序从第 1 个可用模型开始；权重设置会保留，切回「权重」后继续使用。'
          : normal
            ? '顺序决定同名模型资源的故障切换优先级。'
            : '顺序决定列表展示和「首个生效」的起点；权重按概率抽样，顺序不改变概率。';
      }
      const legacyNote = kindBody.querySelector('#agg-ai-legacy-note');
      if (legacyNote) legacyNote.hidden = !weighted || resources.length === 0;
      updateDerived();
    };

    const focusRowWeight = (id) => {
      const input = kindBody.querySelector(`[data-ai-model-id="${id}"] [data-ai-weight]`);
      if (input) {
        input.focus();
        scrollToElement(input);
      }
      return input;
    };

    const focusRowAction = (id, action) => {
      const button = kindBody.querySelector(`[data-ai-model-id="${id}"] [data-ai-action="${action}"]`);
      if (button && !button.disabled) {
        button.focus();
        scrollToElement(button);
        return button;
      }
      return null;
    };

    const focusAfterAdd = (id) => {
      if (aiConfig.strategy === 'weighted') focusRowWeight(id);
      else focusRowAction(id, 'remove');
    };

    const addSelected = () => {
      const select = kindBody.querySelector('#agg-ai-add-select');
      const id = Number(select?.value);
      const item = resourceById.get(id);
      if (!select || !item || aiConfig.modelIds.has(id)) return;
      aiConfig.modelIds.add(id);
      aiConfig.weights.set(id, '10');
      aiWeightErrors.delete(id);
      refreshStructure();
      const position = selectedIds().indexOf(id) + 1;
      announce(`已添加「${item.name}」，当前第 ${position} 位。`);
      focusAfterAdd(id);
    };

    const addAllEnabled = () => {
      const candidates = enabledUnselected();
      if (!candidates.length) return;
      for (const item of candidates) {
        aiConfig.modelIds.add(item.id);
        aiConfig.weights.set(item.id, '10');
        aiWeightErrors.delete(item.id);
      }
      refreshStructure();
      announce(`已添加 ${candidates.length} 个已启用模型，当前共 ${aiConfig.modelIds.size} 个。`);
      focusAfterAdd(candidates[0].id);
    };

    const moveModel = (id, delta) => {
      const ids = selectedIds();
      const index = ids.indexOf(id);
      const targetIndex = index + delta;
      if (index < 0 || targetIndex < 0 || targetIndex >= ids.length) return;
      const item = resourceById.get(id);
      [ids[index], ids[targetIndex]] = [ids[targetIndex], ids[index]];
      aiConfig.modelIds = new Set(ids);
      refreshStructure();
      const direction = delta < 0 ? 'up' : 'down';
      const position = selectedIds().indexOf(id) + 1;
      announce(`「${item.name}」已${delta < 0 ? '上移' : '下移'}到第 ${position} 位。`);
      if (!focusRowAction(id, direction)) {
        const other = direction === 'up' ? 'down' : 'up';
        if (!focusRowAction(id, other)) focusRowAction(id, 'remove');
      }
    };

    const removeModel = (id) => {
      const ids = selectedIds();
      const index = ids.indexOf(id);
      const item = resourceById.get(id);
      if (index < 0 || !item) return;
      aiConfig.modelIds.delete(id);
      aiConfig.weights.delete(id);
      aiWeightErrors.delete(id);
      refreshStructure();
      announce(`已移除「${item.name}」，当前共 ${aiConfig.modelIds.size} 个模型。`);
      const rows = [...kindBody.querySelectorAll('#agg-ai-list [data-ai-model-id]')];
      let target = null;
      if (rows.length) {
        const nextRow = rows[index] || rows[rows.length - 1];
        target = nextRow.querySelector('[data-ai-action="remove"]');
      } else {
        target = kindBody.querySelector('#agg-ai-add-select');
      }
      if (target) {
        target.focus();
        scrollToElement(target);
      }
    };

    const strategy = aiConfig.strategy;
    const weighted = strategy === 'weighted';
    const first = strategy === 'first';
    const normal = strategy === 'normal';
    kindBody.innerHTML = `
      <div class="agg-ai-section">
        <div class="agg-rules-box agg-ai-scene-box" id="agg-ai-scene">
          <div class="agg-ai-scene-head"><strong>网关场景</strong></div>
          <div class="agg-ai-scene-grid" role="radiogroup" aria-label="网关场景">
            ${AI_SCENE_ORDER.map((scene) => {
              const info = AI_SCENE_UI[scene];
              const checked = aiConfig.scene === scene;
              return `<button type="button" class="agg-ai-scene-option ${checked ? 'active' : ''}" data-ai-scene="${scene}" role="radio" aria-checked="${checked}"><strong>${info.label}</strong><small>${info.modelTypes.map((type) => AI_MODEL_TYPE_UI[type].short).join(' / ')}</small></button>`;
            }).join('')}
          </div>
          <p class="agg-ai-scene-hint" id="agg-ai-scene-hint"></p>
        </div>
        <div class="agg-rules-box agg-ai-strategy-box">
          <div class="agg-ai-strategy-grid">
            <label class="field agg-ai-strategy-field">
              <span>切换策略</span>
              <select id="agg-ai-strategy" aria-describedby="agg-ai-strategy-hint agg-ai-strategy-note">
                <option value="first" ${first ? 'selected' : ''}>首个生效</option>
                <option value="weighted" ${weighted ? 'selected' : ''}>权重</option>
                <option value="normal" ${normal ? 'selected' : ''}>常规</option>
              </select>
              <small class="agg-ai-hint" id="agg-ai-strategy-hint"></small>
              <small class="agg-ai-hint" id="agg-ai-strategy-note" ${normal ? '' : 'hidden'}></small>
            </label>
            <div class="agg-ai-failover">
              <span class="agg-ai-failover-label">故障转移</span>
              <label class="switch-row">
                <input type="checkbox" id="agg-ai-failover" aria-describedby="agg-ai-failover-hint agg-ai-failover-note" ${aiConfig.failover ? 'checked' : ''}>
                <span>上游失败时自动切换下一个模型</span>
              </label>
              <small class="agg-ai-hint" id="agg-ai-failover-hint"></small>
              <small class="agg-ai-hint" id="agg-ai-failover-note" hidden>当前没有同名模型，故障转移不会生效。</small>
            </div>
          </div>
          <p class="agg-ai-legacy-note" id="agg-ai-legacy-note" ${weighted && resources.length ? '' : 'hidden'}>${icon('info', 13)}<span>「随机切换 / 轮询」已合并为「权重」；旧聚合按等权处理，保存后完成升级。</span></p>
        </div>
        <div class="agg-rules-box agg-ai-models-box">
          <div class="agg-rules-head">
            <div><strong id="agg-ai-models-title">已选模型</strong><p id="agg-ai-order-hint"></p></div>
          </div>
          ${
            resources.length
              ? `<div class="agg-ai-add-row" id="agg-ai-add-row"></div>
            <ol class="agg-ai-list${first ? ' is-first' : normal ? ' is-normal' : ''}" id="agg-ai-list" aria-labelledby="agg-ai-models-title"></ol>
            <div class="agg-warning-box agg-ai-scene-warning" id="agg-ai-scene-warning" role="alert" hidden></div>
            <div class="agg-warning-box agg-ai-warning" id="agg-ai-warning" hidden><strong>当前没有可用模型</strong><span>，网关会拒绝请求；请启用模型或补充 API Key。</span></div>
            <div class="agg-ai-summary" id="agg-ai-summary" hidden></div>
            <div class="agg-ai-overflow" id="agg-ai-overflow" hidden></div>
            <span class="sr-only" id="agg-ai-weight-help">权重 1–100，默认 10，按相对比例分配，不必合计 100。</span>`
              : '<p class="agg-empty-note agg-ai-empty-resources">还没有 AI 模型资源。请先在「资源配置 → AI 模型」中添加上游模型。</p>'
          }
          <p class="sr-only" id="agg-ai-live" role="status" aria-live="polite"></p>
        </div>
        <details class="agg-advanced agg-ai-budget" id="agg-ai-budget">
          <summary>预算与限额</summary>
          ${budgetFieldsHtml('agg-ai-budget', aiConfig.budget, {
            tokenBudget: tokenBudgetAppliesToScene(aiConfig.scene),
            unitLabel:
              AI_SCENE_BUDGET_UNIT_LABELS[normalizeAiSceneUi(aiConfig.scene)] || '非 token 单位',
          })}
          <div class="budget-preview-box" data-agg-budget-preview>
            <span class="budget-preview-empty">${existing?.kind === 'ai' ? '当前周期用量加载中…' : '保存后可查看当前周期用量。'}</span>
          </div>
        </details>
        <details class="agg-advanced agg-ai-protocol">
          <summary>网关协议：Anthropic Messages · OpenAI Chat Completions · OpenAI Responses</summary>
          <p class="agg-ai-protocol-note">Claude Code 使用 /v1/messages；OpenAI 客户端使用 /v1/chat/completions 或 /v1/responses；Responses 只直通配置了对应端点的模型。</p>
        </details>
      </div>`;

    paintAddRow();
    paintList();
    applyStrategyView();

    prepareAiForSave = () => {
      const budgetState = readBudgetFields(kindBody.querySelector('#agg-ai-budget'));
      if (budgetState.errors.length) {
        showError(budgetState.errors[0]);
        toast(budgetState.errors[0], 'error', 5200);
        announce(budgetState.errors[0]);
        const firstInvalid = kindBody.querySelector('#agg-ai-budget [data-budget-field]');
        firstInvalid?.focus();
        return false;
      }
      let valid = true;
      // 仅常规策略不参与权重校验；first / weighted 保持原有校验与提示路径。
      if (aiConfig.strategy !== 'normal') {
        for (const input of kindBody.querySelectorAll('[data-ai-weight]')) {
          const id = Number(input.dataset.aiWeight);
          if (!aiConfig.modelIds.has(id)) continue;
          if (!commitWeight(id, input)) valid = false;
        }
      }
      for (const id of aiConfig.modelIds) {
        if (!aiConfig.weights.has(id)) aiConfig.weights.set(id, '10');
      }
      if (valid) return true;
      if (aiConfig.strategy === 'first') {
        aiConfig.strategy = 'weighted';
        const strategySelect = kindBody.querySelector('#agg-ai-strategy');
        if (strategySelect) strategySelect.value = 'weighted';
        applyStrategyView();
      }
      const message = `有 ${aiWeightErrors.size} 个权重无效，请修正后再保存。`;
      showError(message);
      toast(message, 'error', 5200);
      announce(message);
      const firstInput = [...kindBody.querySelectorAll('[data-ai-weight]')].find((input) =>
        aiWeightErrors.has(Number(input.dataset.aiWeight))
      );
      if (firstInput) {
        firstInput.focus();
        firstInput.scrollIntoView({ block: 'center' });
      }
      return false;
    };

    const sectionEl = kindBody.querySelector('.agg-ai-section');
    if (existing?.kind === 'ai') {
      api
        .aggregateAiBudget(existing.id)
        .then((data) => {
          if (!kindBody.isConnected) return;
          const preview = kindBody.querySelector('[data-agg-budget-preview]');
          if (preview) preview.innerHTML = budgetUsagePreviewHtml(data?.usage, data?.budget);
        })
        .catch(() => {
          const preview = kindBody.querySelector('[data-agg-budget-preview]');
          if (preview) {
            preview.innerHTML = '<span class="budget-preview-empty">当前周期用量读取失败。</span>';
          }
        });
    }
    sectionEl.addEventListener('change', (event) => {
      const target = event.target;
      if (target.matches('#agg-ai-strategy')) {
        const next =
          target.value === 'first'
            ? 'first'
            : target.value === 'normal'
              ? 'normal'
              : 'weighted';
        if (next !== aiConfig.strategy) {
          aiConfig.strategy = next;
          applyStrategyView();
          announce(
            next === 'weighted'
              ? '已切换到权重策略，权重列已显示。'
              : next === 'normal'
                ? '已切换到常规策略，权重输入已隐藏，已保存的权重设置已保留。'
                : '已切换到首个生效策略，权重设置已保留。'
          );
        }
        return;
      }
      if (target.matches('#agg-ai-failover')) {
        aiConfig.failover = target.checked;
        applyStrategyView();
        announce(target.checked ? '故障转移已开启。' : '故障转移已关闭。');
        return;
      }
      if (target.matches('#agg-ai-add-select')) {
        const addBtn = kindBody.querySelector('#agg-ai-add-btn');
        if (addBtn) addBtn.disabled = !target.value;
        return;
      }
      if (target.matches('[data-ai-weight]')) {
        commitWeight(Number(target.dataset.aiWeight), target);
      }
    });
    sectionEl.addEventListener('keydown', (event) => {
      const target = event.target;
      if (target.matches('[data-ai-weight]') && event.key === 'Enter') {
        event.preventDefault();
        commitWeight(Number(target.dataset.aiWeight), target);
      }
    });
    sectionEl.addEventListener('input', (event) => {
      const target = event.target;
      if (!target.matches('[data-ai-weight]')) return;
      const id = Number(target.dataset.aiWeight);
      aiConfig.weights.set(id, target.value);
      if (!aiWeightErrors.has(id)) return;
      const text = target.value.trim();
      const value = /^[0-9]+$/.test(text) ? Number(text) : NaN;
      if (!text || (Number.isInteger(value) && value >= 1 && value <= 100)) {
        aiWeightErrors.delete(id);
        paintWeightError(id, '');
        updateDerived();
      }
    });
    sectionEl.addEventListener('click', (event) => {
      const sceneButton = event.target.closest('[data-ai-scene]');
      if (!sceneButton || sceneButton.dataset.aiScene === aiConfig.scene) return;
      aiConfig.scene = sceneButton.dataset.aiScene;
      renderKindBody();
    });
    sectionEl.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-ai-action]');
      if (!button || button.disabled) return;
      const action = button.dataset.aiAction;
      if (action === 'create-model') {
        openCreateModal({ kind: 'ai_model', modelType: sceneInfo.modelTypes[0] });
        return;
      }
      if (action === 'add') {
        addSelected();
        return;
      }
      if (action === 'add-all') {
        addAllEnabled();
        return;
      }
      const row = button.closest('[data-ai-model-id]');
      if (!row) return;
      const id = Number(row.dataset.aiModelId);
      if (action === 'up') moveModel(id, -1);
      else if (action === 'down') moveModel(id, 1);
      else if (action === 'remove') removeModel(id);
    });
  };

  const renderTvboxFields = () => {
    kindBody.innerHTML = `
      <div class="agg-editor-head">
        <strong>TVBox 源</strong>
        <span>勾选「资源配置」中的 TVBox 源。聚合只输出 <code>{"urls":[...]}</code> 多仓索引；多仓型资源会展开为其中的单资源地址，普通 TVBox 源使用自身的公开链接。影视仓直接使用多仓索引；若之前导入过旧单仓配置，请先在影视仓删除旧线路再重新导入。只有只认 sites / lives 的旧客户端才需要「兼容单仓」地址。</span>
      </div>
      <div class="agg-custom-list" id="agg-custom-list"></div>
      <div class="agg-inline-actions">
        <button type="button" class="btn small ghost" id="agg-test-merge">${icon('play', 14)}预览多仓</button>
      </div>
      <div id="agg-tvbox-preview"></div>
      ${
        tvboxSpec.sources.length
          ? `<p class="modal-note warn-note">此聚合保留了 ${tvboxSpec.sources.length} 个旧版远程地址，仍会输出到 urls。<button type="button" class="link-btn" id="agg-tvbox-clear-legacy">清除旧版地址</button></p>`
          : ''
      }`;

    const customListEl = kindBody.querySelector('#agg-custom-list');
    const previewEl = kindBody.querySelector('#agg-tvbox-preview');
    const testBtn = kindBody.querySelector('#agg-test-merge');
    kindBody.querySelector('#agg-tvbox-clear-legacy')?.addEventListener('click', () => {
      tvboxSpec.sources = [];
      renderTvboxFields();
    });

    const paintCustom = () => {
      const candidates = state.resources.filter((item) => item.kind === 'tvbox_json');
      customListEl.innerHTML = candidates.length
        ? candidates
            .map((item) => {
              const multiRepo = Boolean(item.stats?.multiRepo);
              const urls = Number(item.stats?.urls) || 0;
              return `
          <label class="agg-custom-item">
            <input type="checkbox" data-custom-resource="${item.id}" ${
                tvboxSpec.customResourceIds.includes(item.id) ? 'checked' : ''
              }>
            <span>
              <strong>${escapeHtml(item.name)}</strong>
              <small>${item.enabled ? '已启用' : '已停用，暂不参与'} · ${
                multiRepo ? `多仓 · ${urls} 个单资源` : '单配置'
              }${item.sourceUrl ? ' · 有第三方来源' : ''}</small>
            </span>
          </label>`;
            })
            .join('')
        : '<p class="agg-empty-note">还没有 TVBox 源。请先在「资源配置」中新建 TVBox 源，可直接粘贴 TVBox 多仓 JSON，或在创建时填写第三方链接导入。</p>';
    };

    const runTest = async () => {
      clearError();
      const message = validateTvboxInput();
      if (message) {
        showError(message);
        return;
      }
      testBtn.disabled = true;
      const originalLabel = testBtn.innerHTML;
      testBtn.innerHTML = '<span class="agg-spinner"></span>生成中…';
      previewEl.innerHTML = '<div class="agg-loading"><span class="agg-spinner"></span><span>正在生成多仓索引…</span></div>';
      try {
        const result = await api.previewTvbox({
          config: {
            sources: tvboxSpec.sources,
            customResourceIds: [...tvboxSpec.customResourceIds],
          },
        });
        if (!previewEl.isConnected) return;
        renderTvboxPreview(previewEl, result.preview);
      } catch (err) {
        if (err.status === 401) {
          modal.close();
          handleSessionExpired();
          return;
        }
        if (!previewEl.isConnected) return;
        previewEl.innerHTML = `<div class="agg-error-box"><strong>预览失败</strong><span>${escapeHtml(
          err.message || '未知错误'
        )}</span></div>`;
      } finally {
        if (testBtn.isConnected) {
          testBtn.disabled = false;
          testBtn.innerHTML = originalLabel;
        }
      }
    };

    paintCustom();

    customListEl.addEventListener('change', (event) => {
      const checkbox = event.target.closest('[data-custom-resource]');
      if (!checkbox) return;
      const id = Number(checkbox.dataset.customResource);
      if (checkbox.checked) {
        if (!tvboxSpec.customResourceIds.includes(id)) tvboxSpec.customResourceIds.push(id);
      } else {
        tvboxSpec.customResourceIds = tvboxSpec.customResourceIds.filter(
          (value) => value !== id
        );
      }
    });
    testBtn.addEventListener('click', runTest);
  };

  const renderProfileCreateFields = () => {
    kindBody.innerHTML = `
      <div class="agg-rules-box profile-create-box">
        <div class="profile-create-icon">${icon('shield', 26)}</div>
        <div class="profile-create-text">
          <strong>整包 mihomo / Nikki 配置</strong>
          <p>创建后进入独立编辑器，可配置代理订阅、规则集、策略组、白名单设置与最终规则。默认模板为 <code>PROXY / AUTO / DIRECT / REJECT</code>，最终规则 <code>MATCH,PROXY</code>。</p>
          <ul class="profile-create-list">
            <li>${icon('lock', 13)}访问密钥强制启用并自动生成，公开链接缺少密钥时返回 404。</li>
            <li>${icon('globe', 13)}订阅与规则集通过 Sub-Deck 公开链接引用，不在配置里暴露管理端地址。</li>
            <li>${icon('clock', 13)}保存后自动生成版本，可在编辑器「历史」中查看差异与恢复。</li>
          </ul>
        </div>
      </div>`;
  };

  const renderKindBody = () => {
    updateTokenMode();
    if (kind === 'substore') renderSubstoreFields();
    else if (kind === 'rules') renderRulesFields();
    else if (kind === 'ai') renderAiFields();
    else if (kind === 'book_source') renderBookSourceFields();
    else if (kind === 'profile') renderProfileCreateFields();
    else renderTvboxFields();
  };

  const paintKindPicker = () => {
    modal.bodyEl.querySelectorAll('[data-agg-kind]').forEach((el) => {
      const active = pickerActive(
        el.dataset.aggKind === 'book_source' && el.dataset.aggHealth === 'reachable'
          ? 'book_source_reachable'
          : el.dataset.aggKind
      );
      el.classList.toggle('active', active);
      el.setAttribute('aria-checked', String(active));
    });
  };

  modal.bodyEl.querySelector('#agg-kind-picker')?.addEventListener('click', (event) => {
    const option = event.target.closest('[data-agg-kind]');
    if (!option || option.disabled) return;
    if (option.dataset.aggKind === 'mcp') {
      modal.close();
      openMcpAggregationEditor({
        aggregation: null,
        onSessionExpired: handleSessionExpired,
        onSaved: (saved) => {
          if (saved && saved.id) go(`#/aggregates/mcp/${saved.id}`);
        },
      });
      return;
    }
    kind = option.dataset.aggKind;
    if (option.dataset.aggHealth === 'reachable') bookSourceHealthFilter = 'reachable';
    else if (option.dataset.aggHealth === 'all') bookSourceHealthFilter = 'all';
    clearError();
    paintKindPicker();
    renderKindBody();
  });

  nameInput.addEventListener('input', () => {
    clearError();
  });

  const updateTokenMode = () => {
    if (kind === 'ai') {
      tokenCheckbox.disabled = true;
      tokenCheckbox.checked = true;
      tokenInput.disabled = false;
      tokenInput.readOnly = false;
      if (tokenInput.value === '****') tokenInput.value = '';
      if (!tokenInput.value.trim()) tokenInput.value = generateToken();
      tokenHint.innerHTML = 'AI 网关必须启用访问密钥。已自动生成，可点击「随机生成」更换；客户端通过 <code>x-api-key</code> 或 <code>Authorization: Bearer</code> 携带。';
      return;
    }
    if (kind === 'profile') {
      tokenCheckbox.disabled = true;
      tokenCheckbox.checked = true;
      if (!profileToken) profileToken = generateToken();
      // 只显示掩码；真实密钥保存在内存中，保存时随 payload 发送。
      tokenInput.value = '****';
      tokenInput.readOnly = true;
      tokenInput.disabled = false;
      tokenHint.innerHTML = '整包配置包含订阅访问密钥，必须启用访问密钥。已自动生成，页面只显示 <code>****</code>；创建后可在编辑器中轮换。公开链接缺少密钥时返回 404。';
      return;
    }
    tokenCheckbox.disabled = false;
    tokenInput.readOnly = false;
    if (tokenInput.value === '****') tokenInput.value = '';
    tokenInput.disabled = !tokenCheckbox.checked;
    tokenHint.innerHTML = '启用后，公开链接需追加 <code>?token=密钥</code>。复制链接时会自动带上。';
  };

  tokenCheckbox.addEventListener('change', () => {
    tokenInput.disabled = !tokenCheckbox.checked;
    if (tokenCheckbox.checked && !tokenInput.value) tokenInput.value = generateToken();
  });
  genTokenBtn.addEventListener('click', () => {
    if (kind === 'profile') {
      profileToken = generateToken();
      tokenInput.value = '****';
      tokenCheckbox.checked = true;
      return;
    }
    tokenInput.value = generateToken();
    tokenInput.disabled = false;
    tokenCheckbox.checked = true;
  });

  const collect = () => {
    const name = nameInput.value.trim();
    const slug = existing?.slug || autoGenerateSlug(name, AGGREGATE_SLUG_FALLBACK);
    const payload = {
      name,
      slug,
      kind,
      accessToken:
        kind === 'profile'
          ? profileToken
          : tokenCheckbox.checked
            ? tokenInput.value.trim()
            : '',
      enabled: modal.bodyEl.querySelector('#agg-enabled').checked,
    };

    if (kind === 'substore') {
      payload.subscriptions = [...selectedSubscriptionNames];
    } else if (kind === 'rules') {
      payload.config =
        rulesConfig.ruleType === 'proxy'
          ? {
              ruleType: 'proxy',
              behavior: rulesConfig.behavior,
              format: rulesConfig.format,
            }
          : { ruleType: rulesConfig.ruleType };
      payload.ruleIds = [...selectedRuleIds];
    } else if (kind === 'ai') {
      const modelWeights = {};
      for (const id of aiConfig.modelIds) {
        const raw = String(aiConfig.weights.get(id) ?? '10').trim();
        const value = /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
        modelWeights[String(id)] =
          Number.isInteger(value) && value >= 1 && value <= 100 ? value : 10;
      }
      payload.config = {
        modelIds: [...aiConfig.modelIds],
        scene: aiConfig.scene,
        strategy:
          aiConfig.strategy === 'first'
            ? 'first'
            : aiConfig.strategy === 'normal'
              ? 'normal'
              : 'weighted',
        failover: aiConfig.failover,
        modelWeights,
        budget: readBudgetFields(kindBody.querySelector('#agg-ai-budget')).budget,
      };
    } else if (kind === 'book_source') {
      payload.config =
        bookSourceMode === 'all'
          ? { mode: 'all', healthFilter: bookSourceHealthFilter }
          : {
              mode: 'selected',
              resourceIds: [...bookSourceIds],
              healthFilter: bookSourceHealthFilter,
            };
    } else if (kind === 'profile') {
      // 创建时使用服务端默认模板，随后跳转独立编辑器继续配置。
      payload.config = existing?.kind === 'profile' ? existing.config : {};
    } else {
      payload.config = {
        sources: tvboxSpec.sources.map((source) => ({
          name: source.name,
          url: source.url,
          enabled: source.enabled !== false,
          headers: source.headers || {},
        })),
        customResourceIds: [...tvboxSpec.customResourceIds],
        options: { ...tvboxSpec.options },
      };
    }
    return payload;
  };

  const validate = (payload) => {
    if (!payload.name) return '请填写名称';
    if (payload.name.length > 80) return '名称不能超过 80 个字符';
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(payload.slug)) {
      return '自动生成的公开链接无效，请重试';
    }
    if (payload.accessToken && payload.accessToken.length < 6) {
      return '访问密钥至少需要 6 个字符';
    }
    if (payload.kind === 'substore' && !payload.subscriptions.length) {
      return '请至少选择一个代理订阅';
    }
    if (payload.kind === 'rules' && !payload.ruleIds.length) {
      const info = RULE_TYPE_UI[payload.config?.ruleType] || RULE_TYPE_UI.proxy;
      return `请至少勾选一个${info.label}资源`;
    }
    if (payload.kind === 'ai') {
      if (!payload.accessToken) return 'AI 网关必须启用访问密钥';
      if (!payload.config.modelIds.length) return '请至少选择一个 AI 模型';
      return '';
    }
    if (payload.kind === 'profile' && !payload.accessToken) {
      return '整包配置必须启用访问密钥';
    }
    if (
      payload.kind === 'book_source' &&
      payload.config.mode !== 'all' &&
      !payload.config.resourceIds.length
    ) {
      return '请至少勾选一个书源合集';
    }
    if (payload.kind === 'tvbox') return validateTvboxInput();
    return '';
  };

  const setBusy = (value) => {
    busy = value;
    saveBtn.disabled = value;
    if (deleteBtn) deleteBtn.disabled = value;
  };

  const finishSuccess = (result) => {
    syncAggregateToState(result.aggregate);
    modal.close();
    toast(isEdit ? '聚合配置已更新' : '聚合配置已创建', 'success');
    if (Array.isArray(result.warnings) && result.warnings.length) {
      toast(result.warnings[0], 'warn', 5200);
    }
    if (result.aggregate.kind === 'profile') {
      // 整包配置使用独立全页编辑器；创建/保存后直接进入，避免二次弹窗。
      go(`#/profile/${result.aggregate.id}`, { skipLeaveGuard: true });
      return;
    }
    if (options.openLinksOnSuccess && result.aggregate.kind === 'book_source') {
      openBookSourceLinks(result.aggregate.name, aggregateUrl(result.aggregate), {
        healthFilter: result.aggregate.config?.healthFilter,
      });
    }
    render();
  };

  const submit = async () => {
    if (busy) return;
    clearError();
    if (kind === 'ai' && !prepareAiForSave()) return;
    if (kind === 'ai') {
      const nextBudget = readBudgetFields(kindBody.querySelector('#agg-ai-budget')).budget;
      const previousBudget = existing?.kind === 'ai' ? existing.config?.budget || null : null;
      if (!(await confirmZeroQuota(zeroQuotaChanges(previousBudget, nextBudget)))) return;
    }
    const payload = collect();
    const message = validate(payload);
    if (message) {
      showError(message);
      return;
    }
    setBusy(true);
    const label = saveBtn.textContent;
    saveBtn.textContent = '保存中…';
    let revision = existing?.revision;
    let force = false;
    let createAttempts = 0;
    try {
      while (true) {
        try {
          const result = isEdit
            ? await api.updateAggregate(existing.id, { ...payload, revision, force })
            : await api.createAggregate(payload);
          finishSuccess(result);
          return;
        } catch (err) {
          // 新建时标识冲突自动换一个随机后缀，用户无需手填 slug。
          if (err.status === 409 && !isEdit && createAttempts < 4) {
            createAttempts += 1;
            payload.slug = withRandomSlugSuffix(
              autoGenerateSlug(payload.name, AGGREGATE_SLUG_FALLBACK)
            );
            continue;
          }
          if (err.status === 409 && isEdit && !force) {
            const serverAggregate = err.data && err.data.aggregate;
            const ok = await confirmDialog({
              title: '保存冲突',
              message: '该聚合配置已在其他地方被修改。要用当前内容覆盖服务器版本吗？',
              confirmText: '覆盖保存',
              danger: true,
            });
            if (!ok) {
              showError('已取消保存');
              return;
            }
            force = true;
            revision = serverAggregate ? serverAggregate.revision : undefined;
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      if (err.status === 401) {
        modal.close();
        handleSessionExpired();
        return;
      }
      const failureMessage = err.message || '保存失败';
      showError(failureMessage);
      toast(failureMessage, 'error', 5200);
    } finally {
      setBusy(false);
      saveBtn.textContent = label;
    }
  };

  saveBtn.addEventListener('click', submit);
  modal.bodyEl.querySelector('#agg-kind-picker')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (!event.target.closest('[data-agg-kind]')) return;
    event.preventDefault();
    event.target.closest('[data-agg-kind]').click();
  });
  modal.footerEl.querySelector('[data-cancel]').addEventListener('click', () => modal.close());

  if (deleteBtn) {
    deleteBtn.addEventListener('click', async () => {
      if (busy) return;
      const ok = await confirmDialog({
        title: '删除聚合配置',
        message: `确定删除「${existing.name}」吗？公开链接 ${aggregatePath(existing)} 会立即失效，此操作不可恢复。`,
        confirmText: '删除聚合',
        danger: true,
      });
      if (!ok) return;
      setBusy(true);
      try {
        await api.deleteAggregate(existing.id);
        state.aggregates = state.aggregates.filter((item) => item.id !== existing.id);
        modal.close();
        toast('聚合配置已删除', 'success');
        render();
      } catch (err) {
        if (err.status === 401) {
          modal.close();
          handleSessionExpired();
          return;
        }
        showError(err.message || '删除失败');
        setBusy(false);
      }
    });
  }

  renderKindBody();
  registerCleanup(() => modal.close());
}


/* ------------------------------------------------------------------ */
/* 代理订阅                                                               */
/* ------------------------------------------------------------------ */

function subscriptionCardHtml(item) {
  const title = item.displayName || item.name;
  const enabledState = subscriptionEnabledState(item);
  const publish = subscriptionPublishState(item, state.aggregates);
  const details = [];
  if (item.host) details.push(item.host);
  if (item.processCount) details.push(`${item.processCount} 个处理器`);
  if (item.noCache) details.push('不缓存');
  if (item.noFlow) details.push('不查询流量');
  const sourceBadge =
    item.source === 'local'
      ? `<span class="mini-badge source-badge custom">${icon('edit', 11)}本地内容</span>`
      : `<span class="mini-badge source-badge remote">${icon('globe', 11)}远程订阅</span>`;
  // 「全部」只拿到订阅列表的已知字段，没有体检结果；不渲染扩展区，也不伪造健康/流量状态。
  return `
    <article class="resource-card subscription-card" data-subscription-name="${escapeHtml(item.name)}" tabindex="0" role="link" aria-label="编辑代理订阅：${escapeHtml(title)}">
      <div class="card-top">
        <span class="kind-chip kind-mihomo">${icon('globe', 14)}代理订阅</span>
      </div>
      <h3 class="card-title">${escapeHtml(title)}</h3>
      <div class="card-path" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
      <p class="card-desc">${escapeHtml(item.remark || (item.source === 'local' ? '本地维护的节点内容' : '远程订阅地址'))}</p>
      <div class="card-meta">
        ${
          details.length
            ? details.map((text) => `<span>${escapeHtml(text)}</span>`).join('<span class="meta-dot">·</span>')
            : '<span>暂无附加配置</span>'
        }
      </div>
      <div class="card-foot">
        <span class="card-foot-left">
          <button type="button" class="status-btn ${enabledState.enabled ? '' : 'off'}" data-toggle-subscription="${escapeHtml(item.name)}" aria-pressed="${enabledState.enabled}" title="${escapeHtml(enabledState.title)}">
            <i></i>${enabledState.label}
          </button>
        </span>
        <div class="card-foot-right">
          <span class="card-ops">
            <button type="button" class="icon-btn card-copy" data-sub-link="${escapeHtml(item.name)}" title="复制订阅链接" aria-label="复制代理订阅「${escapeHtml(title)}」的订阅链接">${icon('link', 15)}</button>
            <button type="button" class="icon-btn card-delete" data-delete-subscription="${escapeHtml(item.name)}" title="删除代理订阅" aria-label="删除代理订阅「${escapeHtml(title)}」">${icon('trash', 15)}</button>
          </span>
          <span class="card-badges">
            ${publishBadgeHtml(publish)}
            ${sourceBadge}
            ${item.tag.map((tag) => `<span class="mini-badge">${escapeHtml(tag)}</span>`).join('')}
          </span>
          <span class="card-edit">编辑 ${icon('arrowRight', 13)}</span>
        </div>
      </div>
    </article>`;
}

async function toggleSubscriptionEnabled(item, button) {
  const current = item.enabled !== false;
  if (button) button.disabled = true;
  try {
    if (current) {
      const displayName = String(item.displayName || item.name || '代理订阅');
      const ok = await confirmDialog({
        title: '停用代理订阅',
        message: `「${displayName}」停用后将不再参与任何聚合。确定停用吗？`,
        confirmText: '停用',
        danger: true,
      });
      if (!ok) return;
    }
    const result = await api.setSubscriptionEnabled(item.name, { enabled: !current });
    const updated = result?.subscription;
    if (updated) {
      const index = state.subscriptions.findIndex((sub) => sub.name === item.name);
      if (index >= 0) {
        state.subscriptions[index] = { ...state.subscriptions[index], ...updated };
      }
    }
    const enabled = updated ? updated.enabled !== false : !current;
    toast(
      enabled ? '代理订阅已启用' : '代理订阅已停用，将不再参与任何聚合',
      'success'
    );
    render();
  } catch (err) {
    if (err.status === 401) return handleSessionExpired();
    toast(err.message || '切换代理订阅状态失败', 'error');
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}

/**
 * 代理订阅卡片上的链接按钮：先打开客户端格式列表，只有点击某个格式时才请求服务端。
 * 完整链接（含访问密钥）只在点击复制后一次性返回并写入剪贴板，不进入 DOM/存储。
 */
function copySubscriptionLink(item, button) {
  if (item.enabled === false) {
    toast('代理订阅已停用，请先启用后再创建公开链接', 'warn', 4200);
    return;
  }
  // 打开格式列表不请求 /link，也不预取任何完整链接。
  openSubscriptionFormats(item, button);
}

function openSubscriptionFormats(item, trigger) {
  const formats = aggregateFormats();
  const options = {
    includeUnsupportedProxy: false,
    prettyYaml: false,
    noFlow: false,
  };
  const rows = formats
    .map((format) => {
      const label = escapeHtml(format.label);
      return `
      <div class="format-row">
        <div class="format-main">
          <strong>${label}${format.id === 'mihomo' ? '<span class="mini-badge">默认</span>' : ''}</strong>
          <small>${escapeHtml(format.description || '订阅引擎原样输出')}</small>
        </div>
        <div class="format-actions">
          <button type="button" class="icon-btn" data-sub-format-copy="${escapeHtml(format.id)}" title="复制 ${label} 链接" aria-label="复制 ${label} 链接">${icon('copy', 15)}</button>
        </div>
      </div>`;
    })
    .join('');

  const modal = mountModal({
    title: '复制订阅链接',
    subtitle: `Sub-Store 全部 ${formats.length} 种输出格式，选择客户端后复制对应链接。`,
    width: 620,
    bodyHtml: `
      <p class="modal-text">所有格式均由订阅引擎原样输出，Sub-Deck 不额外添加规则或代理组。</p>
      <div class="format-options">
        <label><input type="checkbox" data-format-option="includeUnsupportedProxy"> 含不支持的协议</label>
        <label><input type="checkbox" data-format-option="prettyYaml"> 更易读的 YAML</label>
        <label><input type="checkbox" data-format-option="noFlow"> 不查询订阅流量信息</label>
      </div>
      <div class="format-list">${rows}</div>
      <p class="modal-note">提示：以上 3 个选项会原样传给订阅引擎；访问密钥只在复制时由服务端追加。</p>`,
    footerHtml: `<button type="button" class="btn ghost" data-close>关闭</button>`,
  });

  modal.bodyEl.querySelectorAll('[data-format-option]').forEach((input) => {
    input.addEventListener('change', () => {
      options[input.dataset.formatOption] = input.checked;
    });
  });

  modal.bodyEl.addEventListener('click', async (event) => {
    const copyBtn = event.target.closest('[data-sub-format-copy]');
    if (!copyBtn || copyBtn.disabled) return;
    const format = formats.find((entry) => entry.id === copyBtn.dataset.subFormatCopy);
    if (!format) return;
    const originalTitle = copyBtn.title;
    copyBtn.disabled = true;
    copyBtn.setAttribute('aria-busy', 'true');
    copyBtn.title = '复制中…';
    try {
      const result = await api.copySubscriptionLink(item.name, {
        target: format.id,
        includeUnsupportedProxy: options.includeUnsupportedProxy,
        prettyYaml: options.prettyYaml,
        noFlow: options.noFlow,
      });
      const url = String(result?.url || '');
      if (!url) throw new Error('复制失败，请稍后重试');
      // 严格模式：禁止 textarea 回退，避免完整链接短暂进入 DOM。
      const ok = await copyText(url, { fallback: false });
      if (!ok) {
        toast('复制失败，请检查浏览器剪贴板权限后重试', 'error', 5200);
        return;
      }
      if (result.hasAccessToken) {
        item.hasAccessToken = true;
        item.accessTokenMask = item.accessTokenMask || '****';
      }
      toast(`已复制 ${format.label} 链接`, 'success', 3200);
    } catch (err) {
      if (err.status === 401) {
        handleSessionExpired();
        return;
      }
      if (err.status === 403) {
        toast('没有权限复制订阅链接，请重新登录', 'error', 5200);
        return;
      }
      if (err.status === 404) {
        toast('订阅不存在，可能已被删除', 'error', 5200);
        return;
      }
      if (err.status === 400) {
        toast(err.message || '复制失败，请稍后重试', 'error', 5200);
        return;
      }
      // 失败提示不拼接 URL，避免完整链接（含访问密钥）进入页面。
      toast('复制失败，请稍后重试', 'error', 5200);
    } finally {
      if (copyBtn.isConnected) {
        copyBtn.disabled = false;
        copyBtn.removeAttribute('aria-busy');
        copyBtn.title = originalTitle;
      }
    }
  });

  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
  registerCleanup(() => modal.close());
}

function parseProcessText(text) {
  const value = String(text || '').trim();
  if (!value) return [];
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('处理流程不是合法的 JSON');
  }
  if (!Array.isArray(parsed)) throw new Error('处理流程必须是 JSON 数组');
  return parsed;
}

async function openSubscriptionModal(name, onSaved, preset = {}) {
  let existing = null;
  if (name) {
    try {
      const data = await api.subscription(name);
      existing = data.subscription || null;
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      toast(err.message || '无法读取代理订阅', 'error');
      return;
    }
  }

  const isEdit = Boolean(existing);
  // 读取接口只返回 hasAccessToken 与掩码；已有密钥即默认开启，不要求重新输入明文。
  const accessView = subscriptionAccessKeyView(existing);
  const hasSavedAccessToken = accessView.saved;
  const initialProcess =
    existing && Array.isArray(existing.process) && existing.process.length
      ? JSON.stringify(existing.process, null, 2)
      : '';
  const initialTags = existing && Array.isArray(existing.tag) ? existing.tag.join(', ') : '';
  const initialHost = existing?.url ? String(existing.url).split(/[\r\n]+/)[0].trim() : '';
  let oneTimeLink = '';
  let oneTimeLinkCopied = false;

  const modal = mountModal({
    title: isEdit ? '编辑代理订阅' : '新建代理订阅',
    subtitle: isEdit ? existing.name : '名称保存后仍可修改，引用它的聚合会自动使用最新节点。',
    width: 720,
    trapFocus: true,
    beforeClose: async () => {
      if (!oneTimeLink || oneTimeLinkCopied) return true;
      return confirmDialog({
        title: '完整链接尚未复制',
        message: '关闭后将不再显示完整链接。确定关闭吗？',
        confirmText: '关闭',
        cancelText: '继续复制',
        danger: true,
      });
    },
    onClose: () => {
      oneTimeLink = '';
      const input = modal.bodyEl.querySelector('#sub-one-time-link');
      if (input) input.value = '';
    },
    bodyHtml: `
      <div class="form-grid">
        <label class="field">
          <span>名称</span>
          <input id="sub-name" type="text" spellcheck="false" maxlength="128" value="${escapeHtml(existing?.name || preset.name || '')}" placeholder="例如 main" data-autofocus>
          <small>用于内部引用，不能包含 <code>/</code></small>
        </label>
        <label class="field">
          <span>显示名称</span>
          <input id="sub-display-name" type="text" maxlength="200" value="${escapeHtml(existing?.displayName || existing?.['display-name'] || '')}" placeholder="留空则显示名称">
        </label>
      </div>
      <label class="field">
        <span>备注</span>
        <input id="sub-remark" type="text" maxlength="2000" value="${escapeHtml(existing?.remark || '')}" placeholder="可选，仅用于说明">
      </label>
      <div class="form-grid">
        <label class="field">
          <span>来源类型</span>
          <select id="sub-source">
            <option value="remote" ${existing?.source !== 'local' ? 'selected' : ''}>远程订阅 URL</option>
            <option value="local" ${existing?.source === 'local' ? 'selected' : ''}>本地内容</option>
          </select>
        </label>
        <label class="field">
          <span>来源合并（可选）</span>
          <select id="sub-merge-sources">
            <option value="">不合并</option>
            <option value="localFirst" ${existing?.mergeSources === 'localFirst' ? 'selected' : ''}>本地内容优先</option>
            <option value="remoteFirst" ${existing?.mergeSources === 'remoteFirst' ? 'selected' : ''}>远程内容优先</option>
          </select>
          <small>同时填写 URL 与本地内容时生效。</small>
        </label>
      </div>
      <label class="field" id="sub-url-field">
        <span>订阅地址</span>
        <textarea id="sub-url" rows="3" spellcheck="false" placeholder="https://example.com/sub?token=...">${escapeHtml(existing?.url || '')}</textarea>
        <small>支持每行一个地址；地址可能包含令牌，请妥善保管。</small>
      </label>
      <label class="field" id="sub-content-field">
        <span>本地内容</span>
        <textarea id="sub-content" class="mono-input" rows="10" spellcheck="false" placeholder="粘贴节点链接、Base64 或 Clash YAML">${escapeHtml(existing?.content || '')}</textarea>
      </label>
      <div class="form-grid">
        <label class="field">
          <span>请求 UA（可选）</span>
          <input id="sub-ua" type="text" spellcheck="false" value="${escapeHtml(existing?.ua || '')}" placeholder="默认使用内置 UA">
        </label>
        <label class="field">
          <span>标签（可选）</span>
          <input id="sub-tags" type="text" value="${escapeHtml(initialTags)}" placeholder="用逗号分隔">
        </label>
      </div>
      <div class="switch-grid">
        <label class="switch-row"><input type="checkbox" id="sub-no-cache" ${existing?.noCache ? 'checked' : ''}><span>不使用缓存，每次都重新拉取</span></label>
        <label class="switch-row"><input type="checkbox" id="sub-no-flow" ${existing?.noFlow ? 'checked' : ''}><span>不查询订阅流量信息</span></label>
      </div>
      <div class="subkey-block" id="sub-key-block">
        <div class="subkey-head">
          <span>订阅链接访问密钥</span>
          <span class="status-pill ${accessView.checked ? 'on' : ''}" data-sub-key-state>${accessView.statusText}</span>
        </div>
        <label class="switch-row">
          <input type="checkbox" id="sub-access-enabled" ${accessView.checked ? 'checked' : ''}>
          <span>启用访问密钥</span>
        </label>
        <label class="field">
          <span>访问密钥</span>
          <div class="secret-input-row input-with-btn">
            <input id="sub-access-token" type="password" placeholder="${escapeHtml(accessView.placeholder)}" autocomplete="new-password" spellcheck="false" ${accessView.inputDisabled ? 'disabled' : ''}>
            <button type="button" class="icon-btn" data-sub-key-toggle aria-label="显示或隐藏访问密钥">${icon('eye', 15)}</button>
          </div>
        </label>
        <div class="secret-actions">
          <button type="button" class="btn ghost small" data-sub-key-generate>${icon('key', 14)}随机生成</button>
          ${accessView.showClear ? `<button type="button" class="link-btn" data-sub-key-clear>清除密钥</button>` : ''}
        </div>
        <small data-sub-key-note>6–128 个字符；只作用于该订阅的独立链接；忘记只能重设。</small>
      </div>
      <details class="advanced-box">
        <summary>高级：处理流程</summary>
        <label class="field">
          <span>处理流程（JSON 数组）</span>
          <textarea id="sub-process" class="mono-input" rows="8" spellcheck="false" placeholder='例如 [{"type":"rename","args":{"pattern":"old","replacement":"new"}}]'>${escapeHtml(initialProcess)}</textarea>
          <small>原样传给内置转换核心，留空表示不处理。编辑已有代理订阅时会保留原有配置。</small>
        </label>
      </details>
      <p class="form-error" id="sub-form-error" hidden></p>
      <p class="form-note" id="sub-preview-result" hidden></p>
    `,
    footerHtml: `
      <button type="button" class="btn ghost" id="sub-preview">${icon('play', 15)}<span>预览节点</span></button>
      <span class="foot-spacer"></span>
      <button type="button" class="btn ghost" data-cancel>取消</button>
      <button type="button" class="btn primary" id="sub-save">${icon('save', 15)}<span>保存</span></button>
    `,
  });

  const body = modal.bodyEl;
  const nameInput = body.querySelector('#sub-name');
  const displayInput = body.querySelector('#sub-display-name');
  const remarkInput = body.querySelector('#sub-remark');
  const sourceSelect = body.querySelector('#sub-source');
  const mergeSelect = body.querySelector('#sub-merge-sources');
  const urlField = body.querySelector('#sub-url-field');
  const urlInput = body.querySelector('#sub-url');
  const contentField = body.querySelector('#sub-content-field');
  const contentInput = body.querySelector('#sub-content');
  const uaInput = body.querySelector('#sub-ua');
  const tagsInput = body.querySelector('#sub-tags');
  const noCacheInput = body.querySelector('#sub-no-cache');
  const noFlowInput = body.querySelector('#sub-no-flow');
  const processInput = body.querySelector('#sub-process');
  const errorEl = body.querySelector('#sub-form-error');
  const previewEl = body.querySelector('#sub-preview-result');
  const saveBtn = modal.footerEl.querySelector('#sub-save');
  const previewBtn = modal.footerEl.querySelector('#sub-preview');
  const accessToggle = body.querySelector('#sub-access-enabled');
  const accessInput = body.querySelector('#sub-access-token');
  const accessState = body.querySelector('[data-sub-key-state]');
  const accessNote = body.querySelector('[data-sub-key-note]');
  const accessClearBtn = body.querySelector('[data-sub-key-clear]');
  const accessNoteBase = hasSavedAccessToken
    ? '6–128 个字符；只作用于该订阅的独立链接；忘记只能重设。'
    : '6–128 个字符；未设置时，独立链接保持公开；忘记只能重设。';
  let clearAccessToken = false;

  const paintAccessState = () => {
    const value = accessInput.value.trim();
    let text;
    if (clearAccessToken) text = '保存后清除';
    else if (value) text = '待保存';
    else if (hasSavedAccessToken && accessToggle.checked) text = '已启用访问密钥';
    else text = '未启用';
    accessState.textContent = text;
    accessState.classList.toggle(
      'on',
      Boolean(value) || (hasSavedAccessToken && accessToggle.checked && !clearAccessToken)
    );
  };

  const setAccessEditable = (editable) => {
    accessInput.disabled = !editable;
  };

  accessToggle.addEventListener('change', async () => {
    showError('');
    if (accessToggle.checked) {
      clearAccessToken = false;
      setAccessEditable(true);
      accessInput.placeholder = hasSavedAccessToken
        ? `已保存 ${existing.accessTokenMask || '****'}，留空保持不变`
        : '6–128 个字符，留空表示不启用';
      accessNote.textContent = accessNoteBase;
      paintAccessState();
      return;
    }
    if (hasSavedAccessToken && !clearAccessToken) {
      const ok = await confirmDialog({
        title: '清除访问密钥',
        message: '关闭并保存后，该订阅的独立链接将恢复公开访问，任何人拿到链接即可打开。',
        confirmText: '清除',
        cancelText: '保留密钥',
        danger: true,
      });
      if (!ok) {
        accessToggle.checked = true;
        return;
      }
      clearAccessToken = true;
      accessInput.value = '';
      accessInput.placeholder = '保存后清除';
      accessNote.textContent = '保存后将清除访问密钥，独立链接恢复公开；重新打开开关可撤销。';
    } else {
      accessInput.value = '';
      clearAccessToken = false;
    }
    setAccessEditable(false);
    paintAccessState();
  });

  accessInput.addEventListener('input', () => {
    if (accessInput.value.trim()) {
      clearAccessToken = false;
      accessToggle.checked = true;
      setAccessEditable(true);
    }
    paintAccessState();
  });

  body.querySelector('[data-sub-key-toggle]')?.addEventListener('click', (event) => {
    const show = accessInput.type === 'password';
    accessInput.type = show ? 'text' : 'password';
    event.currentTarget.setAttribute('aria-label', show ? '隐藏访问密钥' : '显示访问密钥');
    event.currentTarget.innerHTML = icon(show ? 'eyeOff' : 'eye', 15);
  });

  body.querySelector('[data-sub-key-generate]')?.addEventListener('click', () => {
    const bytes = new Uint8Array(18);
    crypto.getRandomValues(bytes);
    const token = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    accessToggle.checked = true;
    clearAccessToken = false;
    accessInput.value = token;
    accessInput.type = 'text';
    setAccessEditable(true);
    accessNote.textContent = '已生成 24 位随机密钥；保存后加密存储，只显示掩码。';
    paintAccessState();
  });

  const clearAccess = async () => {
    const ok = await confirmDialog({
      title: '清除访问密钥',
      message: '保存后该订阅的独立链接将恢复公开访问，任何人拿到链接即可打开。',
      confirmText: '清除',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    clearAccessToken = true;
    accessToggle.checked = false;
    accessInput.value = '';
    accessInput.placeholder = '保存后清除';
    setAccessEditable(false);
    accessNote.textContent = '保存后将清除访问密钥，独立链接恢复公开；重新打开开关可撤销。';
    paintAccessState();
  };
  accessClearBtn?.addEventListener('click', () => void clearAccess());

  setAccessEditable(hasSavedAccessToken && accessToggle.checked);
  accessNote.textContent = accessNoteBase;
  paintAccessState();

  const showOneTimePanel = (url) => {
    oneTimeLink = url;
    oneTimeLinkCopied = false;
    body.innerHTML = `
      <div class="one-time-link">
        <p class="form-note success-text">${icon('check', 15)}访问密钥已保存</p>
        <p class="field-hint">完整链接只显示这一次，关闭后不再显示。</p>
        <div class="secret-input-row input-with-btn">
          <input id="sub-one-time-link" type="text" readonly spellcheck="false" aria-label="一次性完整订阅链接">
        </div>
        <div class="secret-actions">
          <button type="button" class="btn primary small" data-copy-one-time>${icon('copy', 14)}复制链接</button>
        </div>
        <p class="form-note" id="sub-one-time-note"></p>
      </div>`;
    const input = body.querySelector('#sub-one-time-link');
    // 仅在一次性的面板里通过 JS 属性写入，不拼进 HTML、不落存储。
    input.value = url;
    const note = body.querySelector('#sub-one-time-note');
    body.querySelector('[data-copy-one-time]')?.addEventListener('click', async () => {
      const ok = await copyText(input.value, { fallback: false });
      if (!ok) {
        note.className = 'form-note error-text';
        note.textContent = '复制失败，请检查浏览器剪贴板权限后重试';
        return;
      }
      oneTimeLinkCopied = true;
      note.className = 'form-note success-text';
      note.textContent = '已复制完整订阅链接';
      toast('已复制完整订阅链接', 'success');
    });
    modal.footerEl.innerHTML = `<button type="button" class="btn primary" data-one-time-close>关闭</button>`;
    modal.footerEl
      .querySelector('[data-one-time-close]')
      ?.addEventListener('click', () => modal.close());
  };

  const syncFields = () => {
    const source = sourceSelect.value;
    const merge = mergeSelect.value;
    const showUrl = source === 'remote' || Boolean(merge);
    const showContent = source === 'local' || Boolean(merge);
    urlField.hidden = !showUrl;
    contentField.hidden = !showContent;
  };
  sourceSelect.addEventListener('change', syncFields);
  mergeSelect.addEventListener('change', syncFields);
  syncFields();

  const showError = (message) => {
    errorEl.hidden = !message;
    errorEl.textContent = message || '';
  };

  const collectAccess = () => {
    if (clearAccessToken) return { clearAccessToken: true };
    if (!accessToggle.checked) return {};
    const value = accessInput.value.trim();
    if (value) {
      if (value.length < 6 || value.length > 128) {
        throw new Error('访问密钥需为 6–128 个字符');
      }
      return { accessToken: value };
    }
    if (hasSavedAccessToken) return {};
    throw new Error('请输入访问密钥，或点击「随机生成」');
  };

  const collect = (skipAccess = false) => {
    const nameValue = nameInput.value.trim();
    const source = sourceSelect.value;
    const url = urlInput.value.trim();
    const content = contentInput.value;
    if (!nameValue) throw new Error('请填写代理订阅名称');
    if (nameValue.includes('/')) throw new Error('代理订阅名称不能包含 /');
    if (source === 'remote' && !url && !mergeSelect.value) {
      throw new Error('请填写远程订阅地址');
    }
    if (source === 'local' && !content.trim() && !mergeSelect.value) {
      throw new Error('请粘贴本地订阅内容');
    }
    const access = skipAccess ? {} : collectAccess();
    return {
      name: nameValue,
      displayName: displayInput.value.trim(),
      remark: remarkInput.value.trim(),
      source,
      url,
      content,
      ua: uaInput.value.trim(),
      mergeSources: mergeSelect.value,
      noCache: noCacheInput.checked,
      noFlow: noFlowInput.checked,
      tag: tagsInput.value
        .split(/[,，\s]+/)
        .map((tag) => tag.trim())
        .filter(Boolean),
      process: parseProcessText(processInput.value),
      ...access,
    };
  };

  const setBusy = (busy) => {
    saveBtn.disabled = busy;
    previewBtn.disabled = busy;
    saveBtn.querySelector('span').textContent = busy ? '保存中…' : '保存';
  };

  modal.footerEl.querySelector('[data-cancel]').addEventListener('click', () => modal.close());

  previewBtn.addEventListener('click', async () => {
    showError('');
    previewEl.hidden = true;
    let payload;
    try {
      payload = collect(true);
    } catch (err) {
      showError(err.message);
      return;
    }
    setBusy(true);
    try {
      const result = await api.previewSubscription(payload);
      previewEl.hidden = false;
      previewEl.className = 'form-note success-text';
      previewEl.textContent = `预览成功：原始 ${result.originalCount} 个节点，处理后 ${result.processedCount} 个节点。`;
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      previewEl.hidden = false;
      previewEl.className = 'form-note error-text';
      previewEl.textContent = err.message || '预览失败';
    } finally {
      setBusy(false);
    }
  });

  saveBtn.addEventListener('click', async () => {
    showError('');
    let payload;
    try {
      payload = collect();
    } catch (err) {
      showError(err.message);
      return;
    }
    setBusy(true);
    try {
      const result = isEdit
        ? await api.updateSubscription(existing.name, payload)
        : await api.createSubscription(payload);
      const oneTime = String(result?.oneTimeLink || '');
      const hasLink = Boolean(result?.subscription?.link || oneTime);
      if (oneTime) {
        toast('访问密钥已保存，请复制完整链接', 'success', 4200);
        showOneTimePanel(oneTime);
        if (typeof onSaved === 'function') {
          try {
            await onSaved();
          } catch {
            /* 列表刷新失败不影响一次性链接展示 */
          }
        }
        return;
      }
      if (payload.clearAccessToken) {
        toast('访问密钥已清除，链接恢复公开', 'success');
      } else if (payload.accessToken && !hasLink) {
        toast(
          '已保存；首次点击「订阅链接」时生成并自动带上密钥',
          'success',
          5200
        );
      } else {
        toast(isEdit ? '代理订阅已保存' : '代理订阅已创建', 'success');
      }
      modal.close();
      if (typeof onSaved === 'function') await onSaved();
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      showError(err.message || '保存失败');
    } finally {
      setBusy(false);
    }
  });

  // 编辑远程订阅时自动把首行 URL 作为占位提示，不改变实际值。
  if (!isEdit && initialHost) urlInput.placeholder = initialHost;
}

/* ------------------------------------------------------------------ */
/* 设置页                                                               */
/* ------------------------------------------------------------------ */

function engineStatusView(overview, error, loading) {
  if (loading) {
    return {
      state: 'loading',
      pill: '检查中',
      pillClass: 'pending',
      body: `<div class="engine-state is-loading">
        <span class="engine-state-icon"><span class="agg-spinner"></span></span>
        <div class="engine-state-copy">
          <strong>正在检查订阅引擎…</strong>
          <p>正在读取内置转换核心与代理订阅列表。</p>
        </div>
      </div>`,
    };
  }

  if (error) {
    return {
      state: 'error',
      pill: '连接失败',
      pillClass: 'warn',
      body: `<div class="engine-state warn">
        <span class="engine-state-icon">${icon('alert', 17)}</span>
        <div class="engine-state-copy">
          <strong>无法读取订阅引擎状态</strong>
          <p>${escapeHtml(error)}</p>
        </div>
      </div>
      <div class="panel-actions engine-actions">
        <button type="button" class="btn small ghost" data-engine-recheck>${icon('refresh', 14)}重新检查</button>
      </div>`,
    };
  }

  if (!overview || !overview.configured) {
    return {
      state: 'not-ready',
      pill: '未就绪',
      pillClass: 'warn',
      body: `<div class="engine-state warn">
        <span class="engine-state-icon">${icon('alert', 17)}</span>
        <div class="engine-state-copy">
          <strong>订阅引擎尚未就绪</strong>
          <p>内置转换核心未启动，订阅聚合暂不可用；规则与 TVBox 聚合不受影响。</p>
        </div>
      </div>
      <div class="panel-actions engine-actions">
        <button type="button" class="btn small ghost" data-engine-recheck>${icon('refresh', 14)}重新检查</button>
      </div>`,
    };
  }

  if (!overview.reachable) {
    return {
      state: 'unreachable',
      pill: '连接失败',
      pillClass: 'warn',
      body: `<div class="engine-state warn">
        <span class="engine-state-icon">${icon('alert', 17)}</span>
        <div class="engine-state-copy">
          <strong>无法连接订阅引擎</strong>
          <p>${escapeHtml(overview.error || '请查看容器日志，确认内置转换核心是否正常启动。')}</p>
        </div>
      </div>
      <div class="panel-actions engine-actions">
        <button type="button" class="btn small ghost" data-engine-recheck>${icon('refresh', 14)}重新检查</button>
      </div>`,
    };
  }

  const subscriptions = Array.isArray(overview.subscriptions) ? overview.subscriptions : [];
  const collections = (Array.isArray(overview.collections) ? overview.collections : []).filter(
    (item) => !String(item?.name || '').startsWith('__subdeck_')
  );
  return {
    state: 'ready',
    pill: '已就绪',
    pillClass: 'on',
    body: `<div class="engine-state ok">
      <span class="engine-state-icon">${icon('check', 17)}</span>
      <div class="engine-state-copy">
        <strong>订阅引擎已就绪</strong>
        <p>订阅转换与组合功能运行正常。</p>
      </div>
    </div>
    <div class="engine-facts">
      <div class="engine-fact"><span>代理订阅</span><strong>${subscriptions.length}</strong></div>
      <div class="engine-fact"><span>组合订阅</span><strong>${collections.length}</strong></div>
      <div class="engine-fact"><span>连接方式</span><strong>内置</strong></div>
    </div>
    <div class="panel-actions engine-actions">
      <button type="button" class="btn small ghost" data-engine-recheck>${icon('refresh', 14)}重新检查</button>
      <button type="button" class="btn small" data-manage-subscriptions>${icon('arrowRight', 14)}管理代理订阅</button>
    </div>`,
  };
}

const PUBLIC_BASE_INVALID_MESSAGE =
  '请填写完整的 http(s) 地址，不能包含查询参数、锚点或账号密码。';
const PUBLIC_SOURCE_LABELS = {
  configured: '手动配置',
  request: '当前访问地址',
  relative: '相对路径',
};

function currentAccessOrigin() {
  const origin = String(location.origin || '');
  if (!origin || origin === 'null') return '';
  return /^https?:\/\//i.test(origin) ? origin.replace(/\/+$/, '') : '';
}

function publicSourceLabel(source) {
  return PUBLIC_SOURCE_LABELS[source] || PUBLIC_SOURCE_LABELS.relative;
}

/** 响应缺少公开地址字段时，按已保存配置 / 当前访问地址本地推导（02-ui D-12）。 */
function derivePublicInfo(settings) {
  const configured = String((settings && settings.publicBaseUrl) || '').trim();
  if (configured) {
    return {
      baseUrl: configured.replace(/\/+$/, ''),
      urlSource: 'configured',
      publicUrlAvailable: true,
      warning: null,
      configuredInvalid: false,
    };
  }
  const origin = currentAccessOrigin();
  if (origin) {
    return {
      baseUrl: origin,
      urlSource: 'request',
      publicUrlAvailable: true,
      warning: null,
      configuredInvalid: false,
    };
  }
  return {
    baseUrl: '',
    urlSource: 'relative',
    publicUrlAvailable: false,
    warning: { code: 'public_url_unavailable' },
    configuredInvalid: false,
  };
}

function publicInfoFromResponse(payload, fallbackSettings) {
  if (payload && typeof payload.baseUrl === 'string') {
    let urlSource = payload.urlSource;
    if (typeof urlSource !== 'string') {
      urlSource = payload.baseUrl ? 'request' : 'relative';
    }
    return {
      baseUrl: payload.baseUrl.replace(/\/+$/, ''),
      urlSource,
      publicUrlAvailable: payload.publicUrlAvailable !== false,
      warning: payload.warning || null,
      configuredInvalid: Boolean(payload.configuredInvalid),
    };
  }
  return derivePublicInfo((payload && payload.settings) || fallbackSettings);
}

function publicWarningsHtml(info) {
  const banners = [];
  if (info.configuredInvalid) {
    banners.push('已保存的对外地址无效，当前已回退到按访问地址生成。请修正后保存。');
  }
  if (info.publicUrlAvailable === false) {
    banners.push(
      '无法生成绝对地址。复制时会使用当前访问地址；导出将使用相对路径。可在上方填写对外地址。'
    );
  }
  return banners
    .map(
      (text) =>
        `<div class="banner" role="status" data-public-warning="public_url_unavailable"><span>${icon('alert', 14)}<span>${escapeHtml(text)}</span></span></div>`
    )
    .join('');
}

function validatePublicBaseUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.length > 255) return PUBLIC_BASE_INVALID_MESSAGE;
  if (!/^https?:\/\//i.test(text)) return PUBLIC_BASE_INVALID_MESSAGE;
  if (/[\u0000-\u001f\u007f]/.test(text)) return PUBLIC_BASE_INVALID_MESSAGE;
  if (/[?#@\\]/.test(text)) return PUBLIC_BASE_INVALID_MESSAGE;
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return PUBLIC_BASE_INVALID_MESSAGE;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return PUBLIC_BASE_INVALID_MESSAGE;
  }
  if (!parsed.host || parsed.username || parsed.password) return PUBLIC_BASE_INVALID_MESSAGE;
  return '';
}

async function renderSettings(page) {
  document.title = '设置 · Sub-Deck';
  let settingsPayload = null;
  let settingsLoadError = '';
  try {
    const data = await api.settings();
    settingsPayload = data;
    state.settings = data.settings;
    state.loaded.settings = true;
    state.loadErrors.settings = '';
  } catch (err) {
    if (err.status === 401) {
      handleSessionExpired();
      return;
    }
    settingsLoadError = errorMessageFor(err);
    state.loadErrors.settings = settingsLoadError;
    if (!state.settings) state.loaded.settings = false;
  }

  if (!state.settings) {
    page.innerHTML = `
      <div class="page-inner settings-page">
        <header class="page-head settings-head">
          <div class="page-title">
            <h1>设置</h1>
            <p>管理公开地址、订阅引擎、资源校验、通知与账号安全。</p>
          </div>
          <span class="settings-head-badge">${icon('lock', 13)}本地部署</span>
        </header>
        <div id="settings-load-errors" class="list-error-stack">
          ${errorBannerHtml({
            part: 'settings',
            title: '设置加载失败',
            message: settingsLoadError,
            detail: '设置表单暂不可用；可先检查网络或稍后重试。',
            testId: 'settings-load-error',
          })}
        </div>
      </div>`;
    page.querySelector('[data-retry-part="settings"]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '重试中…';
      button.setAttribute('aria-busy', 'true');
      await render();
    });
    return;
  }

  const settings = state.settings;
  let publicInfo = publicInfoFromResponse(settingsPayload, settings);
  const publicPreviewBase = publicInfo.baseUrl.replace(/\/+$/, '');
  const publicMcpPreview = `${publicPreviewBase}/mcp/s/subdeck`;
  const publicLinkPreview = `${publicPreviewBase}/sub/example.yaml`;

  page.innerHTML = `
    <div class="page-inner settings-page">
      <header class="page-head settings-head">
        <div class="page-title">
          <h1>设置</h1>
          <p>管理公开地址、订阅引擎、资源校验、通知与账号安全。</p>
        </div>
        <span class="settings-head-badge">${icon('lock', 13)}本地部署</span>
      </header>

      ${
        settingsLoadError
          ? `<div id="settings-load-errors" class="list-error-stack">${errorBannerHtml({
              part: 'settings',
              title: '设置加载失败',
              message: settingsLoadError,
              detail: '当前显示上次成功加载的数据；保存前建议先重试刷新。',
              testId: 'settings-load-error',
            })}</div>`
          : ''
      }

      <div class="settings-migration-note" id="settings-migration-note" role="status">
        <div class="settings-migration-copy">
          <strong>部分设置已移到功能页</strong>
          <p>订阅体检、书源体检、AI 助手和日志与数据已归位；旧链接仍可使用。</p>
        </div>
        <nav class="settings-migration-links" aria-label="迁移后的功能入口">
          <a href="#/subscriptions">代理订阅</a>
          <a href="#/booksources">书源合集与体检</a>
          <a href="#/ai">AI 助手</a>
          <a href="#/logs">统计与日志</a>
        </nav>
        <button type="button" class="icon-btn" data-dismiss-migration aria-label="关闭迁移提示">${icon('x', 15)}</button>
      </div>

      <section class="settings-section">
        <div class="settings-section-head">
          <h2>服务与集成</h2>
          <p>公开链接、订阅转换、备案、版本保留与资源校验。</p>
        </div>
        <div class="settings-columns">
          <div class="settings-col">
        <section class="panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('globe', 18)}</div>
            <div class="panel-heading">
              <div class="title-with-help">
                <h2>对外地址</h2>
                <span class="mini-badge">可选</span>
                ${helpButtonHtml('public-base', '公开地址说明')}
              </div>
            </div>
          </div>
          <form class="panel-body" id="public-form">
            <div id="public-warnings">${publicWarningsHtml(publicInfo)}</div>
            <label class="field">
              <span>对外地址</span>
              <input id="public-base" value="${escapeHtml(settings.publicBaseUrl)}" placeholder="https://subdeck.gow.cc" maxlength="255" autocomplete="off" spellcheck="false" aria-describedby="public-base-hint public-base-rule public-base-error">
              <small id="public-base-hint">留空：按当前访问地址自动生成（推荐）</small>
              <small id="public-base-rule">填写：强制使用该地址；必须是 http(s)，不能带查询参数、锚点或账号密码。</small>
              <small class="form-error" id="public-base-error" role="alert" hidden></small>
            </label>
            <div class="settings-preview">
              <span>当前解析 <span class="mini-badge" data-public-source>${escapeHtml(
                publicSourceLabel(publicInfo.urlSource)
              )}</span></span>
              <code id="public-preview">${escapeHtml(publicMcpPreview)}</code>
              <span>公开链接示例：<code id="public-link-example">${escapeHtml(publicLinkPreview)}</code></span>
            </div>
            <div class="panel-actions">
              <button type="submit" class="btn primary">保存</button>
            </div>
            <p class="form-note" id="public-note"></p>
          </form>
        </section>

        <section class="panel engine-panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('database', 18)}</div>
            <div class="panel-heading">
              <div class="title-with-help">
                <h2>订阅引擎</h2>
                ${helpButtonHtml('engine', '订阅引擎说明')}
              </div>
            </div>
            <span class="status-pill pending" id="engine-pill">检查中</span>
          </div>
          <div class="panel-body engine-body" id="engine-body" data-engine-state="loading" aria-live="polite">
            ${engineStatusView(null, '', true).body}
          </div>
        </section>
          </div>
          <div class="settings-col">
        <section class="panel settings-version-retention">
          <div class="panel-head">
            <div class="panel-icon">${icon('clock', 18)}</div>
            <div class="panel-heading">
              <div class="title-with-help">
                <h2>版本历史</h2>
                ${helpButtonHtml('version-retention', '版本历史说明')}
              </div>
            </div>
          </div>
          <form class="panel-body" id="version-retention-form" novalidate>
            <div class="form-grid">
              <label class="field">
                <span>每资源保留版本数</span>
                <div class="input-suffix">
                  <input id="version-retention-count" type="number" min="10" max="200" step="1" inputmode="numeric" value="${escapeHtml(settings.versionRetentionCount ?? 50)}" aria-describedby="version-retention-count-hint version-retention-count-error">
                  <span>个</span>
                </div>
                <small id="version-retention-count-hint">10–200 的整数，默认 50。</small>
                <small class="form-error" id="version-retention-count-error" role="alert" hidden></small>
              </label>
              <label class="field">
                <span>保留天数</span>
                <div class="input-suffix">
                  <input id="version-retention-days" type="number" min="30" max="365" step="1" inputmode="numeric" value="${escapeHtml(settings.versionRetentionDays ?? 180)}" aria-describedby="version-retention-days-hint version-retention-days-error">
                  <span>天</span>
                </div>
                <small id="version-retention-days-hint">30–365 的整数，默认 180。</small>
                <small class="form-error" id="version-retention-days-error" role="alert" hidden></small>
              </label>
            </div>
            <div class="panel-actions">
              <button type="button" class="btn ghost" id="version-retention-reset">恢复默认</button>
              <button type="submit" class="btn primary" id="version-retention-save">保存</button>
            </div>
            <p class="form-note" id="version-retention-note"></p>
          </form>
        </section>

        <section class="panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('shield', 18)}</div>
            <div class="panel-heading">
              <div class="title-with-help">
                <h2>备案信息</h2>
                ${helpButtonHtml('filing', '备案信息说明')}
              </div>
            </div>
          </div>
          <form class="panel-body" id="filing-form">
            <label class="field">
              <span>ICP 备案号</span>
              <input id="icp-number" value="${escapeHtml(settings.icpNumber || '')}" placeholder="京ICP备12345678号-1" maxlength="64" autocomplete="off" spellcheck="false">
              <small>请填写完整备案号，页面底部会自动链接到工信部备案系统。</small>
            </label>
            <label class="field">
              <span>公安备案号</span>
              <input id="police-number" value="${escapeHtml(settings.policeNumber || '')}" placeholder="京公网安备11010502030123号" maxlength="64" autocomplete="off" spellcheck="false">
              <small>展示时会带盾牌图标，并自动提取其中的编号链接到全国互联网安全管理服务平台。</small>
            </label>
            <div class="panel-actions">
              <button type="submit" class="btn primary">保存</button>
            </div>
            <p class="form-note" id="filing-note"></p>
          </form>
        </section>

        <section class="panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('check', 18)}</div>
            <div class="panel-heading">
              <h2>资源格式校验</h2>
              <p>按当前保存规则重新扫描全部资源；只读，不修改任何内容。</p>
            </div>
            <span class="status-pill pending" id="validation-pill">未检查</span>
          </div>
          <div class="panel-body">
            <p class="field-hint">检查旧版本保存的资源是否仍符合当前规则。结果只显示资源名称与问题，不包含内容、来源链接或密钥。</p>
            <div class="panel-actions">
              <button type="button" class="btn ghost" id="run-validation">${icon('check', 15)}校验全部资源</button>
            </div>
            <div id="validation-result" class="validation-result" aria-live="polite"></div>
          </div>
        </section>
          </div>
        </div>
      </section>

      <div id="notification-settings-root"></div>

      <section class="settings-section settings-holiday-section">
        <div class="settings-section-head">
          <h2>AI 计费</h2>
          <p>表达式计费使用的中国法定节假日与调休数据。</p>
        </div>
        <section class="panel holiday-panel" id="holiday-panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('clock', 18)}</div>
            <div class="panel-heading">
              <div class="title-with-help">
                <h2>中国法定节假日</h2>
                ${helpButtonHtml('holiday', '中国法定节假日说明')}
              </div>
            </div>
            <span class="status-pill pending" id="holiday-status">读取中</span>
          </div>
          <div class="panel-body">
            <div class="holiday-remote" id="holiday-remote">
              <div class="holiday-remote-head">
                <div class="holiday-remote-title">
                  <strong>主源 holiday-cn</strong>
                  <small>jsDelivr → GitHub raw</small>
                </div>
                <span class="status-pill pending" id="holiday-remote-status">读取中</span>
              </div>
              <p class="holiday-remote-sub">备用 timor.tech · 仅 HTTPS · host 白名单只读 · 响应严格校验</p>
              <div class="holiday-remote-meta">
                <span>最近刷新 <strong id="holiday-last-refresh">—</strong></span>
                <span>下次 <strong id="holiday-next-refresh">—</strong></span>
                <span>覆盖 <strong id="holiday-remote-years">—</strong></span>
              </div>
              <div class="holiday-remote-controls">
                <label class="holiday-toggle">
                  <input type="checkbox" id="holiday-remote-enabled" data-testid="holiday-remote-enabled">
                  <span>远程拉取</span>
                </label>
                <label class="holiday-interval">
                  <span>间隔</span>
                  <select id="holiday-refresh-hours" data-testid="holiday-refresh-hours" aria-label="远程刷新间隔">
                    <option value="6">6h</option>
                    <option value="12">12h</option>
                    <option value="24">24h</option>
                    <option value="48">48h</option>
                    <option value="72">72h</option>
                    <option value="168">168h</option>
                  </select>
                </label>
                <button type="button" class="btn small primary" id="holiday-refresh" data-testid="holiday-refresh">立即刷新</button>
                <button type="button" class="btn small ghost danger-text" id="holiday-clear-cache" data-testid="holiday-clear-cache">清除远程缓存</button>
              </div>
              <div class="holiday-remote-error" id="holiday-remote-error" role="status" hidden></div>
            </div>
            <div class="holiday-year-wrap">
              <table class="holiday-year-table">
                <thead>
                  <tr><th>年份</th><th>生效来源</th><th>放假</th><th>补班</th><th>最近更新</th><th>状态</th><th><span class="sr-only">操作</span></th></tr>
                </thead>
                <tbody id="holiday-year-body">
                  <tr><td colspan="7" class="holiday-year-loading">正在读取…</td></tr>
                </tbody>
              </table>
            </div>
            <div class="holiday-facts" id="holiday-facts">
              <div class="holiday-fact"><span>内置年份</span><strong id="holiday-builtin-years">—</strong></div>
              <div class="holiday-fact"><span>内置版本</span><strong class="holiday-mono" id="holiday-builtin-version">—</strong></div>
              <div class="holiday-fact"><span>覆盖年份</span><strong id="holiday-override-years">—</strong></div>
              <div class="holiday-fact"><span>数据来源</span><strong id="holiday-source">—</strong></div>
            </div>
            <p class="field-hint">表达式与统计按 Asia/Shanghai（UTC+8）判定；未知年份按非节假日、周一至周五处理。</p>
            <label class="field">
              <span>覆盖数据（JSON）</span>
              <textarea id="holiday-json" class="holiday-json" rows="14" spellcheck="false" autocomplete="off" disabled placeholder="${escapeHtml(`{
  "version": "custom-2028.1",
  "source": "国务院办公厅",
  "years": {
    "2028": {
      "holidays": ["2028-01-01", "2028-01-02"],
      "workdays": ["2028-01-03"]
    }
  }
}`)}">正在读取节假日数据…</textarea>
              <small>留空表示使用内置表；保存后按年份替换内置表。年份 2000–2100，每年最多 400 个日期，单文件 ≤64 KB。</small>
            </label>
            <div class="holiday-json-meta" id="holiday-json-meta">已用 0 B / 64 KB</div>
            <div class="holiday-errors" id="holiday-errors" role="alert" hidden></div>
            <p class="form-note" id="holiday-note" aria-live="polite"></p>
            <div class="panel-actions">
              <button type="button" class="btn ghost danger-text" id="holiday-reset" disabled title="当前已是内置数据">恢复内置</button>
              <button type="button" class="btn primary" id="holiday-save" disabled>校验并保存</button>
            </div>
            <p class="field-hint">只影响表达式计费判定，不影响公开接口；覆盖数据仅管理员可见。</p>
          </div>
        </section>
      </section>

      <section class="settings-section">
        <div class="settings-section-head">
          <h2>AI 预算</h2>
          <p>紧急暂停预算执行；预算配置与用量计数不受影响。</p>
        </div>
        <section class="panel" id="ai-budget-panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('shield', 18)}</div>
            <div class="panel-heading">
              <h2>预算执行开关</h2>
              <p>关闭后不返回 429、不发送预算告警，但用量继续计数；重新开启立即恢复。</p>
            </div>
          </div>
          <form class="panel-body" id="ai-budget-settings-form">
            <label class="switch-row">
              <input type="checkbox" id="ai-budget-enforcement" data-testid="ai-budget-enforcement" ${settings.aiBudgetEnforcement !== false ? 'checked' : ''}>
              <span>启用预算执行（全局）</span>
            </label>
            <p class="field-hint">默认开启。这里不会删除任何聚合或模型的预算配置。</p>
            <div class="panel-actions">
              <button type="submit" class="btn primary" id="ai-budget-settings-save">保存</button>
              <a class="btn ghost" href="#/logs">查看预算用量</a>
            </div>
            <p class="form-note" id="ai-budget-settings-note" aria-live="polite"></p>
          </form>
        </section>
      </section>

      <section class="settings-section">
        <div class="settings-section-head">
          <h2>外观与安全</h2>
          <p>主题、登录状态与管理员凭据。</p>
        </div>
        <div class="settings-columns">
          <div class="settings-col">
        <section class="panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('monitor', 18)}</div>
            <div class="panel-heading">
              <h2>外观与登录</h2>
              <p>主题可以跟随系统或手动切换；退出登录后需要重新验证。</p>
            </div>
          </div>
          <div class="panel-body settings-session settings-session-split">
            <div class="settings-row">
              <div class="settings-row-main">
                <strong>主题</strong>
                <small id="theme-current">当前：${themeModeLabel(getThemeMode())}</small>
              </div>
              <button type="button" class="btn ghost" id="theme-cycle">
                ${icon(themeModeIcon(getThemeMode()), 15)}<span>${themeModeLabel(getThemeMode())}</span>
              </button>
            </div>
            <div class="settings-row">
              <div class="settings-row-main">
                <strong>登录状态</strong>
                <small>当前账号：${escapeHtml((state.me && state.me.username) || 'admin')}</small>
              </div>
              <button type="button" class="btn ghost danger-text" id="settings-logout">
                ${icon('logout', 15)}<span>退出登录</span>
              </button>
            </div>
          </div>
        </section>

          </div>
          <div class="settings-col">
        <section class="panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('lock', 18)}</div>
            <div class="panel-heading">
              <h2>管理员账号与密码</h2>
              <p>更新登录账号或密码；修改密码后，所有会话将立即失效。</p>
            </div>
          </div>
          <form class="panel-body" id="password-form">
            <div class="form-grid">
              <label class="field">
                <span>管理员账号</span>
                <input id="pw-username" value="${escapeHtml((state.me && state.me.username) || 'admin')}" autocomplete="username" spellcheck="false">
              </label>
              <label class="field">
                <span>当前密码</span>
                <input id="pw-current" type="password" autocomplete="current-password">
              </label>
            </div>
            <div class="form-grid">
              <label class="field">
                <span>新密码（留空则不修改）</span>
                <input id="pw-new" type="password" autocomplete="new-password">
              </label>
              <label class="field">
                <span>确认新密码</span>
                <input id="pw-confirm" type="password" autocomplete="new-password">
              </label>
            </div>
            <small class="field-hint">账号 3 到 32 个字符；密码至少 6 个字符。若通过 <code>ADMIN_PASSWORD</code> 环境变量启动，重启后密码会以环境变量为准。</small>
            <div class="panel-actions">
              <button type="submit" class="btn primary">保存账号与密码</button>
            </div>
            <p class="form-note" id="pw-note"></p>
          </form>
        </section>
          </div>
        </div>
      </section>

      <section class="panel settings-about">
        <div class="about-row">
          <div>
            <h2>Sub-Deck <span class="version-tag">v${escapeHtml(version)}</span></h2>
            <p>自托管配置工作台。所有配置保存在本地 SQLite 数据库，不依赖任何外部服务。</p>
          </div>
          <div class="about-tags">
            <span class="mini-badge">${icon('shield', 12)}Nikki</span>
            <span class="mini-badge">${icon('tv', 12)}TVBox</span>
            <span class="mini-badge">${icon('sparkles', 12)}AI</span>
          </div>
        </div>
      </section>
    </div>`;

  const enginePill = page.querySelector('#engine-pill');
  const engineBody = page.querySelector('#engine-body');

  // 订阅引擎状态刷新（1.30.1）：初始渲染只有「检查中」，进入设置页后拉取
  // overview 并就地更新 #engine-pill / #engine-body；页面已卸载时丢弃过期结果。
  let engineSeq = 0;
  const paintEngineStatus = (overview, error, loading) => {
    if (!enginePill?.isConnected || !engineBody?.isConnected) return;
    const status = engineStatusView(overview, error, loading);
    enginePill.className = `status-pill ${status.pillClass}`;
    enginePill.textContent = status.pill;
    engineBody.dataset.engineState = status.state;
    engineBody.innerHTML = status.body;
  };
  const loadEngineStatus = async () => {
    const seq = ++engineSeq;
    paintEngineStatus(null, '', true);
    try {
      const overview = await api.substoreOverview();
      if (seq !== engineSeq) return;
      paintEngineStatus(overview, '', false);
    } catch (err) {
      if (seq !== engineSeq) return;
      if (err.status === 401) return handleSessionExpired();
      paintEngineStatus(null, errorMessageFor(err), false);
    }
  };
  engineBody?.addEventListener('click', (event) => {
    if (event.target.closest('[data-engine-recheck]')) {
      void loadEngineStatus();
      return;
    }
    if (event.target.closest('[data-manage-subscriptions]')) {
      go('#/subscriptions');
    }
  });

  // 说明按钮：静态描述只进弹层；状态、错误、安全警告与字段约束保持常驻。
  const bindHelp = (scope, title, bodyHtml) => {
    const trigger = page.querySelector(`[data-help-scope="${scope}"]`);
    if (!trigger) return;
    trigger.addEventListener('click', () => {
      openHelpDialog({ trigger, title, bodyHtml, scope });
    });
  };
  bindHelp(
    'engine',
    '订阅引擎说明',
    '<p data-testid="engine-help-text">内置转换核心，负责订阅管理与格式转换。</p>'
  );
  bindHelp('public-base', '公开地址说明', '<p>生成公开链接时使用的站点地址。</p>');
  bindHelp(
    'version-retention',
    '版本历史说明',
    `<p>控制每份资源配置保留的版本数量与时长。</p>
      <ul class="help-list">
        <li>每个资源至少保留最新 1 个版本；清理只删除旧版本，不影响当前内容和公开链接。</li>
        <li>保存后立即按新策略清理一次。</li>
        <li>版本历史从本功能上线后开始记录；升级前的修改不可追溯。</li>
      </ul>`
  );
  bindHelp('filing', '备案信息说明', '<p>展示在页面底部，两者都留空时只保留占位高度。</p>');
  bindHelp(
    'holiday',
    '中国法定节假日说明',
    '<p>表达式中的 holiday / workday 按北京时间判定；覆盖表按年份替换内置表。</p>'
  );
  void loadEngineStatus();

  // 迁移提示：只存“本次会话已关闭”标记，不存任何配置或密钥。
  const MIGRATION_NOTICE_KEY = 'subdeck:settings:migration-notice:1.26';
  let migrationDismissed = false;
  try {
    migrationDismissed = sessionStorage.getItem(MIGRATION_NOTICE_KEY) === '1';
  } catch {
    /* 存储不可用时仅内存降级 */
  }
  page.querySelector('[data-retry-part="settings"]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = '重试中…';
    button.setAttribute('aria-busy', 'true');
    await render();
  });

  const migrationNote = page.querySelector('#settings-migration-note');
  if (migrationDismissed) migrationNote?.remove();
  else {
    migrationNote
      ?.querySelector('[data-dismiss-migration]')
      ?.addEventListener('click', () => {
        try {
          sessionStorage.setItem(MIGRATION_NOTICE_KEY, '1');
        } catch {
          /* 忽略存储异常 */
        }
        migrationNote.remove();
      });
  }

  const publicForm = page.querySelector('#public-form');
  const publicNote = page.querySelector('#public-note');
  const publicInput = page.querySelector('#public-base');
  const publicPreview = page.querySelector('#public-preview');
  const publicLinkExample = page.querySelector('#public-link-example');
  const publicSource = page.querySelector('[data-public-source]');
  const publicWarnings = page.querySelector('#public-warnings');
  const publicError = page.querySelector('#public-base-error');

  const setPublicFieldError = (message) => {
    if (!message) {
      publicError.hidden = true;
      publicError.textContent = '';
      publicInput.removeAttribute('aria-invalid');
      return;
    }
    publicError.hidden = false;
    publicError.textContent = message;
    publicInput.setAttribute('aria-invalid', 'true');
  };

  const paintPublicPreview = () => {
    const typed = publicInput.value.trim();
    const base = (typed || publicInfo.baseUrl).replace(/\/+$/, '');
    publicPreview.textContent = `${base}/mcp/s/subdeck`;
    publicLinkExample.textContent = `${base}/sub/example.yaml`;
    publicSource.textContent = publicSourceLabel(typed ? 'configured' : publicInfo.urlSource);
  };
  const refreshPublicState = (payload, fallbackSettings) => {
    publicInfo = publicInfoFromResponse(payload, fallbackSettings);
    publicWarnings.innerHTML = publicWarningsHtml(publicInfo);
    paintPublicPreview();
  };
  publicInput.addEventListener('input', () => {
    setPublicFieldError('');
    paintPublicPreview();
  });
  paintPublicPreview();

  publicForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = publicInput.value.trim();
    const invalid = validatePublicBaseUrl(value);
    if (invalid) {
      setPublicFieldError(invalid);
      publicNote.className = 'form-note';
      publicNote.textContent = '';
      publicInput.focus();
      return;
    }
    setPublicFieldError('');
    publicNote.className = 'form-note';
    publicNote.textContent = '正在保存…';
    try {
      const saved = await api.saveSettings({ publicBaseUrl: value });
      const savedSettings = (saved && saved.settings) || { ...state.settings, publicBaseUrl: value };
      state.settings = savedSettings;
      publicInput.value = savedSettings.publicBaseUrl || '';
      refreshPublicState(saved, savedSettings);
      publicNote.className = 'form-note success-text';
      publicNote.textContent = '已保存，新的公开链接将使用该地址';
      toast('对外地址已保存', 'success');
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      const code = err && err.data && err.data.error ? err.data.error.code : '';
      const message =
        code === 'invalid_public_base_url' ? PUBLIC_BASE_INVALID_MESSAGE : errorMessageFor(err);
      setPublicFieldError(message);
      publicNote.className = 'form-note error-text';
      publicNote.textContent = message;
      publicInput.focus();
    }
  });

  const versionRetentionForm = page.querySelector('#version-retention-form');
  const retentionCountInput = page.querySelector('#version-retention-count');
  const retentionDaysInput = page.querySelector('#version-retention-days');
  const retentionCountError = page.querySelector('#version-retention-count-error');
  const retentionDaysError = page.querySelector('#version-retention-days-error');
  const retentionNote = page.querySelector('#version-retention-note');
  const retentionReset = page.querySelector('#version-retention-reset');
  const retentionSave = page.querySelector('#version-retention-save');
  let currentRetention = {
    count: Number(settings.versionRetentionCount) || 50,
    days: Number(settings.versionRetentionDays) || 180,
  };
  const savedRetention = () => ({ ...currentRetention });

  const retentionField = (field) =>
    field === 'count'
      ? {
          input: retentionCountInput,
          error: retentionCountError,
          label: '保留版本数',
          empty: '请输入保留版本数',
          invalid: '保留版本数需为 10–200 的整数',
          min: 10,
          max: 200,
        }
      : {
          input: retentionDaysInput,
          error: retentionDaysError,
          label: '保留天数',
          empty: '请输入保留天数',
          invalid: '保留天数需为 30–365 的整数',
          min: 30,
          max: 365,
        };

  function setRetentionFieldError(field, message) {
    const spec = retentionField(field);
    spec.error.hidden = !message;
    spec.error.textContent = message || '';
    if (message) spec.input.setAttribute('aria-invalid', 'true');
    else spec.input.removeAttribute('aria-invalid');
  }

  function validateRetentionField(field) {
    const spec = retentionField(field);
    const raw = spec.input.value.trim();
    if (!raw) {
      setRetentionFieldError(field, spec.empty);
      return null;
    }
    if (!/^\d+$/.test(raw)) {
      setRetentionFieldError(field, spec.invalid);
      return null;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < spec.min || value > spec.max) {
      setRetentionFieldError(field, spec.invalid);
      return null;
    }
    setRetentionFieldError(field, '');
    return value;
  }

  retentionCountInput.addEventListener('blur', () => validateRetentionField('count'));
  retentionDaysInput.addEventListener('blur', () => validateRetentionField('days'));

  retentionReset.addEventListener('click', () => {
    retentionCountInput.value = '50';
    retentionDaysInput.value = '180';
    setRetentionFieldError('count', '');
    setRetentionFieldError('days', '');
    retentionNote.className = 'form-note';
    retentionNote.textContent = '点击保存后生效';
    retentionCountInput.focus();
  });

  versionRetentionForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const count = validateRetentionField('count');
    const days = validateRetentionField('days');
    if (count === null || days === null) {
      (count === null ? retentionCountInput : retentionDaysInput).focus();
      return;
    }
    const current = savedRetention();
    retentionNote.className = 'form-note';
    retentionNote.textContent = '';
    if (count === current.count && days === current.days) {
      toast('保留策略未变化', 'info');
      return;
    }
    if (count < current.count || days < current.days) {
      const ok = await confirmDialog({
        title: '保存保留策略',
        message:
          '保存后会立即按新策略清理一次旧版本；超出保留数量或天数的版本将被删除且无法恢复（每个资源至少保留最新 1 个版本）。继续保存吗？',
        confirmText: '保存并清理',
        danger: true,
      });
      if (!ok) return;
    }
    retentionSave.disabled = true;
    retentionSave.textContent = '保存中…';
    try {
      const saved = await api.saveSettings({
        versionRetentionCount: count,
        versionRetentionDays: days,
      });
      state.settings = saved.settings;
      const nextCount = Number(saved.settings.versionRetentionCount) || count;
      const nextDays = Number(saved.settings.versionRetentionDays) || days;
      currentRetention = { count: nextCount, days: nextDays };
      retentionCountInput.value = String(nextCount);
      retentionDaysInput.value = String(nextDays);
      retentionNote.className = 'form-note success-text';
      retentionNote.textContent = '已保存；超出新策略的旧版本将在后台清理。';
      toast('版本保留策略已保存', 'success');
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      retentionNote.className = 'form-note error-text';
      retentionNote.textContent = err.message;
    } finally {
      if (retentionSave.isConnected) {
        retentionSave.disabled = false;
        retentionSave.textContent = '保存';
      }
    }
  });

  const filingForm = page.querySelector('#filing-form');
  const filingNote = page.querySelector('#filing-note');
  filingForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const icpNumber = page.querySelector('#icp-number').value.trim();
    const policeNumber = page.querySelector('#police-number').value.trim();
    filingNote.className = 'form-note';
    filingNote.textContent = '正在保存…';
    try {
      const saved = await api.saveSettings({ icpNumber, policeNumber });
      state.settings = saved.settings;
      // 登录页的页脚来自 state.me，保存后同步更新，退出登录时立刻可见。
      state.me = {
        ...(state.me || {}),
        icpNumber: saved.settings.icpNumber,
        policeNumber: saved.settings.policeNumber,
      };
      // 页脚常驻在 shell 上，保存后原地更新，不重渲染整个页面。
      paintAppFooter(saved.settings);
      filingNote.className = 'form-note success-text';
      filingNote.textContent =
        saved.settings.icpNumber || saved.settings.policeNumber
          ? '备案信息已保存，页面底部已更新'
          : '备案信息已清空，页面底部不再显示';
      toast('备案信息已保存', 'success');
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      filingNote.className = 'form-note error-text';
      filingNote.textContent = err.message;
    }
  });

  const budgetSettingsForm = page.querySelector('#ai-budget-settings-form');
  if (budgetSettingsForm) {
    const budgetNote = page.querySelector('#ai-budget-settings-note');
    budgetSettingsForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const enabled = page.querySelector('#ai-budget-enforcement').checked;
      const saveButton = page.querySelector('#ai-budget-settings-save');
      saveButton.disabled = true;
      budgetNote.className = 'form-note';
      budgetNote.textContent = '正在保存…';
      try {
        const saved = await api.saveSettings({ aiBudgetEnforcement: enabled });
        state.settings = saved.settings;
        budgetNote.className = 'form-note success-text';
        budgetNote.textContent = enabled
          ? '预算执行已开启：达到硬限额的请求会返回 429，预算告警恢复发送。'
          : '预算执行已暂停：不返回 429、不发预算告警；用量仍在计数。';
        toast('预算执行设置已保存', 'success');
      } catch (err) {
        if (err.status === 401) return handleSessionExpired();
        budgetNote.className = 'form-note error-text';
        budgetNote.textContent = err.message || '保存失败';
      } finally {
        if (saveButton.isConnected) saveButton.disabled = false;
      }
    });
  }

  const passwordForm = page.querySelector('#password-form');
  const passwordNote = page.querySelector('#pw-note');
  passwordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = page.querySelector('#pw-username').value.trim();
    const currentPassword = page.querySelector('#pw-current').value;
    const newPassword = page.querySelector('#pw-new').value;
    const confirmPassword = page.querySelector('#pw-confirm').value;
    const currentUsername = (state.me && state.me.username) || 'admin';
    passwordNote.className = 'form-note';
    if (!username) {
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = '请输入管理员账号';
      return;
    }
    if (!currentPassword) {
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = '请输入当前密码';
      return;
    }
    if (newPassword && newPassword.length < 6) {
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = '新密码至少需要 6 个字符';
      return;
    }
    if (newPassword !== confirmPassword) {
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = '两次输入的新密码不一致';
      return;
    }
    if (!newPassword && username === currentUsername) {
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = '账号和密码都没有变化';
      return;
    }
    passwordNote.textContent = '正在保存…';
    try {
      await api.changePassword({ username, currentPassword, newPassword });
      if (newPassword) {
        toast('密码已更新，请重新登录', 'success');
        state.me = await api.me().catch(() => ({ ...(state.me || {}), authenticated: false }));
        state.me.authenticated = false;
        resetWorkspaceState();
        history.replaceState(null, '', '#/login');
        render();
      } else {
        state.me = { ...(state.me || {}), username };
        toast('管理员账号已更新', 'success');
        passwordNote.textContent = '管理员账号已更新';
        page.querySelector('#pw-current').value = '';
        page.querySelector('#pw-confirm').value = '';
      }
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = err.message;
    }
  });

  const themeBtn = page.querySelector('#theme-cycle');
  themeBtn?.addEventListener('click', () => {
    const mode = cycleTheme();
    themeBtn.innerHTML = `${icon(themeModeIcon(mode), 15)}<span>${themeModeLabel(mode)}</span>`;
    const current = page.querySelector('#theme-current');
    if (current) current.textContent = `当前：${themeModeLabel(mode)}`;
    toast(`已切换为${themeModeLabel(mode)}主题`, 'success');
  });

  page.querySelector('#settings-logout')?.addEventListener('click', () => performLogout());

  const holidayJson = page.querySelector('#holiday-json');
  const holidayStatus = page.querySelector('#holiday-status');
  const holidayBuiltinYears = page.querySelector('#holiday-builtin-years');
  const holidayBuiltinVersion = page.querySelector('#holiday-builtin-version');
  const holidayOverrideYears = page.querySelector('#holiday-override-years');
  const holidaySource = page.querySelector('#holiday-source');
  const holidayJsonMeta = page.querySelector('#holiday-json-meta');
  const holidayErrors = page.querySelector('#holiday-errors');
  const holidayNote = page.querySelector('#holiday-note');
  const holidaySave = page.querySelector('#holiday-save');
  const holidayReset = page.querySelector('#holiday-reset');
  const holidayRemoteEl = page.querySelector('#holiday-remote');
  const holidayRemoteStatus = page.querySelector('#holiday-remote-status');
  const holidayRemoteEnabled = page.querySelector('#holiday-remote-enabled');
  const holidayRefreshHours = page.querySelector('#holiday-refresh-hours');
  const holidayLastRefresh = page.querySelector('#holiday-last-refresh');
  const holidayNextRefresh = page.querySelector('#holiday-next-refresh');
  const holidayRemoteYears = page.querySelector('#holiday-remote-years');
  const holidayRefresh = page.querySelector('#holiday-refresh');
  const holidayClearCache = page.querySelector('#holiday-clear-cache');
  const holidayRemoteError = page.querySelector('#holiday-remote-error');
  const holidayYearBody = page.querySelector('#holiday-year-body');
  const HOLIDAY_MAX_BYTES = 64 * 1024;
  let holidayCalendar = null;
  let holidayLoaded = false;
  let holidaySaving = false;
  let holidayRemoteBusy = false;
  let holidayRemoteYearBusy = 0;
  let holidayCooldownUntil = 0;
  let holidayCooldownTimer = null;

  const HOLIDAY_STATUS_META = {
    fresh: ['新鲜', 'on'],
    stale: ['已过期', 'warn'],
    not_published: ['未发布', 'pending'],
    error: ['错误', 'bad'],
    conflict: ['冲突', 'bad'],
    builtin: ['内置', 'pending'],
    manual: ['手动覆盖', 'on'],
    weekday: ['工作日回退', 'pending'],
  };

  const holidayRemoteTime = (value) => {
    if (!value) return '—';
    const text = formatDateTime(value);
    return text ? text.slice(5, 16) : '—';
  };

  const holidayYearRange = (years) => {
    const list = Array.isArray(years)
      ? [...new Set(years.map(Number).filter(Number.isInteger))].sort((a, b) => a - b)
      : [];
    if (!list.length) return '—';
    if (list.length === 1) return String(list[0]);
    const contiguous = list.every((year, index) => index === 0 || year === list[index - 1] + 1);
    return contiguous ? `${list[0]}–${list[list.length - 1]}` : list.join('、');
  };

  function holidayCooldownRemaining(remote = holidayCalendar?.remote) {
    const at = Date.parse(String(remote?.lastManualRefreshAt || ''));
    const serverLeft = Number.isFinite(at) ? Math.max(0, 60_000 - (Date.now() - at)) : 0;
    return Math.max(serverLeft, Math.max(0, holidayCooldownUntil - Date.now()));
  }

  function scheduleHolidayCooldown() {
    if (holidayCooldownRemaining() <= 0) {
      if (holidayCooldownTimer) clearInterval(holidayCooldownTimer);
      holidayCooldownTimer = null;
      return;
    }
    if (holidayCooldownTimer) return;
    holidayCooldownTimer = setInterval(() => {
      if (!holidayRefresh?.isConnected) {
        clearInterval(holidayCooldownTimer);
        holidayCooldownTimer = null;
        return;
      }
      updateHolidayRemoteControls();
      if (holidayCooldownRemaining() <= 0) {
        clearInterval(holidayCooldownTimer);
        holidayCooldownTimer = null;
      }
    }, 1000);
    registerCleanup(() => {
      if (holidayCooldownTimer) clearInterval(holidayCooldownTimer);
      holidayCooldownTimer = null;
    });
  }

  function updateHolidayRemoteControls() {
    if (!holidayRemoteEl) return;
    const remote = holidayCalendar?.remote || {};
    const enabled = Boolean(remote.enabled);
    const cooldown = holidayCooldownRemaining(remote);
    holidayRemoteEnabled.checked = enabled;
    holidayRemoteEnabled.disabled = holidayRemoteBusy;
    holidayRefreshHours.disabled = holidayRemoteBusy || !enabled;
    holidayRefreshHours.value = String(remote.refreshHours || 24);
    holidayClearCache.disabled = holidayRemoteBusy;
    if (holidayRemoteBusy) {
      holidayRefresh.textContent =
        holidayRemoteYearBusy > 0 ? `刷新 ${holidayRemoteYearBusy} 年…` : '刷新中…（最多 30 秒）';
      holidayRefresh.disabled = true;
    } else if (!enabled) {
      holidayRefresh.textContent = '已关闭';
      holidayRefresh.disabled = true;
    } else if (cooldown > 0) {
      holidayRefresh.textContent = `${Math.ceil(cooldown / 1000)}s 后可再次刷新`;
      holidayRefresh.disabled = true;
    } else {
      holidayRefresh.textContent = '立即刷新';
      holidayRefresh.disabled = false;
    }
    for (const button of holidayYearBody?.querySelectorAll('[data-holiday-year-refresh]') || []) {
      button.disabled = holidayRemoteBusy || !enabled || cooldown > 0;
    }
    scheduleHolidayCooldown();
  }

  function renderHolidayRemote(remote) {
    if (!holidayRemoteEl) return;
    const data = remote && typeof remote === 'object' ? remote : {};
    const rows = Array.isArray(data.years) ? data.years : [];
    const freshCount = rows.filter((row) => row.status === 'fresh').length;
    const staleCount = rows.filter((row) => row.status === 'stale').length;
    const conflictCount = Array.isArray(data.conflictYears) ? data.conflictYears.length : 0;
    const windowYears = Array.isArray(data.windowYears) ? data.windowYears : [];
    const errorCount = rows.filter((row) => row.lastError).length;

    holidayLastRefresh.textContent = data.lastAttempt
      ? holidayRemoteTime(data.lastAttempt)
      : '—';
    holidayLastRefresh.title = data.lastAttempt ? formatDateTime(data.lastAttempt) : '';
    holidayNextRefresh.textContent =
      data.enabled && data.nextRefreshAt ? holidayRemoteTime(data.nextRefreshAt) : '—';
    holidayNextRefresh.title =
      data.enabled && data.nextRefreshAt ? formatDateTime(data.nextRefreshAt) : '';
    holidayRemoteYears.textContent = holidayYearRange(windowYears);
    holidayRemoteYears.title = windowYears.join('、');

    let statusLabel = '未获取';
    let statusClass = 'pending';
    if (!data.enabled) {
      statusLabel = '已关闭';
      statusClass = 'pending';
    } else if (conflictCount) {
      statusLabel = '存在冲突';
      statusClass = 'bad';
    } else if (staleCount) {
      statusLabel = '缓存已过期';
      statusClass = 'warn';
    } else if (freshCount) {
      statusLabel = errorCount ? '部分失败' : '远程正常';
      statusClass = errorCount ? 'warn' : 'on';
    } else if (rows.some((row) => row.status === 'not_published')) {
      statusLabel = '未发布';
      statusClass = 'pending';
    } else if (data.lastError) {
      statusLabel = '远程异常';
      statusClass = 'bad';
    }
    holidayRemoteStatus.className = `status-pill ${statusClass}`;
    holidayRemoteStatus.textContent = statusLabel;
    holidayRemoteStatus.title = '';
    holidayRemoteEl.classList.toggle('is-disabled', !data.enabled);

    if (!rows.length) {
      holidayYearBody.innerHTML =
        '<tr><td colspan="7" class="holiday-year-loading">尚无远程数据，当前使用内置表。</td></tr>';
    } else {
      holidayYearBody.innerHTML = rows
        .map((row) => {
          const meta = HOLIDAY_STATUS_META[row.status] || [row.status || '未知', 'pending'];
          const covered = row.remoteCovered
            ? '<small class="holiday-year-sub">远程缓存已保留（被覆盖）</small>'
            : '';
          return `<tr id="holiday-year-${row.year}" data-testid="holiday-year-${row.year}">
            <td data-label="年份"><strong>${escapeHtml(String(row.year))}</strong></td>
            <td data-label="生效来源">${escapeHtml(row.sourceLabel || '—')}${covered}</td>
            <td class="num" data-label="放假">${Number(row.holidays) || 0}</td>
            <td class="num" data-label="补班">${Number(row.workdays) || 0}</td>
            <td data-label="最近更新">${escapeHtml(holidayRemoteTime(row.fetchedAt))}</td>
            <td data-label="状态"><span class="status-pill ${meta[1]}">${escapeHtml(meta[0])}</span></td>
            <td class="num"><button type="button" class="btn small ghost" data-holiday-year-refresh="${escapeHtml(String(row.year))}" data-testid="holiday-year-refresh-${escapeHtml(String(row.year))}">刷新</button></td>
          </tr>`;
        })
        .join('');
    }

    const errors = rows
      .filter((row) => row.lastError)
      .map((row) => ({ year: row.year, ...row.lastError }))
      .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
    if (!errors.length && data.lastError) {
      errors.push({ year: data.lastError.year, ...data.lastError });
    }
    if (errors.length && data.enabled) {
      holidayRemoteError.hidden = false;
      holidayRemoteError.innerHTML = `<strong>最近错误</strong><ul>${errors
        .slice(0, 4)
        .map((item) => {
          const parts = [
            item.year,
            item.code || 'error',
            item.host || '',
            item.at ? holidayRemoteTime(item.at) : '',
          ].filter(Boolean);
          return `<li>${escapeHtml(parts.join(' · '))}</li>`;
        })
        .join('')}</ul>`;
    } else {
      holidayRemoteError.hidden = true;
      holidayRemoteError.innerHTML = '';
    }

    for (const button of holidayYearBody.querySelectorAll('[data-holiday-year-refresh]')) {
      button.addEventListener('click', () => {
        const year = Number(button.dataset.holidayYearRefresh);
        if (Number.isInteger(year)) void runHolidayRefresh(year);
      });
    }
    updateHolidayRemoteControls();
  }

  async function runHolidayRefresh(year = null) {
    if (holidayRemoteBusy || !holidayCalendar?.remote?.enabled) return;
    if (holidayCooldownRemaining() > 0) return;
    holidayRemoteBusy = true;
    holidayRemoteYearBusy = Number(year) || 0;
    updateHolidayRemoteControls();
    try {
      const data = await api.refreshAiHolidays(year || null);
      if (!holidayRemoteEl?.isConnected) return;
      holidayCalendar = { ...(holidayCalendar || {}), remote: data.remote };
      holidayCooldownUntil = Math.max(holidayCooldownUntil, Date.now() + 60_000);
      renderHolidayRemote(data.remote);
      const results = Array.isArray(data.results) ? data.results : [];
      const partial = results.some((item) => item.status === 'error' || item.status === 'conflict');
      toast(
        partial ? '部分年份未完成，可稍后重试' : '节假日数据已刷新',
        partial ? 'warn' : 'success'
      );
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      if (err.status === 429) {
        const seconds = Number(err.data?.error?.retryAfterSeconds) || 60;
        holidayCooldownUntil = Math.max(holidayCooldownUntil, Date.now() + seconds * 1000);
      }
      toast(err.message || '刷新失败，请稍后重试', 'error');
    } finally {
      holidayRemoteBusy = false;
      holidayRemoteYearBusy = 0;
      if (holidayRemoteEl?.isConnected) updateHolidayRemoteControls();
    }
  }

  async function saveHolidaySource(patch, successText) {
    if (holidayRemoteBusy) return;
    const previous = holidayCalendar?.remote || {};
    holidayRemoteBusy = true;
    holidayRemoteEnabled.disabled = true;
    holidayRefreshHours.disabled = true;
    holidayRefresh.disabled = true;
    holidayClearCache.disabled = true;
    for (const button of holidayYearBody?.querySelectorAll('[data-holiday-year-refresh]') || []) {
      button.disabled = true;
    }
    try {
      const data = await api.saveAiHolidaySource(patch);
      if (!holidayRemoteEl?.isConnected) return;
      holidayCalendar = { ...(holidayCalendar || {}), remote: data.remote };
      renderHolidayRemote(data.remote);
      toast(successText, 'success');
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      if (holidayRemoteEl?.isConnected) renderHolidayRemote(previous);
      toast(err.message || '节假日保存失败，原设置未改变', 'error');
    } finally {
      holidayRemoteBusy = false;
      if (holidayRemoteEl?.isConnected) updateHolidayRemoteControls();
    }
  }

  const holidayByteText = (bytes) =>
    bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;

  function updateHolidayBytes() {
    if (!holidayJsonMeta) return 0;
    const bytes = new TextEncoder().encode(holidayJson.value).length;
    holidayJsonMeta.textContent = `已用 ${holidayByteText(bytes)} / 64 KB`;
    holidayJsonMeta.classList.toggle('over', bytes > HOLIDAY_MAX_BYTES);
    return bytes;
  }

  function clearHolidayErrors() {
    holidayErrors.hidden = true;
    holidayErrors.innerHTML = '';
  }

  function showHolidayErrors(title, errors, { retry = false } = {}) {
    holidayErrors.hidden = false;
    holidayErrors.innerHTML = `<strong>${escapeHtml(title)}</strong>${
      errors && errors.length
        ? `<ul>${errors
            .map(
              (item, index) =>
                `<li><button type="button" class="holiday-error-item" data-holiday-error="${index}">${escapeHtml(
                  item.message || String(item)
                )}</button></li>`
            )
            .join('')}</ul>`
        : ''
    }${
      retry
        ? '<button type="button" class="btn ghost holiday-retry" id="holiday-retry">重试</button>'
        : ''
    }`;
    if (retry) {
      holidayErrors
        .querySelector('#holiday-retry')
        ?.addEventListener('click', () => loadHolidayCalendar());
    }
    const list = Array.isArray(errors) ? errors : [];
    for (const button of holidayErrors.querySelectorAll('[data-holiday-error]')) {
      button.addEventListener('click', () => {
        const item = list[Number(button.dataset.holidayError)] || {};
        const index = Math.max(0, Number(item.index) || 0);
        const length = Math.max(1, Number(item.length) || 1);
        holidayJson.focus();
        if (index > holidayJson.value.length) return;
        holidayJson.setSelectionRange(index, Math.min(index + length, holidayJson.value.length));
        holidayJson.scrollIntoView({ block: 'center' });
      });
    }
  }

  const holidayYearsText = (calendar) => {
    if (!calendar?.overrides) return '未覆盖';
    const years = calendar.overrides.years || [];
    const shown = years.slice(0, 5).join('、');
    return years.length > 5 ? `${shown} 等 ${years.length} 年` : shown || '未覆盖';
  };

  function applyHolidayCalendar(calendar) {
    holidayCalendar = calendar;
    holidayLoaded = true;
    const builtin = calendar.builtin || {};
    const overrides = calendar.overrides || null;
    holidayBuiltinYears.textContent = builtin.yearsText || (builtin.years || []).join('–') || '—';
    holidayBuiltinVersion.textContent = builtin.version || '—';
    holidayBuiltinVersion.title = builtin.version || '';
    const yearsText = holidayYearsText(calendar);
    holidayOverrideYears.textContent = yearsText;
    holidayOverrideYears.title = overrides ? (overrides.years || []).join('、') : '未覆盖';
    holidaySource.textContent = overrides
      ? `${builtin.source || '国务院办公厅'} · 自定义 · ${overrides.source || '未标注来源'}`
      : builtin.source || '国务院办公厅';
    if (overrides) {
      holidayStatus.className = 'status-pill warn';
      holidayStatus.textContent = `已覆盖 ${(overrides.years || []).slice(0, 2).join('、')}`;
      holidayStatus.title = (overrides.years || []).join('、');
    } else {
      holidayStatus.className = 'status-pill on';
      holidayStatus.textContent = '内置';
      holidayStatus.title = '';
    }
    holidayJson.value = calendar.json || '';
    holidayJson.disabled = false;
    holidayJson.readOnly = false;
    holidaySave.disabled = false;
    holidayReset.disabled = !overrides;
    holidayReset.title = overrides ? '删除自定义覆盖表并恢复内置数据' : '当前已是内置数据';
    clearHolidayErrors();
    holidayNote.className = 'form-note';
    holidayNote.textContent = calendar.warnings?.length ? calendar.warnings.join('；') : '';
    renderHolidayRemote(calendar.remote);
    updateHolidayBytes();
  }

  async function loadHolidayCalendar() {
    holidayStatus.className = 'status-pill pending';
    holidayStatus.textContent = '读取中';
    holidayJson.disabled = true;
    holidayJson.value = '';
    holidayJson.placeholder = '正在读取节假日数据…';
    holidaySave.disabled = true;
    holidayReset.disabled = true;
    clearHolidayErrors();
    try {
      const data = await api.aiHolidays();
      if (!holidayStatus.isConnected) return;
      holidayJson.placeholder = '';
      applyHolidayCalendar(data || {});
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      if (!holidayStatus.isConnected) return;
      holidayLoaded = false;
      holidayStatus.className = 'status-pill bad';
      holidayStatus.textContent = '读取失败';
      holidayJson.disabled = true;
      holidayJson.placeholder = '节假日数据读取失败';
      holidaySave.disabled = true;
      holidayReset.disabled = true;
      if (holidayRemoteStatus) {
        holidayRemoteStatus.className = 'status-pill bad';
        holidayRemoteStatus.textContent = '读取失败';
      }
      if (holidayYearBody) {
        holidayYearBody.innerHTML =
          '<tr><td colspan="7" class="holiday-year-loading">节假日数据读取失败。</td></tr>';
      }
      for (const el of [holidayRefresh, holidayClearCache, holidayRemoteEnabled, holidayRefreshHours]) {
        if (el) el.disabled = true;
      }
      for (const el of [
        holidayBuiltinYears,
        holidayBuiltinVersion,
        holidayOverrideYears,
        holidaySource,
      ]) {
        el.textContent = '—';
      }
      showHolidayErrors('节假日数据读取失败', [], { retry: true });
    }
  }

  function validateHolidayDraft() {
    const text = holidayJson.value;
    const bytes = updateHolidayBytes();
    if (bytes > HOLIDAY_MAX_BYTES) {
      const message = `覆盖数据不能超过 64 KB（当前 ${holidayByteText(bytes)}）`;
      showHolidayErrors('JSON 校验失败', [{ message, index: 0, length: 1 }]);
      return { ok: false };
    }
    if (!text.trim()) return { ok: true };
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      showHolidayErrors('JSON 校验失败', [
        { message: `JSON 格式错误：${error.message}`, index: 0, length: 1 },
      ]);
      return { ok: false };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      showHolidayErrors('JSON 校验失败', [{ message: '顶层必须是 JSON 对象', index: 0, length: 1 }]);
      return { ok: false };
    }
    return { ok: true };
  }

  function setHolidaySaving(value, mode = 'save') {
    holidaySaving = value;
    holidayJson.readOnly = value;
    holidaySave.disabled = value || !holidayLoaded;
    holidayReset.disabled = value || !holidayLoaded || !holidayCalendar?.overrides;
    holidaySave.textContent =
      value && mode === 'save' ? '保存中…' : mode === 'save' ? '校验并保存' : '校验并保存';
    holidayReset.textContent =
      value && mode === 'reset' ? '恢复中…' : '恢复内置';
  }

  holidayJson?.addEventListener('input', () => {
    clearHolidayErrors();
    holidayNote.className = 'form-note';
    holidayNote.textContent = holidayLoaded ? '有未校验的修改' : '';
    updateHolidayBytes();
  });

  holidaySave?.addEventListener('click', async () => {
    if (holidaySaving || !holidayLoaded) return;
    clearHolidayErrors();
    holidayNote.className = 'form-note';
    holidayNote.textContent = '';
    if (!validateHolidayDraft().ok) return;
    setHolidaySaving(true, 'save');
    try {
      const calendar = await api.saveAiHolidays({ json: holidayJson.value });
      if (!holidaySave.isConnected) return;
      applyHolidayCalendar(calendar || {});
      const years = calendar?.overrides?.years || [];
      toast(`节假日数据已保存${years.length ? `（覆盖年份：${years.join('、')}）` : ''}`, 'success');
      holidayNote.className = 'form-note success-text';
      holidayNote.textContent = `已于 ${new Date().toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })} 保存`;
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      const payload = err.data?.error || {};
      if (Array.isArray(payload.errors) && payload.errors.length) {
        showHolidayErrors('JSON 校验失败', payload.errors);
      } else {
        holidayNote.className = 'form-note error-text';
        holidayNote.textContent = err.message || '保存失败';
      }
    } finally {
      if (holidaySave?.isConnected) setHolidaySaving(false, 'save');
    }
  });

  holidayReset?.addEventListener('click', async () => {
    if (holidaySaving || !holidayLoaded || !holidayCalendar?.overrides) return;
    const years = (holidayCalendar.overrides.years || []).join('、');
    const ok = await confirmDialog({
      title: '恢复内置节假日？',
      message: `将删除当前自定义覆盖表（${years || '自定义年份'}），回到内置 ${
        holidayCalendar.builtin?.yearsText || '2026–2027'
      }。此操作不可撤销，除非重新导入 JSON。`,
      confirmText: '恢复内置',
      danger: true,
    });
    if (!ok) return;
    setHolidaySaving(true, 'reset');
    try {
      const calendar = await api.resetAiHolidays();
      if (!holidayReset.isConnected) return;
      applyHolidayCalendar(calendar || {});
      holidayNote.className = 'form-note success-text';
      holidayNote.textContent = `已恢复内置节假日（${calendar?.builtin?.yearsText || '2026–2027'}）`;
      toast(`已恢复内置节假日（${calendar?.builtin?.yearsText || '2026–2027'}）`, 'success');
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      toast('恢复失败，覆盖数据未改变', 'error');
    } finally {
      if (holidayReset?.isConnected) setHolidaySaving(false, 'reset');
    }
  });

  holidayRemoteEnabled?.addEventListener('change', () => {
    void saveHolidaySource(
      { enabled: holidayRemoteEnabled.checked },
      holidayRemoteEnabled.checked
        ? '已开启远程节假日拉取'
        : '已关闭远程节假日拉取（缓存保留）'
    );
  });

  holidayRefreshHours?.addEventListener('change', () => {
    const value = Number(holidayRefreshHours.value);
    if (!Number.isInteger(value)) return;
    void saveHolidaySource({ refreshHours: value }, '刷新间隔已保存');
  });

  holidayRefresh?.addEventListener('click', () => {
    void runHolidayRefresh();
  });

  holidayClearCache?.addEventListener('click', async () => {
    if (holidayRemoteBusy) return;
    const ok = await confirmDialog({
      title: '清除远程节假日缓存？',
      message:
        '清除远程缓存后，表达式将回退到内置表；手动覆盖不受影响。下一次刷新会重新拉取。',
      confirmText: '清除缓存',
      danger: true,
    });
    if (!ok) return;
    holidayRemoteBusy = true;
    updateHolidayRemoteControls();
    try {
      const data = await api.clearAiHolidayCache();
      if (!holidayRemoteEl?.isConnected) return;
      holidayCalendar = { ...(holidayCalendar || {}), remote: data.remote };
      renderHolidayRemote(data.remote);
      toast(
        data.clearedYears
          ? `已清除 ${data.clearedYears} 个年份的远程缓存`
          : '没有可清除的远程缓存',
        'success'
      );
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      toast(err.message || '清除缓存失败，原缓存未改变', 'error');
    } finally {
      holidayRemoteBusy = false;
      if (holidayRemoteEl?.isConnected) updateHolidayRemoteControls();
    }
  });

  if (holidaySave) await loadHolidayCalendar();

  if (state.settingsFocus === 'holiday' && page.querySelector('#holiday-panel')) {
    state.settingsFocus = '';
    requestAnimationFrame(() => {
      page.querySelector('#holiday-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  if (state.settingsFocus === 'ai-budget' && page.querySelector('#ai-budget-panel')) {
    state.settingsFocus = '';
    requestAnimationFrame(() => {
      page.querySelector('#ai-budget-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  const notifyRoot = page.querySelector('#notification-settings-root');
  if (notifyRoot) {
    registerCleanup(() => unmountNotificationSettings());
    try {
      await mountNotificationSettings(notifyRoot, {
        settings,
        onSessionExpired: handleSessionExpired,
        onSettingsSaved: (next) => {
          state.settings = { ...(state.settings || {}), ...next };
        },
        onOpenDeliveries: () => {
          state.logsFocus = 'notify';
          go('#/logs');
        },
        onOpenBookChecks: () => {
          pendingBookChecksView = 'settings';
          go('#/booksources');
        },
      });
      if (state.settingsFocus === 'notify' && notifyRoot.isConnected) {
        state.settingsFocus = '';
        requestAnimationFrame(() => {
          notifyRoot.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    } catch (err) {
      if (err.status === 401) {
        handleSessionExpired();
        return;
      }
      toast(err.message || '通知与体检设置加载失败', 'error');
    }
  }
}

/* ------------------------------------------------------------------ */

export {
  FILTER_HASH,
  HASH_FILTER,
  filterToHash,
  hashToFilter,
  parseRoute,
  splitHashQuery,
  aggregateRouteHash,
  returnFilterForResource,
  resolveEditorBack,
  editorBackPlan,
};

if (typeof window !== 'undefined') boot();
