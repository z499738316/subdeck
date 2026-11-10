import { z } from 'zod';
import type { JsonObject } from '@/lib/api-types';
import {
  AI_MODEL_ENDPOINTS,
  AI_MODEL_TYPES,
  AI_TTS_PROVIDERS,
  CHAT_ENDPOINT_OPTIONS,
  templateFor,
  type AiModelType,
} from './constants';

const CREATE_KINDS = [
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'ai_model',
  'raw',
] as const;
const RULE_TYPES = ['proxy', 'replace', 'toc'] as const;
const THINKING_POLICIES = ['auto', 'always', 'never'] as const;
const CHAT_ENDPOINT_TYPES = CHAT_ENDPOINT_OPTIONS.map((item) => item.type);

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
    );
  } catch {
    return false;
  }
}

const optionalSource = z
  .string()
  .trim()
  .max(2048, '第三方链接不能超过 2048 个字符')
  .refine((value) => !value || isHttpUrl(value), '请输入合法的 http(s) 链接，且不能包含账号密码');

export const newResourceSchema = z
  .object({
    kind: z.enum(CREATE_KINDS),
    ruleType: z.enum(RULE_TYPES),
    name: z.string().trim().min(1, '请填写名称').max(80, '名称不能超过 80 个字符'),
    sourceUrl: optionalSource,
    modelType: z.enum(AI_MODEL_TYPES),
    model: z.string().trim().max(200, '模型名称不能超过 200 个字符'),
    endpointType: z.enum(CHAT_ENDPOINT_TYPES as [string, ...string[]]),
    baseUrl: z.string().trim().max(2048, '接口地址过长'),
    apiKey: z.string().max(4096, 'API Key 不能超过 4096 个字符'),
    noAuth: z.boolean(),
    allowPrivate: z.boolean(),
    thinkingPolicy: z.enum(THINKING_POLICIES),
    ttsProvider: z.enum(AI_TTS_PROVIDERS),
    ttsVoice: z.string().trim().max(128, '默认音色不能超过 128 个字符'),
  })
  .superRefine((value, ctx) => {
    if (value.kind !== 'ai_model') return;
    if (!value.model) {
      ctx.addIssue({ code: 'custom', path: ['model'], message: '请填写模型名称' });
    }
    if (!value.baseUrl) {
      if (value.modelType !== 'tts' || value.ttsProvider === 'azure') {
        ctx.addIssue({ code: 'custom', path: ['baseUrl'], message: '请填写接口地址' });
      }
    } else if (!isHttpUrl(value.baseUrl)) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseUrl'],
        message: '接口地址必须是合法的 http(s) URL',
      });
    }
    if (!value.noAuth && !value.apiKey.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['apiKey'],
        message: '请填写 API Key，或勾选「上游不需要鉴权」',
      });
    }
  });

export type NewResourceValues = z.infer<typeof newResourceSchema>;

export const NEW_RESOURCE_DEFAULTS: NewResourceValues = {
  kind: 'rules',
  ruleType: 'proxy',
  name: '',
  sourceUrl: '',
  modelType: 'chat',
  model: '',
  endpointType: 'anthropic',
  baseUrl: '',
  apiKey: '',
  noAuth: false,
  allowPrivate: false,
  thinkingPolicy: 'auto',
  ttsProvider: 'openai',
  ttsVoice: '',
};

const CHAT_ENDPOINT_PATHS: Record<string, string> = {
  anthropic: '/v1/messages',
  openai: '/v1/chat/completions',
  'openai-response': '/v1/responses',
  'openai-response-compact': '/v1/responses/compact',
};

export function endpointForValues(values: NewResourceValues): JsonObject {
  const type =
    values.modelType === 'chat' ? values.endpointType : AI_MODEL_ENDPOINTS[values.modelType].type;
  const path =
    values.modelType === 'chat'
      ? CHAT_ENDPOINT_PATHS[type] || '/v1/messages'
      : AI_MODEL_ENDPOINTS[values.modelType].path;
  return { type, path, method: 'POST' };
}

function aiPayload(values: NewResourceValues): JsonObject {
  const ai: JsonObject = {
    modelType: values.modelType,
    model: values.model.trim(),
    baseUrl: values.baseUrl.trim(),
    endpoints: [endpointForValues(values)],
    auth: values.noAuth ? 'none' : 'auto',
    allowPrivate: values.allowPrivate,
    thinkingPolicy: values.modelType === 'chat' ? values.thinkingPolicy : 'auto',
    capabilities: [],
    limits: {},
  };
  if (values.kind === 'ai_model' && !values.noAuth) ai.apiKey = values.apiKey.trim();
  if (values.modelType === 'tts') {
    ai.typeConfig = values.ttsVoice.trim()
      ? { provider: values.ttsProvider, defaultVoice: values.ttsVoice.trim() }
      : { provider: values.ttsProvider };
  }
  return ai;
}

export function buildCreateInput(values: NewResourceValues, importedContent?: string): JsonObject {
  if (values.kind === 'ai_model') {
    return { name: values.name.trim(), kind: 'ai_model', enabled: true, ai: aiPayload(values) };
  }
  const hideSource = values.kind === 'opml';
  return {
    name: values.name.trim(),
    kind: values.kind,
    ruleType: values.kind === 'rules' ? values.ruleType : '',
    content: importedContent ?? templateFor(values.kind, values.ruleType),
    sourceUrl: hideSource ? '' : values.sourceUrl.trim(),
    description: '',
    enabled: true,
  };
}

export function modelTypeLabel(type: AiModelType): string {
  return AI_MODEL_ENDPOINTS[type].short;
}
