import { z } from 'zod';
import type { JsonObject } from '@/lib/types';
import { AI_THINKING_POLICY_VALUES } from '../ai-model/thinking-policy';
import { templateFor } from './constants';

const CREATE_KINDS = [
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'ai_model',
  'raw',
] as const;
const RULE_TYPES = ['proxy', 'replace', 'toc'] as const;
const RULE_BEHAVIORS = ['classical', 'domain', 'ipcidr'] as const;
const RULE_FORMATS = ['text', 'yaml'] as const;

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
    behavior: z.enum(RULE_BEHAVIORS),
    format: z.enum(RULE_FORMATS),
    name: z.string().trim().min(1, '请填写名称').max(80, '名称不能超过 80 个字符'),
    sourceUrl: optionalSource,
    baseUrl: z.string().trim().max(2048, '接口地址过长'),
    apiKey: z.string().max(4096, '密钥不能超过 4096 个字符'),
    noAuth: z.boolean(),
    thinkingPolicy: z.enum(AI_THINKING_POLICY_VALUES),
  })
  .superRefine((value, ctx) => {
    if (value.kind !== 'ai_model') return;
    if (!value.baseUrl) {
      ctx.addIssue({ code: 'custom', path: ['baseUrl'], message: '请填写接口地址' });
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
        message: '请填写密钥，或勾选「上游不需要鉴权」',
      });
    }
  });

export type NewResourceValues = z.infer<typeof newResourceSchema>;

export const NEW_RESOURCE_DEFAULTS: NewResourceValues = {
  kind: 'rules',
  ruleType: 'proxy',
  behavior: 'classical',
  format: 'text',
  name: '',
  sourceUrl: '',
  baseUrl: '',
  apiKey: '',
  noAuth: false,
  thinkingPolicy: 'auto',
};

function aiPayload(values: NewResourceValues): JsonObject {
  const ai: JsonObject = {
    // 新建只落基础信息：0 模型集群，模型/映射/端点/价格由编辑器补。
    modelType: 'chat',
    model: '',
    baseUrl: values.baseUrl.trim(),
    endpoints: [],
    models: [],
    auth: values.noAuth ? 'none' : 'auto',
    thinkingPolicy: values.thinkingPolicy,
    capabilities: [],
    limits: {},
  };
  if (!values.noAuth) ai.apiKey = values.apiKey.trim();
  return ai;
}

export function buildCreateInput(values: NewResourceValues, importedContent?: string): JsonObject {
  if (values.kind === 'ai_model') {
    return { name: values.name.trim(), kind: 'ai_model', enabled: true, ai: aiPayload(values) };
  }
  const hideSource = values.kind === 'opml';
  const proxy = values.kind === 'rules' && values.ruleType === 'proxy';
  // OPML 新建允许空内容（界面文案：进入编辑器后添加订阅）；带 feeds:[] 的模板
  // 会被服务端判为「至少 1 个 feed」而 422。
  const content =
    importedContent ?? (values.kind === 'opml' ? '' : templateFor(values.kind, values.ruleType));
  const payload: JsonObject = {
    name: values.name.trim(),
    kind: values.kind,
    content,
    sourceUrl: hideSource ? '' : values.sourceUrl.trim(),
    description: '',
    enabled: true,
  };
  // 3.0 strict schema：ruleType 只对 rules 有意义，空串不是合法枚举（会 422）；
  // behavior/format 只对代理规则生效，其余类型由服务端归一化。
  if (values.kind === 'rules') payload.ruleType = values.ruleType;
  if (proxy) {
    payload.behavior = values.behavior;
    payload.format = values.format;
  }
  return payload;
}
