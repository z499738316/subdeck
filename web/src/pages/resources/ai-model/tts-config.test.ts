import { describe, expect, it } from 'vitest';
import {
  TTS_FIELD_LABELS,
  TTS_PROVIDER_LABELS,
  TTS_PROVIDERS,
  TTS_PROVIDER_FORMATS,
  TTS_SAMPLE_RATES,
  hasTtsRows,
  isTtsOnlyResource,
  planTtsProviderSwitch,
  readTtsConfigFromTypeConfig,
  ttsBaseUrlRule,
  ttsConfigToPayload,
  ttsConfigValuesFromInput,
  ttsConnectionIssue,
  ttsDefaultBaseHost,
  ttsDefaultBaseUrl,
  ttsDefaultVoiceError,
  ttsFieldVisible,
  ttsProviderOf,
  ttsProviderState,
  ttsProtocolWarning,
  ttsSwitchDescription,
  ttsSwitchStatusText,
  ttsValidationIssues,
} from './tts-config';
import type { TtsHostLike } from './tts-config';

function ttsHost(
  overrides: Partial<TtsHostLike> = {},
  tts: TtsHostLike['tts'] = null,
): TtsHostLike {
  return { modelType: 'tts', models: [], tts, ...overrides };
}

function ttsRow(type: string) {
  return { model: 'model-x', mappings: ['model-x'], enabled: true, type };
}

describe('tts-config · provider 规格与默认值', () => {
  it('五 provider、显示名、格式矩阵、采样率与默认地址', () => {
    expect(TTS_PROVIDERS).toEqual(['openai', 'azure', 'volcengine-v1', 'volcengine-v3', 'minimax']);
    expect(TTS_PROVIDER_LABELS).toMatchObject({
      openai: 'OpenAI',
      azure: 'Azure',
      'volcengine-v1': '火山引擎 v1',
      'volcengine-v3': '火山引擎 v3',
      minimax: 'MiniMax',
    });
    expect(TTS_PROVIDER_FORMATS.openai).toEqual(['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm']);
    expect(TTS_PROVIDER_FORMATS['volcengine-v3']).toEqual(['mp3', 'pcm', 'opus', 'ogg_opus']);
    expect(TTS_PROVIDER_FORMATS.minimax).toEqual(['mp3', 'pcm', 'flac', 'wav']);
    expect(TTS_SAMPLE_RATES).toEqual([8000, 16000, 22050, 24000, 32000, 44100, 48000]);
    expect(ttsDefaultBaseUrl('openai')).toBe('https://api.openai.com');
    expect(ttsDefaultBaseUrl('azure')).toBe('');
    expect(ttsDefaultBaseUrl('volcengine-v1')).toBe('https://openspeech.bytedance.com');
    expect(ttsDefaultBaseUrl('minimax')).toBe('https://api.minimax.chat');
    expect(ttsDefaultBaseHost('openai')).toBe('api.openai.com');
    expect(ttsDefaultBaseHost('azure')).toBe('');
    expect(ttsProviderOf(' MiniMax ')).toBe('minimax');
    expect(ttsProviderOf('unknown')).toBeNull();
    expect(TTS_FIELD_LABELS.provider).toBe('上游供应商');
    expect(TTS_FIELD_LABELS.apiVersion).toBe('API 版本');
  });
});

describe('tts-config · 读取', () => {
  it('只读白名单；忽略未知/废弃键与非法容器', () => {
    const values = readTtsConfigFromTypeConfig({
      provider: 'volcengine-v3',
      defaultVoice: 'voice',
      format: 'OGG_OPUS',
      sampleRate: 24000,
      authMode: 'legacy',
      resourceId: 'seed-tts-2.0',
      protocol: 'http-chunked',
      cluster: 'cluster-x',
      apiVersion: '2024-02-15-preview',
      voices: ['old'],
      formats: ['mp3'],
      sampleRates: [16000],
      strictVoices: true,
      speaker: 'old',
      extra: 'keep-by-server',
    });
    expect(values).toEqual({
      provider: 'volcengine-v3',
      defaultVoice: 'voice',
      format: 'ogg_opus',
      sampleRate: '24000',
      authMode: 'legacy',
      resourceId: 'seed-tts-2.0',
      protocol: 'http-chunked',
      cluster: 'cluster-x',
      apiVersion: '2024-02-15-preview',
    });
    expect(readTtsConfigFromTypeConfig(null)).toMatchObject({ provider: '', format: '' });
    expect(readTtsConfigFromTypeConfig(['openai'])).toMatchObject({ provider: '' });
    expect(ttsConfigValuesFromInput({ provider: 123 as unknown as string })).toMatchObject({
      provider: '',
    });
  });
});

describe('tts-config · payload 归一', () => {
  it('payload 只输出当前 provider 适用字段，空值省略，sampleRate 为数字', () => {
    const payload = ttsConfigToPayload({
      provider: 'ollama' as string,
      format: 'mp3',
      defaultVoice: 'voice',
    } as never);
    expect(payload).toEqual({ provider: 'ollama' });
    expect(
      ttsConfigToPayload({
        provider: 'minimax',
        defaultVoice: ' alloy ',
        format: 'wav',
        sampleRate: '16000',
        authMode: 'legacy',
        cluster: 'x',
        protocol: 'http-chunked',
      }),
    ).toEqual({
      provider: 'minimax',
      defaultVoice: 'alloy',
      format: 'wav',
      sampleRate: 16000,
    });
    expect(
      ttsConfigToPayload({
        provider: 'volcengine-v3',
        format: 'mp3',
        sampleRate: '24000',
        authMode: 'new-console',
        resourceId: 'seed-tts-2.0',
        protocol: 'http-chunked',
        cluster: 'ignore',
        apiVersion: 'ignore',
        defaultVoice: '   ',
      }),
    ).toEqual({
      provider: 'volcengine-v3',
      format: 'mp3',
      sampleRate: 24000,
      authMode: 'new-console',
      resourceId: 'seed-tts-2.0',
      protocol: 'http-chunked',
    });
    expect(
      ttsConfigToPayload({
        provider: 'azure',
        apiVersion: '2024-02-15-preview',
        defaultVoice: '',
        format: '',
      }),
    ).toEqual({ provider: 'azure', apiVersion: '2024-02-15-preview' });
    expect(ttsConfigToPayload({ provider: 'openai' })).toEqual({ provider: 'openai' });
  });
});

describe('tts-config · 行形状与纯 TTS', () => {
  it('hasTtsRows 与 isTtsOnlyResource 覆盖 0 行/行/混合/非 TTS', () => {
    expect(hasTtsRows(ttsHost())).toBe(true);
    expect(isTtsOnlyResource(ttsHost())).toBe(true);
    expect(hasTtsRows({ modelType: 'chat', models: [ttsRow('tts')] })).toBe(true);
    expect(isTtsOnlyResource({ modelType: 'chat', models: [ttsRow('tts')] })).toBe(true);
    const mixed: TtsHostLike = {
      modelType: 'chat',
      models: [ttsRow('chat'), ttsRow('tts')],
    };
    expect(hasTtsRows(mixed)).toBe(true);
    expect(isTtsOnlyResource(mixed)).toBe(false);
    const chat: TtsHostLike = { modelType: 'chat', models: [ttsRow('chat')] };
    expect(hasTtsRows(chat)).toBe(false);
    expect(isTtsOnlyResource(chat)).toBe(false);
    expect(hasTtsRows({ modelType: 'tts', models: [ttsRow('')] })).toBe(true);
    expect(isTtsOnlyResource({ modelType: 'tts', models: [ttsRow('')] })).toBe(true);
  });

  it('字段显示条件按 provider', () => {
    expect(ttsFieldVisible('provider', null)).toBe(true);
    expect(ttsFieldVisible('defaultVoice', null)).toBe(true);
    expect(ttsFieldVisible('format', null)).toBe(false);
    expect(ttsFieldVisible('format', 'openai')).toBe(true);
    expect(ttsFieldVisible('sampleRate', 'openai')).toBe(false);
    expect(ttsFieldVisible('sampleRate', 'volcengine-v1')).toBe(true);
    expect(ttsFieldVisible('sampleRate', 'minimax')).toBe(true);
    expect(ttsFieldVisible('cluster', 'volcengine-v1')).toBe(true);
    expect(ttsFieldVisible('cluster', 'volcengine-v3')).toBe(false);
    expect(ttsFieldVisible('authMode', 'volcengine-v3')).toBe(true);
    expect(ttsFieldVisible('resourceId', 'volcengine-v3')).toBe(true);
    expect(ttsFieldVisible('protocol', 'volcengine-v3')).toBe(true);
    expect(ttsFieldVisible('apiVersion', 'azure')).toBe(true);
    expect(ttsFieldVisible('apiVersion', 'openai')).toBe(false);
  });
});

describe('tts-config · 接口地址规则', () => {
  it('纯 TTS 仅 Azure 必填；其他 provider 可留空并给默认地址；混合/非 TTS 必填', () => {
    const azure = ttsBaseUrlRule(ttsHost({}, { provider: 'azure' }));
    expect(azure).toMatchObject({
      ttsOnly: true,
      required: true,
      placeholder: 'https://<resource>.cognitiveservices.azure.com',
      hint: 'Azure 无默认地址，填写资源域名',
      emptyError: 'Azure 需要填写资源域名',
      defaultHost: '',
    });
    const openai = ttsBaseUrlRule(ttsHost({}, { provider: 'openai' }));
    expect(openai).toMatchObject({
      ttsOnly: true,
      required: false,
      placeholder: 'https://api.openai.com',
      hint: '留空使用默认地址',
      emptyError: '',
      defaultHost: 'api.openai.com',
    });
    expect(ttsBaseUrlRule(ttsHost({}, { provider: 'volcengine-v1' })).placeholder).toBe(
      'https://openspeech.bytedance.com',
    );
    expect(ttsBaseUrlRule(ttsHost({}, { provider: 'minimax' })).defaultHost).toBe(
      'api.minimax.chat',
    );
    expect(ttsBaseUrlRule(ttsHost({}, null)).required).toBe(false);
    const mixed: TtsHostLike = {
      modelType: 'chat',
      models: [ttsRow('chat'), ttsRow('tts')],
      tts: { provider: 'openai' },
    };
    expect(ttsBaseUrlRule(mixed)).toMatchObject({
      ttsOnly: false,
      required: true,
      emptyError: '接口地址不能为空',
      defaultHost: '',
    });
    expect(ttsBaseUrlRule({ modelType: 'chat', models: [ttsRow('chat')] })).toMatchObject({
      ttsOnly: false,
      required: true,
    });
  });
});

describe('tts-config · 连接完整性', () => {
  it('provider 缺失/非法/sse 视为连接不完整', () => {
    expect(ttsProviderState('')).toBe('missing');
    expect(ttsProviderState('bad')).toBe('invalid');
    expect(ttsProviderState(' OpenAI ')).toBe('ok');
    expect(ttsConnectionIssue(ttsHost({}, { provider: 'bad' }))).toBe(true);
    expect(ttsConnectionIssue(ttsHost({}, { provider: '' }))).toBe(true);
    expect(ttsConnectionIssue(ttsHost({}, { provider: 'volcengine-v3', protocol: 'sse' }))).toBe(
      true,
    );
    expect(
      ttsConnectionIssue(ttsHost({}, { provider: 'volcengine-v3', protocol: 'http-chunked' })),
    ).toBe(false);
    expect(ttsConnectionIssue(ttsHost({}, { provider: 'openai' }))).toBe(false);
    expect(
      ttsConnectionIssue({ modelType: 'chat', models: [ttsRow('chat')], tts: { provider: '' } }),
    ).toBe(false);
    expect(ttsProtocolWarning({ provider: 'volcengine-v3', protocol: 'sse' })).toBe(
      '当前协议 sse 本版本不支持，请选择 http-chunked 后保存。',
    );
    expect(ttsProtocolWarning({ provider: 'openai', protocol: 'sse' })).toBeNull();
  });
});

describe('tts-config · provider 与格式校验', () => {
  it('provider、默认音色、格式与采样率', () => {
    expect(ttsValidationIssues(ttsHost({}, null))).toEqual([
      { field: 'provider', message: '请选择上游供应商' },
    ]);
    expect(ttsValidationIssues(ttsHost({}, { provider: 'bad' }))).toEqual([
      { field: 'provider', message: '请选择上游供应商' },
    ]);
    expect(
      ttsValidationIssues(ttsHost({}, { provider: 'openai', format: 'opus', sampleRate: '123' })),
    ).toEqual([]);
    expect(
      ttsValidationIssues(
        ttsHost({}, { provider: 'openai', format: 'ogg_opus', sampleRate: '123' }),
      ),
    ).toEqual([
      {
        field: 'format',
        message: '默认格式不受当前供应商支持，请重新选择',
      },
    ]);
    expect(
      ttsValidationIssues(ttsHost({}, { provider: 'minimax', format: 'opus', sampleRate: '123' })),
    ).toEqual([
      { field: 'format', message: '默认格式不受当前供应商支持，请重新选择' },
      { field: 'sampleRate', message: '采样率不受支持，请重新选择' },
    ]);
    expect(ttsDefaultVoiceError('a'.repeat(128))).toBeNull();
    expect(ttsDefaultVoiceError('a'.repeat(129))).toBe('默认音色不能超过 128 个字符');
    expect(ttsDefaultVoiceError('a\nb')).toBe('默认音色不能包含控制字符');
  });
});

describe('tts-config · provider 专属字段校验', () => {
  it('v3/v1/azure 条件字段与 sse 拒绝', () => {
    expect(
      ttsValidationIssues(ttsHost({}, { provider: 'volcengine-v3', protocol: 'sse' })),
    ).toEqual([
      {
        field: 'protocol',
        message: '当前协议 sse 本版本不支持，请选择 http-chunked 后保存。',
      },
    ]);
    expect(
      ttsValidationIssues(
        ttsHost(
          {},
          {
            provider: 'volcengine-v3',
            authMode: 'bad',
            resourceId: 'bad id',
            protocol: 'http-chunked',
          },
        ),
      ),
    ).toEqual([
      { field: 'authMode', message: '鉴权模式不受支持，请重新选择' },
      {
        field: 'resourceId',
        message: 'Resource ID 只能包含字母、数字、点、下划线、短横线，最长 64 个字符',
      },
    ]);
    expect(
      ttsValidationIssues(ttsHost({}, { provider: 'volcengine-v1', cluster: 'bad cluster' })),
    ).toEqual([
      {
        field: 'cluster',
        message: 'Cluster 只能包含字母、数字、点、下划线、短横线，最长 64 个字符',
      },
    ]);
    expect(
      ttsValidationIssues(ttsHost({}, { provider: 'azure', apiVersion: 'bad version' })),
    ).toEqual([{ field: 'apiVersion', message: 'api-version 格式应类似 2024-02-15-preview' }]);
    expect(
      ttsValidationIssues({
        modelType: 'chat',
        models: [ttsRow('chat')],
        tts: { provider: 'bad' },
      }),
    ).toEqual([]);
  });
});

describe('tts-config · provider 切换保留兼容', () => {
  it('defaultVoice 始终保留，baseUrl 不改写；无需清理时直接应用并提示保留兼容配置', () => {
    const plan = planTtsProviderSwitch(
      { provider: 'openai', defaultVoice: 'bad\nvoice', format: 'mp3' },
      'azure',
    );
    expect(plan.next).toMatchObject({
      provider: 'azure',
      defaultVoice: 'bad\nvoice',
      format: 'mp3',
    });
    expect(plan.requiresConfirm).toBe(false);
    expect(plan.summary).toBe('保留兼容配置');
    expect(ttsSwitchDescription(plan)).toBe(
      '切换到 Azure 后，保留兼容配置；默认音色与接口地址保留。',
    );
    expect(ttsSwitchStatusText(plan)).toBe('已切换为 Azure：保留兼容配置。');
  });
});

describe('tts-config · provider 切换格式与采样率', () => {
  it('格式不兼容重置 mp3；采样率不支持清空或非法重置 24000', () => {
    const plan = planTtsProviderSwitch(
      { provider: 'volcengine-v1', format: 'aac', sampleRate: '24000', cluster: 'c1' },
      'minimax',
    );
    expect(plan.next).toMatchObject({
      provider: 'minimax',
      format: 'mp3',
      sampleRate: '24000',
      cluster: '',
    });
    expect(plan.changes).toEqual(['默认格式重置为 mp3', '已清除 Cluster']);
    expect(plan.requiresConfirm).toBe(true);
    expect(ttsSwitchDescription(plan)).toBe(
      '切换到 MiniMax 后，默认格式重置为 mp3；已清除 Cluster；默认音色与接口地址保留。',
    );
    expect(ttsSwitchStatusText(plan)).toBe(
      '已切换为 MiniMax：默认格式重置为 mp3；已清除 Cluster。',
    );

    const openai = planTtsProviderSwitch(
      { provider: 'volcengine-v1', sampleRate: '24000', cluster: 'c1' },
      'openai',
    );
    expect(openai.changes).toEqual(['已清除采样率', '已清除 Cluster']);
    expect(openai.next.sampleRate).toBe('');

    const resetRate = planTtsProviderSwitch(
      { provider: 'minimax', sampleRate: '12345' },
      'volcengine-v3',
    );
    expect(resetRate.next.sampleRate).toBe('24000');
    expect(resetRate.changes).toEqual(['采样率重置为 24000']);
  });
});

describe('tts-config · provider 切换清理字段', () => {
  it('不支持字段清空；protocol 切 v3 置 http-chunked、非 v3 清空', () => {
    const fromV3 = planTtsProviderSwitch(
      {
        provider: 'volcengine-v3',
        authMode: 'legacy',
        resourceId: 'seed-tts-2.0',
        protocol: 'http-chunked',
        format: 'opus',
      },
      'openai',
    );
    expect(fromV3.next).toMatchObject({
      provider: 'openai',
      authMode: '',
      resourceId: '',
      protocol: '',
      format: 'opus',
    });
    expect(fromV3.changes).toEqual(['已清除 鉴权模式', '已清除 Resource ID', '已清除协议']);
    expect(fromV3.requiresConfirm).toBe(true);

    const toV3 = planTtsProviderSwitch({ provider: 'openai', format: 'mp3' }, 'volcengine-v3');
    expect(toV3.next.protocol).toBe('http-chunked');
    expect(toV3.requiresConfirm).toBe(false);
    expect(toV3.summary).toBe('保留兼容配置');

    const sseToV3 = planTtsProviderSwitch({ provider: 'openai', protocol: 'sse' }, 'volcengine-v3');
    expect(sseToV3.next.protocol).toBe('http-chunked');
    expect(sseToV3.changes).toEqual(['协议改为 http-chunked']);

    const toAzure = planTtsProviderSwitch(
      { provider: 'volcengine-v3', apiVersion: 'bad version', protocol: 'sse' },
      'azure',
    );
    expect(toAzure.next.apiVersion).toBe('');
    expect(toAzure.next.protocol).toBe('');
    expect(toAzure.changes).toEqual(['已清除 API 版本', '已清除协议']);
  });
});
